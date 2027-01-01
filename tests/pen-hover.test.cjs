const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.resolve(__dirname, '../app/src/main/assets/www/index.html'), 'utf8');

// Load the production functions without booting the app.
function functionSource(name) {
    const start = html.search(new RegExp('^        function ' + name + '\\(', 'm'));
    assert.notEqual(start, -1, 'Missing production function: ' + name);
    return html.slice(start, html.indexOf('\n        }', start) + '\n        }'.length);
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// 一张只按 pointerId 认笔的画布，与应用里各手写界面的写法相同，也和 beginInkStroke 一样读合并采样点；事件先经过 window 捕获阶段。
// model / stored：设置里选的 Apple Pencil 型号，以及本机是否已记下见过悬停；layer：笔落在哪一层里
function setup({ model = 'pro', stored = false, layer = '#nbCanvasWrap' } = {}) {
    const listeners = {};
    const strokes = [];
    let current = null, activeId = null, hoverSeen = 0, clock = 0, since = 0;
    const canvas = {
        isConnected: true,
        closest: selector => (selector === layer ? canvas : null),
        dispatchEvent(e) {
            e.target = canvas;
            for (const listener of listeners[e.type] || []) {
                listener(e);
                if (e.stopped) return;
            }
            if (e.type === 'pointerdown') {
                if (current) return;
                activeId = e.pointerId;
                since = e.timeStamp;
                strokes.push(current = [[e.clientX, e.clientY]]);
            } else if (e.type === 'pointermove') {
                if (e.pointerType === 'pen' && !(e.buttons && e.pressure)) hoverSeen++;
                if (!current || e.pointerId !== activeId) return;
                for (const p of context.inkEventPoints(e, since)) {
                    if (p !== e && p.timeStamp <= since) continue;
                    since = p.timeStamp;
                    current.push([p.clientX, p.clientY]);
                }
            } else if (e.type === 'pointerup' || e.type === 'pointercancel') {
                if (e.pointerId === activeId) current = activeId = null;
            } else {
                hoverSeen++;
            }
        }
    };
    class PointerEvent {
        constructor(type, init) {
            Object.assign(this, { type, timeStamp: ++clock }, init);
        }
        stopImmediatePropagation() { this.stopped = true; }
    }
    const window = {
        PointerEvent, document: canvas,
        addEventListener(type, listener, capture) {
            assert.equal(capture, true, 'The gate must run in the capture phase');
            (listeners[type] ||= []).push(listener);
        }
    };
    const saved = {};
    const localStorage = { setItem(key, value) { saved[key] = String(value); } };
    const context = vm.createContext({ window, setTimeout, clearTimeout, localStorage, updatePencilModelUI() {} });
    vm.runInContext(html.match(/^ +const PEN_\w+ = .*$/gm).join('\n')
        + `\nlet pencilModel = '${model}', pencilHoverSeen = ${stored};\n`
        + ['pencilFiltersHover', 'notePencilHover', 'inkBlockPenGestures', 'penShape', 'installPenHoverGate', 'inkEventPoints']
            .map(functionSource).join('\n')
        + '\ninstallPenHoverGate(window);', context);
    const send = (type, x, y, init = {}) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 5, pointerType: 'pen', clientX: x, clientY: y, buttons: 1, pressure: 0.4, ...init
    }));
    return { send, strokes, context, saved, hoverSeen: () => hoverSeen, writing: () => !!current };
}

const MOUSE_HOVER = { buttons: 0, pressure: 0 };
const TOUCH_HOVER = { buttons: 1, pressure: 0 };

test('no surface ever sees a hovering pen', () => {
    const s = setup();
    for (const type of ['pointermove', 'pointerrawupdate', 'pointerover', 'pointerenter', 'pointerout', 'pointerleave']) {
        s.send(type, 1, 1, MOUSE_HOVER);
        s.send(type, 1, 1, TOUCH_HOVER);
    }
    assert.equal(s.hoverSeen(), 0);
    assert.equal(s.strokes.length, 0);
});

for (const [name, hover] of [['mouse', MOUSE_HOVER], ['touch', TOUCH_HOVER]]) {
    test(`a lost pointerup does not join strokes through ${name}-path hover`, async () => {
        const s = setup();
        s.send('pointerdown', 10, 10);
        s.send('pointermove', 10, 20);
        s.send('pointermove', 20, 5, hover);
        assert.equal(s.writing(), false);
        await wait(60);
        assert.equal(s.writing(), false, 'The lifted stroke must be finished without a new pointerdown');
        s.send('pointerdown', 30, 10);
        s.send('pointermove', 30, 20);
        s.send('pointerup', 30, 20, MOUSE_HOVER);
        assert.deepEqual(s.strokes, [[[10, 10], [10, 20]], [[30, 10], [30, 20]]]);
    });
}

test('a new pointerdown finishes a stroke whose pointerup was lost', () => {
    const s = setup();
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 20);
    s.send('pointerdown', 30, 10);
    s.send('pointermove', 30, 20);
    s.send('pointerup', 30, 20, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20]], [[30, 10], [30, 20]]]);
});

test('contact that returns without a pointerdown starts a separate stroke', async () => {
    const s = setup();
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 20);
    s.send('pointermove', 20, 5, TOUCH_HOVER);
    await wait(60);
    s.send('pointermove', 30, 10);
    s.send('pointermove', 30, 20);
    s.send('pointerup', 30, 20, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20]], [[30, 10], [30, 20]]]);
    assert.equal(s.writing(), false);
});

test('writing is not interrupted by stray samples', async () => {
    const s = setup();
    s.send('pointerdown', 10, 10);
    s.send('pointermove', -1, -1, { ...MOUSE_HOVER, pointerId: 1 });                 // 悬停结束的收尾事件
    s.send('pointermove', 90, 90, { ...MOUSE_HOVER, pointerId: 1, timeStamp: 0 });   // 迟到的旧悬停事件
    await wait(60);
    s.send('pointermove', 10, 20);
    s.send('pointermove', 10, 30, TOUCH_HOVER);                                      // 单个零压力采样
    s.send('pointermove', 10, 40);
    await wait(60);
    s.send('pointermove', 10, 50);
    s.send('pointerup', 10, 50, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20]], [[10, 40], [10, 50]]]);
});

test('a light drag to the next letter is not drawn', () => {
    const s = setup();
    const letters = [...'wirtinger'].map((_, i) => [[i * 20, 10], [i * 20, 18], [i * 20 + 4, 10]]);
    letters.forEach((line, i) => {
        line.forEach(([x, y], j) => s.send(i + j ? 'pointermove' : 'pointerdown', x, y));
        s.send('pointermove', i * 20 + 14, 20, { pressure: 0.03 });
    });
    // 补发的 pointerdown 与触发它的 pointermove 位置相同
    const strokes = s.strokes.map(line => line.filter((p, i) => !i || String(p) !== String(line[i - 1])));
    assert.deepEqual(strokes, letters);
});

// 这一笔峰值 0.6。LIGHT 是轻写（峰值的 17%），接着画；GRAZE 只是擦过（峰值的 5%），离开笔迹就是抬笔
const HEAVY = { pressure: 0.6 }, LIGHT = { pressure: 0.1 }, GRAZE = { pressure: 0.03 };

test('a light turn in n stays one stroke', () => {
    // 竖往下写，到底变轻折回，沿原路往上，拱过去再往下
    const s = setup();
    const n = [[10, 10, HEAVY], [10, 20, HEAVY], [10, 30, HEAVY], [10, 32, LIGHT], [11, 33, LIGHT], [12, 31, LIGHT],
        [12, 27, { pressure: 0.3 }], [13, 18, { pressure: 0.3 }], [20, 12, HEAVY], [26, 20, HEAVY]];
    n.forEach(([x, y, init], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, init));
    s.send('pointerup', 26, 20, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [n.map(([x, y]) => [x, y])]);
});

test('a light turn in u merged into one event stays one stroke', () => {
    // u 的右上角：往上写到顶变轻，折回往下；这些采样点合并在同一个事件里
    const s = setup();
    let time = 100;
    const u = [[30, 22, 0.6], [30, 14, 0.6], [30, 12, 0.1], [31, 11, 0.1], [31, 14, 0.5], [31, 22, 0.6]];
    const samples = u.map(([x, y, pressure]) => ({ pointerId: 5, buttons: 1, pressure, timeStamp: ++time, clientX: x, clientY: y }));
    s.send('pointerdown', 30, 30, { ...HEAVY, timeStamp: 100 });
    s.send('pointermove', 31, 22, { ...HEAVY, timeStamp: time, getCoalescedEvents: () => samples });
    s.send('pointerup', 31, 22, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[30, 30], ...u.map(([x, y]) => [x, y])]]);
});

test('a light run back up the stem of an h stays one stroke', () => {
    // 竖写到底变轻，沿竖轻轻往上折回 14 像素，离开竖时压实写拱
    const s = setup();
    const h = [[10, 0, HEAVY], [10, 10, HEAVY], [10, 20, HEAVY], [10, 30, HEAVY], [10, 40, HEAVY],
        [10, 38, LIGHT], [10, 34, LIGHT], [10, 30, LIGHT], [11, 26, LIGHT],
        [13, 23, { pressure: 0.3 }], [18, 20, HEAVY], [24, 22, HEAVY], [26, 30, HEAVY], [26, 40, HEAVY]];
    h.forEach(([x, y, init], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, init));
    s.send('pointerup', 26, 40, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [h.map(([x, y]) => [x, y])]);
});

test('a light turn where the bowl of an a meets its stem stays one stroke', () => {
    // 从右上起笔逆时针写圈，回到右上角变轻，折回沿右边往下，再压实写竖
    const s = setup();
    const a = [[28, 14, HEAVY], [22, 12, HEAVY], [16, 14, HEAVY], [12, 20, HEAVY], [14, 27, HEAVY], [20, 30, HEAVY],
        [26, 27, HEAVY], [28, 21, HEAVY], [28, 14, HEAVY],
        [28, 12, LIGHT], [28, 13, LIGHT], [28, 16, LIGHT], [28, 20, LIGHT],
        [28, 24, HEAVY], [28, 30, HEAVY], [30, 32, HEAVY]];
    a.forEach(([x, y, init], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, init));
    s.send('pointerup', 30, 32, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [a.map(([x, y]) => [x, y])]);
});

test('the end of a stroke is drawn when written lightly, not when only grazed', () => {
    for (const [tail, drawn] of [[LIGHT, [[10, 22], [10, 23]]], [GRAZE, []]]) {
        const s = setup();
        s.send('pointerdown', 10, 10, HEAVY);
        s.send('pointermove', 10, 20, HEAVY);
        s.send('pointermove', 10, 22, tail);
        s.send('pointermove', 10, 23, tail);
        s.send('pointerup', 10, 23, MOUSE_HOVER);
        assert.deepEqual(s.strokes, [[[10, 10], [10, 20], ...drawn]]);
        assert.equal(s.writing(), false);
    }
});

// 每隔约 2 像素一个采样点，折线的每一段各有自己的压力；字的大小与笔记页里平常写的一样
function trace(...segments) {
    const points = [];
    for (const [line, pressure] of segments) {
        for (let i = 0; i + 1 < line.length; i++) {
            const [[x1, y1], [x2, y2]] = [line[i], line[i + 1]];
            const n = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1) / 2));
            for (let j = 0; j < n; j++) points.push([x1 + (x2 - x1) * j / n, y1 + (y2 - y1) * j / n, pressure]);
        }
    }
    const [line, pressure] = segments[segments.length - 1];
    return [...points, [...line[line.length - 1], pressure]];
}

// 按 iPad Safari 的样子发一次接触：240 Hz 采样，每个 pointermove 带 4 个；again 时把上一批采样点再给一遍
function contact(s, points, { again = false } = {}) {
    const samples = points.map(([x, y, pressure], i) => (
        { pointerId: 5, buttons: 1, pressure, timeStamp: 1000 + i * 4, clientX: x, clientY: y }));
    s.send('pointerdown', points[0][0], points[0][1], samples[0]);
    let previous = [];
    for (let i = 1; i < samples.length; i += 4) {
        const batch = samples.slice(i, i + 4), list = again ? [...previous, ...batch] : batch;
        s.send('pointermove', 0, 0, { ...batch[batch.length - 1], getCoalescedEvents: () => list });
        previous = batch;
    }
    const end = samples[samples.length - 1];
    s.send('pointerup', 0, 0, { ...end, ...MOUSE_HOVER, timeStamp: end.timeStamp + 1 });
}

// 轻的一段都离已写的笔画超过 10 像素
const LETTERS = {
    h: light => trace([[[20, 0], [20, 20], [19, 40]], 0.45], [[[19, 40], [20, 28], [24, 21], [30, 18], [33, 21]], light],
        [[[33, 21], [34, 30], [34, 40]], 0.45]),
    β: light => trace([[[10, 50], [12, 30], [14, 10], [20, 4], [26, 8]], 0.45], [[[26, 8], [30, 15], [26, 21], [16, 23]], light],
        [[[16, 23], [26, 26], [27, 32], [20, 37], [14, 35]], 0.45]),
    s: light => trace([[[30, 14], [24, 11], [19, 14], [20, 19]], 0.45], [[[20, 19], [25, 22], [30, 26]], light],
        [[[30, 26], [29, 31], [25, 33]], 0.45]),
    g: light => trace([[[32, 12], [24, 11], [18, 17], [18, 26], [22, 29]], 0.45], [[[22, 29], [28, 24], [33, 13]], light],
        [[[33, 13], [34, 30], [33, 48], [26, 52], [20, 46]], 0.45])
};

for (const [letter, write] of Object.entries(LETTERS)) {
    test(`the light part of ${letter} does not break it`, () => {
        for (const ratio of [0.24, 0.17, 0.13]) for (const again of [false, true]) {
            const s = setup(), points = write(0.45 * ratio);
            contact(s, points, { again });
            assert.equal(s.strokes.length, 1, `${ratio} of the peak, samples repeated: ${again}`);
            for (const [x, y] of points) {
                assert.ok(s.strokes[0].some(p => p[0] === x && p[1] === y), 'Every sample is drawn');
            }
        }
    });
}

// 按笔记页照片里的写法描出来：n、h、u 往上时斜着带过去，顶上偏尖；s 的下弯很短。每个点是 [x, y, 压力]，q 是最轻处的压力
const LIGHT_SHAPES = {
    's at its lower turn': q => [[10, 0, 0.45], [4, 1, 0.45], [0, 6, 0.45], [2, 9, 0.45], [8, 12, 0.22], [13, 15, q], [14, 17, q], [12, 20, q], [7, 21, 0.3], [2, 19, 0.4]],
    's from its lower turn to its end': q => [[10, 0, 0.45], [4, 1, 0.45], [0, 6, 0.45], [2, 9, 0.45], [8, 12, 0.22], [13, 15, q], [14, 17, q], [12, 20, q], [7, 21, q]],
    'n at the start of its arch': q => [[0, 0, 0.45], [0.5, 21, 0.45], [6, 11, 0.25], [9, 6, 0.08], [11, 2.5, q], [13, 1.5, q], [15, 5, 0.2], [17, 11, 0.45], [20, 22, 0.45]],
    'h at the start of its arch': q => [[0, 0, 0.45], [-2.5, 41, 0.45], [2.5, 42, 0.45], [9, 28, 0.25], [12, 20, 0.08], [15, 13, q], [17, 12.5, q], [18, 18, 0.2], [18.6, 25, 0.45], [19.5, 41, 0.45]],
    'u at its top': q => [[0, 0, 0.45], [3, 13, 0.45], [5.5, 14.5, 0.45], [8, 14, 0.45], [12, 7, 0.25], [15, 2, 0.08], [17.5, -2, q], [18.5, -1, q], [20, 3, 0.2], [23, 16, 0.45]],
    'u at its bottom': q => [[0, 0, 0.45], [2.5, 11, 0.22], [4, 14, q], [6, 14.7, q], [8.5, 13.5, q], [10.5, 10, 0.2], [18, -2, 0.45], [20, 1, 0.45], [23, 16, 0.45]]
};
// 每隔约 2 像素一个采样点，两点之间压力按比例变化；zoom 是字的大小
function shape(points, zoom = 1) {
    const samples = [];
    for (let i = 0; i + 1 < points.length; i++) {
        const [[x1, y1, p1], [x2, y2, p2]] = [points[i], points[i + 1]];
        const n = Math.max(1, Math.round(zoom * Math.hypot(x2 - x1, y2 - y1) / 2));
        for (let j = 0; j < n; j++) {
            const k = j / n;
            samples.push([40 + zoom * (x1 + (x2 - x1) * k), 60 + zoom * (y1 + (y2 - y1) * k), p1 * (p2 / p1) ** k]);
        }
    }
    const [x, y, p] = points[points.length - 1];
    return [...samples, [40 + zoom * x, 60 + zoom * y, p]];
}

for (const [name, write] of Object.entries(LIGHT_SHAPES)) {
    test(`a pen that only grazes the screen does not break ${name}`, () => {
        // 最轻处是峰值的 10% 和 7%，都低于平常的抬笔线 12%；s 不看压力，3% 也不断
        for (const ratio of name.startsWith('s ') ? [0.1, 0.07, 0.03] : [0.1, 0.07]) {
            for (const zoom of [1, 1.8]) for (const again of [false, true]) {
                const s = setup(), points = shape(write(0.45 * ratio), zoom);
                contact(s, points, { again });
                assert.deepEqual(s.strokes, [points.map(([x, y]) => [x, y])], `${ratio} of the peak, zoom ${zoom}, samples repeated: ${again}`);
            }
        }
    });
}

// 照笔记页照片描的 β，单位是像素，很小，下面的肚子只有 8 到 10 像素宽；从竖的下端起笔。
// 前一段写到收腰处，后一段是下面的肚子，第三个数是轻处之外的压力，null 是最轻处
const BETAS = {
    'in h(β)': [[[5.5, 28.8], [2.5, 29.7], [0.4, 25.9], [0, 19.2], [0.8, 12.4], [2.9, 4.9], [6.3, 0.7], [9.2, 0], [12.6, 3.2], [12.6, 6.6], [10.5, 9.9], [4.6, 11.2]],
        [[8.8, 12.6, 0.22], [12.2, 14.5, null], [13, 16.2, null], [10.9, 18.3, 0.18], [7.1, 19.6, 0.45], [2.9, 20.4, 0.45]]],
    'in γ(β)': [[[4.6, 32], [1.3, 30.7], [0, 24], [0.2, 11.3], [3.4, 2.9], [7.6, 0], [10.5, 2.9], [10.5, 8], [8.8, 10.9], [4.2, 13.9]],
        [[9.2, 11.5, 0.22], [12.6, 13, null], [13.9, 16, null], [10.9, 19.7, 0.18], [6.7, 21.4, 0.45], [1.7, 20.6, 0.45]]]
};
for (const [name, [first, second]] of Object.entries(BETAS)) {
    test(`a pen that only grazes the screen does not break the lower bowl of a small β ${name}`, () => {
        const bowl = q => second.map(([x, y, p]) => [x, y, p || q]);
        for (const ratio of [0.1, 0.07, 0.03]) for (const zoom of [0.8, 1, 1.8]) for (const again of [false, true]) {
            // 竖和两个肚子一笔写成；或者竖另写，这一笔从顶上开始
            for (const from of [0, first.findIndex(([, y]) => y < 3)]) {
                const s = setup(), points = shape([...first.slice(from).map(p => [...p, 0.45]), ...bowl(0.45 * ratio)], zoom);
                contact(s, points, { again });
                assert.deepEqual(s.strokes, [points.map(([x, y]) => [x, y])], `${ratio} of the peak, zoom ${zoom}, from ${from}, samples repeated: ${again}`);
            }
        }
    });
}

// 前一笔写完到后一笔起笔，笔一直没离开屏幕，最轻处的压力是 q
function change(first, second, q, zoom = 1) {
    const [x1, y1] = first[first.length - 1], [x2, y2] = second[0];
    const between = [[0.2, 0.13], [0.35, q], [0.85, q]].map(([k, p]) => [x1 + (x2 - x1) * k, y1 + (y2 - y1) * k, p]);
    return shape([...first.map(p => [...p, 0.45]), ...between, [x2, y2, 0.13], ...second.slice(1).map(p => [...p, 0.45])], zoom);
}

test('a pen change to a letter that starts at its bottom is not joined', () => {
    // β 从竖的下端往上起笔，前一笔往下写完再去写它，走势像 u 的底部
    const at = (points, dx, dy) => points.map(([x, y]) => [x + dx, y + dy]);
    for (const [, [first, second]] of Object.entries(BETAS)) for (const ratio of [0.03, 0.07, 0.09, 0.11]) for (const zoom of [0.8, 1, 1.8]) {
        const beta = [...first, ...second.map(([x, y]) => [x, y])];
        for (const [name, before] of [
            ['(', [[6, -4], [1, 4], [-1, 13], [1, 22], [5, 27]]],
            ['l', [[0, -6], [0, 24]]],
            ['λ', [[0, -6], [4, -4], [14, 24]]],
            ['i with a tail', [[0, 6], [0, 20], [1, 24], [4, 25], [7, 23]]],
            ['the integral sign', [[14, -14], [9, -15], [7, -6], [6, 19], [3, 32], [-2, 32]]],
            ['e', [[1, 15], [13, 14], [12, 7], [7, 4], [1, 10], [1, 20], [6, 25], [12, 23]]]
        ]) {
            const [x, y] = before[before.length - 1];
            for (const [dx, dy] of [[12, 1], [12, 8], [16, -6]]) {
                const s = setup(), start = beta[0];
                contact(s, change(before, at(beta, x + dx - start[0], y + dy - start[1]), 0.45 * ratio, zoom));
                assert.equal(s.strokes.length, 2, `${name} to β, ${ratio} of the peak, zoom ${zoom}, ${dx} px to the right`);
            }
        }
    }
});

test('a pen change to a comma or a subscript is not taken for the lower bowl of a β', () => {
    const comma = (x, y) => [[x, y], [x, y + 3], [x - 3, y + 7]];
    for (const ratio of [0.03, 0.07, 0.11]) for (const zoom of [0.8, 1, 1.8]) for (const [name, first, second] of [
        [') to a comma', [[0, -4], [5, 4], [7, 13], [5, 22], [0, 27]], comma(12, 26)],
        ['3 to a comma', [[0, 2], [5, 0], [10, 4], [8, 9], [4, 10], [10, 13], [12, 18], [8, 24], [1, 24]], comma(19, 23)],
        ['2 to a comma', [[0, 5], [5, 0], [10, 3], [10, 8], [0, 24], [11, 24]], comma(18, 23)],
        ['an integral sign to its lower limit', [[14, -14], [9, -15], [7, -6], [6, 19], [3, 32], [-2, 32]], [[12, 32], [7, 31], [4, 35], [6, 39], [10, 37], [12, 32], [13, 39]]]
    ]) {
        const s = setup();
        contact(s, change(first, second, 0.45 * ratio, zoom));
        assert.equal(s.strokes.length, 2, `${name}, ${ratio} of the peak, zoom ${zoom}`);
    }
});

test('a pen change that looks like part of an s, n or u is not joined', () => {
    // 笔一直没离开屏幕，最轻处是峰值的 7% 到 11%。走势和 n、u 像，但一离开前一笔就轻，或者到顶以后才轻
    for (const ratio of [0.07, 0.09, 0.11]) for (const [name, first, second] of [
        ['i to n', [[0, 0], [0, 20]], [[9, 1], [9, 20]]],
        ['i with a tail to n', [[0, 0], [0, 15], [1, 19], [4, 20], [7, 18]], [[14, 1], [14, 20]]],
        ['l to l', [[0, -18], [0, 20]], [[8, -18], [8, 20]]],
        ['1 to 2', [[0, 0], [0, 20]], [[7, 3], [9, 0], [13, 0], [15, 4], [7, 20], [17, 20]]],
        ['v to i', [[0, 0], [6, 20], [12, 0]], [[19, 1], [19, 20]]],
        ['r to n', [[0, 0], [0, 20], [0.5, 8], [3, 2], [9, 2]], [[17, 2], [17, 20]]],
        ['o to l', [[7, 0], [1, 5], [0, 12], [6, 20], [13, 14], [13, 5], [8, 0]], [[20, -16], [20, 20]]],
        ['s to i', [[10, 0], [4, 1], [0, 6], [2, 9], [13, 15], [12, 20], [2, 19]], [[20, 0], [20, 20]]],
        ['c to a comma', [[12, 2], [7, 0], [1, 5], [0, 12], [3, 19], [9, 20], [12, 18]], [[18, 18], [18, 22], [15, 26]]],
        ['the bars of =', [[0, 0], [16, 0]], [[0, 7], [16, 7]]]
    ]) {
        const s = setup();
        contact(s, change(first, second, 0.45 * ratio));
        assert.equal(s.strokes.length, 2, `${name}, ${ratio} of the peak`);
    }
});

test('a graze after a finished s is not drawn', () => {
    const s = setup();
    const letter = shape([[10, 0, 0.45], [4, 1, 0.45], [0, 6, 0.45], [2, 9, 0.45], [13, 15, 0.45], [14, 17, 0.45], [12, 20, 0.45], [2, 19, 0.45]]);
    contact(s, [...letter, [39, 76, 0.03], [37, 74, 0.03], [34, 73, 0.03], [30, 72, 0.03]]);
    assert.deepEqual(s.strokes, [letter.map(([x, y]) => [x, y])]);
});

test('a pen change that the system does not report as a lift is never joined', () => {
    // 笔一直算接触屏幕，压力从写字的轻重落到接近 0，移到下一笔再压实：i 到 n、t 的横到竖、g 到 e
    const ease = (from, to, pressures) => pressures.map((p, i) => {
        const k = (i + 1) / (pressures.length + 1);
        return [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k, p];
    });
    // 最低压力分别是峰值的 4% 和 11%
    const dips = [[0.3, 0.2, 0.1, 0.06, 0.03, 0.02, 0.02, 0.03, 0.06, 0.1], [0.3, 0.2, 0.1, 0.07, 0.05, 0.05, 0.05, 0.05, 0.07, 0.1]];
    for (const dip of dips) for (const [name, first, second] of [
        ['i to n', [[10, 10], [10, 30]], [[22, 12], [22, 30]]],
        ['t bar to stem', [[4, 14], [22, 12]], [[13, 2], [13, 30]]],
        ['g to e', [[20, 10], [20, 40], [10, 44], [8, 36]], [[30, 24], [36, 20], [30, 28]]]
    ]) {
        for (const again of [false, true]) {
            const s = setup(), a = trace([first, 0.45]), b = trace([second, 0.45]);
            contact(s, [...a, ...ease(first[first.length - 1], second[0], dip), ...b], { again });
            assert.equal(s.strokes.length, 2, name);
            const [x1, y1] = first[first.length - 1], [x2, y2] = second[0];
            const end = s.strokes[0][s.strokes[0].length - 1], start = s.strokes[1][0];
            const gap = Math.hypot(end[0] - start[0], end[1] - start[1]);
            assert.ok(gap > Math.hypot(x2 - x1, y2 - y1) / 2, `${name}: the gap between the strokes stays open`);
        }
    }
});

test('beginInkStroke draws samples that Safari delivers twice only once', () => {
    const context = vm.createContext({ booxReaderIsPen: () => true });
    vm.runInContext(html.match(/^ +const INK_SMOOTH_WINDOW = .*$/m)[0] + `\nlet pencilModel = 'pro', pencilHoverSeen = false;\n`
        + ['pencilFiltersHover', 'inkEventPoints', 'createInkSmoother', 'beginInkStroke'].map(functionSource).join('\n'), context);
    const sample = i => ({ pointerId: 5, pointerType: 'pen', pressure: 0.4, timeStamp: 100 + i * 4, clientX: 10 + i * 3, clientY: 10 });
    const points = [];
    const pen = context.beginInkStroke(sample(0), { points, toPoint: p => [p.clientX, p.clientY], onSegment() {} });
    const batch = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => sample(from + i));
    pen.move({ ...sample(4), getCoalescedEvents: () => batch(1, 4) });
    pen.move({ ...sample(8), getCoalescedEvents: () => batch(1, 8) });
    pen.finish();
    assert.equal(points.length, 9);
    points.forEach(([x], i) => assert.ok(!i || x > points[i - 1][0], 'The stroke never runs back'));
});

test('samples that Safari delivers twice do not split or redraw a stroke', () => {
    const points = LETTERS.h(0.08);
    const once = setup(), twice = setup();
    contact(once, points);
    contact(twice, points, { again: true });
    assert.deepEqual(twice.strokes, once.strokes);
});

test('the dot of an i is never joined to its stem', () => {
    const stem = [[10, 20], [10, 26], [10, 32]];
    const writeStem = s => stem.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, HEAVY));
    const finish = (s, x, y, init = {}) => s.send('pointerup', x, y, { ...MOUSE_HOVER, ...init });

    // 竖写完，笔擦着屏幕移到点上：离开竖的末端 4 像素就断开，路上的点也不画
    let s = setup();
    writeStem(s);
    for (const y of [29, 24, 18]) s.send('pointermove', 10, y, GRAZE);
    s.send('pointermove', 10, 14, HEAVY);
    finish(s, 10, 14);
    assert.deepEqual(s.strokes, [stem, [[10, 14]]]);

    // 笔擦着竖走回顶端，点在竖的上端之上 5 像素：沿竖走多远都不算，离开竖就断开
    s = setup();
    writeStem(s);
    for (const y of [28, 24, 20, 17]) s.send('pointermove', 10, y, GRAZE);
    s.send('pointermove', 10, 15, HEAVY);
    finish(s, 10, 15);
    assert.deepEqual(s.strokes, [stem, [[10, 15]]]);

    // 点在竖的上端斜上方 5 像素
    s = setup();
    writeStem(s);
    for (const y of [28, 23]) s.send('pointermove', 10, y, GRAZE);
    s.send('pointermove', 11, 18, GRAZE);
    s.send('pointermove', 13, 16, HEAVY);
    finish(s, 13, 16);
    assert.deepEqual(s.strokes, [stem, [[13, 16]]]);

    // 点压实后稍微拖了一下（短于 10 像素），以抬笔、变轻、压力归零或跳开结束：点单独成一笔
    const dash = [[10, 14], [12, 13], [15, 13]];
    for (const [name, end] of [
        ['pointerup', s => finish(s, 15, 13)],
        ['graze', s => { s.send('pointermove', 16, 13, GRAZE); finish(s, 16, 13); }],
        ['zero pressure', s => { s.send('pointermove', 16, 13, TOUCH_HOVER); finish(s, 16, 13); }],
        ['jump', s => { s.send('pointermove', 40, 20, HEAVY); s.send('pointermove', 40, 30, HEAVY); finish(s, 40, 30); }]
    ]) {
        s = setup();
        writeStem(s);
        for (const y of [29, 24, 18]) s.send('pointermove', 10, y, GRAZE);
        dash.forEach(([x, y]) => s.send('pointermove', x, y, HEAVY));
        end(s);
        assert.deepEqual(s.strokes.slice(0, 2), [stem, dash], name);
    }

    // 从下往上写的小号 i（下标）：竖的上端离点只有 5 像素
    s = setup();
    const up = [[40, 30], [40, 26], [40, 22]];
    up.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, HEAVY));
    s.send('pointermove', 40, 19, GRAZE);
    s.send('pointermove', 40, 17, HEAVY);
    finish(s, 40, 17);
    assert.deepEqual(s.strokes, [up, [[40, 17]]]);

    // 变轻后压力归零（笔离开屏幕），点就落在竖的末端旁边
    s = setup();
    writeStem(s);
    s.send('pointermove', 10, 30, GRAZE);
    s.send('pointermove', 10, 29, TOUCH_HOVER);
    s.send('pointermove', 10, 29, HEAVY);
    finish(s, 10, 29);
    assert.deepEqual(s.strokes, [stem, [[10, 29]]]);

    // 变轻后抬笔事件丢失，点作为新的接触落下
    s = setup();
    writeStem(s);
    s.send('pointermove', 10, 31, GRAZE);
    s.send('pointerdown', 10, 30, { ...HEAVY, pointerId: 6 });
    finish(s, 10, 30, { pointerId: 6 });
    assert.deepEqual(s.strokes, [stem, [[10, 30]]]);
});

test('the dot of an i written before its stem is never joined to it', () => {
    // 先点点，再在点下方 3 像素处起笔写竖；点与竖之间是一个压力为 0、0.02 或 0.05 的采样（抬笔事件丢失）
    const dot = [[10, 10], [11, 11]];
    const stem = [[11, 14], [11, 20], [11, 26], [11, 32]];
    for (const pressure of [0, 0.02, 0.05]) {
        let s = setup();
        s.send('pointerdown', 10, 10, HEAVY);
        s.send('pointermove', 11, 11, HEAVY);
        s.send('pointermove', 11, 12, { pressure });
        stem.forEach(([x, y]) => s.send('pointermove', x, y, HEAVY));
        s.send('pointerup', 11, 32, MOUSE_HOVER);
        assert.deepEqual(s.strokes, [dot, stem], `separate events, pressure ${pressure}`);

        // Safari 把点的末尾、这个采样和竖的开头合并进同一个事件
        s = setup();
        let time = 100;
        const sample = (x, y, p) => ({ pointerId: 5, buttons: 1, pressure: p, timeStamp: ++time, clientX: x, clientY: y });
        const samples = [sample(11, 11, 0.6), sample(11, 12, pressure), ...stem.map(([x, y]) => sample(x, y, 0.6))];
        s.send('pointerdown', 10, 10, { ...HEAVY, timeStamp: 100 });
        s.send('pointermove', 11, 32, { ...HEAVY, timeStamp: time, getCoalescedEvents: () => samples });
        s.send('pointerup', 11, 32, MOUSE_HOVER);
        assert.deepEqual(s.strokes, [dot, stem], `merged event, pressure ${pressure}`);
    }
});

// s：从右上起笔，往左绕过顶部到中间，再往右绕过底部收到左下；相邻采样点相距约 1.6 像素
function writeS(s, pressureAt) {
    const arc = (cy, from, to, step) => {
        const points = [];
        for (let a = from; step > 0 ? a <= to : a >= to; a += step) {
            const r = a * Math.PI / 180;
            points.push([Math.round((20 + 6 * Math.cos(r)) * 100) / 100, Math.round((cy + 6 * Math.sin(r)) * 100) / 100]);
        }
        return points;
    };
    const points = [...arc(14, -30, -270, -15), ...arc(26, -75, 150, 15)];
    points.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, { pressure: pressureAt(i) }));
    s.send('pointerup', ...points[points.length - 1], MOUSE_HOVER);
    return points;
}

test('an s with ordinary changes in pressure is one stroke', () => {
    const s = setup();
    const points = writeS(s, i => 0.4 + 0.15 * Math.sin(i / 3));
    assert.deepEqual(s.strokes, [points]);
});

test('an s that goes light for a moment on its upper curve is one stroke', () => {
    const s = setup();
    const points = writeS(s, i => i === 10 ? 0.1 : 0.5);
    assert.deepEqual(s.strokes, [points]);
});

test('an s that stays light for a stretch of its curve is one stroke', () => {
    // 上弯轻 3 个点（约 5 像素）、5 个点（约 8 像素），下弯轻 4 个点；轻到峰值的 20%，不只是擦过
    for (const [from, to] of [[10, 12], [10, 14], [18, 21]]) {
        const s = setup();
        const points = writeS(s, i => i >= from && i <= to ? 0.1 : 0.5);
        assert.deepEqual(s.strokes, [points], `light from ${from} to ${to}`);
    }
});

test('an s that goes light just before its end is one stroke', () => {
    // 重新压实后只剩不到 10 像素就收笔，末尾也不能断开
    const s = setup();
    const points = writeS(s, i => i >= 22 && i <= 26 ? 0.1 : 0.5);
    assert.deepEqual(s.strokes, [points]);
});

test('an s that goes light merged into one event is one stroke', () => {
    const s = setup();
    let time = 100;
    const points = [];
    const recorder = { send: (type, x, y, init) => type === 'pointerup' || points.push([x, y, init.pressure]) };
    writeS(recorder, i => i >= 10 && i <= 14 ? 0.1 : 0.5);
    const samples = points.map(([x, y, pressure]) => ({ pointerId: 5, buttons: 1, pressure, timeStamp: ++time, clientX: x, clientY: y }));
    s.send('pointerdown', points[0][0], points[0][1], { pressure: 0.5, timeStamp: 101 });
    s.send('pointermove', ...points[points.length - 1].slice(0, 2), { pressure: 0.5, timeStamp: time, getCoalescedEvents: () => samples.slice(1) });
    s.send('pointerup', ...points[points.length - 1].slice(0, 2), MOUSE_HOVER);
    assert.deepEqual(s.strokes, [points.map(([x, y]) => [x, y])]);
});

test('a faint graze off a letter is not drawn and does not join the next one', () => {
    // 竖写完，只是擦着屏幕（峰值的 7.5%）往右离开竖，再写下一个字母
    const s = setup();
    const stem = [[10, 0], [10, 10], [10, 20], [10, 30]];
    const next = [[18, 24], [18, 34], [18, 44]];
    stem.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y));
    for (const [x, y] of [[13, 28], [16, 26]]) s.send('pointermove', x, y, { pressure: 0.03 });
    next.forEach(([x, y]) => s.send('pointermove', x, y));
    s.send('pointerup', 18, 44, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [stem, next]);
});

test('strokes merged into one event are split where the pen lifted', () => {
    for (const pressure of [0, 0.02]) {
        const s = setup();
        const letters = [...'wirtinger'].map((_, i) => [[i * 20, 10], [i * 20, 18], [i * 20 + 4, 10]]);
        let time = 100;
        const sample = (x, y, p = 0.4) => ({ pointerId: 5, buttons: 1, pressure: p, timeStamp: ++time, clientX: x, clientY: y });
        s.send('pointerdown', ...letters[0][0], { timeStamp: 100 });
        const samples = letters.flatMap((line, i) => [...line.slice(i ? 0 : 1).map(p => sample(...p)), sample(500, 5, pressure)]);
        s.send('pointermove', 500, 5, { pressure, timeStamp: time, getCoalescedEvents: () => samples });
        assert.deepEqual(s.strokes, letters);
        assert.equal(s.writing(), false);
    }
});

test('pens without pressure, fingers and mice still draw', () => {
    for (const init of [{ pressure: 0 }, { pointerType: 'touch', pressure: 0 }, { pointerType: 'mouse' }]) {
        const s = setup();
        s.send('pointerdown', 10, 10, init);
        s.send('pointermove', 10, 20, init);
        s.send('pointerup', 10, 20, { ...init, buttons: 0 });
        assert.deepEqual(s.strokes, [[[10, 10], [10, 20]]]);
    }
});

test('coalesced samples from before contact or from another pointer are dropped', () => {
    const { inkEventPoints } = setup().context;
    const sample = (x, init = {}) => ({ x, pointerId: 5, pressure: 0.4, timeStamp: 20, ...init });
    const event = (pressure, samples) => ({ pointerId: 5, pointerType: 'pen', pressure, getCoalescedEvents: () => samples });
    const xs = (e, since) => Array.from(inkEventPoints(e, since), p => p.x);
    assert.deepEqual(xs(event(0.4, [
        sample(1, { timeStamp: 5 }), sample(2, { pressure: 0 }), sample(3, { pointerId: 8 }), sample(4), sample(5)
    ]), 10), [4, 5]);
    assert.deepEqual(xs(event(0, [sample(1, { pressure: 0 }), sample(2, { pressure: 0 })]), 10), [1, 2]);
    const allStale = event(0.4, [sample(1, { timeStamp: 5 })]);
    assert.equal(inkEventPoints(allStale, 10)[0], allStale);
});

test('a sudden jump between samples is never bridged', () => {
    const s = setup();
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 14);
    s.send('pointermove', 10, 18);
    s.send('pointermove', 40, 10);
    s.send('pointermove', 40, 14);
    s.send('pointerup', 40, 14, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 14], [10, 18]], [[40, 10], [40, 14]]]);
});

test('fast writing does not widen the gap that may be joined', () => {
    const s = setup();
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 20);
    s.send('pointermove', 10, 30);
    s.send('pointermove', 10, 12);
    s.send('pointerup', 10, 12, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20], [10, 30]], [[10, 12]]]);
});

// ==================== Apple Pencil 型号 ====================
// 一笔里间距超过 10 像素、压力跌到峰值 12% 以下：按 Pro 处理会断开，按 1 代处理照常连成一笔
function writeFastAndLight(s) {
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 40);                        // 快写：两个采样点相距 30 像素
    s.send('pointermove', 10, 46, { pressure: 0.03 });    // 擦过：压力只有峰值的 7.5%，离上一点 6 像素
    s.send('pointermove', 10, 50);
    s.send('pointerup', 10, 50, MOUSE_HOVER);
}

test('1st-gen handling leaves every pen event as it was before the hover filter', async () => {
    const s = setup({ model: 'gen1' });
    writeFastAndLight(s);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 40], [10, 46], [10, 50]]]);
    s.send('pointerover', 0, 0, MOUSE_HOVER);
    assert.equal(s.hoverSeen(), 1, 'Boundary events reach the canvas, as they did before');
    await wait(60);
    assert.equal(s.writing(), false);
});

test('Pro handling splits the same stroke', () => {
    const s = setup({ model: 'pro' });
    writeFastAndLight(s);
    assert.deepEqual(s.strokes, [[[10, 10]], [[10, 40]], [[10, 50]]]);
});

test('1st-gen handling keeps every coalesced sample', () => {
    const { inkEventPoints } = setup({ model: 'gen1' }).context;
    const samples = [{ x: 1, pointerId: 5, pressure: 0.4, timeStamp: 5 }, { x: 2, pointerId: 5, pressure: 0, timeStamp: 20 },
        { x: 3, pointerId: 8, pressure: 0.4, timeStamp: 20 }];
    const e = { pointerId: 5, pointerType: 'pen', pressure: 0.4, getCoalescedEvents: () => samples };
    assert.deepEqual(Array.from(inkEventPoints(e, 10), p => p.x), [1, 2, 3]);
});

test('Safari pen gestures are blocked only with Pro handling', () => {
    for (const [model, blocked] of [['gen1', false], ['pro', true], ['auto', false]]) {
        const { context } = setup({ model });
        const handlers = [];
        context.inkBlockPenGestures({ addEventListener: (type, handler) => handlers.push(handler) });
        let prevented = 0;
        for (const handler of handlers) {
            handler({ cancelable: true, changedTouches: [{ touchType: 'stylus' }], preventDefault: () => prevented++ });
        }
        assert.equal(prevented > 0, blocked, model);
    }
});

test('auto-detect handles a pen as 1st gen until it hovers, then as Pro, and remembers it', () => {
    const s = setup({ model: 'auto' });
    writeFastAndLight(s);
    assert.equal(s.strokes.length, 1, 'Before any hover, the pen is handled as 1st gen');
    assert.equal(s.context.pencilFiltersHover(), false);

    s.send('pointermove', 50, 50, MOUSE_HOVER);   // 笔靠近屏幕时的悬停
    assert.equal(s.context.pencilFiltersHover(), true);
    assert.equal(s.saved.applePencilHoverSeen, 'true');
    assert.equal(s.hoverSeen(), 0, 'The hover that gave the pen away is filtered too');

    writeFastAndLight(s);
    assert.deepEqual(s.strokes.slice(1), [[[10, 10]], [[10, 40]], [[10, 50]]]);
});

test('a hover remembered on this device means Pro handling from the first stroke', () => {
    const s = setup({ model: 'auto', stored: true });
    writeFastAndLight(s);
    assert.equal(s.strokes.length, 3);
});

test('only a pen moving without touching the screen counts as hover', () => {
    const s = setup({ model: 'auto' });
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 20, TOUCH_HOVER);                  // 接触中压力为 0 的采样
    s.send('pointerup', 10, 20, MOUSE_HOVER);
    for (const type of ['pointerover', 'pointerenter', 'pointerout', 'pointerleave']) s.send(type, 10, 20, MOUSE_HOVER);
    s.send('pointermove', 10, 20, { pointerType: 'mouse', ...MOUSE_HOVER });
    s.send('pointermove', 10, 20, { pointerType: 'touch', ...MOUSE_HOVER });
    s.send('pointermove', 10, 20, { booxReplay: true, ...MOUSE_HOVER });
    assert.equal(s.context.pencilFiltersHover(), false);
    assert.deepEqual(s.saved, {});
});

test('拖动笔记页的图片、文本框和缩放手柄：拖得快、压得轻都不断开，悬停的点不算', () => {
    const drag = layer => {
        const pen = setup({ layer });
        pen.send('pointerdown', 100, 100);
        pen.send('pointermove', 130, 100);                       // 一次跳过 30 像素
        pen.send('pointermove', 134, 100, { pressure: 0.02 });   // 压力只剩峰值的 5%
        pen.send('pointermove', 400, 400, MOUSE_HOVER);
        pen.send('pointermove', 160, 100, { pressure: 0.02 });
        pen.send('pointerup', 160, 100, MOUSE_HOVER);
        assert.equal(pen.writing(), false);
        return pen.strokes;
    };
    assert.deepEqual(drag('#nbTextLayer'), [[[100, 100], [130, 100], [134, 100], [160, 100]]]);
    assert.notDeepEqual(drag('#nbCanvasWrap'), drag('#nbTextLayer'));   // 写字仍按原来的规则断开
});

test('拖动时没有收到 pointerup，下一次落笔先结束这次拖动', () => {
    const pen = setup({ layer: '#nbTextLayer' });
    pen.send('pointerdown', 100, 100);
    pen.send('pointermove', 120, 100);
    pen.send('pointerdown', 300, 300);
    pen.send('pointermove', 320, 300);
    pen.send('pointerup', 320, 300, MOUSE_HOVER);
    assert.deepEqual(pen.strokes, [[[100, 100], [120, 100]], [[300, 300], [320, 300]]]);
});

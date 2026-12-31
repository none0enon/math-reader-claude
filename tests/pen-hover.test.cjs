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

// 一张只按 pointerId 认笔的画布，与应用里各手写界面的写法相同；事件先经过 window 捕获阶段。
// model / stored：设置里选的 Apple Pencil 型号，以及本机是否已记下见过悬停
function setup({ model = 'pro', stored = false } = {}) {
    const listeners = {};
    const strokes = [];
    let current = null, activeId = null, hoverSeen = 0, clock = 0;
    const canvas = {
        isConnected: true,
        dispatchEvent(e) {
            e.target = canvas;
            for (const listener of listeners[e.type] || []) {
                listener(e);
                if (e.stopped) return;
            }
            if (e.type === 'pointerdown') {
                if (current) return;
                activeId = e.pointerId;
                strokes.push(current = [[e.clientX, e.clientY]]);
            } else if (e.type === 'pointermove') {
                if (e.pointerType === 'pen' && !(e.buttons && e.pressure)) hoverSeen++;
                if (current && e.pointerId === activeId) current.push([e.clientX, e.clientY]);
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
        + ['pencilFiltersHover', 'notePencilHover', 'inkBlockPenGestures', 'installPenHoverGate', 'inkEventPoints']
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

// n、u 在转弯处折回，压力常一下变轻：这一笔峰值 0.6，变轻到 0.1，不到峰值的 25%
const HEAVY = { pressure: 0.6 }, LIGHT = { pressure: 0.1 };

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

test('a light tail that ends a stroke is still not drawn', () => {
    const s = setup();
    s.send('pointerdown', 10, 10, HEAVY);
    s.send('pointermove', 10, 20, HEAVY);
    s.send('pointermove', 10, 22, LIGHT);
    s.send('pointermove', 10, 23, LIGHT);
    s.send('pointerup', 10, 23, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20]]]);
    assert.equal(s.writing(), false);
});

test('the dot of an i is never joined to its stem', () => {
    const stem = [[10, 20], [10, 26], [10, 32]];
    const writeStem = s => stem.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, HEAVY));
    const finish = (s, x, y, init = {}) => s.send('pointerup', x, y, { ...MOUSE_HOVER, ...init });

    // 竖写完，笔贴着屏幕轻轻移到点上：离开竖的末端 4 像素就断开，路上的点也不画
    let s = setup();
    writeStem(s);
    for (const y of [29, 24, 18]) s.send('pointermove', 10, y, LIGHT);
    s.send('pointermove', 10, 14, HEAVY);
    finish(s, 10, 14);
    assert.deepEqual(s.strokes, [stem, [[10, 14]]]);

    // 笔贴着竖轻轻走回顶端，点在竖的上端之上 5 像素：沿竖走多远都不算，离开竖就断开
    s = setup();
    writeStem(s);
    for (const y of [28, 24, 20, 17]) s.send('pointermove', 10, y, LIGHT);
    s.send('pointermove', 10, 15, HEAVY);
    finish(s, 10, 15);
    assert.deepEqual(s.strokes, [stem, [[10, 15]]]);

    // 点在竖的上端斜上方 5 像素
    s = setup();
    writeStem(s);
    for (const y of [28, 23]) s.send('pointermove', 10, y, LIGHT);
    s.send('pointermove', 11, 18, LIGHT);
    s.send('pointermove', 13, 16, HEAVY);
    finish(s, 13, 16);
    assert.deepEqual(s.strokes, [stem, [[13, 16]]]);

    // 点压实后稍微拖了一下（短于 10 像素），以抬笔、变轻、压力归零或跳开结束：点单独成一笔
    const dash = [[10, 14], [12, 13], [15, 13]];
    for (const [name, end] of [
        ['pointerup', s => finish(s, 15, 13)],
        ['light', s => { s.send('pointermove', 16, 13, LIGHT); finish(s, 16, 13); }],
        ['zero pressure', s => { s.send('pointermove', 16, 13, TOUCH_HOVER); finish(s, 16, 13); }],
        ['jump', s => { s.send('pointermove', 40, 20, HEAVY); s.send('pointermove', 40, 30, HEAVY); finish(s, 40, 30); }]
    ]) {
        s = setup();
        writeStem(s);
        for (const y of [29, 24, 18]) s.send('pointermove', 10, y, LIGHT);
        dash.forEach(([x, y]) => s.send('pointermove', x, y, HEAVY));
        end(s);
        assert.deepEqual(s.strokes.slice(0, 2), [stem, dash], name);
    }

    // 从下往上写的小号 i（下标）：竖的上端离点只有 5 像素
    s = setup();
    const up = [[40, 30], [40, 26], [40, 22]];
    up.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, HEAVY));
    s.send('pointermove', 40, 19, LIGHT);
    s.send('pointermove', 40, 17, HEAVY);
    finish(s, 40, 17);
    assert.deepEqual(s.strokes, [up, [[40, 17]]]);

    // 变轻后压力归零（笔离开屏幕），点就落在竖的末端旁边
    s = setup();
    writeStem(s);
    s.send('pointermove', 10, 30, LIGHT);
    s.send('pointermove', 10, 29, TOUCH_HOVER);
    s.send('pointermove', 10, 29, HEAVY);
    finish(s, 10, 29);
    assert.deepEqual(s.strokes, [stem, [[10, 29]]]);

    // 变轻后抬笔事件丢失，点作为新的接触落下
    s = setup();
    writeStem(s);
    s.send('pointermove', 10, 31, LIGHT);
    s.send('pointerdown', 10, 30, { ...HEAVY, pointerId: 6 });
    finish(s, 10, 30, { pointerId: 6 });
    assert.deepEqual(s.strokes, [stem, [[10, 30]]]);
});

test('the dot of an i written before its stem is never joined to it', () => {
    // 先点点，再在点下方 3 像素处起笔写竖；点与竖之间是一个压力为 0、0.02 或 0.1 的采样（抬笔事件丢失）
    const dot = [[10, 10], [11, 11]];
    const stem = [[11, 14], [11, 20], [11, 26], [11, 32]];
    for (const pressure of [0, 0.02, 0.1]) {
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

test('an s that goes light just before its end keeps its end apart, like the dot of an i', () => {
    // 重新压实后只剩不到 10 像素就收笔，与 i 的点分不开：轻的那段不画，末尾单独成一笔，与之前相同
    const s = setup();
    const points = writeS(s, i => i >= 22 && i <= 26 ? 0.1 : 0.5);
    assert.deepEqual(s.strokes, [points.slice(0, 22), points.slice(27)]);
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
// 一笔里间距超过 10 像素、压力跌到峰值 25% 以下：按 Pro 处理会断开，按 1 代处理照常连成一笔
function writeFastAndLight(s) {
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 40);                        // 快写：两个采样点相距 30 像素
    s.send('pointermove', 10, 46, { pressure: 0.05 });    // 轻轻带过：压力只有峰值的八分之一，离上一点 6 像素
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

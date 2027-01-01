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
// 笔迹点与 beginInkStroke 一样从合并采样点里取，只取没画过的点（Safari 会把上一批采样点再给一遍）。
// model / stored：设置里选的 Apple Pencil 型号，以及本机是否已记下见过悬停
function setup({ model = 'pro', stored = false } = {}) {
    const listeners = {};
    const strokes = [];
    let current = null, activeId = null, since = 0, hoverSeen = 0, clock = 0;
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
                since = e.timeStamp;
                strokes.push(current = [[e.clientX, e.clientY]]);
            } else if (e.type === 'pointermove') {
                if (e.pointerType === 'pen' && !(e.buttons && e.pressure)) hoverSeen++;
                if (!current || e.pointerId !== activeId) return;
                for (const p of context.inkEventPoints(e, since)) {
                    if (p.timeStamp > since) since = p.timeStamp;
                    const last = current[current.length - 1];
                    if (last[0] !== p.clientX || last[1] !== p.clientY) current.push([p.clientX, p.clientY]);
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
        + ['pencilFiltersHover', 'notePencilHover', 'inkBlockPenGestures', 'installPenHoverGate', 'inkEventPoints']
            .map(functionSource).join('\n')
        + '\ninstallPenHoverGate(window);', context);
    let time = 1000;   // 事件时间，依次递增
    const send = (type, x, y, init = {}) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 5, pointerType: 'pen', clientX: x, clientY: y, buttons: 1, pressure: 0.4, timeStamp: ++time, ...init
    }));
    // 和 Safari 一样把采样点合并进 pointermove：每个事件带 batch 个采样点，事件本身是最后一个采样点。
    // repeat：每隔几个事件，把上一批采样点在这个事件里再给一遍
    const samples = (list, { batch = 2, repeat = 0, pointerId = 5 } = {}) => {
        let previous = [];
        for (let i = 0, n = 0; i < list.length; i += batch, n++) {
            const fresh = list.slice(i, i + batch).map(([x, y, init]) => ({
                pointerId, pointerType: 'pen', clientX: x, clientY: y, buttons: 1, pressure: 0.4,
                timeStamp: ++time, ...(typeof init === 'number' ? { pressure: init } : init)
            }));
            const coalesced = repeat && n % repeat === repeat - 1 ? previous.concat(fresh) : fresh;
            canvas.dispatchEvent(new PointerEvent('pointermove', { ...fresh[fresh.length - 1], getCoalescedEvents: () => coalesced }));
            previous = fresh;
        }
    };
    const down = (x, y, init = {}) => send('pointerdown', x, y, init);
    const up = (x, y, init = {}) => send('pointerup', x, y, { ...MOUSE_HOVER, ...init });
    return { send, samples, down, up, strokes, context, saved, hoverSeen: () => hoverSeen, writing: () => !!current };
}

const MOUSE_HOVER = { buttons: 0, pressure: 0 };
const TOUCH_HOVER = { buttons: 1, pressure: 0 };
const xy = list => list.map(([x, y]) => [x, y]);

// 按控制点 [x, y, 压力] 连成折线，每隔约 2 像素取一个采样点，压力沿控制点线性变化（与 240 Hz、约 90 mm/s 的书写相当）
function trace(ctrl, spacing = 2) {
    const out = [ctrl[0]];
    for (let i = 1; i < ctrl.length; i++) {
        const [ax, ay, ap] = ctrl[i - 1], [bx, by, bp] = ctrl[i];
        const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / spacing));
        for (let k = 1; k <= n; k++) {
            out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n, ap + (bp - ap) * k / n].map(v => Math.round(v * 1000) / 1000));
        }
    }
    return out;
}

// 一次接触写完一笔：pointerdown，采样点合并进 pointermove，pointerup
function writeContact(s, points, options) {
    const [[x0, y0, p0], ...rest] = points;
    s.down(x0, y0, { pressure: p0 });
    s.samples(rest, options);
    s.up(...points[points.length - 1]);
}

// ==================== 悬停：笔离开屏幕后的任何位置都不画 ====================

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
    s.send('pointermove', 10, 30, TOUCH_HOVER);                                      // 单个零压力采样：笔离开了屏幕
    s.send('pointermove', 10, 40);
    await wait(60);
    s.send('pointermove', 10, 50);
    s.send('pointerup', 10, 50, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20]], [[10, 40], [10, 50]]]);
});

test('hover between the letters of a word is never drawn', () => {
    // 每个字母写完抬笔，pointerup 丢了，悬停混在触摸通道里（压力 0）经过下一个字母的旁边
    const s = setup();
    const letters = [...'wirtinger'].map((_, i) => [[i * 20, 10], [i * 20, 18], [i * 20 + 4, 10]]);
    letters.forEach((line, i) => {
        line.forEach(([x, y], j) => s.send(i + j ? 'pointermove' : 'pointerdown', x, y));
        s.send('pointermove', i * 20 + 14, 20, TOUCH_HOVER);
    });
    assert.deepEqual(s.strokes, letters);
});

test('strokes merged into one event are split where the pen lifted', () => {
    for (const lift of [TOUCH_HOVER, MOUSE_HOVER]) {
        const s = setup();
        const letters = [...'wirtinger'].map((_, i) => [[i * 20, 10], [i * 20, 18], [i * 20 + 4, 10]]);
        let time = 100;
        const sample = (x, y, init = {}) => ({ pointerId: 5, buttons: 1, pressure: 0.4, timeStamp: ++time, clientX: x, clientY: y, ...init });
        s.send('pointerdown', ...letters[0][0], { timeStamp: 100 });
        const list = letters.flatMap((line, i) => [...line.slice(i ? 0 : 1).map(p => sample(...p)), sample(500, 5, lift)]);
        s.send('pointermove', 500, 5, { ...TOUCH_HOVER, timeStamp: time, getCoalescedEvents: () => list });
        assert.deepEqual(s.strokes, letters);
        assert.equal(s.writing(), false);
    }
});

// ==================== 轻写：笔尖压在屏幕上写出来的，不论多轻都落墨 ====================

// 下面的字母按真实大小（x 高约 22 像素）写；下行的笔画重，折回、上行的细线轻（峰值的 7%~25%），手写本来就是这样
const H = [[0, -46, .15], [0, -43, .42], [0, -22, .55], [0, -3, .5], [0, 0, .2],
    [.4, -4, .07], [.6, -10, .06], [.9, -15, .07],
    [2.5, -19, .08], [6.5, -22, .09], [11, -22.5, .11], [15, -20.5, .16], [17.5, -16, .27], [18.6, -10, .42],
    [18.9, -4, .5], [19, 0, .4]];
const BETA = [[0, 16, .2], [0, 4, .32], [0, -18, .35], [.5, -29, .3],
    [3, -34, .3], [9, -34.5, .42], [12.5, -30, .5], [12, -24, .55], [8, -19.5, .45], [3.5, -18, .2],
    [1.5, -17.5, .05], [3, -17, .045],
    [7, -16, .06], [11, -14, .08], [14, -10, .13], [15, -5, .3], [13.5, -.5, .5], [9, 2, .5], [4, 2.5, .35], [1, 1, .2], [-1, -1, .12]];
const S = [[15, -19, .25], [11, -22, .4], [5, -21, .45], [2, -17, .45], [4, -13, .3],
    [7, -11, .09], [11, -9, .07], [14, -6.5, .08], [15.5, -3.5, .12],
    [14, -.5, .4], [9, 1, .5], [3, 0, .45], [.5, -2, .3]];
const G = [[15, -19, .2], [10, -22, .4], [4, -20, .45], [1, -14, .45], [3, -7, .45], [8, -4.5, .4], [13, -7, .2],
    [15, -11, .04], [15.5, -16, .04], [15.5, -21, .05],
    [15.3, -16, .3], [15, -5, .5], [15, 8, .55], [13, 16, .5], [8, 19, .35], [3, 17, .2], [1, 14, .12]];
const at = (ctrl, ox, oy) => ctrl.map(([x, y, p]) => [x + ox, y + oy, p]);

for (const [name, ctrl, what] of [
    ['h', H, 'goes light back up the stem and stays light while its arch leaves the stem'],
    ['β', BETA, 'goes light where it turns back to the stem and into its second bowl'],
    ['s', S, 'has a light stroke through its middle'],
    ['g', G, 'closes its bowl with a light stroke up the right side']
]) {
    test(`a ${name} that ${what} is one stroke`, () => {
        for (const [batch, repeat] of [[1, 0], [2, 0], [2, 3], [5, 2]]) {
            const s = setup();
            const points = trace(at(ctrl, 40, 60));
            writeContact(s, points, { batch, repeat });
            assert.deepEqual(s.strokes, [xy(points)], `${batch} samples per event, repeat ${repeat}`);
            assert.equal(s.writing(), false);
        }
    });
}

// n、u 在转弯处折回，压力常一下变轻：这一笔峰值 0.6，变轻到 0.1
const HEAVY = { pressure: 0.6 }, LIGHT = { pressure: 0.1 };

test('a light turn in n stays one stroke', () => {
    // 竖往下写，到底变轻折回，沿原路往上，拱过去再往下
    const s = setup();
    const n = [[10, 10, HEAVY], [10, 20, HEAVY], [10, 30, HEAVY], [10, 32, LIGHT], [11, 33, LIGHT], [12, 31, LIGHT],
        [12, 27, { pressure: 0.3 }], [13, 18, { pressure: 0.3 }], [20, 12, HEAVY], [26, 20, HEAVY]];
    n.forEach(([x, y, init], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y, init));
    s.send('pointerup', 26, 20, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [xy(n)]);
});

test('a light turn in u merged into one event stays one stroke', () => {
    // u 的右上角：往上写到顶变轻，折回往下；这些采样点合并在同一个事件里
    const s = setup();
    let time = 100;
    const u = [[30, 22, 0.6], [30, 14, 0.6], [30, 12, 0.1], [31, 11, 0.1], [31, 14, 0.5], [31, 22, 0.6]];
    const list = u.map(([x, y, pressure]) => ({ pointerId: 5, buttons: 1, pressure, timeStamp: ++time, clientX: x, clientY: y }));
    s.send('pointerdown', 30, 30, { ...HEAVY, timeStamp: 100 });
    s.send('pointermove', 31, 22, { ...HEAVY, timeStamp: time, getCoalescedEvents: () => list });
    s.send('pointerup', 31, 22, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[30, 30], ...xy(u)]]);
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
    assert.deepEqual(s.strokes, [xy(a)]);
});

test('light writing is drawn however light it is and however far it goes', () => {
    // 压力掉到峰值的 1% 走 40 像素，离开已写的笔迹 30 像素，再压实：一直贴着屏幕，就是一笔
    for (const light of [0.2, 0.05, 0.006]) {
        const s = setup();
        const points = trace([[10, 10, .6], [10, 40, .6], [12, 42, light], [40, 40, light], [42, 30, light], [42, 20, .5], [42, 10, .6]]);
        writeContact(s, points);
        assert.deepEqual(s.strokes, [xy(points)], `light pressure ${light}`);
    }
});

test('a light tail that ends a stroke is drawn', () => {
    const s = setup();
    s.send('pointerdown', 10, 10, HEAVY);
    s.send('pointermove', 10, 20, HEAVY);
    s.send('pointermove', 10, 22, LIGHT);
    s.send('pointermove', 10, 23, LIGHT);
    s.send('pointerup', 10, 23, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20], [10, 22], [10, 23]]]);
    assert.equal(s.writing(), false);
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

test('an s is one stroke wherever and however long it goes light', () => {
    for (const [name, pressureAt] of [
        ['ordinary changes', i => 0.4 + 0.15 * Math.sin(i / 3)],
        ['light for a moment', i => i === 10 ? 0.1 : 0.5],
        ['light on the upper curve', i => i >= 10 && i <= 14 ? 0.1 : 0.5],
        ['light on the lower curve', i => i >= 18 && i <= 21 ? 0.1 : 0.5],
        ['light just before its end', i => i >= 22 && i <= 26 ? 0.1 : 0.5],
        ['faint through the middle', i => i >= 8 && i <= 20 ? 0.02 : 0.5]
    ]) {
        const s = setup();
        const points = writeS(s, pressureAt);
        assert.deepEqual(s.strokes, [points], name);
    }
});

// ==================== i 的点、t 的横：真正抬笔的地方一律断开 ====================

test('the dot of an i is never joined to its stem', () => {
    const stem = [[10, 20, .5], [10, 26, .6], [10, 32, .4]];
    const dot = [[10, 14, .4], [11, 13, .5], [12, 13, .3]];
    const writeStem = s => { s.down(10, 20, HEAVY); s.samples(stem.slice(1)); };

    // 竖写完抬笔，pointerup 丢了，悬停混在触摸通道里移到点上；点没有 pointerdown
    let s = setup();
    writeStem(s);
    s.samples([[10, 28, TOUCH_HOVER], [10, 22, TOUCH_HOVER], [10, 16, TOUCH_HOVER]], { batch: 1 });
    s.samples(dot);
    s.up(12, 13);
    assert.deepEqual(s.strokes, [xy(stem), xy(dot)], 'touch-path hover, no pointerdown');

    // 悬停走鼠标通道（pointerId 1），点以 pointerdown 开始
    s = setup();
    writeStem(s);
    for (const y of [28, 22, 16]) s.send('pointermove', 10, y, { ...MOUSE_HOVER, pointerId: 1, timeStamp: 2100 - y });
    s.down(...dot[0].slice(0, 2), { timeStamp: 3000 });
    s.samples(dot.slice(1).map(([x, y, p], i) => [x, y, { pressure: p, timeStamp: 3001 + i }]));
    s.up(12, 13);
    assert.deepEqual(s.strokes, [xy(stem), xy(dot)], 'mouse-path hover');

    // 悬停走鼠标通道、点也没有 pointerdown
    s = setup();
    writeStem(s);
    s.send('pointermove', 10, 24, { ...MOUSE_HOVER, pointerId: 1, timeStamp: 2000 });
    s.samples(dot.map(([x, y, p], i) => [x, y, { pressure: p, timeStamp: 3000 + i }]));
    s.up(12, 13);
    assert.deepEqual(s.strokes, [xy(stem), xy(dot)], 'mouse-path hover, no pointerdown');

    // 竖的末尾、悬停、点全在同一个事件的合并采样点里
    s = setup();
    s.down(10, 20, HEAVY);
    s.samples([...stem.slice(1), [10, 24, TOUCH_HOVER], [10, 18, TOUCH_HOVER], ...dot], { batch: 8 });
    s.up(12, 13);
    assert.deepEqual(s.strokes, [xy(stem), xy(dot)], 'merged into one event');

    // 竖写完轻轻收笔，压力归零（笔离开屏幕），点就落在竖的末端旁边
    s = setup();
    writeStem(s);
    s.send('pointermove', 10, 33, LIGHT);
    s.send('pointermove', 10, 33.5, TOUCH_HOVER);
    s.send('pointermove', 11, 34, HEAVY);
    s.up(11, 34);
    assert.deepEqual(s.strokes, [[...xy(stem), [10, 33]], [[11, 34]]], 'dot right next to the stem');

    // 竖写完 pointerup 丢了，点作为新的接触落下
    s = setup();
    writeStem(s);
    s.send('pointerdown', 10, 30, { ...HEAVY, pointerId: 6 });
    s.send('pointerup', 10, 30, { ...MOUSE_HOVER, pointerId: 6 });
    assert.deepEqual(s.strokes, [xy(stem), [[10, 30]]], 'new pointerdown');
});

test('the dot of an i written before its stem is never joined to it', () => {
    // 先点点，再在点下方 3 像素处起笔写竖；点与竖之间 pointerup 丢了，只有悬停
    const dot = [[10, 10], [11, 11]];
    const stem = [[11, 14], [11, 20], [11, 26], [11, 32]];
    for (const hover of [TOUCH_HOVER, { ...MOUSE_HOVER, pointerId: 1 }]) {
        let s = setup();
        s.send('pointerdown', 10, 10, HEAVY);
        s.send('pointermove', 11, 11, HEAVY);
        s.send('pointermove', 11, 12, hover);
        stem.forEach(([x, y]) => s.send('pointermove', x, y, HEAVY));
        s.send('pointerup', 11, 32, MOUSE_HOVER);
        assert.deepEqual(s.strokes, [dot, stem], `separate events, hover on pointer ${hover.pointerId || 5}`);
    }
    // Safari 把点的末尾、悬停和竖的开头合并进同一个事件
    const s = setup();
    let time = 100;
    const sample = (x, y, p) => ({ pointerId: 5, buttons: 1, pressure: p, timeStamp: ++time, clientX: x, clientY: y });
    const list = [sample(11, 11, 0.6), sample(11, 12, 0), ...stem.map(([x, y]) => sample(x, y, 0.6))];
    s.send('pointerdown', 10, 10, { ...HEAVY, timeStamp: 100 });
    s.send('pointermove', 11, 32, { ...HEAVY, timeStamp: time, getCoalescedEvents: () => list });
    s.send('pointerup', 11, 32, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [dot, stem], 'merged event');
});

test('a t and the letters after it stay apart when their pointerups are lost', () => {
    // t 的竖、横，再写 i（竖、点）：每次抬笔 pointerup 都丢了，悬停有时走触摸通道，有时走鼠标通道
    const s = setup();
    const tStem = [[20, 0, .5], [20, 10, .6], [20, 20, .6], [21, 26, .5], [24, 27, .3]];
    const tBar = [[14, 8, .3], [20, 7.5, .5], [28, 7.5, .4]];
    const iStem = [[36, 14, .4], [36, 20, .6], [36, 27, .4]];
    const iDot = [[37, 6, .5], [38, 5.5, .4]];
    s.down(20, 0, HEAVY);
    s.samples(tStem.slice(1));
    s.samples([[18, 16, TOUCH_HOVER], [15, 10, TOUCH_HOVER]], { batch: 1 });
    s.samples(tBar);                                                       // 横：没有 pointerdown
    s.send('pointermove', 32, 10, { ...MOUSE_HOVER, pointerId: 1, timeStamp: 5000 });
    s.down(36, 14, { pressure: .4, timeStamp: 5001 });                    // i 的竖：有 pointerdown
    s.samples(iStem.slice(1).map(([x, y, p], i) => [x, y, { pressure: p, timeStamp: 5002 + i }]));
    s.samples([[36, 20, TOUCH_HOVER], [37, 9, TOUCH_HOVER], ...iDot].map(([x, y, p], i) =>
        [x, y, { ...(typeof p === 'number' ? { pressure: p } : p), timeStamp: 6000 + i }]), { batch: 4 });
    s.up(38, 5.5, { timeStamp: 7000 });
    assert.deepEqual(s.strokes, [xy(tStem), xy(tBar), xy(iStem), xy(iDot)]);
});

test('a lift off a letter is not drawn and does not join the next one', () => {
    // 竖写完，笔离开屏幕往右移到下一个字母，pointerup 丢了，下一个字母也没有 pointerdown
    const s = setup();
    const stem = [[10, 0], [10, 10], [10, 20], [10, 30]];
    const next = [[18, 24], [18, 34], [18, 44]];
    stem.forEach(([x, y], i) => s.send(i ? 'pointermove' : 'pointerdown', x, y));
    for (const [x, y] of [[13, 28], [16, 26]]) s.send('pointermove', x, y, TOUCH_HOVER);
    next.forEach(([x, y]) => s.send('pointermove', x, y));
    s.send('pointerup', 18, 44, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [stem, next]);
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

// ==================== Safari 重复给出的合并采样点 ====================

test('coalesced samples that Safari sends twice are drawn once and never run backwards', () => {
    // 写得快时一批采样点跨过 10 像素以上，再给一遍也不能当成跳开
    for (const [spacing, batch] of [[1.5, 2], [4, 4], [4.5, 6]]) {
        for (const repeat of [1, 2, 3]) {
            const s = setup();
            const points = trace([[10, 10, .5], [10, 90, .5], [60, 90, .1], [60, 40, .5]], spacing);
            writeContact(s, points, { batch, repeat });
            assert.deepEqual(s.strokes, [xy(points)], `spacing ${spacing}, ${batch} per event, repeat every ${repeat}`);
        }
    }
});

test('samples sent again after the pen lifted do not start a stray stroke', () => {
    const s = setup();
    const sample = (x, y, pressure, timeStamp) => ({ pointerId: 5, pointerType: 'pen', buttons: 1, pressure, clientX: x, clientY: y, timeStamp });
    const first = [sample(10, 14, .4, 101), sample(10, 18, .4, 102), sample(10, 20, 0, 103)];
    const again = [...first, sample(12, 24, 0, 104)];   // 下一个事件把上一批（含笔离开前的点）再给一遍，后面跟着悬停
    s.send('pointerdown', 10, 10, { timeStamp: 100 });
    s.send('pointermove', 10, 20, { ...TOUCH_HOVER, timeStamp: 103, getCoalescedEvents: () => first });
    s.send('pointermove', 12, 24, { ...TOUCH_HOVER, timeStamp: 104, getCoalescedEvents: () => again });
    s.send('pointerup', 12, 24, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 14], [10, 18]]]);
    assert.equal(s.writing(), false);
});

// ==================== 其余指针与合并采样点 ====================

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
    const event = (pressure, list) => ({ pointerId: 5, pointerType: 'pen', pressure, getCoalescedEvents: () => list });
    const xs = (e, since) => Array.from(inkEventPoints(e, since), p => p.x);
    assert.deepEqual(xs(event(0.4, [
        sample(1, { timeStamp: 5 }), sample(2, { pressure: 0 }), sample(3, { pointerId: 8 }), sample(4), sample(5)
    ]), 10), [4, 5]);
    assert.deepEqual(xs(event(0, [sample(1, { pressure: 0 }), sample(2, { pressure: 0 })]), 10), [1, 2]);
    const allStale = event(0.4, [sample(1, { timeStamp: 5 })]);
    assert.equal(inkEventPoints(allStale, 10)[0], allStale);
});

test('a stroke takes each coalesced sample once even when Safari sends a batch again', () => {
    // 生产环境的 beginInkStroke：上一批采样点在下一个事件里再给一遍时，笔迹不倒回去重走
    const stub = { begin() {}, update() {}, end() {}, release() {} };
    const context = vm.createContext({ localStorage: { setItem() {} }, updatePencilModelUI() {}, inkLive: stub,
        booxReaderIsPen: e => e.pointerType === 'pen' });
    vm.runInContext(html.match(/^ +const INK_SMOOTH_WINDOW = .*$/m)[0]
        + "\nlet pencilModel = 'pro', pencilHoverSeen = false;\n"
        + ['pencilFiltersHover', 'inkEventPoints', 'createInkSmoother', 'beginInkStroke'].map(functionSource).join('\n'), context);
    const sample = (y, t) => ({ pointerId: 5, pointerType: 'pen', clientX: 10, clientY: y, buttons: 1, pressure: 0.4, timeStamp: t });
    const points = [];
    const pen = context.beginInkStroke(sample(0, 100), { canvas: {}, points, toPoint: p => [p.clientX, p.clientY] });
    let previous = [];
    for (let t = 101, n = 0; t <= 140; t += 4, n++) {
        const batch = [0, 1, 2, 3].map(k => sample((t + k - 100) * 3, t + k));
        const list = n % 2 ? previous.concat(batch) : batch;
        pen.move({ ...batch[3], getCoalescedEvents: () => list });
        previous = batch;
    }
    pen.finish();
    const ys = points.map(([, y]) => y);
    assert.ok(ys.every((y, i) => !i || y > ys[i - 1]), 'The stroke must only go forward: ' + ys.join(' '));
    assert.equal(ys.length, 41);
});

// ==================== Apple Pencil 型号 ====================
// 一笔里相邻采样点相距 30 像素，还有一个很轻的采样：按 Pro 处理只在跳开处断开，按 1 代处理照常连成一笔
function writeFastAndLight(s) {
    s.send('pointerdown', 10, 10);
    s.send('pointermove', 10, 40);                        // 两个采样点相距 30 像素，中间没有采样
    s.send('pointermove', 10, 46, { pressure: 0.05 });    // 轻轻写：压力只有峰值的八分之一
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

test('Pro handling splits the same stroke only at the jump', () => {
    const s = setup({ model: 'pro' });
    writeFastAndLight(s);
    assert.deepEqual(s.strokes, [[[10, 10]], [[10, 40], [10, 46], [10, 50]]]);
});

test('1st-gen handling keeps every coalesced sample', () => {
    const { inkEventPoints } = setup({ model: 'gen1' }).context;
    const list = [{ x: 1, pointerId: 5, pressure: 0.4, timeStamp: 5 }, { x: 2, pointerId: 5, pressure: 0, timeStamp: 20 },
        { x: 3, pointerId: 8, pressure: 0.4, timeStamp: 20 }];
    const e = { pointerId: 5, pointerType: 'pen', pressure: 0.4, getCoalescedEvents: () => list };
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
    assert.deepEqual(s.strokes.slice(1), [[[10, 10]], [[10, 40], [10, 46], [10, 50]]]);
});

test('a hover remembered on this device means Pro handling from the first stroke', () => {
    const s = setup({ model: 'auto', stored: true });
    writeFastAndLight(s);
    assert.equal(s.strokes.length, 2);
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

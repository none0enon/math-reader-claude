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
    s.send('pointermove', 10, 44, { pressure: 0.05 });    // 轻写：压力只有峰值的八分之一
    s.send('pointermove', 10, 48);
    s.send('pointerup', 10, 48, MOUSE_HOVER);
}

test('1st-gen handling leaves every pen event as it was before the hover filter', async () => {
    const s = setup({ model: 'gen1' });
    writeFastAndLight(s);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 40], [10, 44], [10, 48]]]);
    s.send('pointerover', 0, 0, MOUSE_HOVER);
    assert.equal(s.hoverSeen(), 1, 'Boundary events reach the canvas, as they did before');
    await wait(60);
    assert.equal(s.writing(), false);
});

test('Pro handling splits the same stroke', () => {
    const s = setup({ model: 'pro' });
    writeFastAndLight(s);
    assert.deepEqual(s.strokes, [[[10, 10]], [[10, 40]], [[10, 48]]]);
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
    assert.deepEqual(s.strokes.slice(1), [[[10, 10]], [[10, 40]], [[10, 48]]]);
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

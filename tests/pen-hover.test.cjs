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

// 一张只按 pointerId 认笔的画布，与应用里各手写界面的写法相同；事件先经过 window 捕获阶段
function setup() {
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
                for (const p of context.inkEventPoints(e, since)) current.push([p.clientX, p.clientY]);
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
    const context = vm.createContext({ window, setTimeout, clearTimeout });
    vm.runInContext(html.match(/^ +const PEN_FINISH_MS = .*$/m)[0] + '\n' + functionSource('installPenHoverGate')
        + '\n' + functionSource('inkEventPoints') + '\ninstallPenHoverGate(window);', context);
    const send = (type, x, y, init = {}) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 5, pointerType: 'pen', clientX: x, clientY: y, buttons: 1, pressure: 0.4, ...init
    }));
    const sample = (x, y, init = {}) => ({ pointerId: 5, buttons: 1, pressure: 0.4, timeStamp: ++clock, clientX: x, clientY: y, ...init });
    return { send, sample, strokes, context, hoverSeen: () => hoverSeen, writing: () => !!current };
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
    test(`a lost pointerup does not join strokes through ${name}-path hover`, () => {
        const s = setup();
        s.send('pointerdown', 10, 10);
        s.send('pointermove', 10, 20);
        s.send('pointermove', 20, 5, hover);
        assert.equal(s.writing(), false, 'The stroke must end at the first hover sample');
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
    s.send('pointermove', 10, 40);
    s.send('pointerup', 10, 40, MOUSE_HOVER);
    assert.deepEqual(s.strokes, [[[10, 10], [10, 20], [10, 40]]]);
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
    const event = samples => ({ pointerId: 5, pointerType: 'pen', pressure: 0.4, getCoalescedEvents: () => samples });
    const xs = Array.from(inkEventPoints(event([sample(1, { timeStamp: 5 }), sample(3, { pointerId: 8 }), sample(4), sample(5)]), 10), p => p.x);
    assert.deepEqual(xs, [4, 5]);
    const allStale = event([sample(1, { timeStamp: 5 })]);
    assert.equal(inkEventPoints(allStale, 10)[0], allStale);
});

// 单线体笔画，坐标单位为 CSS 像素；每个字母的每一笔都必须单独成笔
const GLYPHS = {
    w: [[[0, 30], [4, 60], [8, 40], [12, 60], [16, 30]]], i: [[[4, 30], [4, 60]], [[4, 20]]],
    r: [[[2, 30], [2, 60]], [[2, 40], [6, 32], [12, 32]]], t: [[[6, 12], [6, 58], [10, 60]], [[1, 30], [12, 30]]],
    n: [[[2, 30], [2, 60]], [[2, 38], [8, 30], [13, 38], [13, 60]]],
    g: [[[13, 32], [5, 30], [1, 45], [6, 58], [13, 50]], [[13, 30], [13, 75], [3, 78]]],
    e: [[[1, 45], [13, 45], [8, 30], [1, 42], [4, 60], [13, 57]]]
};
const wordStrokes = word => [...word].flatMap((c, i) => GLYPHS[c].map(line => line.map(([x, y]) => [x + i * 18, y])));

// 每种方式都没有正常的 pointerup：悬停只有一个采样点，间隔远短于 30 毫秒
const DELIVERIES = {
    'hover then pointerdown'(s, lines) {
        for (const line of lines) {
            s.send('pointerdown', ...line[0]);
            line.slice(1).forEach(p => s.send('pointermove', ...p));
            s.send('pointermove', 500, 5, TOUCH_HOVER);
        }
    },
    'mouse-path hover then contact without pointerdown'(s, lines) {
        lines.forEach((line, i) => {
            line.forEach((p, j) => s.send(i + j ? 'pointermove' : 'pointerdown', ...p));
            s.send('pointermove', 500, 5, { ...MOUSE_HOVER, pointerId: 1 });
        });
    },
    'everything merged into one pointermove'(s, lines) {
        s.send('pointerdown', ...lines[0][0]);
        const samples = lines.flatMap((line, i) => [...line.slice(i ? 0 : 1).map(p => s.sample(...p)), s.sample(500, 5, TOUCH_HOVER)]);
        s.send('pointermove', 500, 5, { ...TOUCH_HOVER, getCoalescedEvents: () => samples });
    }
};
for (const word of ['inr', 'wirtinger']) {
    for (const [name, deliver] of Object.entries(DELIVERIES)) {
        test(`"${word}" is never joined: ${name}`, async () => {
            const s = setup();
            const lines = wordStrokes(word);
            deliver(s, lines);
            await wait(60);
            assert.deepEqual(s.strokes, lines);
            assert.equal(s.writing(), false);
        });
    }
}

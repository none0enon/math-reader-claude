// 触控笔接触回归测试：任何事件顺序下，程序都不在两次接触之间画线。
// 用 index.html 里的真实代码（installPenContactGate、beginInkStroke 等），模拟 Safari 上
// Apple Pencil 的悬停通道（编号 1，buttons 0）和接触通道（每次接触一个新编号，buttons 1）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.resolve(__dirname, '../app/src/main/assets/www/index.html'), 'utf8');

function functionSource(name) {
    const start = html.search(new RegExp('^        function ' + name + '\\(', 'm'));
    assert.notEqual(start, -1, 'Missing production function: ' + name);
    return html.slice(start, html.indexOf('\n        }', start) + '\n        }'.length);
}

const HOVER = 1;   // Safari 悬停通道的指针编号

function setup() {
    let clock = 0;
    const windowListeners = {};
    const canvasListeners = {};
    const dispatch = (target, e) => {
        e.target = target;
        for (const listener of windowListeners[e.type] || []) {
            listener(e);
            if (e.stopped) return;
        }
        for (const listener of canvasListeners[e.type] || []) listener(e);
    };
    const canvas = {
        isConnected: true,
        addEventListener(type, listener) { (canvasListeners[type] ||= []).push(listener); },
        dispatchEvent(e) { dispatch(canvas, e); return true; }
    };
    class PointerEvent {
        constructor(type, init) {
            Object.assign(this, { type, isTrusted: false, timeStamp: clock }, init);
        }
        stopImmediatePropagation() { this.stopped = true; }
        preventDefault() {}
    }
    const window = {
        PointerEvent, document: canvas,
        addEventListener(type, listener, capture) {
            assert.equal(capture, true, 'The gate must run in the capture phase');
            (windowListeners[type] ||= []).push(listener);
        }
    };
    const context = vm.createContext({
        window, Math, Number, Object, Infinity, isFinite,
        inkLive: { begin() {}, update() {}, end() {} },
        booxReaderIsPen: e => e.pointerType === 'pen'
    });
    vm.runInContext([
        html.match(/^ +const INK_SMOOTH_WINDOW = .*$/m)[0],
        ...['inkEventPoints', 'inkTouching', 'createInkSmoother', 'beginInkStroke', 'installPenContactGate'].map(functionSource),
        'installPenContactGate(window);'
    ].join('\n'), context);

    // 手写界面：和笔记、批注、习题一样，只按指针编号认笔，书写中忽略新的落笔
    const strokes = [];
    let active = null;
    const finish = e => {
        if (!active || e.pointerId !== active.id) return;
        active.pen.finish();
        strokes.push(active.points.map(([x, y]) => [Math.round(x), Math.round(y)]));
        active = null;
    };
    canvas.addEventListener('pointerdown', e => {
        if (active) return;
        const points = [];
        active = { id: e.pointerId, points, pen: context.beginInkStroke(e, { canvas, points, toPoint: p => [p.clientX, p.clientY] }) };
    });
    canvas.addEventListener('pointermove', e => {
        if (active && e.pointerId === active.id) active.pen.move(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) {
        canvas.addEventListener(type, finish);
    }

    // 真实事件：isTrusted 为 true，时间默认递增；samples 是合并采样点 [x, y, 时间]
    const send = (type, x, y, init = {}) => {
        const time = init.timeStamp ?? ++clock;
        clock = Math.max(clock, time);
        const e = new PointerEvent(type, {
            isTrusted: true, pointerType: 'pen', pointerId: 1001, clientX: x, clientY: y,
            buttons: /up|cancel|out|leave/.test(type) ? 0 : 1, timeStamp: time, ...init
        });
        if (init.samples) {
            const list = init.samples.map(([sx, sy, st, extra]) => ({
                pointerId: e.pointerId, buttons: e.buttons, clientX: sx, clientY: sy, timeStamp: st, ...extra
            }));
            e.getCoalescedEvents = () => list;
        }
        dispatch(canvas, e);
        return e;
    };
    const hover = (x, y, init = {}) => send('pointermove', x, y, { pointerId: HOVER, buttons: 0, ...init });
    // 一笔：从 x0 起竖着写三个点
    const write = (id, x0, { down = true, up = true } = {}) => {
        if (down) send('pointerdown', x0, 10, { pointerId: id });
        for (const y of [20, 30, 40]) send('pointermove', x0, y, { pointerId: id });
        if (up) send('pointerup', x0, 40, { pointerId: id });
    };
    return { send, hover, write, strokes, context, now: () => clock, drawing: () => !!active };
}

// 每一笔只能落在自己那一列里；落到别的列就是连笔
function assertSeparate(strokes, columns) {
    assert.equal(strokes.length, columns.length, JSON.stringify(strokes));
    strokes.forEach((stroke, i) => {
        for (const [x] of stroke) assert.equal(x, columns[i], `stroke ${i} reaches x=${x}: ${JSON.stringify(stroke)}`);
    });
}

test('ordinary writing is unchanged', () => {
    const s = setup();
    s.write(1001, 100);
    s.hover(150, 50);
    s.write(1002, 200);
    assertSeparate(s.strokes, [100, 200]);
    assert.deepEqual(s.strokes[0], [[100, 10], [100, 20], [100, 30], [100, 40]]);
});

test('a lost pointerup followed by hover ends the stroke', () => {
    const s = setup();
    s.write(1001, 100, { up: false });
    s.hover(150, 50);
    assert.equal(s.drawing(), false, 'Hovering means the pen left the screen');
    assertSeparate(s.strokes, [100]);
    s.write(1002, 200);
    assertSeparate(s.strokes, [100, 200]);
});

test('a lost pointerup without hover is ended by the next pointerdown', () => {
    const s = setup();
    s.write(1001, 100, { up: false });
    s.write(1002, 200);
    assertSeparate(s.strokes, [100, 200]);
});

test('hover that arrives before the pointerup ends the stroke; the late pointerup is dropped', () => {
    const s = setup();
    s.write(1001, 100, { up: false });
    s.hover(150, 50);
    const late = s.send('pointerup', 100, 40);
    assert.equal(late.stopped, true);
    s.write(1002, 200);
    assertSeparate(s.strokes, [100, 200]);
});

test('a reused pointer id never joins two contacts', () => {
    // 两次接触同一个编号（Chromium 的笔，或系统复用同一次触摸），抬笔与落笔事件都丢了
    const s = setup();
    s.write(7, 100, { up: false });
    s.hover(150, 50, { pointerId: 7 });
    s.write(7, 200, { down: false, up: false });
    s.send('pointerup', 200, 40, { pointerId: 7 });
    assertSeparate(s.strokes, [100, 200]);
});

test('a reused pointer id with a new pointerdown starts a new stroke', () => {
    const s = setup();
    s.write(7, 100, { up: false });
    s.write(7, 200);
    assertSeparate(s.strokes, [100, 200]);
});

test('contact without any pointerdown starts its own stroke', () => {
    const s = setup();
    s.write(1001, 100);
    s.write(1002, 200, { down: false });
    assertSeparate(s.strokes, [100, 200]);
    assert.deepEqual(s.strokes[1][0], [200, 20], 'The stroke starts where the pen touched');
});

test('a stale hover from before landing does not cut the stroke', () => {
    const s = setup();
    s.send('pointerdown', 100, 10);
    s.hover(90, 0, { timeStamp: s.now() - 5 });
    for (const y of [20, 30, 40]) s.send('pointermove', 100, y);
    s.send('pointerup', 100, 40);
    assertSeparate(s.strokes, [100]);
    assert.equal(s.strokes[0].length, 4);
});

test('samples that arrive after the pen lifted are not joined to anything', () => {
    const s = setup();
    s.send('pointerdown', 100, 10);
    s.send('pointermove', 100, 20);
    const lift = s.hover(150, 50).timeStamp;
    const late = s.send('pointermove', 100, 30, { timeStamp: lift - 1 });
    assert.equal(late.stopped, true);
    s.send('pointerup', 100, 30, { timeStamp: lift - 1 });
    assertSeparate(s.strokes, [100]);
    assert.equal(s.drawing(), false);
});

test('one event carrying the old tail and a new contact keeps only the new contact', () => {
    const s = setup();
    s.send('pointerdown', 100, 10);
    s.send('pointermove', 100, 20);
    const lift = s.hover(150, 50).timeStamp;
    s.send('pointermove', 200, 30, {
        timeStamp: lift + 3,
        samples: [[100, 25, lift - 1], [200, 20, lift + 2], [200, 30, lift + 3]]
    });
    s.send('pointerup', 200, 30);
    assertSeparate(s.strokes, [100, 200]);
});

test('pointerover before pointerdown does not start a stroke', () => {
    const s = setup();
    s.send('pointerover', 100, 10);
    s.send('pointerenter', 100, 10);
    s.write(1001, 100);
    assertSeparate(s.strokes, [100]);
});

test('stale boundary and capture events of an old contact do not end the new stroke', () => {
    const s = setup();
    s.write(7, 100, { up: false });
    s.hover(150, 50, { pointerId: 7 });
    const resumed = s.now();
    s.write(7, 200, { down: false, up: false });
    const leave = s.send('pointerleave', 100, 40, { pointerId: 7, timeStamp: resumed - 2 });
    assert.equal(leave.stopped, true);
    const up = s.send('pointerup', 100, 40, { pointerId: 7, timeStamp: resumed - 1 });
    assert.equal(up.stopped, true);
    const capture = s.send('lostpointercapture', 100, 40, { pointerId: 7 });
    assert.equal(capture.stopped, true);
    assert.equal(s.drawing(), true, 'The new stroke is still being written');
    s.send('pointermove', 200, 50, { pointerId: 7 });
    s.send('pointerup', 200, 50, { pointerId: 7 });
    assertSeparate(s.strokes, [100, 200]);
});

test('a dot followed by a stroke stays two marks', () => {
    const s = setup();
    s.send('pointerdown', 100, 10);
    s.hover(150, 50);
    s.write(1002, 200);
    assert.equal(s.strokes.length, 2);
    for (const point of s.strokes[0]) assert.deepEqual(point, [100, 10], 'The dot stays where the pen touched');
    assertSeparate(s.strokes.slice(1), [200]);
});

test('a stroke never spans a sample where the pen was not touching', () => {
    const s = setup();
    s.send('pointerdown', 100, 10);
    s.send('pointermove', 200, 40, {
        samples: [[100, 20, s.now() + 1], [150, 30, s.now() + 2, { buttons: 0 }], [200, 40, s.now() + 3]]
    });
    s.send('pointermove', 200, 50);
    s.send('pointerup', 200, 50);
    assertSeparate(s.strokes, [100]);
});

test('samples of another pointer are never part of the stroke', () => {
    const s = setup();
    s.send('pointerdown', 100, 10);
    s.send('pointermove', 100, 30, {
        samples: [[100, 20, s.now() + 1], [300, 25, s.now() + 1, { pointerId: 2002 }], [100, 30, s.now() + 2]]
    });
    s.send('pointerup', 100, 30);
    assertSeparate(s.strokes, [100]);
});

test('fingers, mice and replayed BOOX strokes pass through untouched', () => {
    for (const init of [{ pointerType: 'touch' }, { pointerType: 'mouse' }, { isTrusted: false }]) {
        const s = setup();
        s.send('pointerdown', 100, 10, init);
        s.send('pointermove', 100, 20, init);
        s.hover(150, 50);
        s.send('pointermove', 100, 30, init);
        s.send('pointerup', 100, 30, init);
        assertSeparate(s.strokes, [100]);
        assert.equal(s.strokes[0].length, 3, JSON.stringify(init));
    }
});

test('the eraser end of a pen counts as touching', () => {
    const { inkTouching } = setup().context;
    assert.equal(inkTouching({ pointerType: 'pen', buttons: 32 }), true);
    assert.equal(inkTouching({ pointerType: 'pen', buttons: 1 }), true);
    assert.equal(inkTouching({ pointerType: 'pen', buttons: 2 }), false, 'A barrel button alone is hovering');
    assert.equal(inkTouching({ pointerType: 'pen', buttons: 0 }), false);
    assert.equal(inkTouching({ pointerType: 'touch', buttons: 1 }), true);
    assert.equal(inkTouching({ pointerType: 'mouse', buttons: 0 }), false);
    assert.equal(inkTouching({ pointerType: 'pen' }), true, 'Events without buttons are not dropped');
});

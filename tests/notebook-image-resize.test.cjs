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
    const line = html.slice(start, html.indexOf('\n', start));
    return line.endsWith('}') ? line : html.slice(start, html.indexOf('\n        }', start) + '\n        }'.length);
}

// 页面按 0.5 倍显示，屏幕 1 像素 = 页面 2 单位
function setup({ pencilMode = true, native = false, image = {} } = {}) {
    const scale = 0.5;
    const target = () => {
        const listeners = {};
        return {
            addEventListener: (type, fn) => { (listeners[type] ||= new Set()).add(fn); },
            removeEventListener: (type, fn) => { listeners[type]?.delete(fn); },
            fire: (type, event = {}) => {
                const e = { type, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...event };
                [...(listeners[type] || [])].forEach(fn => fn(e));
                return e;
            }
        };
    };
    const canvas = target();
    const wrap = Object.assign(target(), { scrollLeft: 0, scrollTop: 500 });
    const doc = Object.assign(target(), {
        activeElement: null,
        getElementById: id => ({ nbCanvas: canvas, nbCanvasWrap: wrap })[id],
        querySelector: () => null,
        querySelectorAll: () => []
    });
    const photo = { id: 'photo', type: 'image', x: 100, y: 100, w: 400, h: 300, ...image };
    const context = vm.createContext({
        window: native ? { BooxPenNative: {} } : {},
        document: doc,
        NB_PAGE_W: 1000, NB_PAGE_H: 1414, NB_IMAGE_MIN: 60, NB_UNDO_MAX: 50,
        applePencilMode: pencilMode,
        _nbTouchGesture: null, _nbActivePointerId: null, _nbActivePointerIsPen: false,
        nbState: { content: { strokes: [], texts: [], media: [photo] }, undoStack: [], redoStack: [], drawing: null },
        booxReaderIsPen: e => e.pointerType === 'pen',
        nbEventPoint: e => [e.clientX / scale, e.clientY / scale],
        nbDisplayScale: () => scale,
        saves: 0,
        inkBlockPenGestures: () => {}, nbPointerDown: () => {}, nbPointerMove: () => {}, nbPointerUp: () => {},
        nbHideTextToolbar: () => {}, nbUpdateNativeSuspend: () => {}, nbUpdateUndoBtns: () => {},
        nbRenderTexts: () => {}, nbClearSelection: () => {}, nbRedraw: () => {}
    });
    vm.runInContext('function nbScheduleSave() { saves++; }\n' + [
        'nbInitCanvasEvents', 'nbCancelDrawing', 'nbPushOp', 'nbApplyOp', 'nbUndo', 'nbRedo', 'nbSelectMedia', 'nbImageBox',
        'nbPlaceImage', 'nbScaledImageBox', 'nbImageAt', 'nbPinchImage', 'nbStartImageResize'
    ].map(functionSource).join('\n'), context);
    context.nbInitCanvasEvents();

    const touch = (type, ...points) => wrap.fire(type, {
        target: { closest: () => null },
        touches: points.map(([clientX, clientY, touchType = 'direct']) => ({ clientX, clientY, touchType }))
    });
    return {
        photo, wrap, context, state: context.nbState, touch,
        box: () => [photo.x, photo.y, photo.w, photo.h],
        drag: (corner, pointerType, from, to, end = 'pointerup') => {
            const event = (x, y) => ({ pointerId: 7, pointerType, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
            context.nbStartImageResize(event(...from), photo, corner);
            doc.fire('pointermove', event(...to));
            doc.fire(end, event(...to));
        }
    };
}

test('Apple Pencil 拖右下角：等比放大，左上角不动，可撤销和重做', () => {
    const page = setup();
    page.drag('br', 'pen', [250, 200], [350, 275]);   // 屏幕 100×75 = 页面 200×150
    assert.deepEqual(page.box(), [100, 100, 600, 450]);
    assert.ok(page.context.saves > 0);
    page.context.nbUndo();
    assert.deepEqual(page.box(), [100, 100, 400, 300]);
    page.context.nbRedo();
    assert.deepEqual(page.box(), [100, 100, 600, 450]);
});

test('拖左上角和左下角：对角不动', () => {
    const page = setup();
    page.drag('tl', 'pen', [50, 50], [150, 125]);
    assert.deepEqual(page.box(), [300, 250, 200, 150]);
    page.drag('bl', 'pen', [150, 200], [50, 275]);
    assert.deepEqual(page.box(), [100, 250, 400, 300]);
});

test('Apple Pencil 模式下手指拖不动手柄；关掉该模式后可以', () => {
    const on = setup();
    on.drag('br', 'touch', [250, 200], [350, 275]);
    assert.deepEqual(on.box(), [100, 100, 400, 300]);
    const off = setup({ pencilMode: false });
    off.drag('br', 'touch', [250, 200], [350, 275]);
    assert.deepEqual(off.box(), [100, 100, 600, 450]);
});

test('点一下手柄不产生撤销步骤；拖动被系统取消时恢复原样', () => {
    const page = setup();
    page.drag('br', 'pen', [250, 200], [250, 200]);
    page.drag('br', 'pen', [250, 200], [350, 275], 'pointercancel');
    assert.deepEqual(page.box(), [100, 100, 400, 300]);
    assert.equal(page.state.undoStack.length, 0);
    assert.equal(page.state.drawing, null);
});

test('缩放有上下限：长边不小于 60，不超出纸张大小', () => {
    const page = setup();
    page.drag('br', 'pen', [250, 200], [-900, -900]);
    assert.deepEqual(page.box(), [100, 100, 60, 45]);
    page.drag('br', 'pen', [80, 72], [3000, 3000]);
    assert.deepEqual(page.box(), [100, 100, 1000, 750]);
    // 本来就比纸长的截图不会一碰就缩，仍可以缩小
    const long = setup({ image: { w: 400, h: 3000 } });
    long.drag('br', 'pen', [250, 1550], [260, 1600]);
    assert.deepEqual(long.box(), [100, 100, 400, 3000]);
    long.drag('br', 'pen', [250, 1550], [150, 800]);
    assert.deepEqual(long.box(), [100, 100, 200, 1500]);
});

for (const pencilMode of [true, false]) {
    test('双指捏合图片：绕两指中点缩放，页面不滚动（Apple Pencil 模式' + (pencilMode ? '开' : '关') + '）', () => {
        const page = setup({ pencilMode });
        page.touch('touchstart', [100, 125], [200, 125]);      // 中点 = 图片中心 (300, 250)
        page.touch('touchmove', [90, 125], [210, 125]);        // 间距 120，从这里开始算倍数
        assert.ok(page.touch('touchmove', [60, 125], [240, 125]).prevented);   // 1.5 倍
        page.touch('touchend');
        assert.deepEqual(page.box(), [0, 25, 600, 450]);
        assert.equal(page.wrap.scrollTop, 500);
        assert.equal(page.state.undoStack.length, 1);
        assert.equal(page.state.selectedMediaId, 'photo');
        page.context.nbUndo();
        assert.deepEqual(page.box(), [100, 100, 400, 300]);
    });
}

test('双指在图片上同向移动仍是滚动，之后间距变化也不改图片', () => {
    const page = setup();
    page.touch('touchstart', [100, 125], [200, 125]);
    page.touch('touchmove', [100, 105], [200, 105]);
    assert.equal(page.wrap.scrollTop, 520);
    page.touch('touchmove', [50, 95], [250, 95]);
    assert.equal(page.wrap.scrollTop, 530);
    assert.deepEqual(page.box(), [100, 100, 400, 300]);
    assert.equal(page.state.undoStack.length, 0);
});

test('图片以外的双指、图片上的单指和笔加手指都不缩放图片', () => {
    const page = setup();
    page.touch('touchstart', [300, 400], [400, 400]);
    page.touch('touchmove', [250, 400], [450, 400]);
    page.touch('touchstart', [100, 125]);
    page.touch('touchmove', [100, 105]);
    assert.equal(page.wrap.scrollTop, 520);
    page.touch('touchstart', [100, 125, 'stylus'], [200, 125]);
    page.touch('touchmove', [50, 125, 'stylus'], [250, 125]);
    assert.deepEqual(page.box(), [100, 100, 400, 300]);
});

test('BOOX 原生端不启用双指缩放', () => {
    const page = setup({ native: true });
    page.touch('touchstart', [100, 125], [200, 125]);
    page.touch('touchmove', [50, 125], [250, 125]);
    assert.deepEqual(page.box(), [100, 100, 400, 300]);
});

test('缩放后又拖动过：撤销只还原大小，不把图片拉回原处', () => {
    const page = setup();
    page.drag('tl', 'pen', [50, 50], [150, 125]);
    assert.deepEqual(page.box(), [300, 250, 200, 150]);
    page.photo.x += 50;
    page.photo.y += 400;
    page.context.nbUndo();
    assert.deepEqual(page.box(), [150, 500, 400, 300]);
});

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

// 竖屏画布区宽 778，横屏 1138；scrollbar 是占位滚动条的宽度（iPad 上为 0）
function setup() {
    const size = { width: 778, scrollbar: 0, shown: true, layouts: 0 };
    const elements = {};
    const element = id => (elements[id] ||= { style: {}, classList: { contains: () => size.shown } });
    Object.defineProperties(element('nbCanvasWrap'), {
        offsetWidth: { get: () => (size.shown ? size.width : 0) },
        clientWidth: { get: () => (size.shown ? size.width - size.scrollbar : 0) },
        clientHeight: { get: () => (size.shown ? 1000 : 0) }
    });
    let watch = null;
    const context = vm.createContext({
        window: { devicePixelRatio: 2 },
        document: { getElementById: element },
        NB_PAGE_W: 1000, NB_PAGE_H: 1414, NB_MM: 1000 / 210,
        nbState: { zoom: 1, fitScale: 1, layoutWidth: 0, brushIndex: 0, brushes: [{ mm: 0.5 }] },
        inkWatchViewport: (scroller, callback) => { watch = callback; },
        nbFitInk: () => false,
        nbRedraw: () => {},
        nbDrawBg: () => { size.layouts++; }
    });
    vm.runInContext(['nbDisplayScale', 'nbLayout', 'nbSyncLayout'].map(functionSource).join('\n'), context);
    context.nbLayout();
    return {
        size, context,
        sync: () => context.nbSyncLayout(),
        observed: () => watch(),
        paper: () => parseInt(element('nbPageBox').style.width, 10)
    };
}

test('切后台时按横屏排过版，回来后纸恢复成可视宽度', () => {
    const page = setup();
    assert.equal(page.paper(), 778);
    page.size.width = 1138;
    page.context.nbLayout();
    assert.equal(page.paper(), 1138);
    page.size.width = 778;          // 没有 resize 事件
    page.sync();
    assert.equal(page.paper(), 778);
    assert.equal(page.context.nbState.zoom, 1);
});

test('画布区尺寸变化时自动重排，不等 resize 事件', () => {
    const page = setup();
    page.size.width = 1138;
    page.observed();
    assert.equal(page.paper(), 1138);
});

test('手动缩放的比例在重排后保留', () => {
    const page = setup();
    page.context.nbState.zoom = 0.5;
    page.context.nbLayout();
    page.size.width = 1138;
    page.sync();
    assert.equal(page.paper(), 569);
});

test('宽度没变、只是滚动条出现，或编辑器已关闭时不重排', () => {
    const page = setup();
    page.size.scrollbar = 15;
    page.sync();
    page.size.shown = false;
    page.sync();
    assert.equal(page.size.layouts, 1);
});

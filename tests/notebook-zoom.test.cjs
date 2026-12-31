const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.resolve(__dirname, '../app/src/main/assets/www/index.html'), 'utf8');

// Load the production functions without booting the app.
function functionSource(name) {
    const match = html.match(new RegExp('^        (?:async )?function ' + name + '\\(.*(?:\\}$|[\\s\\S]*?\\n        \\}$)', 'm'));
    assert.ok(match, 'Missing production function: ' + name);
    return match[0];
}

// 每次 launch 相当于重新启动应用：内存状态是新的，localStorage 沿用
function launch(stored) {
    const element = { classList: { add() {}, remove() {} } };
    const context = vm.createContext({
        console, Date, Promise,
        localStorage: {
            getItem: key => (key in stored ? stored[key] : null),
            setItem: (key, value) => { stored[key] = String(value); },
            removeItem: key => { delete stored[key]; }
        },
        document: { getElementById: id => (id === 'nbZoomLabel' ? null : { ...element }), documentElement: element },
        nbState: { notebookId: null, zoom: 1, brushIndex: 0 },
        r2StartupMetadataReady: Promise.resolve(),
        r2FetchNotebookPositionForOpen: async () => null,
        r2NotebookPositionTimestamp: () => 0,
        nbGetNotebook: id => ({ id, name: id, pages: [{ id: id + '_p1' }], lastOpenedPageId: id + '_p1' }),
        nbLoadPage: async () => true
    });
    for (const name of ['nbSetTool', 'nbSelectBrush', 'nbSchedulePositionSync', 'nbLayout', 'nbRenderTexts']) context[name] = () => {};
    vm.runInContext([
        'let _nbOpenRequestToken = 0;',
        html.match(/^        const NB_LAST_ZOOM_KEY = .*$/m)[0],
        ...['nbLocalPositionKey', 'nbPersistOpenedPage', 'nbRestoreLocalPosition', 'nbResolveOpeningPageIndex',
            'nbLocalZoomKey', 'nbClampZoom', 'nbRememberZoom', 'nbRestoreZoom',
            'nbOpenNotebook', 'nbZoomBy', 'nbZoomSet'].map(functionSource)
    ].join('\n'), context);
    return {
        zoomBy: delta => context.nbZoomBy(delta),
        zoomSet: percent => context.nbZoomSet(percent),
        open: async id => { await context.nbOpenNotebook(id); return context.nbState.zoom; }
    };
}

test('第一次打开笔记本是 100%', async () => {
    assert.equal(await launch({}).open('a'), 1);
});

test('缩小后退出重进不会放大', async () => {
    const app = launch({});
    await app.open('a');
    for (let i = 0; i < 6; i++) app.zoomBy(-5);
    assert.equal(await app.open('a'), 0.7);
});

test('关掉应用再进，缩放不变', async () => {
    const stored = {};
    const app = launch(stored);
    await app.open('a');
    app.zoomSet(70);
    assert.equal(await launch(stored).open('a'), 0.7);
});

test('每本笔记各记各的；没缩放过的沿用最近一次', async () => {
    const app = launch({});
    await app.open('a');
    app.zoomSet(70);
    assert.equal(await app.open('b'), 0.7);
    app.zoomSet(120);
    assert.equal(await app.open('a'), 0.7);
    assert.equal(await app.open('b'), 1.2);
});

test('手动调回 100% 也会记住', async () => {
    const app = launch({});
    await app.open('a');
    app.zoomSet(70);
    app.zoomSet(100);
    assert.equal(await app.open('a'), 1);
});

test('本机记录损坏或超出范围时不会用错误的缩放', async () => {
    assert.equal(await launch({ mathReaderNotebookZoom_a: 'NaN' }).open('a'), 1);
    assert.equal(await launch({ mathReaderNotebookZoom_a: '-3' }).open('a'), 1);
    assert.equal(await launch({ mathReaderNotebookZoom_a: '9' }).open('a'), 2);
});

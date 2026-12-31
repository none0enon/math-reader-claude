const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.resolve(__dirname, '../app/src/main/assets/www/index.html'), 'utf8');

// 执行应用里的原代码：从状态变量到注册监听为止
const start = html.indexOf('        let pageZoomGestureBlocked = false;');
const end = html.indexOf('{ passive: false }));', start);
assert.ok(start > 0 && end > start, 'Missing production code: blockPageZoom');
const source = html.slice(start, end + '{ passive: false }));'.length);

function setup({ scale = 1, maxTouchPoints = 5 } = {}) {
    const listeners = {};
    const visualViewport = { scale };
    vm.runInNewContext(source, {
        navigator: { maxTouchPoints },
        window: { visualViewport },
        document: { addEventListener(type, listener) { listeners[type] = listener; } }
    });
    return {
        visualViewport,
        // 返回这个事件有没有被拦下
        fire(type) {
            let prevented = false;
            listeners[type]({ type, preventDefault() { prevented = true; } });
            return prevented;
        }
    };
}

test('iPad 上双指不能放大整个网页', () => {
    const page = setup();
    assert.equal(page.fire('gesturestart'), true);
    assert.equal(page.fire('gesturechange'), true);
});

test('网页已经放大时可以捏回原大小，之后不能再放大', () => {
    const page = setup({ scale: 1.4 });
    assert.equal(page.fire('gesturestart'), false);
    page.visualViewport.scale = 1;
    assert.equal(page.fire('gesturechange'), false, '同一次手势中途不改变');
    assert.equal(page.fire('gesturestart'), true);
    assert.equal(page.fire('gesturechange'), true);
});

test('Mac 触控板不受影响', () => {
    const page = setup({ maxTouchPoints: 0 });
    assert.equal(page.fire('gesturestart'), false);
    assert.equal(page.fire('gesturechange'), false);
});

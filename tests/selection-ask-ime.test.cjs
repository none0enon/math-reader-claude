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

const DEVICES = {
    mac: { platform: 'MacIntel', maxTouchPoints: 0 },
    ipad: { platform: 'MacIntel', maxTouchPoints: 5 },   // iPadOS 的 Safari 也报 MacIntel
    iphone: { platform: 'iPhone', maxTouchPoints: 5 },
    android: { platform: 'Linux armv8l', maxTouchPoints: 10 },
    windows: { platform: 'Win32', maxTouchPoints: 0 }
};

// 选中讲义或习题文字后弹出问 AI 菜单，返回输入框有没有被自动聚焦
function openMenu(device, showName, inputId) {
    const timers = [];
    const input = { value: '旧的描述', focused: false, focus() { this.focused = true; } };
    const elements = {
        [inputId]: input,
        lectureSelectionMenu: { style: {}, classList: { add() {} } },
        exerciseSelectionMenu: { style: {}, classList: { add() {} } }
    };
    const range = { getBoundingClientRect: () => ({ left: 100, top: 200, width: 80, height: 20 }) };
    const context = vm.createContext({
        navigator: DEVICES[device],
        document: { getElementById: id => elements[id] },
        setTimeout: fn => timers.push(fn),
        lectureSelectionRange: range,
        exerciseSelectionRange: range
    });
    vm.runInContext(['autoFocusLosesFirstImeKey', 'focusSelectionAskInput', showName].map(functionSource).join('\n'), context);
    context[showName]();
    timers.forEach(fn => fn());
    return input;
}

for (const [showName, inputId] of [['showLectureSelectionMenu', 'lectureAskInput'], ['showExerciseSelectionMenu', 'exerciseAskInput']]) {
    test(`${showName}：Mac 电脑上不自动聚焦，避免输入法吞掉第一下按键`, () => {
        const input = openMenu('mac', showName, inputId);
        assert.equal(input.focused, false);
        assert.equal(input.value, '');   // 上次的描述照旧清空
    });

    test(`${showName}：触屏设备和其他电脑照旧自动聚焦`, () => {
        for (const device of ['ipad', 'iphone', 'android', 'windows']) {
            assert.equal(openMenu(device, showName, inputId).focused, true, device);
        }
    });
}

test('输入法组字时的回车不算发送，普通回车照旧发送', () => {
    const context = vm.createContext({});
    vm.runInContext(functionSource('isImeEnter'), context);
    // Chrome、Firefox：组字中的回车 isComposing 为 true
    assert.equal(context.isImeEnter({ key: 'Enter', isComposing: true, keyCode: 229 }), true);
    // Safari：先结束组字再派发 keydown，isComposing 已是 false，keyCode 仍是 229
    assert.equal(context.isImeEnter({ key: 'Enter', isComposing: false, keyCode: 229 }), true);
    assert.equal(context.isImeEnter({ key: 'Enter', isComposing: false, keyCode: 13 }), false);
});

test('三个划线问 AI 菜单的回车发送都跳过输入法组字', () => {
    for (const menu of ['readerSelectionMenu', 'lectureSelectionMenu', 'exerciseSelectionMenu']) {
        const handlers = html.split("document.addEventListener('keydown'").slice(1)
            .map(rest => rest.slice(0, rest.indexOf('});')))
            .filter(body => body.includes(menu));
        assert.equal(handlers.length, 1, menu);
        assert.match(handlers[0], /e\.key === 'Enter' && !isImeEnter\(e\)/, menu);
    }
});

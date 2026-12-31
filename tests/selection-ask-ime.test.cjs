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

// 只实现用到的 DOM：事件监听、class、contenteditable、焦点
function fakeElement(name, page) {
    const listeners = {};
    const classes = new Set();
    const el = {
        name, attrs: {},
        classList: {
            add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c)
        },
        addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
        dispatch(type, event = {}) {
            const e = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...event };
            (listeners[type] || []).forEach(fn => fn(e));
            return e;
        },
        set contentEditable(value) { this.attrs.contenteditable = value; },
        removeAttribute(attr) {
            delete this.attrs[attr];
            if (attr === 'contenteditable' && page.active === this) page.blur();
        },
        focus() {
            if (page.active && page.active !== this) page.active.dispatch('blur');
            page.active = this;
        },
        get editable() { return this.attrs.contenteditable === 'true'; }
    };
    return el;
}

function setup(device = 'mac', { penMode = false } = {}) {
    const timers = [];
    const docListeners = [];
    const page = { active: null, blur() { const was = this.active; this.active = null; was?.dispatch('blur'); } };
    const area = fakeElement('area', page);
    const input = Object.assign(fakeElement('input', page), { value: '旧的描述' });
    const range = { getBoundingClientRect: () => ({ left: 100, top: 200, width: 80, height: 20 }) };
    const elements = {
        lectureViewerContent: area, exerciseDoingQuestion: area,
        lectureAskInput: input, exerciseAskInput: input,
        lectureSelectionMenu: { style: {}, classList: { add() {} } },
        exerciseSelectionMenu: { style: {}, classList: { add() {} } }
    };
    const context = vm.createContext({
        navigator: DEVICES[device],
        document: {
            getElementById: id => elements[id],
            addEventListener: (type, fn, options) => docListeners.push({ type, fn, once: options?.once })
        },
        setTimeout: fn => timers.push(fn),
        lectureSelectionRange: range,
        exerciseSelectionRange: range
    });
    vm.runInContext([
        'selectionNeedsImeBridge', 'bindSelectionImeBridge', 'endSelectionImeBridge', 'focusSelectionAskInput',
        'showLectureSelectionMenu', 'showExerciseSelectionMenu'
    ].map(functionSource).join('\n'), context);
    context.bindSelectionImeBridge(area, () => penMode);

    const target = (link = false) => ({ closest: () => (link ? {} : null) });
    return {
        area, input, page, context,
        // 按下鼠标：默认动作把焦点交给可编辑的区域，不可编辑时焦点留在页面上
        press(event = {}) {
            const e = area.dispatch('mousedown', { button: 0, target: target(), ...event });
            if (area.editable) area.focus();
            return e;
        },
        release() {
            const pending = docListeners.filter(l => l.type === 'mouseup');
            docListeners.length = 0;
            pending.forEach(l => l.fn());
        },
        runTimers() { while (timers.length) timers.shift()(); },
        target
    };
}

test('Mac 上按下鼠标划线时区域暂时可编辑，输入法在松开前就切到这块区域', () => {
    const page = setup('mac');
    page.press();
    assert.equal(page.area.editable, true);
    assert.equal(page.area.classList.contains('selection-ime-bridge'), true);
    assert.equal(page.page.active, page.area);
    assert.equal(page.area.spellcheck, false);
});

test('划线后光标自动进入输入框，进去之后区域马上恢复只读', () => {
    for (const [showName, inputId] of [['showLectureSelectionMenu', 'lectureAskInput'], ['showExerciseSelectionMenu', 'exerciseAskInput']]) {
        const page = setup('mac');
        page.press();
        page.release();
        page.context[showName]();
        assert.equal(page.input.value, '', inputId);   // 上次的描述照旧清空
        assert.equal(page.area.editable, true, inputId);   // 光标移进输入框之前一直可编辑，输入法不会切回去
        page.runTimers();
        assert.equal(page.page.active, page.input, inputId);
        assert.equal(page.area.editable, false, inputId);
        assert.equal(page.area.classList.contains('selection-ime-bridge'), false, inputId);
    }
});

test('触屏设备和其他电脑不改动区域，照旧自动聚焦输入框', () => {
    for (const device of ['ipad', 'iphone', 'android', 'windows']) {
        const page = setup(device);
        page.press();
        assert.equal(page.area.editable, false, device);
        page.context.showLectureSelectionMenu();
        page.runTimers();
        assert.equal(page.page.active, page.input, device);
    }
});

test('可编辑期间拦下一切修改', () => {
    const page = setup('mac');
    page.press();
    for (const type of ['beforeinput', 'drop', 'paste', 'cut']) {
        assert.equal(page.area.dispatch(type).defaultPrevented, true, type);
    }
    page.release();
    page.runTimers();
    assert.equal(page.area.dispatch('beforeinput').defaultPrevented, false);
});

test('点链接、讲义画笔模式、右键都不改动区域', () => {
    const link = setup('mac');
    link.press({ target: link.target(true) });
    assert.equal(link.area.editable, false);

    const pen = setup('mac', { penMode: true });
    pen.press();
    assert.equal(pen.area.editable, false);

    const right = setup('mac');
    right.press({ button: 2 });
    assert.equal(right.area.editable, false);
});

test('只点了一下或拖到外面才松开，稍后恢复只读；双击时等第二次按下的那一轮收尾', () => {
    const page = setup('mac');
    page.press();
    page.release();
    page.runTimers();
    assert.equal(page.area.editable, false);

    const double = setup('mac');
    double.press();
    double.release();   // 第一次松开的兜底计时还没到
    double.press();     // 第二次按下
    double.runTimers(); // 第一次的兜底不收尾
    assert.equal(double.area.editable, true);
    double.release();
    double.runTimers();
    assert.equal(double.area.editable, false);
});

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

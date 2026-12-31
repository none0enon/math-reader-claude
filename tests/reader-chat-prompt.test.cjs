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

// 执行应用里的 I18N 表及其后续 Object.assign 补充块，得到各界面语言的完整文案
const LANGS = ['zh', 'en', 'fr'];
const I18N = (() => {
    const start = html.indexOf('        const I18N = {');
    assert.notEqual(start, -1, 'Missing I18N table');
    const lastAssign = html.lastIndexOf('        Object.assign(I18N.');
    const end = html.indexOf('\n        });', lastAssign) + '\n        });'.length;
    const context = {};
    vm.runInNewContext(html.slice(start, end).replace('const I18N =', 'this.I18N ='), context);
    return context.I18N;
})();
function text(lang, key) {
    const value = I18N[lang][key];
    assert.equal(typeof value, 'string', `Missing ${lang}.${key}`);
    return value;
}

// 用真实的提示词拼装函数，按界面语言拼出阅读、讲义、笔记、错题四种对话的系统提示
function systemPrompts(lang) {
    const context = {
        currentPage: 3,
        readerChatDoc: null,
        i18n: (key, ...args) => text(lang, key).replace(/\{(\d+)\}/g, (_, i) => String(args[i])),
        getDocAnnotations: () => [{ text: '命题 2.3' }]
    };
    vm.runInNewContext(functionSource('buildWrongChatSystemPrompt') + '\n' + functionSource('buildReaderChatSystemPrompt')
        + '\nthis.build = buildReaderChatSystemPrompt;', context);
    return {
        reader: context.build({ id: 'doc', type: 'pdf', title: 'Notes' }),
        lecture: context.build({ id: 'lec', lecture: { id: 1 }, title: 'Lecture' }),
        notebook: context.build({ id: 'nb', notebookPage: { id: 1 }, title: 'Notebook' }),
        wrong: context.build({ id: 'w', question: true, wrongContext: '题目：……' })
    };
}

// 每种语言里“硬约束 / 听懂否定 / 被纠正时先认 / 附件可引用”四条规则的标志性字句
const MARKERS = {
    zh: ['5. 用户的限制是硬约束', '“用你妈 X”', '不要反问用户，也不要让用户确认，直接给出回答', '7. 被纠正时先认', '关于附件',
        '可以直接引用附件里的编号和原文'],
    en: ['5. The user\'s restrictions are hard constraints', '"use X my ass"',
        'Do not ask the user questions or ask them to confirm; answer directly.', '7. Acknowledge corrections first',
        'About the attachment', 'cite its numbering and wording directly'],
    fr: ['5. Les restrictions de l\'utilisateur sont impératives', '« X mon cul »',
        'Ne pose pas de question à l\'utilisateur et ne lui demande pas de confirmer ; réponds directement.',
        '7. Reconnaître la correction d\'abord',
        'À propos de la pièce jointe', 'cite directement sa numérotation et son texte']
};

// 旧的 stage2 规则禁止追问时提及附件，用户说“别用 2.3(i)”时模型就没法接这个话；
// 也不许任何一条叫模型反问用户、让用户确认
const FORBIDDEN = [/stage\s*2/i, /禁止结合附件/, /严禁提及、暗示或关联任何附件/, /no attachment reference/i,
    /sans référence à la pièce jointe/i, /问清楚/, /ask in one sentence/i, /pose la question en une phrase/i];

for (const lang of LANGS) {
    test(`${lang}: every chat's system prompt carries the constraint and correction rules`, () => {
        for (const [kind, prompt] of Object.entries(systemPrompts(lang))) {
            for (const marker of MARKERS[lang]) assert.ok(prompt.includes(marker), `${kind} prompt lacks ${marker}`);
            for (const re of FORBIDDEN) assert.doesNotMatch(prompt, re, `${kind} prompt still has ${re}`);
        }
    });

    test(`${lang}: response strategy keeps rules 1-4 and numbers 1-7 in order`, () => {
        const help = text(lang, 'prompt_help_instruction');
        const numbers = [...help.matchAll(/^(\d)\. /gm)].map(m => Number(m[1]));
        assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7]);
    });
}

test('reader chat still includes the current page notes; lecture and notebook chats do not', () => {
    const p = systemPrompts('zh');
    assert.ok(p.reader.includes('用户笔记: 命题 2.3'));
    assert.ok(!p.lecture.includes('用户笔记'));
    assert.ok(!p.notebook.includes('用户笔记'));
    assert.ok(p.wrong.includes('题目：……'));
});

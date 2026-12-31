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

// 开头一段是用户自己写的，必须与原文一字不差
const OPENINGS = {
    zh: '请根据用户问题给出帮助。回答必须严格基于纯数学：给出严谨的定义、定理与证明，使用规范的数学语言和符号。简洁、准确、数学专业。严禁使用任何比喻、类比或直觉化的形象说法；严禁从物理（如力、能量、运动、场等物理概念或物理直觉）角度进行解释。只就数学本身进行论述。',
    en: 'Help the user based on their question. Answers must be strictly grounded in pure mathematics: give rigorous definitions, theorems, and proofs using formal mathematical language and notation. Be concise, accurate, and mathematically professional. Strictly forbid any metaphors, analogies, or intuitive imagery; strictly forbid explanations from a physics perspective (forces, energy, motion, fields, or physical intuition). Discuss the mathematics itself only.',
    fr: 'Aide l\'utilisateur. Les réponses doivent reposer strictement sur les mathématiques pures : définitions, théorèmes et démonstrations rigoureux, avec un langage et une notation mathématiques formels. Sois concis, précis et professionnel. Interdis strictement toute métaphore, analogie ou image intuitive ; interdis strictement les explications d\'ordre physique (forces, énergie, mouvement, champs ou intuition physique). Traite uniquement des mathématiques elles-mêmes.'
};

// Gemini 改写后新增的“服从禁用要求 / 不反问 / stage 2 执行准则”的标志性字句
const MARKERS = {
    zh: ['4. 严格服从排除与禁用要求', '不得反问用户，也不得请用户确认', '执行准则（必须严格遵守）：',
        '- 若用户在 stage 2 中对先前回答提出禁用或排除某方法的限制'],
    en: ['4. Strictly obey exclusions and prohibitions', 'ask questions back to the user, or ask the user to confirm',
        'Execution rules (must be strictly followed):', '- If the user imposes a restriction disabling or excluding a method in stage 2'],
    fr: ['4. Respect strict des exclusions et interdictions', 'ne posez pas de questions en retour à l\'utilisateur',
        'Règles d\'exécution (à respecter strictement) :', '- Si l\'utilisateur impose au stage 2 une restriction']
};

for (const lang of LANGS) {
    test(`${lang}: the opening paragraph is the user's original text, unchanged`, () => {
        const help = text(lang, 'prompt_help_instruction');
        assert.equal(help.slice(0, help.indexOf('\n\n')), OPENINGS[lang]);
    });

    test(`${lang}: every chat's system prompt carries the prohibition and no-questions rules`, () => {
        for (const [kind, prompt] of Object.entries(systemPrompts(lang))) {
            assert.ok(prompt.includes(OPENINGS[lang]), `${kind} prompt lacks the opening paragraph`);
            for (const marker of MARKERS[lang]) assert.ok(prompt.includes(marker), `${kind} prompt lacks ${marker}`);
        }
    });

    test(`${lang}: response strategy is numbered 1-5 in order`, () => {
        const help = text(lang, 'prompt_help_instruction');
        const numbers = [...help.matchAll(/^(\d)\. /gm)].map(m => Number(m[1]));
        assert.deepEqual(numbers, [1, 2, 3, 4, 5]);
    });
}

test('reader chat still includes the current page notes; lecture and notebook chats do not', () => {
    const p = systemPrompts('zh');
    assert.ok(p.reader.includes('用户笔记: 命题 2.3'));
    assert.ok(!p.lecture.includes('用户笔记'));
    assert.ok(!p.notebook.includes('用户笔记'));
    assert.ok(p.wrong.includes('题目：……'));
});

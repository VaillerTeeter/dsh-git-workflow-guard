import assert from 'node:assert/strict';
import test from 'node:test';

import {
  analyzeAuthorization,
  authorizationStatus,
  latestUserPrompt,
} from '../src/host/authorization.js';

const compareCategories = (left, right) => (left < right ? -1 : 1);
const list = (set) => [...set].toSorted(compareCategories);

test('explicit write triggers map to the correct operation categories', () => {
  assert.deepEqual(list(analyzeAuthorization('提交').allowed), ['commit']);
  const both = analyzeAuthorization('请帮我提交并推送');
  assert.deepEqual(list(both.allowed), ['commit', 'push']);
  assert.deepEqual(list(analyzeAuthorization('push').allowed), ['push']);
  assert.deepEqual(list(analyzeAuthorization('推送一下').allowed), ['push']);
  assert.deepEqual(list(analyzeAuthorization('请创建分支 feat/demo 并提交').allowed), [
    'branch',
    'commit',
  ]);
  assert.deepEqual(list(analyzeAuthorization('切换到 fix/bug 分支').allowed), ['branch']);
  assert.deepEqual(list(analyzeAuthorization('创建 PR').allowed), ['pr']);
  assert.deepEqual(list(analyzeAuthorization('open a pull request').allowed), ['pr']);
  assert.deepEqual(list(analyzeAuthorization('合并这个 PR').allowed), ['merge']);
  assert.deepEqual(list(analyzeAuthorization('merge').allowed), ['merge']);
  assert.deepEqual(list(analyzeAuthorization('直接改 GitHub 上的文件').allowed), ['remoteFile']);
  assert.deepEqual(
    list(analyzeAuthorization('use push_files to update the remote file directly').allowed),
    ['remoteFile'],
  );
});

test('non-trigger completion phrases never authorize a write', () => {
  for (const text of ['改完了', '做好了', '完成了', '写好了', 'already done', 'finished']) {
    const result = analyzeAuthorization(text);
    assert.deepEqual(list(result.allowed), [], text);
    assert.deepEqual(list(result.ambiguous), [], text);
  }
});

test('lifecycle triggers recognize init, remote add, fetch, and baseline switches', () => {
  assert.deepEqual(list(analyzeAuthorization('初始化仓库').allowed), ['init']);
  assert.deepEqual(list(analyzeAuthorization('请初始化 git').allowed), ['init']);
  assert.deepEqual(list(analyzeAuthorization('git init').allowed), ['init']);
  assert.deepEqual(list(analyzeAuthorization('initialize a git repository').allowed), ['init']);
  assert.deepEqual(list(analyzeAuthorization('添加远程 origin').allowed), ['remote']);
  assert.deepEqual(list(analyzeAuthorization('关联 GitHub 远程仓库').allowed), ['remote']);
  assert.deepEqual(list(analyzeAuthorization('add remote origin').allowed), ['remote']);
  assert.deepEqual(list(analyzeAuthorization('fetch').allowed), ['sync']);
  assert.deepEqual(list(analyzeAuthorization('同步远端').allowed), ['sync']);
  assert.deepEqual(list(analyzeAuthorization('拉取远程更新').allowed), ['sync']);
  assert.deepEqual(list(analyzeAuthorization('切回 main').allowed), ['branch']);
  assert.deepEqual(list(analyzeAuthorization('切换到 master').allowed), ['branch']);
  assert.deepEqual(list(analyzeAuthorization('switch to main').allowed), ['branch']);

  const negated = analyzeAuthorization('不要初始化仓库，也别 fetch');
  assert.equal(negated.allowed.size, 0);
  assert.equal(negated.negated.has('init'), true);
  assert.equal(negated.negated.has('sync'), true);
  const meta = analyzeAuthorization('如果我说 git init 会怎么样？');
  assert.equal(meta.allowed.has('init'), false);
  assert.equal(meta.ambiguous.has('init'), true);
});

test('branch rename wording is recognized as branch authorization only', () => {
  for (const phrase of [
    '重命名分支',
    '把 master 改名为 feat/demo',
    '把当前的所有提交都切到一个待提交分支',
    'rename branch master to feat/demo',
  ]) {
    const result = analyzeAuthorization(phrase);
    assert.equal(result.allowed.has('branch'), true, phrase);
    assert.equal(result.allowed.has('prEdit'), false, phrase);
  }
  const negated = analyzeAuthorization('不要重命名分支');
  assert.equal(negated.allowed.has('branch'), false);
  assert.equal(negated.negated.has('branch'), true);
  const meta = analyzeAuthorization('怎么重命名分支？');
  assert.equal(meta.allowed.has('branch'), false);
  assert.equal(meta.ambiguous.has('branch'), true);
});

test('commit-message maintenance wording is recognized as history authorization', () => {
  for (const phrase of [
    '改一下commit',
    '重写历史',
    '修复旧提交',
    'rewrite history to fix old commits',
    'reword commits',
  ]) {
    const result = analyzeAuthorization(phrase);
    assert.equal(result.allowed.has('history'), true, phrase);
    assert.equal(result.allowed.has('branch'), false, phrase);
  }
  const negated = analyzeAuthorization('不要重写历史');
  assert.equal(negated.allowed.has('history'), false);
  assert.equal(negated.negated.has('history'), true);
  const meta = analyzeAuthorization('重写历史有什么风险？');
  assert.equal(meta.allowed.has('history'), false);
  assert.equal(meta.ambiguous.has('history'), true);
});

test('empty master baseline wording is recognized as its own authorization category', () => {
  for (const phrase of [
    '然后3个插件，都建一个，空的master分支，分支上一个空的init提交',
    '创建一个空的 master 分支',
    '空的 init 提交',
    'create an empty master branch with an empty initial commit',
    'empty root commit',
  ]) {
    const result = analyzeAuthorization(phrase);
    assert.equal(result.allowed.has('emptyMaster'), true, phrase);
    assert.equal(result.allowed.has('history'), false, phrase);
  }
  const negated = analyzeAuthorization('不要创建空的 master 分支');
  assert.equal(negated.allowed.has('emptyMaster'), false);
  assert.equal(negated.negated.has('emptyMaster'), true);
  const meta = analyzeAuthorization('怎么创建空的 master 分支？');
  assert.equal(meta.allowed.has('emptyMaster'), false);
  assert.equal(meta.ambiguous.has('emptyMaster'), true);
});

test('rebase and graft wording is recognized as graft authorization', () => {
  for (const phrase of [
    '然后三个插件都做一下rebase，懂我意思吧？嫁接到主分支上那种',
    '把功能分支嫁接到 master',
    'rebase feature onto master',
    'graft commits onto the master branch',
    'reparent feature commits onto main',
  ]) {
    const result = analyzeAuthorization(phrase);
    assert.equal(result.allowed.has('graft'), true, phrase);
    assert.equal(result.allowed.has('history'), false, phrase);
    assert.equal(result.allowed.has('emptyMaster'), false, phrase);
  }
  const negated = analyzeAuthorization('不要 rebase');
  assert.equal(negated.allowed.has('graft'), false);
  assert.equal(negated.negated.has('graft'), true);
  const meta = analyzeAuthorization('rebase 有什么风险？');
  assert.equal(meta.allowed.has('graft'), false);
  assert.equal(meta.ambiguous.has('graft'), true);
});

test('PR wording containing 提交 is not treated as a local commit trigger', () => {
  const pr = analyzeAuthorization('提交这个 PR');
  assert.deepEqual(list(pr.allowed), ['pr']);
  const both = analyzeAuthorization('请创建 PR 然后合并');
  assert.deepEqual(list(both.allowed), ['merge', 'pr']);
  assert.equal(both.allowed.has('commit'), false);
});

test('PR edit/close, review, comment, and issue triggers stay in their own categories', () => {
  assert.deepEqual(list(analyzeAuthorization('修改 PR 标题').allowed), ['prEdit']);
  assert.deepEqual(list(analyzeAuthorization('更新这个 PR 的描述').allowed), ['prEdit']);
  assert.deepEqual(list(analyzeAuthorization('把 PR 标题改成英文').allowed), ['prEdit']);
  assert.deepEqual(list(analyzeAuthorization('update the PR body').allowed), ['prEdit']);
  assert.deepEqual(list(analyzeAuthorization('PR title should be changed').allowed), ['prEdit']);
  assert.deepEqual(list(analyzeAuthorization('关闭 PR').allowed), ['prClose']);
  assert.deepEqual(list(analyzeAuthorization('close this PR').allowed), ['prClose']);
  assert.deepEqual(list(analyzeAuthorization('review 这个 PR').allowed), ['review']);
  assert.deepEqual(list(analyzeAuthorization('评审一下').allowed), ['review']);
  assert.deepEqual(list(analyzeAuthorization('评论这个 PR').allowed), ['comment']);
  assert.deepEqual(list(analyzeAuthorization('回复这条 PR 评论').allowed), ['comment']);
  assert.deepEqual(list(analyzeAuthorization('创建 issue').allowed), ['issue']);
  assert.deepEqual(list(analyzeAuthorization('关闭这个 issue').allowed), ['issue']);
  assert.deepEqual(list(analyzeAuthorization('add a comment to the issue').allowed), [
    'comment',
    'issue',
  ]);

  // Creating a PR is not permission to edit or close it.
  assert.equal(analyzeAuthorization('创建 PR').allowed.has('prEdit'), false);
  assert.equal(analyzeAuthorization('创建 PR').allowed.has('prClose'), false);
  // Closing a PR does not authorize editing its title/body.
  assert.equal(analyzeAuthorization('关闭 PR').allowed.has('prEdit'), false);
  const negated = analyzeAuthorization('不要关闭 PR');
  assert.equal(negated.allowed.has('prClose'), false);
  assert.equal(negated.negated.has('prClose'), true);
  const meta = analyzeAuthorization('怎么评审 PR？');
  assert.equal(meta.allowed.has('review'), false);
  assert.equal(meta.ambiguous.has('review'), true);
});

test('negations do not authorize, including English contractions', () => {
  for (const [text, category] of [
    ['不要提交', 'commit'],
    ['先别 push', 'push'],
    ['不要合并这个 PR', 'merge'],
    ["don't commit yet", 'commit'],
    ['do not push this', 'push'],
    ['never merge that', 'merge'],
  ]) {
    const result = analyzeAuthorization(text);
    assert.equal(result.allowed.has(category), false, text);
    assert.equal(result.negated.has(category), true, text);
  }
  // A positive request after a negated different clause still works.
  const mixed = analyzeAuthorization('不要运行测试，直接提交');
  assert.deepEqual(list(mixed.allowed), ['commit']);
  const clauses = analyzeAuthorization('不要提交这个 PR，只创建 PR');
  assert.equal(clauses.allowed.has('commit'), false);
  assert.equal(clauses.allowed.has('pr'), true);
  // Positive idiomatic "don't forget" / "别忘了".
  assert.deepEqual(list(analyzeAuthorization('别忘了提交').allowed), ['commit']);
  assert.deepEqual(list(analyzeAuthorization("don't forget to commit").allowed), ['commit']);
});

test('questions, rule discussions, and quoted trigger words are ambiguous instead of allowed', () => {
  const ambiguousPrompts = [
    '能提交吗？',
    '可以帮我提交吗',
    '如果我说提交就执行',
    '规则里的 commit 是什么意思',
    '把 commit message 改成英文',
    'commit message 怎么改？',
    '合并冲突怎么解决？',
    'does 提交 count as authorization?',
  ];
  for (const text of ambiguousPrompts) {
    const result = analyzeAuthorization(text);
    assert.equal(result.allowed.size, 0, `should not allow: ${text}`);
    assert.ok(result.ambiguous.size > 0, `should be ambiguous: ${text}`);
  }
  assert.equal(authorizationStatus(analyzeAuthorization('能提交吗？'), ['commit']), 'ambiguous');
  assert.equal(authorizationStatus(analyzeAuthorization('提交'), ['commit']), 'allowed');
  assert.equal(authorizationStatus(analyzeAuthorization('改完了'), ['commit']), 'missing');
});

test('latestUserPrompt selects only the latest original human message', () => {
  const agent = {
    session: {
      deriveMessages() {
        return [
          { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '改完了' }] },
          {
            role: 'assistant',
            source: { kind: 'model' },
            content: [{ type: 'text', text: '请提交' }],
          },
          {
            role: 'user',
            source: { kind: 'plugin', plugin: 'reminder' },
            content: [{ type: 'text', text: '提交' }],
          },
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: '整理后请提交。' }, { type: 'image' }],
          },
        ];
      },
    },
  };
  assert.equal(latestUserPrompt(agent), '整理后请提交。');
  assert.equal(
    latestUserPrompt({
      session: {
        deriveMessages() {
          throw new Error('closed');
        },
      },
    }),
    '',
  );
  assert.equal(latestUserPrompt(null), '');

  const pluginOnly = {
    session: {
      deriveMessages() {
        return [
          { role: 'user', source: { kind: 'plugin' }, content: [{ type: 'text', text: '提交' }] },
        ];
      },
    },
  };
  assert.equal(latestUserPrompt(pluginOnly), '');
  const pluginPrompt = latestUserPrompt(pluginOnly);
  const pluginAuthorization = analyzeAuthorization(pluginPrompt);
  assert.deepEqual(list(pluginAuthorization.allowed), []);
});

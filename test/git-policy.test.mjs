import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { inspectRepository } from '../src/host/git-state.js';
import { evaluateToolCall } from '../src/host/policy.js';

/* eslint-disable max-lines, security/detect-non-literal-fs-filename -- end-to-end policy fixtures
  live in per-test temporary directories. */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');

const auth = (...allowed) => ({
  allowed: new Set(allowed),
  ambiguous: new Set(),
  negated: new Set(),
});
const ambiguous = (...categories) => ({
  allowed: new Set(),
  ambiguous: new Set(categories),
  negated: new Set(),
});
const featureRepo = (overrides = {}) => ({
  ok: true,
  branch: 'feat/demo',
  hasStagedChanges: true,
  ...overrides,
});
const cleanFeatureRepo = () => ({ ok: true, branch: 'feat/demo', hasUncommittedChanges: false });
const dirtyFeatureRepo = () => ({ ok: true, branch: 'feat/demo', hasUncommittedChanges: true });
const unknownCleanRepo = () => ({ ok: true, branch: 'feat/demo' });
const cleanMainRepo = () => ({ ok: true, branch: 'master', hasUncommittedChanges: false });
const dirtyMainRepo = () => ({ ok: true, branch: 'master', hasUncommittedChanges: true });
const missingRepo = () => ({ ok: false, reason: 'not inside a Git repository' });

// eslint-disable-next-line unicorn/prefer-options-parameter -- compact call(command, allowed, options) test helper
function call(command, allowed = [], options = {}) {
  const inspect = Object.hasOwn(options, 'inspectRepository')
    ? options.inspectRepository
    : () => featureRepo();
  return evaluateToolCall(
    {
      name: options.toolName ?? 'pwsh',
      arguments: { command, workdir: options.workdir },
      agent: null,
    },
    {
      authorization: options.auth ?? auth(...allowed),
      baseCwd: options.baseCwd ?? root,
      inspectRepository: inspect,
    },
  );
}

function runGit(args, cwd) {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- integration tests exercise the installed Git CLI
  const result = spawnSync('git', args, {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    timeout: 20_000,
  });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status, 0, `git ${args.join(' ')} failed with ${String(result.status)}`);
}

test('read-only git commands are allowed without authorization', () => {
  for (const command of [
    'git status',
    'git diff',
    'git diff --staged',
    'git log --oneline -5',
    'git show HEAD',
    'git rev-parse HEAD',
    'git branch',
    'git branch -a',
    'git branch -r -v',
    'git branch --show-current',
    'git remote',
    'git remote -v',
    'git stash list',
    'git --version',
    'git status; git log -1',
  ]) {
    assert.equal(call(command).kind, 'allow', command);
  }
});

test('git add is always denied; authorization does not override manual staging', () => {
  for (const allowed of [[], ['commit', 'push', 'branch', 'pr', 'merge', 'remoteFile']]) {
    const result = call('git add README.md', allowed);
    assert.equal(result.kind, 'deny');
    assert.match(result.reason, /NEVER use git add/);
    assert.equal(result.info.code, 'GIT_WORKFLOW_DENIED');
  }
  assert.equal(call('git status; git add README.md; git status').kind, 'deny');
});

test('commit requires commit authorization and rejects bypassing the staged index', () => {
  const missing = call('git commit -m "test: x"', ['push', 'branch']);
  assert.equal(missing.kind, 'deny');
  assert.match(missing.reason, /requires an explicit user instruction/);

  const ask = call('git commit -m "test: x"', [], {
    auth: ambiguous('commit'),
    inspectRepository: () => featureRepo(),
  });
  assert.equal(ask.kind, 'ask');
  assert.ok(ask.displayReason.zh.includes('是否允许'));

  for (const command of [
    'git commit -am "test: x"',
    'git commit -a -m "test: x"',
    'git commit --all -m "test: x"',
    'git commit --include -m "test: x"',
    'git commit --only -m "test: x"',
    'git commit -m "test: x" file.txt',
    'git commit -m "test: x" -- file.txt',
    'git commit --pathspec-from-file=list.txt -m "test: x"',
  ]) {
    const result = call(command, ['commit']);
    assert.equal(result.kind, 'deny', command);
    assert.match(result.reason, /bypass|pathspec|staged index|staging area/, command);
  }
});

test('commit checks the current branch and the real staging area', async () => {
  const tmp = await mkdtemp(path.join(testDir, '.tmp-'));
  try {
    runGit(['init', '-q', '-b', 'master'], tmp);
    runGit(['config', 'user.name', 'Guard Test'], tmp);
    runGit(['config', 'user.email', 'guard@example.invalid'], tmp);
    runGit(['config', 'commit.gpgsign', 'false'], tmp);
    await writeFile(path.join(tmp, 'base.txt'), 'base\n', 'utf8');
    runGit(['add', 'base.txt'], tmp);
    runGit(['commit', '-q', '-m', 'test: initial'], tmp);

    const onMaster = await inspectRepository(tmp, { checkStaged: true });
    assert.equal(onMaster.ok, true);
    assert.equal(onMaster.branch, 'master');
    assert.equal(onMaster.hasStagedChanges, false);

    const deniedMaster = call('git commit -m "test: nope"', ['commit'], {
      workdir: tmp,
      inspectRepository: undefined,
    });
    assert.equal(deniedMaster.kind, 'deny');
    assert.match(deniedMaster.reason, /current branch is "master"/);
    assert.equal(
      call('git switch -c feat/demo', ['commit'], { workdir: tmp, inspectRepository: undefined })
        .kind,
      'allow',
    );

    runGit(['switch', '-q', '-c', 'feat/demo'], tmp);
    const cleanFeature = await inspectRepository(tmp, { checkStaged: true });
    assert.equal(cleanFeature.branch, 'feat/demo');
    assert.equal(cleanFeature.hasStagedChanges, false);

    const empty = call('git commit -m "test: empty"', ['commit'], {
      workdir: tmp,
      inspectRepository: undefined,
    });
    assert.equal(empty.kind, 'deny');
    assert.match(empty.reason, /Staging area is empty\. Please stage files with git add first\./);

    await writeFile(path.join(tmp, 'next.txt'), 'next\n', 'utf8');
    runGit(['add', 'next.txt'], tmp);
    const staged = await inspectRepository(tmp, { checkStaged: true });
    assert.equal(staged.hasStagedChanges, true);
    const allowed = call('git commit -m "test: staged change"', ['commit'], {
      workdir: tmp,
      inspectRepository: undefined,
    });
    assert.equal(allowed.kind, 'allow');

    const pushMaster = call('git push -u origin feat/demo', ['push'], {
      workdir: tmp,
      inspectRepository: () => featureRepo(),
    });
    assert.equal(pushMaster.kind, 'allow');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('branch switching only permits explicit local feature branches', () => {
  assert.equal(call('git switch -c feat/demo', ['branch']).kind, 'allow');
  assert.equal(call('git switch -c fix/a-b_c', ['commit']).kind, 'allow');
  assert.equal(call('git switch --create=chore/ci', ['branch']).kind, 'allow');
  assert.equal(call('git switch feat/existing', ['branch']).kind, 'allow');
  assert.equal(call('git switch main', ['branch']).kind, 'allow');
  assert.equal(call('git switch master', ['commit']).kind, 'allow');
  assert.equal(call('git switch --no-guess main', ['branch']).kind, 'allow');
  assert.equal(call('git switch -c feat/demo').kind, 'deny');
  assert.equal(call('git switch main', ['push']).kind, 'deny');

  const ask = call('git switch -c feat/demo', [], { auth: ambiguous('branch') });
  assert.equal(ask.kind, 'ask');

  for (const command of [
    'git switch feature/demo',
    'git switch release',
    'git switch -c master',
    'git switch -c main',
    'git switch -c feature/demo',
    'git switch -C feat/demo',
    'git switch --detach HEAD',
    'git switch --orphan feat/demo',
    'git switch -c feat/demo --force',
    'git checkout -b feat/demo',
  ]) {
    const allowed = ['branch', 'commit'];
    assert.equal(call(command, allowed).kind, 'deny', command);
  }
});

test('guarded branch rename only allows the current local branch to become a feature branch', () => {
  assert.equal(call('git branch -m feat/renamed', ['branch']).kind, 'allow');
  assert.equal(call('git branch --move fix/renamed', ['branch']).kind, 'allow');
  assert.equal(call('git branch --move=chore/renamed', ['branch']).kind, 'allow');
  assert.equal(call('git branch -m feat/renamed').kind, 'deny');
  assert.equal(call('git branch -m feat/renamed', ['commit']).kind, 'deny');
  assert.equal(call('git branch -m feat/renamed', [], { auth: ambiguous('branch') }).kind, 'ask');

  for (const command of [
    'git branch -M feat/renamed',
    'git branch -m master',
    'git branch -m main',
    'git branch -m feature/demo',
    'git branch -m master feat/renamed',
    'git branch --move old feat/renamed',
    'git branch -m -d',
    'git branch -mfeat/renamed',
    'git branch -d old',
    'git branch -D master',
    'git branch --delete feat/demo',
    'git branch -f feat/demo HEAD',
    'git branch -m feat/demo --force',
    'git --git-dir=C:/other/.git branch -m feat/renamed',
  ]) {
    assert.equal(call(command, ['branch']).kind, 'deny', command);
  }
  const terminal = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { text: 'git branch -m feat/renamed' },
      agent: null,
    },
    { authorization: auth('branch') },
  );
  assert.equal(terminal.kind, 'deny');
  assert.match(terminal.reason, /terminal_send/);
});

test('commit-message maintenance allows only narrow commit-tree plumbing', () => {
  const tree = 'a'.repeat(40);
  const parent = 'b'.repeat(40);
  const message = 'D:/work/messages/initial.txt';
  const treeishExpression = 'HEAD^{tree}';
  assert.equal(call(`git commit-tree ${tree} -F ${message}`, ['history']).kind, 'allow');
  assert.equal(
    call(`git commit-tree ${tree} -p ${parent} -F ${message}`, ['history']).kind,
    'allow',
  );
  assert.equal(call(`git commit-tree ${tree} -F ${message}`, []).kind, 'deny');
  assert.equal(call(`git commit-tree ${tree} -F ${message}`, ['commit']).kind, 'deny');
  assert.equal(
    call(`git commit-tree ${tree} -F ${message}`, [], { auth: ambiguous('history') }).kind,
    'ask',
  );

  for (const command of [
    `git commit-tree ${tree}`,
    `git commit-tree ${tree} -m message`,
    `git commit-tree ${tree} -p ${parent} -p ${parent} -F ${message}`,
    `git commit-tree ${treeishExpression} -F ${message}`,
    `git commit-tree ${tree} -F ${message} --no-gpg-sign`,
    `git commit-tree ${tree} -p ${parent} -F ${message} extra`,
    `git --git-dir=C:/other/.git commit-tree ${tree} -F ${message}`,
    'git rebase -i --root',
    'git reset --hard HEAD~1',
    'git filter-branch --msg-filter cat -- --all',
  ]) {
    assert.equal(call(command, ['history']).kind, 'deny', command);
  }
  const terminal = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { text: `git commit-tree ${tree} -F ${message}` },
      agent: null,
    },
    { authorization: auth('history') },
  );
  assert.equal(terminal.kind, 'deny');
  assert.match(terminal.reason, /terminal_send/);
});

test('update-ref in history maintenance may move only the current clean feature branch with CAS', () => {
  const oldOid = '1'.repeat(40);
  const newOid = '2'.repeat(40);
  const ref = 'refs/heads/feat/demo';
  const command = `git update-ref ${ref} ${newOid} ${oldOid}`;
  assert.equal(call(command, ['history'], { inspectRepository: cleanFeatureRepo }).kind, 'allow');
  assert.equal(call(command, [], { inspectRepository: cleanFeatureRepo }).kind, 'deny');
  assert.equal(call(command, ['commit'], { inspectRepository: cleanFeatureRepo }).kind, 'deny');
  assert.equal(
    call(command, [], { auth: ambiguous('history'), inspectRepository: cleanFeatureRepo }).kind,
    'ask',
  );

  for (const invalid of [
    `git update-ref ${ref} ${newOid}`,
    `git update-ref refs/heads/master ${newOid} ${oldOid}`,
    `git update-ref refs/tags/v1 ${newOid} ${oldOid}`,
    `git update-ref ${ref} not-an-oid ${oldOid}`,
    `git update-ref -m reason ${ref} ${newOid} ${oldOid}`,
    `git update-ref ${ref} ${newOid} ${oldOid} extra`,
    `git --git-dir=C:/other/.git update-ref ${ref} ${newOid} ${oldOid}`,
  ]) {
    assert.equal(
      call(invalid, ['history'], { inspectRepository: cleanFeatureRepo }).kind,
      'deny',
      invalid,
    );
  }
  assert.equal(call(command, ['history'], { inspectRepository: dirtyFeatureRepo }).kind, 'deny');
  assert.equal(call(command, ['history'], { inspectRepository: unknownCleanRepo }).kind, 'deny');
  assert.equal(call(command, ['history'], { inspectRepository: cleanMainRepo }).kind, 'deny');
  const terminal = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { text: command },
      agent: null,
    },
    { authorization: auth('history') },
  );
  assert.equal(terminal.kind, 'deny');
  assert.match(terminal.reason, /terminal_send/);
});

test('graft authorization allows bounded history plumbing and preserves dirty feature worktrees', () => {
  const tree = 'a'.repeat(40);
  const parent = 'b'.repeat(40);
  const oldOid = '1'.repeat(40);
  const newOid = '2'.repeat(40);
  const ref = 'refs/heads/feat/demo';
  const message = 'D:/work/messages/rebase.txt';
  const create = `git commit-tree ${tree} -p ${parent} -F ${message}`;
  const move = `git update-ref ${ref} ${newOid} ${oldOid}`;

  assert.equal(call(create, ['graft']).kind, 'allow');
  assert.equal(call(create, []).kind, 'deny');
  assert.equal(call(create, [], { auth: ambiguous('graft') }).kind, 'ask');
  assert.equal(
    call(`git commit-tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904 -F ${message}`, ['graft']).kind,
    'deny',
  );
  assert.equal(call(move, ['graft'], { inspectRepository: dirtyFeatureRepo }).kind, 'allow');
  assert.equal(call(move, ['history'], { inspectRepository: dirtyFeatureRepo }).kind, 'deny');
  assert.equal(call(move, [], { inspectRepository: dirtyFeatureRepo }).kind, 'deny');
  assert.equal(
    call(move, [], { auth: ambiguous('graft'), inspectRepository: dirtyFeatureRepo }).kind,
    'ask',
  );
  assert.equal(call(move, ['graft'], { inspectRepository: dirtyMainRepo }).kind, 'deny');
  assert.equal(call(move, ['graft'], { inspectRepository: missingRepo }).kind, 'deny');
  assert.equal(
    call(`git update-ref refs/heads/master ${newOid} ${oldOid}`, ['graft'], {
      inspectRepository: dirtyFeatureRepo,
    }).kind,
    'deny',
  );
  assert.equal(
    call(`git update-ref ${ref} ${newOid}`, ['graft'], { inspectRepository: dirtyFeatureRepo })
      .kind,
    'deny',
  );
});

test('empty master baseline allows only canonical empty-tree commit-tree with emptyMaster authorization', () => {
  const emptySha1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const emptySha256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';
  const parent = 'b'.repeat(40);
  const message = 'D:/work/messages/empty-master.txt';
  assert.equal(call(`git commit-tree ${emptySha1} -F ${message}`, ['emptyMaster']).kind, 'allow');
  assert.equal(call(`git commit-tree ${emptySha256} -F ${message}`, ['emptyMaster']).kind, 'allow');
  assert.equal(call(`git commit-tree ${emptySha1} -F ${message}`, ['history']).kind, 'allow');
  assert.equal(call(`git commit-tree ${emptySha1} -F ${message}`, []).kind, 'deny');
  assert.equal(call(`git commit-tree ${emptySha1} -F ${message}`, ['commit']).kind, 'deny');
  assert.equal(
    call(`git commit-tree ${emptySha1} -F ${message}`, [], { auth: ambiguous('emptyMaster') }).kind,
    'ask',
  );
  assert.equal(
    call(`git commit-tree ${emptySha1} -p ${parent} -F ${message}`, ['emptyMaster']).kind,
    'deny',
  );
  assert.equal(
    call(`git commit-tree ${'a'.repeat(40)} -F ${message}`, ['emptyMaster']).kind,
    'deny',
  );
  assert.equal(call(`git commit-tree ${emptySha1} -m message`, ['emptyMaster']).kind, 'deny');
  assert.equal(
    call(`git --git-dir=C:/other/.git commit-tree ${emptySha1} -F ${message}`, ['emptyMaster'])
      .kind,
    'deny',
  );
});

test('empty master baseline update-ref creates only refs/heads/master from a zero old oid on a feature branch', () => {
  const newOid = '2'.repeat(40);
  const zeros = '0'.repeat(40);
  const oldOid = '1'.repeat(40);
  const command = `git update-ref refs/heads/master ${newOid} ${zeros}`;
  assert.equal(
    call(command, ['emptyMaster'], { inspectRepository: cleanFeatureRepo }).kind,
    'allow',
  );
  assert.equal(call(command, [], { inspectRepository: cleanFeatureRepo }).kind, 'deny');
  assert.equal(call(command, ['history'], { inspectRepository: cleanFeatureRepo }).kind, 'deny');
  assert.equal(call(command, ['commit'], { inspectRepository: cleanFeatureRepo }).kind, 'deny');
  assert.equal(
    call(command, [], { auth: ambiguous('emptyMaster'), inspectRepository: cleanFeatureRepo }).kind,
    'ask',
  );
  for (const invalid of [
    `git update-ref refs/heads/master ${newOid}`,
    `git update-ref refs/heads/main ${newOid} ${zeros}`,
    `git update-ref refs/heads/master ${newOid} ${oldOid}`,
    `git update-ref refs/heads/master ${zeros} ${zeros}`,
    `git update-ref -m reason refs/heads/master ${newOid} ${zeros}`,
    `git update-ref refs/tags/master ${newOid} ${zeros}`,
    `git update-ref refs/heads/master ${newOid} ${zeros} extra`,
    `git --git-dir=C:/other/.git update-ref refs/heads/master ${newOid} ${zeros}`,
  ]) {
    assert.equal(
      call(invalid, ['emptyMaster'], { inspectRepository: cleanFeatureRepo }).kind,
      'deny',
      invalid,
    );
  }
  // Creating a new ref never touches the working tree or index, so tracked edits are harmless.
  assert.equal(
    call(command, ['emptyMaster'], { inspectRepository: dirtyFeatureRepo }).kind,
    'allow',
  );
  assert.equal(call(command, ['emptyMaster'], { inspectRepository: missingRepo }).kind, 'deny');
  assert.equal(call(command, ['emptyMaster'], { inspectRepository: cleanMainRepo }).kind, 'deny');
  const terminal = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { text: command },
      agent: null,
    },
    { authorization: auth('emptyMaster') },
  );
  assert.equal(terminal.kind, 'deny');
  assert.match(terminal.reason, /terminal_send/);
});

test('lifecycle exceptions require their own explicit triggers and stay narrowly scoped', () => {
  assert.equal(call('git init', ['init']).kind, 'allow');
  assert.equal(call('git init -q', ['init']).kind, 'allow');
  assert.equal(call('git init -b main', ['init']).kind, 'allow');
  assert.equal(call('git init --initial-branch=main', ['init']).kind, 'allow');
  assert.equal(call('git init --bare', ['init']).kind, 'allow');
  assert.equal(call('git init new-project', ['init']).kind, 'allow');
  assert.equal(call('git init', []).kind, 'deny');
  assert.equal(call('git init', ['commit', 'branch']).kind, 'deny');
  assert.equal(call('git init --separate-git-dir=C:/other', ['init']).kind, 'deny');
  assert.equal(call('git init --template nasty', ['init']).kind, 'deny');
  assert.equal(call('git --git-dir=C:/other/.git init', ['init']).kind, 'deny');
  assert.equal(call('git init', [], { auth: ambiguous('init') }).kind, 'ask');

  const url = 'https://github.com/VaillerTeeter/example.git';
  assert.equal(call(`git remote add origin ${url}`, ['remote']).kind, 'allow');
  assert.equal(call(`git remote add upstream ${url}`, ['remote']).kind, 'allow');
  assert.equal(call(`git remote add origin ${url}`, []).kind, 'deny');
  assert.equal(call(`git remote add origin ${url}`, ['commit', 'push']).kind, 'deny');
  assert.equal(call(`git remote add -f origin ${url}`, ['remote']).kind, 'deny');
  assert.equal(call(`git remote set-url origin ${url}`, ['remote']).kind, 'deny');
  assert.equal(call('git remote remove origin', ['remote']).kind, 'deny');
  assert.equal(call(`git remote add origin ${url}`, [], { auth: ambiguous('remote') }).kind, 'ask');

  assert.equal(call('git fetch', ['sync']).kind, 'allow');
  assert.equal(call('git fetch origin', ['sync']).kind, 'allow');
  assert.equal(call('git fetch --all --prune', ['sync']).kind, 'allow');
  assert.equal(call('git fetch', []).kind, 'deny');
  assert.equal(call('git fetch', ['push', 'pull']).kind, 'deny');
  assert.equal(call('git fetch', [], { auth: ambiguous('sync') }).kind, 'ask');
  assert.equal(call('git fetch --upload-pack=evil', ['sync']).kind, 'deny');
  assert.equal(call('git --git-dir=C:/other/.git fetch', ['sync']).kind, 'deny');
  assert.equal(call('git pull', ['sync', 'remote', 'init']).kind, 'deny');
});

test('first commit is allowed on an unborn default branch, later commits need a feature branch', async () => {
  const tmp = await mkdtemp(path.join(testDir, '.tmp-'));
  try {
    runGit(['init', '-q', '-b', 'main'], tmp);
    runGit(['config', 'user.name', 'Guard Test'], tmp);
    runGit(['config', 'user.email', 'guard@example.invalid'], tmp);
    runGit(['config', 'commit.gpgsign', 'false'], tmp);
    await writeFile(path.join(tmp, 'README.md'), 'initial\n', 'utf8');
    runGit(['add', 'README.md'], tmp);

    const unborn = await inspectRepository(tmp, { checkStaged: true, checkHead: true });
    assert.equal(unborn.ok, true);
    assert.equal(unborn.branch, 'main');
    assert.equal(unborn.hasCommits, false);
    assert.equal(unborn.hasStagedChanges, true);
    const first = call('git commit -m "Initial commit"', ['commit'], {
      workdir: tmp,
      inspectRepository: undefined,
    });
    assert.equal(first.kind, 'allow');

    runGit(['commit', '-q', '-m', 'Initial commit'], tmp);
    const born = await inspectRepository(tmp, { checkHead: true });
    assert.equal(born.hasCommits, true);
    const second = call('git commit -m "second"', ['commit'], {
      workdir: tmp,
      inspectRepository: undefined,
    });
    assert.equal(second.kind, 'deny');
    assert.match(second.reason, /current branch is "main"/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

// eslint-disable-next-line max-lines-per-function -- exhaustive push policy assertions in one scenario
test('push enforces authorization, feature branch, no force, and protected refs', () => {
  assert.equal(
    call('git push', [], { auth: auth('push'), inspectRepository: () => featureRepo() }).kind,
    'allow',
  );
  assert.equal(
    call('git push -u origin feat/demo', ['push'], { inspectRepository: () => featureRepo() }).kind,
    'allow',
  );
  assert.equal(
    call('git push origin fix/bug', ['push'], { inspectRepository: () => featureRepo() }).kind,
    'allow',
  );

  const missing = call('git push -u origin feat/demo', ['commit']);
  assert.equal(missing.kind, 'deny');
  assert.match(missing.reason, /requires an explicit user instruction/);
  const ask = call('git push', [], {
    auth: ambiguous('push'),
    inspectRepository: () => featureRepo(),
  });
  assert.equal(ask.kind, 'ask');

  for (const command of [
    'git push --force origin feat/demo',
    'git push -f origin feat/demo',
    'git push --force-with-lease origin feat/demo',
    'git push --force-if-includes origin feat/demo',
    'git push origin +feat/demo',
    'git push -uf origin feat/demo',
  ]) {
    const result = call(command, ['push'], { inspectRepository: () => featureRepo() });
    assert.equal(result.kind, 'deny', command);
    assert.match(result.reason, /never force push/, command);
  }

  for (const command of [
    'git push origin master',
    'git push origin main',
    'git push origin HEAD:main',
    'git push origin feat/demo:refs/heads/master',
    'git push origin :master',
  ]) {
    const result = call(command, ['push'], { inspectRepository: () => featureRepo() });
    assert.equal(result.kind, 'deny', command);
    assert.match(result.reason, /never push to master or main/, command);
  }

  for (const command of [
    'git push --delete origin feat/demo',
    'git push -d origin feat/demo',
    'git push --all origin',
    'git push --mirror origin',
    'git push --tags origin',
  ]) {
    assert.equal(
      call(command, ['push'], { inspectRepository: () => featureRepo() }).kind,
      'deny',
      command,
    );
  }

  const master = call('git push -u origin feat/demo', ['push'], {
    inspectRepository: () => featureRepo({ branch: 'master' }),
  });
  assert.equal(master.kind, 'deny');
  assert.match(master.reason, /only a feature branch/);
});

test('only the documented git writes are allowed; all other subcommands fail closed', () => {
  const all = ['commit', 'push', 'branch', 'pr', 'merge', 'remoteFile'];
  for (const command of [
    'git pull',
    'git clone https://example.invalid/repo.git',
    'git merge feat/demo',
    'git rebase master',
    'git cherry-pick abc',
    'git revert abc',
    'git reset --hard',
    'git restore file',
    'git rm file',
    'git mv a b',
    'git tag v1',
    'git tag -d v1',
    'git branch -d old',
    'git branch -m old new',
    'git remote add origin https://example.invalid/repo.git',
    'git remote set-url origin x',
    'git stash',
    'git stash pop',
    'git stash drop',
    'git stash apply',
    'git checkout .',
    'git config user.name x',
    'git clean -fd',
    'git am patch',
    'git apply patch',
    'git unknown-subcommand',
  ]) {
    const result = call(command, all);
    assert.equal(result.kind, 'deny', command);
  }
  assert.equal(call('git --git-dir=C:/other/.git commit -m "test: x"', ['commit']).kind, 'deny');
  assert.equal(call('git -c color.ui=false commit -m "test: x"', ['commit']).kind, 'allow');
});

test('multi-command shells, workdir, cd, and -C resolve each write against its repository', () => {
  let seen = null;
  const inspect = (cwd, options) => {
    seen = { cwd, options };
    return featureRepo();
  };
  assert.equal(
    call('git status; git commit -m "test: x"', ['commit'], { inspectRepository: inspect }).kind,
    'allow',
  );
  assert.equal(seen.options.checkStaged, true);

  const base = path.resolve(root, 'test');
  call('git -C sub commit -m "test: x"', ['commit'], { baseCwd: base, inspectRepository: inspect });
  assert.equal(seen.cwd, path.resolve(base, 'sub'));

  call('cd sub; git commit -m "test: x"', ['commit'], {
    baseCwd: base,
    inspectRepository: inspect,
  });
  assert.equal(seen.cwd, path.resolve(base, 'sub'));

  assert.equal(
    call('git status; git commit -m "test: x"', ['push'], { inspectRepository: inspect }).kind,
    'deny',
  );
  assert.equal(call('Write-Output "git commit -m x"', ['commit']).kind, 'allow');
});

test('persistent terminal writes are blocked while terminal reads remain allowed', () => {
  const denied = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { sessionId: 't1', text: 'git push --force origin feat/demo' },
    },
    { authorization: auth('push'), baseCwd: root, inspectRepository: () => featureRepo() },
  );
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /terminal_send/);

  const add = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { sessionId: 't1', text: 'git add README.md' },
    },
    { authorization: auth('commit'), baseCwd: root, inspectRepository: () => featureRepo() },
  );
  assert.equal(add.kind, 'deny');
  assert.match(add.reason, /NEVER use git add/);

  const read = evaluateToolCall(
    {
      name: 'terminal_send',
      arguments: { sessionId: 't1', text: 'git status' },
    },
    { authorization: auth(), baseCwd: root, inspectRepository: () => featureRepo() },
  );
  assert.equal(read.kind, 'allow');
});

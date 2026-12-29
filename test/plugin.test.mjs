import assert from 'node:assert/strict';
import test from 'node:test';

import { POLICY_ERROR, apply, inject } from '../src/index.js';

const repoCwd = 'D:/work/插件/background-skin';
const noop = () => null;
const next = () => ({ kind: 'allow' });

function createHarness() {
  const labels = [];
  const sections = [];
  const guards = [];
  const listeners = [];
  const ctx = {
    effect(callback, label) {
      labels.push(label);
      return callback();
    },
    on(event, listener) {
      listeners.push({ event, listener });
      return noop;
    },
    systemPrompt: {
      section(config) {
        sections.push(config);
        return noop;
      },
    },
    tools: {
      guard(guard) {
        guards.push(guard);
        return noop;
      },
    },
    workingDirectory: {
      get(session) {
        return session.header.cwd;
      },
    },
  };
  return { ctx, labels, sections, guards, listeners };
}

function execution(command, userText, options = {}) {
  return {
    name: options.name ?? 'pwsh',
    arguments: options.arguments ?? { command, workdir: repoCwd },
    agent: {
      session: {
        header: { cwd: repoCwd },
        deriveMessages() {
          return [
            { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: userText }] },
          ];
        },
      },
    },
  };
}

test('apply registers the global prompt, pre-execute approval gate, and monotonic guard', () => {
  assert.deepEqual(inject, ['tools', 'systemPrompt', 'workingDirectory']);
  const harness = createHarness();
  apply(harness.ctx);

  assert.deepEqual(harness.labels, [
    'dsh-git-workflow-guard: rules prompt',
    'dsh-git-workflow-guard: write approvals',
    'dsh-git-workflow-guard: tool guard',
  ]);
  assert.equal(harness.sections.length, 1);
  const [section] = harness.sections;
  assert.equal(section.name, 'local:git-workflow-rules');
  assert.equal(section.order, 145);
  assert.equal(section.interpolate, false);
  assert.match(section.text, /NEVER run git add/);
  assert.match(section.text, /mcp__github__merge_pull_request/);
  assert.match(section.text, /mcp__github__update_pull_request/);
  assert.match(section.text, /fresh interactive approval prompt/);
  assert.match(section.text, /at most 100 characters/);
  assert.match(section.text, /改完了 \/ 做好了 \/ 完成了 \/ 写好了/);
  assert.equal(harness.guards.length, 1);
  assert.equal(harness.listeners.length, 1);
  assert.equal(harness.listeners[0].event, 'tools/pre-execute');
  assert.equal(POLICY_ERROR.code, 'GIT_WORKFLOW_DENIED');
});

test('the installed guard denies unapproved writes and reads before dispatch', () => {
  const harness = createHarness();
  apply(harness.ctx);
  const [guard] = harness.guards;

  assert.equal(guard(execution('git status', '改完了')), undefined);
  assert.equal(
    guard(
      execution('mcp__github__get_me', '改完了', { name: 'mcp__github__get_me', arguments: {} }),
    ),
    undefined,
  );

  const add = guard(execution('git add README.md', '提交'));
  assert.equal(add.info.code, 'GIT_WORKFLOW_DENIED');
  assert.match(add.reason, /NEVER use git add/);

  const commit = guard(execution('git commit -m "test: x"', '提交'));
  assert.match(
    commit.reason,
    /Staging area is empty|could not verify|never commit directly to master\/main/i,
  );

  const mcpDelete = guard(
    execution('', '提交', { name: 'mcp__github__delete_file', arguments: {} }),
  );
  assert.match(mcpDelete.reason, /not permitted by the MCP operation map/);

  const ghWrite = guard(execution('gh pr create --title x', '提交'));
  assert.match(ghWrite.reason, /gh CLI is strictly read-only/);
});

test('pre-execute returns deny for blocked calls, ask for ambiguous triggers, and delegates allowed calls', async () => {
  const harness = createHarness();
  apply(harness.ctx);
  const pre = harness.listeners[0].listener;

  const read = await pre(execution('git status', '改完了'), next);
  assert.deepEqual(read, { kind: 'allow' });

  const denied = await pre(execution('git add README.md', '提交'), next);
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'GIT_WORKFLOW_DENIED');

  const ask = await pre(execution('git commit -m "test: x"', '能提交吗？'), next);
  assert.equal(ask.kind, 'ask');
  assert.match(ask.reason, /ambiguous about authorization/);
  assert.match(ask.displayReason.en, /Allow this git commit/);
  assert.match(ask.displayReason.zh, /git commit 提交/);

  const mcpAsk = await pre(
    execution('', '要创建 PR 吗？', { name: 'mcp__github__create_pull_request', arguments: {} }),
    next,
  );
  assert.equal(mcpAsk.kind, 'ask');
  assert.match(mcpAsk.displayReason.zh, /创建 PR/);

  const validPr = {
    owner: 'o',
    repo: 'r',
    title: 'Add feature',
    body: 'Summary',
    head: 'feat/demo',
    base: 'master',
  };
  const mcpAllowed = await pre(
    execution('', '创建 PR', { name: 'mcp__github__create_pull_request', arguments: validPr }),
    next,
  );
  assert.equal(mcpAllowed.kind, 'ask');
  assert.match(mcpAllowed.reason, /fresh interactive confirmation/);
  assert.match(mcpAllowed.displayReason.zh, /创建 PR/);
  const mcpBlocked = await pre(
    execution('', '创建 PR', {
      name: 'mcp__github__create_pull_request',
      arguments: { ...validPr, head: 'master' },
    }),
    next,
  );
  assert.equal(mcpBlocked.kind, 'deny');
  assert.match(mcpBlocked.reason, /head must not be master\/main/);
});

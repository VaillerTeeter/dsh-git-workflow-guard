import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateToolCall } from '../src/host/policy.js';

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
const ALL = [
  'commit',
  'push',
  'branch',
  'pr',
  'prEdit',
  'prClose',
  'merge',
  'review',
  'comment',
  'issue',
  'remoteFile',
  'init',
  'remote',
  'sync',
];
const VALID_PR = {
  owner: 'VaillerTeeter',
  repo: 'example',
  title: 'Add feature',
  body: 'Summary\n\nChanges\n\nVerification\n\nRisks',
  head: 'feat/demo',
  base: 'master',
};

function mcp(tool, authorization, args = {}) {
  return evaluateToolCall(
    { name: `mcp__github__${tool}`, arguments: args, agent: null },
    { authorization },
  );
}

test('GitHub MCP read tools and on-demand loader are allowed without write authorization', () => {
  for (const tool of [
    'load_tools',
    'get_me',
    'get_commit',
    'get_file_contents',
    'get_latest_release',
    'list_branches',
    'list_commits',
    'list_issues',
    'list_pull_requests',
    'list_tags',
    'search_code',
    'search_issues',
    'search_pull_requests',
    'search_repositories',
    'search_users',
    'issue_read',
    'pull_request_read',
    'run_secret_scanning',
    'ui_get',
  ]) {
    assert.equal(mcp(tool, auth()).kind, 'allow', tool);
  }
});

test('every mapped GitHub MCP write needs its trigger and then returns an approval prompt', () => {
  const allowedCases = [
    ['create_branch', 'branch'],
    ['create_branch', 'commit'],
    ['create_pull_request', 'pr'],
    ['merge_pull_request', 'merge'],
    ['push_files', 'remoteFile'],
    ['create_or_update_file', 'remoteFile'],
    ['update_pull_request', 'prEdit'],
    ['pull_request_review_write', 'review'],
    ['add_comment_to_pending_review', 'review'],
    ['add_comment_to_pending_review', 'comment'],
    ['add_reply_to_pull_request_comment', 'comment'],
    ['add_reply_to_pull_request_comment', 'review'],
    ['add_issue_comment', 'comment'],
    ['update_issue_comment', 'comment'],
    ['issue_write', 'issue'],
    ['sub_issue_write', 'issue'],
    ['update_issue_status', 'issue'],
  ];
  for (const [tool, category] of allowedCases) {
    const args = tool === 'create_pull_request' ? VALID_PR : {};
    const missing = mcp(tool, auth(), args);
    assert.equal(missing.kind, 'deny', `${tool} without auth`);
    const allowed = mcp(tool, auth(category), args);
    assert.equal(allowed.kind, 'ask', `${tool} with ${category}`);
    assert.match(allowed.reason, /fresh interactive confirmation/, tool);
    assert.match(allowed.displayReason.en, /Allow this .*GitHub MCP/, tool);
    assert.match(allowed.displayReason.zh, /是否允许本次/, tool);
  }
});

test('authorization categories remain isolated and do not cross-authorize MCP writes', () => {
  for (const category of ['commit', 'push', 'merge', 'pr', 'branch']) {
    assert.equal(
      mcp('push_files', auth(category)).kind,
      'deny',
      `push_files with only ${category}`,
    );
    assert.equal(
      mcp('create_or_update_file', auth(category)).kind,
      'deny',
      `create_or_update_file with only ${category}`,
    );
  }
  assert.equal(mcp('create_pull_request', auth('commit'), VALID_PR).kind, 'deny');
  assert.equal(mcp('merge_pull_request', auth('pr')).kind, 'deny');
  assert.equal(mcp('update_pull_request', auth('pr')).kind, 'deny');
  assert.equal(mcp('update_pull_request', auth('prClose')).kind, 'deny');
  assert.equal(mcp('pull_request_review_write', auth('comment')).kind, 'deny');
  assert.equal(mcp('issue_write', auth('comment')).kind, 'deny');
  assert.equal(mcp('add_issue_comment', auth('issue')).kind, 'deny');
  assert.equal(mcp('update_issue_status', auth('review')).kind, 'deny');
});

test('create_pull_request validates head/base/title/body before asking for confirmation', () => {
  assert.equal(mcp('create_pull_request', auth('pr'), VALID_PR).kind, 'ask');
  for (const head of ['master', 'main', 'owner:master', 'owner:main', 'refs/heads/master']) {
    const result = mcp('create_pull_request', auth('pr'), { ...VALID_PR, head });
    assert.equal(result.kind, 'deny', `head=${head}`);
    assert.match(result.reason, /head must not be master\/main/, `head=${head}`);
  }
  const same = mcp('create_pull_request', auth('pr'), {
    ...VALID_PR,
    head: 'feature/same',
    base: 'feature/same',
  });
  assert.equal(same.kind, 'deny');
  assert.match(same.reason, /base and head must differ/);
  // Same branch name in a different repository (fork owner prefix) is not the same ref.
  const fork = mcp('create_pull_request', auth('pr'), {
    ...VALID_PR,
    owner: 'upstream',
    head: 'contributor:feature/same',
    base: 'feature/same',
  });
  assert.equal(fork.kind, 'ask');
  for (const patch of [
    { title: '' },
    { title: ' '.repeat(3) },
    { body: '' },
    { body: '  \n ' },
    { body: undefined },
    { head: '' },
    { base: '' },
  ]) {
    const result = mcp('create_pull_request', auth('pr'), { ...VALID_PR, ...patch });
    assert.equal(result.kind, 'deny', JSON.stringify(patch));
    assert.match(result.reason, /create_pull_request requires/, JSON.stringify(patch));
  }
});

test('update_pull_request edits use prEdit, while state=closed additionally needs prClose', () => {
  const edit = { owner: 'o', repo: 'r', pullNumber: 7, title: 'New title' };
  const close = { owner: 'o', repo: 'r', pullNumber: 7, state: 'closed' };
  const reopen = { owner: 'o', repo: 'r', pullNumber: 7, state: 'open' };
  assert.equal(mcp('update_pull_request', auth('prEdit'), edit).kind, 'ask');
  assert.equal(mcp('update_pull_request', auth('prEdit'), reopen).kind, 'ask');
  assert.equal(mcp('update_pull_request', auth('prClose'), reopen).kind, 'deny');

  const noCloseAuth = mcp('update_pull_request', auth('prEdit'), close);
  assert.equal(noCloseAuth.kind, 'deny');
  assert.match(noCloseAuth.reason, /requires an explicit user instruction/);
  const closeOnly = mcp('update_pull_request', auth('prClose'), close);
  assert.equal(closeOnly.kind, 'ask');
  assert.match(closeOnly.reason, /fresh interactive confirmation/);
  assert.match(closeOnly.displayReason.en, /close PR/);
  assert.equal(mcp('update_pull_request', auth('prEdit', 'prClose'), close).kind, 'ask');
});

test('ambiguous mentions ask about the ambiguity; missing authorization denies', () => {
  const ask = mcp('create_pull_request', ambiguous('pr'), VALID_PR);
  assert.equal(ask.kind, 'ask');
  assert.match(ask.reason, /ambiguous about authorization/);
  assert.match(ask.displayReason.en, /Allow this GitHub MCP create_pull_request/);
  assert.match(ask.displayReason.zh, /GitHub MCP 创建 PR/);

  const deny = mcp('create_pull_request', auth(), VALID_PR);
  assert.equal(deny.kind, 'deny');
  assert.equal(deny.info.code, 'GIT_WORKFLOW_DENIED');
});

test('GitHub MCP write tools outside the map stay blocked even with every trigger', () => {
  for (const tool of [
    'create_repository',
    'delete_file',
    'fork_repository',
    'request_copilot_review',
    'update_pull_request_branch',
    'some_future_write_tool',
  ]) {
    const result = mcp(tool, auth(...ALL));
    assert.equal(result.kind, 'deny', tool);
    assert.match(result.reason, /not permitted by the MCP operation map/, tool);
  }
});

test('non-GitHub MCP servers and ordinary tools are not governed by this guard', () => {
  assert.equal(mcp('get_me', auth()).kind, 'allow');
  const other = evaluateToolCall(
    { name: 'mcp__other__delete_everything', arguments: {} },
    { authorization: auth() },
  );
  assert.equal(other.kind, 'allow');
  const readArguments = {
    // eslint-disable-next-line camelcase -- external read tool argument uses snake_case
    file_path: 'README.md',
  };
  const read = evaluateToolCall(
    { name: 'read', arguments: readArguments },
    { authorization: auth() },
  );
  assert.equal(read.kind, 'allow');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateToolCall } from '../src/host/policy.js';

const auth = (...allowed) => ({ allowed: new Set(allowed), ambiguous: new Set(), negated: new Set() });
const ambiguous = (...categories) => ({ allowed: new Set(), ambiguous: new Set(categories), negated: new Set() });

function mcp(tool, authorization) {
  return evaluateToolCall({ name: `mcp__github__${tool}`, arguments: {}, agent: null }, { authorization });
}

test('GitHub MCP read tools and on-demand loader are allowed without write authorization', () => {
  for (const tool of [
    'load_tools', 'get_me', 'get_commit', 'get_file_contents', 'get_latest_release',
    'list_branches', 'list_commits', 'list_issues', 'list_pull_requests', 'list_tags',
    'search_code', 'search_issues', 'search_pull_requests', 'search_repositories', 'search_users',
    'issue_read', 'pull_request_read', 'run_secret_scanning', 'ui_get',
  ]) {
    assert.equal(mcp(tool, auth()).kind, 'allow', tool);
  }
});

test('the five mapped GitHub MCP writes require their matching explicit trigger', () => {
  const allowedCases = [
    ['create_branch', 'branch'], ['create_branch', 'commit'],
    ['create_pull_request', 'pr'], ['merge_pull_request', 'merge'],
    ['push_files', 'remoteFile'], ['create_or_update_file', 'remoteFile'],
  ];
  for (const [tool, category] of allowedCases) {
    assert.equal(mcp(tool, auth()).kind, 'deny', `${tool} without auth`);
    assert.equal(mcp(tool, auth(category)).kind, 'allow', `${tool} with ${category}`);
  }

  // Ordinary commit/push/merge authorization never grants a direct remote file write.
  for (const category of ['commit', 'push', 'merge', 'pr', 'branch']) {
    assert.equal(mcp('push_files', auth(category)).kind, 'deny', `push_files with only ${category}`);
    assert.equal(mcp('create_or_update_file', auth(category)).kind, 'deny', `create_or_update_file with only ${category}`);
  }
  // commit authorization can create a remote branch, but branch-only auth cannot authorize a PR/merge.
  assert.equal(mcp('create_pull_request', auth('commit')).kind, 'deny');
  assert.equal(mcp('merge_pull_request', auth('pr')).kind, 'deny');
});

test('ambiguous mentions ask for confirmation and missing authorization denies', () => {
  const ask = mcp('create_pull_request', ambiguous('pr'));
  assert.equal(ask.kind, 'ask');
  assert.match(ask.reason, /ambiguous/);
  assert.match(ask.displayReason.en, /Allow this GitHub MCP create_pull_request/);
  assert.match(ask.displayReason.zh, /创建 PR/);

  const deny = mcp('create_pull_request', auth());
  assert.equal(deny.kind, 'deny');
  assert.equal(deny.info.code, 'GIT_WORKFLOW_DENIED');
});

test('GitHub MCP write tools outside the operation map stay blocked even with every trigger', () => {
  const all = auth('commit', 'push', 'branch', 'pr', 'merge', 'remoteFile');
  for (const tool of [
    'add_comment_to_pending_review', 'add_issue_comment', 'add_reply_to_pull_request_comment',
    'create_repository', 'delete_file', 'fork_repository', 'issue_write',
    'pull_request_review_write', 'request_copilot_review', 'sub_issue_write',
    'update_issue_comment', 'update_issue_status', 'update_pull_request', 'update_pull_request_branch',
    'some_future_write_tool',
  ]) {
    const result = mcp(tool, all);
    assert.equal(result.kind, 'deny', tool);
    assert.match(result.reason, /not permitted by the MCP operation map/, tool);
  }
});

test('non-GitHub MCP servers and ordinary tools are not governed by this guard', () => {
  assert.equal(mcp('get_me', auth()).kind, 'allow');
  const other = evaluateToolCall({ name: 'mcp__other__delete_everything', arguments: {} }, { authorization: auth() });
  assert.equal(other.kind, 'allow');
  const read = evaluateToolCall({ name: 'read', arguments: { file_path: 'README.md' } }, { authorization: auth() });
  assert.equal(read.kind, 'allow');
});

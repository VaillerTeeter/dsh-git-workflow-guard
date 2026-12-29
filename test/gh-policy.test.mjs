import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateToolCall } from '../src/host/policy.js';

const auth = (...allowed) => ({
  allowed: new Set(allowed),
  ambiguous: new Set(),
  negated: new Set(),
});

function run(command, allowed = []) {
  return evaluateToolCall(
    {
      name: 'pwsh',
      arguments: { command },
      agent: null,
    },
    { authorization: auth(...allowed), baseCwd: process.cwd() },
  );
}

test('gh CLI read-only allowlist works without authorization', () => {
  for (const command of [
    'gh pr view 123',
    'gh pr view 123 --json title',
    'gh pr list',
    'gh pr list --author me',
    'gh pr diff 123',
    'gh issue view 42',
    'gh issue list',
    'gh auth status',
    'gh api repos/owner/repo',
    'gh api repos/owner/repo --jq .id',
    'gh api -X GET repos/owner/repo',
    'gh api --method GET repos/owner/repo',
    'gh api --method=GET repos/owner/repo',
    'gh --version',
  ]) {
    assert.equal(run(command).kind, 'allow', command);
  }
});

test('all gh write commands and non-allowlisted gh subcommands are denied', () => {
  for (const command of [
    'gh pr create --title x --body y',
    'gh pr merge 1',
    'gh pr close 1',
    'gh pr edit 1',
    'gh pr review 1 --approve',
    'gh pr comment 1 --body x',
    'gh pr reopen 1',
    'gh issue create --title x',
    'gh issue close 1',
    'gh issue comment 1 --body x',
    'gh release create v1',
    'gh repo create x',
    'gh repo delete x',
    'gh fork',
    'gh workflow run ci.yml',
    'gh run rerun 1',
    'gh secret set X',
    'gh alias set x y',
    'gh auth login',
    'gh auth logout',
    'gh auth token',
    'gh repo view owner/repo',
    'gh search repos x',
    'gh gist create file',
  ]) {
    const result = run(command, ['commit', 'push', 'pr', 'merge', 'remoteFile']);
    assert.equal(result.kind, 'deny', command);
    assert.equal(result.info.code, 'GIT_WORKFLOW_DENIED');
  }
});

test('gh api is GET-only: body fields, non-GET methods, and graphql are forbidden', () => {
  for (const command of [
    'gh api -X POST repos/owner/repo/issues',
    'gh api --method POST repos/owner/repo/issues',
    'gh api -XDELETE repos/owner/repo',
    'gh api -X PATCH repos/owner/repo',
    'gh api -f title=x repos/owner/repo/issues',
    'gh api --raw-field title=x repos/owner/repo/issues',
    'gh api -F file=@a repos/owner/repo',
    'gh api --field title=x repos/owner/repo',
    'gh api --input body.json repos/owner/repo',
    'gh api --raw-field=title=x repos/owner/repo',
    'gh api graphql',
    'gh api graphql -f query=x',
    'gh api -X GET graphql',
  ]) {
    const result = run(command);
    assert.equal(result.kind, 'deny', command);
    assert.match(result.reason, /gh api|gh CLI|gh is strictly/, command);
  }
});

test('curl, wget, and PowerShell HTTP clients against api.github.com are denied; other URLs are untouched', () => {
  for (const command of [
    'curl https://api.github.com/repos/owner/repo',
    'curl.exe -X POST https://api.github.com/repos/owner/repo/issues',
    'curl -H "Accept: application/vnd.github+json" https://api.github.com/user',
    'wget https://api.github.com/user',
    'Invoke-RestMethod -Uri https://api.github.com/user',
    'iwr https://api.github.com/user',
  ]) {
    const result = run(command);
    assert.equal(result.kind, 'deny', command);
    assert.match(result.reason, /api\.github\.com/);
  }
  assert.equal(run('curl https://example.com/status').kind, 'allow');
  assert.equal(run('curl https://api.github.com.evil.example/status').kind, 'allow');
});

test('gh commands in compound shell strings and different executable spellings are still checked', () => {
  assert.equal(run('git status; gh pr create --title x').kind, 'deny');
  assert.equal(run('gh.exe pr view 1').kind, 'allow');
  assert.equal(run('& gh pr merge 1').kind, 'deny');
  assert.equal(run('Write-Output "gh pr create"').kind, 'allow');
});

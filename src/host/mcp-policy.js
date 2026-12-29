import { confirmDecision, decideAuthorization, denyDecision } from './decisions.js';
import { isProtectedBranch } from './git-state.js';

/* eslint-disable complexity -- MCP policy validation intentionally enumerates distinct denial cases. */

export const GITHUB_MCP_PREFIX = 'mcp__github__';

/*
Official GitHub tools that only read. Unknown tools never fall into this set.
*/
const READ_ONLY_TOOLS = new Set([
  'load_tools',
  'get_commit',
  'get_file_contents',
  'get_label',
  'get_latest_release',
  'get_me',
  'get_release_by_tag',
  'get_tag',
  'get_team_members',
  'get_teams',
  'issue_read',
  'pull_request_read',
  'run_secret_scanning',
  'ui_get',
]);

/*
Writes allowed by the GitHub MCP operation map. Each requires its own
explicit trigger and then a fresh interactive confirmation; every other
GitHub write tool stays blocked.
*/
const WRITE_TOOLS = new Map([
  [
    'create_branch',
    {
      categories: ['branch', 'commit'],
      labelEn: 'GitHub MCP create_branch',
      labelZh: 'GitHub MCP 创建分支',
    },
  ],
  [
    'create_pull_request',
    {
      categories: ['pr'],
      labelEn: 'GitHub MCP create_pull_request',
      labelZh: 'GitHub MCP 创建 PR',
    },
  ],
  [
    'merge_pull_request',
    {
      categories: ['merge'],
      labelEn: 'GitHub MCP merge_pull_request',
      labelZh: 'GitHub MCP 合并 PR',
    },
  ],
  [
    'push_files',
    {
      categories: ['remoteFile'],
      labelEn: 'direct GitHub MCP push_files remote file write',
      labelZh: 'GitHub MCP push_files 远程文件写入',
    },
  ],
  [
    'create_or_update_file',
    {
      categories: ['remoteFile'],
      labelEn: 'direct GitHub MCP create_or_update_file remote file write',
      labelZh: 'GitHub MCP create_or_update_file 远程文件写入',
    },
  ],
  [
    'update_pull_request',
    {
      categories: ['prEdit'],
      labelEn: 'GitHub MCP update_pull_request',
      labelZh: 'GitHub MCP 更新 PR',
    },
  ],
  [
    'pull_request_review_write',
    {
      categories: ['review'],
      labelEn: 'GitHub MCP pull_request_review_write',
      labelZh: 'GitHub MCP PR 评审',
    },
  ],
  [
    'add_comment_to_pending_review',
    {
      categories: ['review', 'comment'],
      labelEn: 'GitHub MCP add_comment_to_pending_review',
      labelZh: 'GitHub MCP 添加待提交评审的行内评论',
    },
  ],
  [
    'add_reply_to_pull_request_comment',
    {
      categories: ['comment', 'review'],
      labelEn: 'GitHub MCP add_reply_to_pull_request_comment',
      labelZh: 'GitHub MCP 回复 PR 评论',
    },
  ],
  [
    'add_issue_comment',
    {
      categories: ['comment'],
      labelEn: 'GitHub MCP add_issue_comment',
      labelZh: 'GitHub MCP 发表评论',
    },
  ],
  [
    'update_issue_comment',
    {
      categories: ['comment'],
      labelEn: 'GitHub MCP update_issue_comment',
      labelZh: 'GitHub MCP 修改评论',
    },
  ],
  [
    'issue_write',
    {
      categories: ['issue'],
      labelEn: 'GitHub MCP issue_write',
      labelZh: 'GitHub MCP 写入 Issue',
    },
  ],
  [
    'sub_issue_write',
    {
      categories: ['issue'],
      labelEn: 'GitHub MCP sub_issue_write',
      labelZh: 'GitHub MCP 写入子 Issue',
    },
  ],
  [
    'update_issue_status',
    {
      categories: ['issue'],
      labelEn: 'GitHub MCP update_issue_status',
      labelZh: 'GitHub MCP 更新 Issue 状态',
    },
  ],
]);

function isReadOnlyTool(rawName) {
  return READ_ONLY_TOOLS.has(rawName) || /^(?:get|list|search)_/u.test(rawName);
}

function normalizedBranch(value) {
  return value.trim().replace(/^refs\/heads\//iu, '');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/*
Validate the structured create_pull_request arguments required by policy.
 * @param args
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: structured argument validation with distinct error messages
function createPullRequestProblem(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return 'create_pull_request arguments must be an object.';
  }
  const { title, body, head, base, owner } = args;
  if (typeof title !== 'string' || title.trim() === '') {
    return 'create_pull_request requires a non-empty title.';
  }
  if (typeof body !== 'string' || body.trim() === '') {
    return 'create_pull_request requires a non-empty body.';
  }
  if (!(isNonEmptyString(head) && isNonEmptyString(base))) {
    return 'create_pull_request requires non-empty head and base branch names.';
  }
  const headValue = head.trim();
  const colon = headValue.indexOf(':');
  let headOwner = '';
  if (colon === -1) {
    if (typeof owner === 'string') {
      headOwner = owner;
    }
  } else {
    headOwner = headValue.slice(0, colon);
  }
  const headBranch = normalizedBranch(colon === -1 ? headValue : headValue.slice(colon + 1));
  if (isProtectedBranch(headBranch)) {
    return `create_pull_request head must not be master/main (received "${headBranch}").`;
  }
  const baseBranch = normalizedBranch(base);
  const isSameOwner =
    colon === -1 || (typeof owner === 'string' && owner.toLowerCase() === headOwner.toLowerCase());
  return isSameOwner && headBranch === baseBranch
    ? `create_pull_request base and head must differ (both are "${headBranch}").`
    : null;
}

/*
Evaluate one `mcp__github__<rawName>` call. Read-only tools pass. Every
mapped write needs the matching explicit trigger and then returns an `ask`
decision so DSH asks the user once more before any remote write. Tools
outside the map fail closed.
 * @param toolName
 * @param auth
 * @param args
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: fail-closed GitHub MCP operation map
export function evaluateGitHubMcpCall(toolName, auth, args = {}) {
  if (typeof toolName !== 'string' || !toolName.startsWith(GITHUB_MCP_PREFIX)) {
    return denyDecision(
      'Git workflow rule: unknown MCP server is not governed by the GitHub workflow guard.',
    );
  }
  const rawName = toolName.slice(GITHUB_MCP_PREFIX.length);
  if (isReadOnlyTool(rawName)) {
    return { kind: 'allow' };
  }
  const write = WRITE_TOOLS.get(rawName);
  if (write === undefined) {
    return denyDecision(
      `Git workflow rule: GitHub MCP tool "${rawName}" is not permitted by the MCP operation map. Use only read-only GitHub tools or the write tools explicitly listed by the installed dsh-git-workflow-guard policy. MCP must never replace the local git commit workflow.`,
    );
  }
  const requestArgs = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};

  // Closing an existing PR through update_pull_request needs its own explicit
  // close authorization, not merely an "update PR" instruction.
  if (rawName === 'update_pull_request' && requestArgs.state === 'closed') {
    const closeDecision = decideAuthorization(
      auth,
      ['prClose'],
      'GitHub MCP close PR (update_pull_request state=closed)',
      'GitHub MCP 关闭 PR（update_pull_request state=closed）',
    );
    return closeDecision.kind === 'allow'
      ? confirmDecision(
          'GitHub MCP close PR (update_pull_request state=closed)',
          'GitHub MCP 关闭 PR（update_pull_request state=closed）',
        )
      : closeDecision;
  }

  const decision = decideAuthorization(auth, write.categories, write.labelEn, write.labelZh);
  if (decision.kind !== 'allow') {
    return decision;
  }
  if (rawName === 'create_pull_request') {
    const problem = createPullRequestProblem(requestArgs);
    if (problem !== null) {
      return denyDecision(`Git workflow rule: ${problem}`);
    }
  }
  return confirmDecision(write.labelEn, write.labelZh);
}

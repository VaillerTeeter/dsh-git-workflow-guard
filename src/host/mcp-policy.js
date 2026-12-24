import { decideAuthorization, denyDecision } from './decisions.js';

export const GITHUB_MCP_PREFIX = 'mcp__github__';

/** Official GitHub tools that only read. Unknown tools never fall into this set. */
const READ_ONLY_TOOLS = new Set([
  'load_tools',
  'get_commit', 'get_file_contents', 'get_label', 'get_latest_release', 'get_me',
  'get_release_by_tag', 'get_tag', 'get_team_members', 'get_teams',
  'issue_read', 'pull_request_read', 'run_secret_scanning', 'ui_get',
]);

/**
 * Writes allowed by the original workflow's MCP operation map. Each requires
 * its own explicit trigger; all other GitHub write tools stay blocked.
 */
const WRITE_TOOLS = new Map([
  ['create_branch', {
    categories: ['branch', 'commit'],
    labelEn: 'GitHub MCP create_branch',
    labelZh: 'GitHub MCP 创建分支',
  }],
  ['create_pull_request', {
    categories: ['pr'],
    labelEn: 'GitHub MCP create_pull_request',
    labelZh: 'GitHub MCP 创建 PR',
  }],
  ['merge_pull_request', {
    categories: ['merge'],
    labelEn: 'GitHub MCP merge_pull_request',
    labelZh: 'GitHub MCP 合并 PR',
  }],
  ['push_files', {
    categories: ['remoteFile'],
    labelEn: 'direct GitHub MCP push_files remote file write',
    labelZh: 'GitHub MCP push_files 远程文件写入',
  }],
  ['create_or_update_file', {
    categories: ['remoteFile'],
    labelEn: 'direct GitHub MCP create_or_update_file remote file write',
    labelZh: 'GitHub MCP create_or_update_file 远程文件写入',
  }],
]);

function isReadOnlyTool(rawName) {
  return READ_ONLY_TOOLS.has(rawName) || /^(?:get|list|search)_/u.test(rawName);
}

/**
 * Evaluate one `mcp__github__<rawName>` call. Read-only tools pass; the five
 * workflow writes require matching authorization; every other write tool
 * fails closed because it is outside the MCP operation map.
 */
export function evaluateGitHubMcpCall(toolName, auth) {
  if (typeof toolName !== 'string' || !toolName.startsWith(GITHUB_MCP_PREFIX)) {
    return denyDecision('Git workflow rule: unknown MCP server is not governed by the GitHub workflow guard.');
  }
  const rawName = toolName.slice(GITHUB_MCP_PREFIX.length);
  if (isReadOnlyTool(rawName)) return { kind: 'allow' };
  const write = WRITE_TOOLS.get(rawName);
  if (write === undefined) {
    return denyDecision(
      `Git workflow rule: GitHub MCP tool "${rawName}" is not permitted by the MCP operation map. `
      + 'Only read-only GitHub tools, create_branch, create_pull_request, merge_pull_request, '
      + 'push_files, and create_or_update_file are allowed (the last two only for an explicitly requested direct remote write). '
      + 'MCP must never replace the local git commit workflow.',
    );
  }
  return decideAuthorization(auth, write.categories, write.labelEn, write.labelZh);
}

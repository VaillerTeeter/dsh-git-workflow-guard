import path from 'node:path';

import { analyzeAuthorization, latestUserPrompt } from './authorization.js';
import { allowDecision, denyDecision } from './decisions.js';
import { evaluateGhInvocation } from './gh-policy.js';
import { evaluateGitInvocation } from './git-policy.js';
import { evaluateGitHubMcpCall, GITHUB_MCP_PREFIX } from './mcp-policy.js';
import {
  isChangeDirectoryCommand,
  locateCommand,
  parseInvocation,
  splitShellSegments,
} from './shell-command.js';

/* eslint-disable complexity, sonarjs/cognitive-complexity -- fail-closed policy dispatch
  intentionally handles each tool and command branch. */

const DIRECT_SHELL_TOOLS = new Set(['pwsh', 'bash', 'powershell', 'sh', 'shell']);
const HTTP_CLIENTS = new Set([
  'curl',
  'wget',
  'iwr',
  'irm',
  'invoke-webrequest',
  'invoke-restmethod',
]);
const GITHUB_API_URL = /api\.github\.com(?:[:/?#]|$)/iu;

function extractShellCall(toolName, args) {
  if (typeof toolName !== 'string' || args === null || typeof args !== 'object') {
    return null;
  }
  const name = toolName.toLowerCase();
  if (DIRECT_SHELL_TOOLS.has(name) && typeof args.command === 'string') {
    return {
      text: args.command,
      workdir: typeof args.workdir === 'string' ? args.workdir : null,
      terminal: false,
    };
  }
  if (name === 'terminal_send' && typeof args.text === 'string') {
    return { text: args.text, workdir: null, terminal: true };
  }
  return null;
}

/*
Evaluate a raw shell-like command string. Only `git` and `gh` invocations are
governed; every other command is left to the normal tool pipeline.
 * @param text
 * @param options
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: sequential shell policy dispatcher
function evaluateShellCommand(text, options) {
  const { auth, baseCwd = process.cwd(), terminal = false, inspectRepository } = options;
  let cwd = path.resolve(baseCwd);
  const asks = [];

  for (const tokens of splitShellSegments(text)) {
    const invocation = locateCommand(tokens);
    if (invocation === null) {
      continue;
    }
    if (isChangeDirectoryCommand(invocation)) {
      const target = tokens.slice(invocation.next).find((token) => !token.startsWith('-'));
      if (target && !target.startsWith('~')) {
        cwd = path.resolve(cwd, target);
      }
      continue;
    }
    if (HTTP_CLIENTS.has(invocation.executable)) {
      const rest = tokens.slice(invocation.next).join(' ');
      if (GITHUB_API_URL.test(rest)) {
        return denyDecision(
          'Git workflow rule: never use curl or another HTTP client against api.github.com. ' +
            'Use the strictly read-only gh CLI for reads and explicitly authorized GitHub MCP tools for writes.',
        );
      }
      continue;
    }
    const parsed = parseInvocation(tokens, cwd);
    if (parsed === null) {
      continue;
    }
    let decision;
    if (parsed.kind === 'git') {
      decision = evaluateGitInvocation(parsed, { auth, terminal, inspectRepository });
    } else if (parsed.kind === 'gh') {
      decision = evaluateGhInvocation(parsed);
    } else {
      continue;
    }
    if (decision.kind === 'deny') {
      return decision;
    }
    if (decision.kind === 'ask') {
      asks.push(decision);
    }
  }
  return asks.length > 0 ? asks[0] : allowDecision();
}

/*
Evaluate any tool call before dispatch. Non-Git/GitHub tools are allowed.
@param {object} execution ToolExecution with name, arguments, and optional agent.
@param {{ baseCwd?: string, auth?: object, inspectRepository?: Function, authorization?: object, getCwd?: Function }} options
  Dependency seams used by the plugin and tests. When `authorization` is not
  supplied, the latest original user message is analyzed.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: fail-closed tool routing policy
export function evaluateToolCall(execution, options = {}) {
  const name = execution?.name;
  const args = execution?.arguments ?? {};
  const auth =
    options.authorization ??
    (options.auth === undefined
      ? analyzeAuthorization(latestUserPrompt(execution?.agent))
      : options.auth);

  if (typeof name === 'string' && name.startsWith(GITHUB_MCP_PREFIX)) {
    return evaluateGitHubMcpCall(name, auth, args);
  }

  const shell = extractShellCall(name, args);
  if (shell === null) {
    return allowDecision();
  }

  const { baseCwd: configuredBaseCwd } = options;
  let baseCwd;
  if (typeof configuredBaseCwd === 'string') {
    baseCwd = configuredBaseCwd;
  } else if (typeof options.getCwd === 'function') {
    baseCwd = options.getCwd(execution);
  } else {
    baseCwd = execution?.agent?.session?.header?.cwd || process.cwd();
  }
  if (typeof baseCwd !== 'string' || baseCwd === '') {
    // Writes cannot be verified without a directory; reads are still allowed
    // because evaluateShellCommand resolves relative paths only for git.
    baseCwd = process.cwd();
  }

  const effectiveCwd =
    shell.workdir && !shell.terminal ? path.resolve(baseCwd, shell.workdir) : baseCwd;
  return evaluateShellCommand(shell.text, {
    auth,
    baseCwd: effectiveCwd,
    terminal: shell.terminal,
    inspectRepository: options.inspectRepository,
  });
}

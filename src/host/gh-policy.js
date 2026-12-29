import { allowDecision, denyDecision } from './decisions.js';

/* eslint-disable complexity, sonarjs/cognitive-complexity -- fail-closed gh command policy. */

const READ_ONLY_NESTED = new Map([
  ['pr', new Set(['view', 'list', 'diff'])],
  ['issue', new Set(['view', 'list'])],
  ['auth', new Set(['status'])],
]);

const GH_READ_ONLY_MESSAGE =
  'Git workflow rule: the gh CLI is strictly read-only. ' +
  'Allowed: gh pr view/list/diff, gh issue view/list, gh auth status, and gh api GET requests. ' +
  'All gh write operations are forbidden; use explicitly authorized GitHub MCP tools for approved writes.';

const API_VALUE_OPTIONS = new Set([
  '-X',
  '--method',
  '-H',
  '--header',
  '-t',
  '--template',
  '-q',
  '--jq',
  '--cache',
]);

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: explicit read-only gh api flag scanner
function ghApiProblem(args) {
  let method = null;
  for (let index = 0; index < args.length; index += 1) {
    // eslint-disable-next-line security/detect-object-injection -- index is bounded by args.length
    const token = args[index];
    if (token === '-X' || token === '--method') {
      if (index + 1 >= args.length) {
        return 'gh api is missing the value of its HTTP method option.';
      }
      method = args[index + 1].toUpperCase();
      index += 1;
      continue;
    }
    if (token.startsWith('--method=')) {
      method = token.slice('--method='.length).toUpperCase();
      continue;
    }
    if (token.startsWith('-X') && token.length > 2) {
      method = token.slice(2).toUpperCase();
      continue;
    }
    if (
      token === '-f' ||
      token === '--raw-field' ||
      token === '-F' ||
      token === '--field' ||
      token === '--input' ||
      token.startsWith('--raw-field=') ||
      token.startsWith('--field=') ||
      token.startsWith('--input=')
    ) {
      return 'gh api with request fields or --input is not a read-only GET request and is forbidden.';
    }
  }
  if (method !== null && method !== 'GET') {
    return `gh api method ${method} is forbidden; gh is strictly read-only (GET only).`;
  }
  // Find the endpoint argument (skip option values that are not endpoints).
  let isSkipNext = false;
  for (const token of args) {
    if (isSkipNext) {
      isSkipNext = false;
      continue;
    }
    if (API_VALUE_OPTIONS.has(token)) {
      isSkipNext = true;
      continue;
    }
    if (token.startsWith('-')) {
      continue;
    }
    return /^graphql(?:$|[?#/])/iu.test(token)
      ? 'gh api graphql is not a plain GET request and is forbidden by the read-only gh policy.'
      : null;
  }
  return null;
}

/*
Evaluate `gh ...`. Only explicit read commands from the workflow rule are
accepted; everything else (including unknown commands) fails closed.
 * @param invocation
 */
export function evaluateGhInvocation(invocation) {
  if (invocation.infoOnly) {
    return allowDecision();
  }
  if (invocation.invalid) {
    return denyDecision(`Git workflow rule: ${invocation.invalid}. ${GH_READ_ONLY_MESSAGE}`);
  }
  const { main, sub, args = [] } = invocation;
  if (main === 'api') {
    const problem = ghApiProblem(args);
    return problem === null ? allowDecision() : denyDecision(`Git workflow rule: ${problem}`);
  }
  const allowed = READ_ONLY_NESTED.get(main);
  if (allowed !== undefined && sub !== null && allowed.has(sub)) {
    return allowDecision();
  }
  if (main === 'auth' && sub === 'token') {
    return denyDecision(
      `Git workflow rule: gh auth token is explicitly forbidden even though it only reads a credential. ${
        GH_READ_ONLY_MESSAGE
      }`,
    );
  }
  return denyDecision(GH_READ_ONLY_MESSAGE);
}

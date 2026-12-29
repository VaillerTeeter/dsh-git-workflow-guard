import { evaluateToolCall } from './policy.js';
import { GIT_WORKFLOW_RULES, RULES_SECTION } from './prompt.js';

export const inject = ['tools', 'systemPrompt', 'workingDirectory'];

// eslint-disable-next-line complexity -- resolves cwd defensively across optional host surfaces
function sessionCwd(ctx, execution) {
  try {
    const session = execution?.agent?.session;
    if (session !== undefined) {
      const cwd = ctx.workingDirectory?.get?.(session);
      if (typeof cwd === 'string' && cwd !== '') {
        return cwd;
      }
      if (typeof session.header?.cwd === 'string' && session.header.cwd !== '') {
        return session.header.cwd;
      }
    }
  } catch {
    // Fall through to the process directory; writes fail closed if it cannot be verified.
  }
  return process.cwd();
}

/*
Global Host plugin:
1. inject a compact always-on Git workflow policy into every system prompt;
2. ask for approval when the latest user message mentions a write trigger
   only ambiguously (question, negation, or rules discussion);
3. deny any unapproved or out-of-policy Git/gh/shell/GitHub-MCP call in a
   monotonic guard after extensible policy listeners.
 * @param ctx
 */
export function apply(ctx) {
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: RULES_SECTION,
        order: 145,
        text: GIT_WORKFLOW_RULES,
        interpolate: false,
      }),
    'dsh-git-workflow-guard: rules prompt',
  );

  const decided = new WeakMap();
  const decide = (execution) => {
    if (execution !== null && typeof execution === 'object' && decided.has(execution)) {
      return decided.get(execution);
    }
    const decision = evaluateToolCall(execution, {
      getCwd: (current) => sessionCwd(ctx, current),
    });
    if (execution !== null && typeof execution === 'object') {
      decided.set(execution, decision);
    }
    return decision;
  };

  ctx.effect(
    () =>
      ctx.on('tools/pre-execute', (execution, next) => {
        const decision = decide(execution);
        if (decision.kind === 'ask') {
          return { kind: 'ask', reason: decision.reason, displayReason: decision.displayReason };
        }
        if (decision.kind === 'deny') {
          return { kind: 'deny', reason: decision.reason, info: decision.info };
        }
        return next();
      }),
    'dsh-git-workflow-guard: write approvals',
  );

  ctx.effect(
    () =>
      ctx.tools.guard((execution) => {
        const decision = decide(execution);
        return decision.kind === 'deny'
          ? { reason: decision.reason, info: decision.info }
          : undefined;
      }),
    'dsh-git-workflow-guard: tool guard',
  );
}

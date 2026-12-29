import { authorizationStatus } from './authorization.js';

export const POLICY_ERROR = Object.freeze({
  name: 'GitWorkflowPolicyError',
  code: 'GIT_WORKFLOW_DENIED',
});

export function allowDecision() {
  return { kind: 'allow' };
}

export function denyDecision(reason) {
  return { kind: 'deny', reason, info: { ...POLICY_ERROR } };
}

export function askDecision(labelEn, labelZh) {
  return {
    kind: 'ask',
    reason: `dsh-git-workflow-guard: the latest user message is ambiguous about authorization for ${labelEn}.`,
    displayReason: {
      en: `Allow this ${labelEn}? dsh-git-workflow-guard could not find an unambiguous explicit authorization in your latest message.`,
      zh: `是否允许本次${labelZh}？dsh-git-workflow-guard 未能在你最新的消息中识别到明确、无歧义的授权。`,
    },
  };
}

/*
A write that is authorized by the latest message but still needs a fresh UI confirmation.
 * @param labelEn
 * @param labelZh
 */
export function confirmDecision(labelEn, labelZh) {
  return {
    kind: 'ask',
    reason: `dsh-git-workflow-guard: fresh interactive confirmation is required before ${labelEn}.`,
    displayReason: {
      en: `Allow this ${labelEn}? The requested GitHub write runs only after your approval.`,
      zh: `是否允许本次${labelZh}？该 GitHub 写操作只有在你批准后才会执行。`,
    },
  };
}

/*
Allow on an explicit trigger, ask when the message is ambiguous, and deny
when no trigger exists. A write keyword in a question/rule discussion never
silently becomes permission.
 * @param auth
 * @param categories
 * @param labelEn
 * @param labelZh
 */
export function decideAuthorization(auth, categories, labelEn, labelZh) {
  const status = authorizationStatus(auth, categories);
  if (status === 'allowed') {
    return allowDecision();
  }
  if (status === 'ambiguous') {
    return askDecision(labelEn, labelZh);
  }
  return denyDecision(
    `Git workflow rule: ${labelEn} requires an explicit user instruction in the latest human message. ` +
      `No valid authorization was found. "改完了 / 做好了 / 完成了 / 写好了" does not authorize a Git write. ` +
      'STOP: state the rule and ask the user for explicit confirmation.',
  );
}

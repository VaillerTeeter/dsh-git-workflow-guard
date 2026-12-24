/**
 * Detect explicit write authorization in the latest human prompt.
 *
 * This deliberately errs on the side of "ambiguous": a write keyword in a
 * question, negation, or discussion about the rules does not silently grant
 * permission. Ambiguous mentions are surfaced as an approval prompt by the
 * policy layer instead of being allowed.
 */

const CATEGORY_NAMES = Object.freeze(['commit', 'push', 'branch', 'pr', 'merge', 'remoteFile']);

const BRANCH_VERB = /(?:创建|新建|开|建|切到|切换到|切换|切(?:个)?|checkout|\b(?:create|new|make|open|switch|checkout)\b)/iu;

const TRIGGER_SPECS = {
  commit: [
    // "提交 PR" belongs to the PR trigger, not to a local git commit.
    { regex: /提交(?!\s*(?:这|那|一)?(?:个|份)?\s*(?:PR\b|pull\s*request\b))/giu },
    { regex: /\bcommit\b(?!\s+(?:a\s+|the\s+)?(?:PR|pull\s+request)\b)/giu },
  ],
  push: [
    { regex: /推送/gu },
    { regex: /\bpush\b/giu },
  ],
  branch: [
    {
      regex: /分支|\bbranch(?:es)?\b/giu,
      accept: (text, match) => {
        const from = Math.max(0, match.index - 48);
        const to = Math.min(text.length, match.index + match[0].length + 48);
        return BRANCH_VERB.test(text.slice(from, to));
      },
    },
  ],
  pr: [
    { regex: /(?:创建|开|发起|提|提交)\s*(?:(?:这|那|一)?(?:个|份)?\s*)?(?:PR\b|pull\s*request\b)/giu },
    { regex: /\b(?:create|open|raise|file|submit)\b(?:\s+(?:a|an|the|new))?\s+(?:PR|pull\s*request)\b/giu },
  ],
  merge: [
    { regex: /合并/gu },
    { regex: /\bmerge\b/giu },
  ],
  remoteFile: [
    { regex: /\b(?:push_files|create_or_update_file)\b/giu },
    { regex: /(?:直接|远程)\s*(?:写|改|修改|更新|编辑|提交|推送)[^，,。.!?！？；;\n]{0,16}(?:GitHub|远程|远端|仓库|文件|代码)/giu },
    { regex: /\b(?:directly|remotely)\s+(?:write|edit|update|modify|push|commit)\b[^.!?\n]{0,32}\b(?:GitHub|remote|file|files|repo|repository)\b/giu },
    { regex: /\b(?:write|edit|update|push|commit)\b[^.!?\n]{0,24}\b(?:directly|remotely)\b[^.!?\n]{0,24}\b(?:GitHub|remote|file|files|repo|repository)\b/giu },
    { regex: /\b(?:directly|remotely)\s+(?:on|to)\s+GitHub\b/giu },
  ],
};

const META_CUE = /(?:规则|rule\b|trigger|触发词?|授权|关键词|keyword|例如|比如|举例|如果我说|当我说|假如我说|如果说|explicit|quoted?|引号|文档|说明|定义|算不算|是否算|does\s+not\s+count|doesn'?t\s+count|not\s+authorize|commit\s+message|提交信息|提交说明|合并冲突|merge\s+conflict|\bconflict\b)/iu;
const QUESTION_CUE = /[?？]|吗|是否|能不能|可不可以|\b(?:can|could|would|will|should|shall)\s+(?:you|i|we)\b/iu;

const ZH_NEGATION = /(?:不要|别|先别|先不要|暂不|暂时不|不用|无需|不必|禁止|不允许|不能|不可|别帮我|不要帮我|不需要|不打算|不准备|先不)[^，,。.!?！？；;\n]{0,14}$/u;
const EN_NEGATION = /\b(?:don'?t|do\s+not|never|must\s+not|should\s+not|not\s+to|no\s+need\s+to|without|cannot|can'?t|won'?t|will\s+not)\b[^,.;!?\n]{0,32}$/iu;

/**
 * Extract the most recent original human prompt from the live Session.
 * Plugin-injected context and system reminders are not (`source.kind === 'user'`)
 * and therefore can never authorize a write.
 */
export function latestUserPrompt(agent) {
  try {
    const messages = agent?.session?.deriveMessages?.();
    if (!Array.isArray(messages)) return '';
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role !== 'user' || message?.source?.kind !== 'user') continue;
      const content = message.content;
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      return content
        .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
        .filter(Boolean)
        .join('\n');
    }
  } catch {
    // Unreadable or synthetic sessions are treated as having no authorization.
  }
  return '';
}

function isBoundary(text, index) {
  const ch = text[index];
  if (ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || ch === '\n' || ch === '\r' || ch === '；' || ch === ';') return true;
  if (ch === '.') {
    const next = text[index + 1];
    return next === undefined || /\s/.test(next);
  }
  return false;
}

function sentenceAt(text, matchStart, matchEnd) {
  let start = matchStart;
  while (start > 0 && !isBoundary(text, start - 1)) start -= 1;
  let end = matchEnd;
  while (end < text.length && !isBoundary(text, end)) end += 1;
  if (end < text.length && isBoundary(text, end)) end += 1;
  return { text: text.slice(start, end), start, end };
}

function isNegated(sentence, matchStart) {
  let prefix = sentence.slice(0, Math.max(0, matchStart));
  // "don't forget to commit" / "别忘了提交" are positive requests.
  prefix = prefix
    .replace(/(?:不要|别)(?:忘记|忘了)/gu, '')
    .replace(/\b(?:don'?t|do\s+not)\s+forget(?:\s+to)?\b/giu, '');
  return ZH_NEGATION.test(prefix) || EN_NEGATION.test(prefix);
}

/**
 * @param {string} input latest human message text.
 * @returns {{ allowed: Set<string>, ambiguous: Set<string>, negated: Set<string> }}
 */
export function analyzeAuthorization(input) {
  const allowed = new Set();
  const ambiguous = new Set();
  const negated = new Set();
  const text = typeof input === 'string' ? input.normalize('NFKC') : '';
  if (text.trim() === '') return { allowed, ambiguous, negated };

  for (const category of CATEGORY_NAMES) {
    for (const spec of TRIGGER_SPECS[category]) {
      for (const match of text.matchAll(spec.regex)) {
        if (spec.accept && !spec.accept(text, match)) continue;
        const sentence = sentenceAt(text, match.index, match.index + match[0].length);
        if (isNegated(sentence.text, match.index - sentence.start)) {
          negated.add(category);
          continue;
        }
        if (META_CUE.test(sentence.text) || QUESTION_CUE.test(sentence.text)) {
          ambiguous.add(category);
          continue;
        }
        allowed.add(category);
      }
    }
  }
  return { allowed, ambiguous, negated };
}

/** @returns {'allowed' | 'ambiguous' | 'missing'} */
export function authorizationStatus(auth, categories) {
  if (categories.some((category) => auth.allowed.has(category))) return 'allowed';
  if (categories.some((category) => auth.ambiguous.has(category))) return 'ambiguous';
  return 'missing';
}

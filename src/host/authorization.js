/*
Detect explicit write authorization in the latest human prompt.
 
This deliberately errs on the side of "ambiguous": a write keyword in a
question, negation, or discussion about the rules does not silently grant
permission. Ambiguous mentions are surfaced as an approval prompt by the
policy layer instead of being allowed.
*/

/* eslint-disable max-depth, security/detect-unsafe-regex, sonarjs/duplicates-in-character-class,
  sonarjs/empty-string-repetition, sonarjs/regex-complexity, sonarjs/single-character-alternation,
  sonarjs/super-linear-regex -- authorization patterns are bounded, static expressions matched
  against short user prompts; the nested loops walk the fixed trigger table. */

const CATEGORY_NAMES = Object.freeze([
  'commit',
  'history',
  'emptyMaster',
  'graft',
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
]);

const BRANCH_VERB =
  /(?:创建|新建|开|建|切到|切换到|切换|切(?:个)?|改名|重命名|checkout|\b(?:create|new|make|open|switch|checkout|rename|move)\b)/iu;

const TRIGGER_SPECS = {
  commit: [
    // "提交 PR" belongs to the PR trigger, not to a local git commit.
    { regex: /提交(?!\s*(?:这|那|一)?(?:个|份)?\s*(?:PR\b|pull\s*request\b))/giu },
    { regex: /\bcommit\b(?!\s+(?:a\s+|the\s+)?(?:PR|pull\s+request)\b)/giu },
  ],
  history: [
    {
      regex:
        /(?:改写|重写|修正|修复|修改|整理|格式化|折行|重新排版|重排|改一下|改)\s*(?:一下)?\s*(?:历史提交|提交历史|历史记录|历史|旧的?提交|commit\b)/giu,
    },
    {
      regex:
        /\b(?:rewrite|reword|reformat|repair|fix|amend|edit)\b[^.!?\n]{0,30}\b(?:history|commits?)\b/giu,
    },
  ],
  emptyMaster: [
    { regex: /空的?\s*(?:master|main|主分支)\s*(?:分支|基线)?/giu },
    { regex: /空的?\s*(?:init\s*提交|初始提交|根提交)/giu },
    { regex: /(?:初始化|创建|新建|建)[^。！？.!?\n]{0,24}空的?\s*(?:master|main|主分支)/giu },
    {
      regex:
        /\b(?:empty|blank|orphan)\s+(?:(?:master|main)\s+)?(?:branch|init(?:\s+commit)?|initial\s+commit|root\s+commit)\b/giu,
    },
    {
      regex:
        /\b(?:create|make|add)\b[^.!?\n]{0,30}\b(?:empty|blank)\s+(?:master|main)\s+branch\b/giu,
    },
  ],
  graft: [
    { regex: /\brebase\b/giu },
    {
      regex:
        /(?:嫁接|挂接|接续|重挂|重新挂载)\s*(?:到|在|至)?\s*(?:master|main|主分支|基线分支)/giu,
    },
    { regex: /(?:接到|挂到|基于|嫁接到?)[^。！？.!?\n]{0,12}(?:master|main|主分支)/giu },
    {
      regex:
        /\b(?:graft|reparent)\b[^.!?\n]{0,30}\b(?:onto|to|on)\b[^.!?\n]{0,24}\b(?:master|main|base|root)\b/giu,
    },
  ],
  push: [{ regex: /推送/gu }, { regex: /\bpush\b/giu }],
  branch: [
    {
      regex: /分支|\bbranch(?:es)?\b/giu,
      accept: (text, match) => {
        const from = Math.max(0, match.index - 48);
        const to = Math.min(text.length, match.index + match[0].length + 48);
        return BRANCH_VERB.test(text.slice(from, to));
      },
    },
    // Short switch phrasing such as "切回 main" or "switch to main".
    {
      regex:
        /(?:切回|切到|切换到|switch\s+(?:back\s+)?to|switch)\s+(?:the\s+)?(?:main|master|主分支|默认分支|feat\/[A-Za-z0-9._/-]+|fix\/[A-Za-z0-9._/-]+|chore\/[A-Za-z0-9._/-]+)/giu,
    },
    // Short rename phrasing that omits the word "branch", e.g. "把 master 改名为 feat/demo".
    {
      regex:
        /(?:改名(?:为|成)?|重命名为|重命名成)\s*(?:feat\/[A-Za-z0-9._/-]+|fix\/[A-Za-z0-9._/-]+|chore\/[A-Za-z0-9._/-]+)/giu,
    },
    {
      regex:
        /\brename\s+(?:[A-Za-z0-9._/-]+)\s+to\s+(?:feat\/[A-Za-z0-9._/-]+|fix\/[A-Za-z0-9._/-]+|chore\/[A-Za-z0-9._/-]+)/giu,
    },
  ],
  pr: [
    {
      regex:
        /(?:创建|开|发起|提|提交)\s*(?:(?:这|那|一)?(?:个|份)?\s*)?(?:PR\b|pull\s*request\b)/giu,
    },
    {
      regex:
        /\b(?:create|open|raise|file|submit)\b(?:\s+(?:a|an|the|new))?\s+(?:PR|pull\s*request)\b/giu,
    },
  ],
  prEdit: [
    {
      regex:
        /(?:修改|更新|编辑|调整|更改|改动|改一下|设置)\s*(?:一下)?\s*(?:(?:这个|该|此|一个|个)\s*)?(?:PR\b|pull\s*request\b)/giu,
    },
    {
      regex:
        /(?:把|将)\s*(?:这个|该|此)?\s*(?:PR\b|pull\s*request\b)[^。！？.!?\n]{0,20}(?:标题|正文|描述|说明|评审人|审核人|reviewers?|draft|草稿|base|目标分支|状态)[^。！？.!?\n]{0,12}(?:改|修改|更新|换|设置|设为)/giu,
    },
    {
      regex:
        /(?:把|将)\s*(?:这个|该|此)?\s*(?:PR\b|pull\s*request\b)\s*(?:改成|改为|设为|设置为|标记为|变成)/giu,
    },
    {
      regex:
        /\b(?:update|edit|modify|change|set|rename)\b[^.!?\n]{0,32}\b(?:PR|pull\s*request|pull-request)\b/giu,
    },
    {
      regex:
        /\b(?:PR|pull\s*request|pull-request)\b[^.!?\n]{0,24}\b(?:title|body|description|reviewers?|draft|base)\b[^.!?\n]{0,16}\b(?:change|changed|update|updated|edit|edited|modify|modified|set)\b/giu,
    },
    {
      regex: /(?:重新打开|reopen)\s*(?:一下)?\s*(?:(?:这个|该|此)\s*)?(?:PR\b|pull\s*request\b)/giu,
    },
    { regex: /\breopen\b[^.!?\n]{0,24}\b(?:PR|pull\s*request|pull-request)\b/giu },
  ],
  prClose: [
    {
      regex:
        /(?:关闭|关掉|取消)\s*(?:一下)?\s*(?:(?:这个|该|此|一个|个)\s*)?(?:PR\b|pull\s*request\b)/giu,
    },
    {
      regex:
        /(?:把|将)\s*(?:这个|该|此)?\s*(?:PR\b|pull\s*request\b)[^。！？.!?\n]{0,10}(?:关闭|关掉|close)/giu,
    },
    { regex: /\b(?:close|closed)\b[^.!?\n]{0,24}\b(?:PR|pull\s*request|pull-request)\b/giu },
    {
      regex: /\b(?:PR|pull\s*request|pull-request)\b[^.!?\n]{0,16}\b(?:close|closed|closing)\b/giu,
    },
  ],
  merge: [{ regex: /合并/gu }, { regex: /\bmerge\b/giu }],
  review: [{ regex: /评审|代码审查|审查/gu }, { regex: /\breview(?:s|ed|ing)?\b/giu }],
  comment: [{ regex: /评论|留言|回评/gu }, { regex: /\bcomments?\b|\breplies\b|\breply\b/giu }],
  issue: [{ regex: /\bissues?\b/giu }, { regex: /议题|问题单|工单/gu }],
  remoteFile: [
    { regex: /\b(?:push_files|create_or_update_file)\b/giu },
    {
      regex:
        /(?:直接|远程)\s*(?:写|改|修改|更新|编辑|提交|推送)[^，,。.!?！？；;\n]{0,16}(?:GitHub|远程|远端|仓库|文件|代码)/giu,
    },
    {
      regex:
        /\b(?:directly|remotely)\s+(?:write|edit|update|modify|push|commit)\b[^.!?\n]{0,32}\b(?:GitHub|remote|file|files|repo|repository)\b/giu,
    },
    {
      regex:
        /\b(?:write|edit|update|push|commit)\b[^.!?\n]{0,24}\b(?:directly|remotely)\b[^.!?\n]{0,24}\b(?:GitHub|remote|file|files|repo|repository)\b/giu,
    },
    { regex: /\b(?:directly|remotely)\s+(?:on|to)\s+GitHub\b/giu },
  ],
  init: [
    { regex: /初始化\s*(?:一下)?\s*(?:git\b|仓库|版本库|代码库|repo(?:sitory)?\b)/giu },
    {
      regex:
        /(?:新建|创建)\s*(?:一个|个)?\s*(?:新的?)?\s*git\s*(?:仓库|版本库|代码库|repo(?:sitory)?\b)/giu,
    },
    { regex: /\bgit\s+init\b/giu },
    {
      regex:
        /\b(?:init|initialize|initialise)\s+(?:a\s+|the\s+)?(?:new\s+)?(?:git\s+)?(?:repo(?:sitory)?|git)\b/giu,
    },
  ],
  remote: [
    { regex: /(?:添加|配置|设置|关联|绑定)[^，,。.!?！？；;\n]{0,16}(?:远程|remote|远端)/giu },
    { regex: /\b(?:add|set|configure|connect)\b[^.!?\n]{0,30}\b(?:git\s+)?remote\b/giu },
    { regex: /\bremote\s+add\b/giu },
  ],
  sync: [
    { regex: /\bfetch\b/giu },
    { regex: /\bsync(?:hronize)?\s+(?:the\s+)?(?:remote|origin|upstream|refs?)\b/giu },
    { regex: /(?:同步|拉取|获取|更新)\s*(?:一下)?\s*(?:远端|远程|上游|origin\b|upstream\b)/giu },
  ],
};

const META_CUE =
  /(?:规则|rule\b|trigger|触发词?|授权|关键词|keyword|例如|比如|举例|如果我说|当我说|假如我说|如果说|explicit|quoted?|引号|文档|说明|定义|算不算|是否算|does\s+not\s+count|doesn'?t\s+count|not\s+authorize|commit\s+message|提交信息|提交说明|合并冲突|merge\s+conflict|\bconflict\b)/iu;
const QUESTION_CUE =
  /[?？]|吗|是否|能不能|可不可以|\b(?:can|could|would|will|should|shall)\s+(?:you|i|we)\b/iu;

const ZH_NEGATION =
  /(?:不要|别|先别|先不要|暂不|暂时不|不用|无需|不必|禁止|不允许|不能|不可|别帮我|不要帮我|不需要|不打算|不准备|先不)[^，,。.!?！？；;\n]{0,14}$/u;
const EN_NEGATION =
  /\b(?:don'?t|do\s+not|never|must\s+not|should\s+not|not\s+to|no\s+need\s+to|without|cannot|can'?t|won'?t|will\s+not)\b[^,.;!?\n]{0,32}$/iu;

/*
Extract the most recent original human prompt from the live Session.
Plugin-injected context and system reminders are not (`source.kind === 'user'`)
and therefore can never authorize a write.
 * @param agent
 */
// eslint-disable-next-line complexity -- defensively scans live Session message shapes
export function latestUserPrompt(agent) {
  try {
    const messages = agent?.session?.deriveMessages?.();
    if (!Array.isArray(messages)) {
      return '';
    }
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages.at(index);
      if (message?.role !== 'user' || message?.source?.kind !== 'user') {
        continue;
      }
      const { content } = message;
      if (typeof content === 'string') {
        return content;
      }
      if (!Array.isArray(content)) {
        return '';
      }
      return content
        .map((block) =>
          block && block.type === 'text' && typeof block.text === 'string' ? block.text : '',
        )
        .filter(Boolean)
        .join('\n');
    }
  } catch {
    // Unreadable or synthetic sessions are treated as having no authorization.
  }
  return '';
}

const BOUNDARY_CHARS = new Set(['。', '！', '？', '!', '?', '\n', '\r', '；', ';']);

function isBoundary(text, index) {
  const ch = text.charAt(index);
  if (BOUNDARY_CHARS.has(ch)) {
    return true;
  }
  if (ch === '.') {
    const next = text[index + 1];
    return next === undefined || /\s/.test(next);
  }
  return false;
}

function sentenceAt(text, matchStart, matchEnd) {
  let start = matchStart;
  while (start > 0 && !isBoundary(text, start - 1)) {
    start -= 1;
  }
  let end = matchEnd;
  while (end < text.length && !isBoundary(text, end)) {
    end += 1;
  }
  if (end < text.length && isBoundary(text, end)) {
    end += 1;
  }
  return { text: text.slice(start, end), start, end };
}

function isNegated(sentence, matchStart) {
  let prefix = sentence.slice(0, Math.max(0, matchStart));
  // "don't forget to commit" / "别忘了提交" are positive requests.
  prefix = prefix
    .replaceAll(/(?:不要|别)(?:忘记|忘了)/gu, '')
    .replaceAll(/\b(?:don'?t|do\s+not)\s+forget(?:\s+to)?\b/giu, '');
  return ZH_NEGATION.test(prefix) || EN_NEGATION.test(prefix);
}

/*
@param {string} input latest human message text.
@returns {{ allowed: Set<string>, ambiguous: Set<string>, negated: Set<string> }}
*/
// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- fixed bounded trigger-table scan
export function analyzeAuthorization(input) {
  const allowed = new Set();
  const ambiguous = new Set();
  const negated = new Set();
  const text = typeof input === 'string' ? input.normalize('NFKC') : '';
  if (text.trim() === '') {
    return { allowed, ambiguous, negated };
  }

  for (const category of CATEGORY_NAMES) {
    // eslint-disable-next-line security/detect-object-injection -- category is from the frozen CATEGORY_NAMES list
    const specs = TRIGGER_SPECS[category];
    for (const spec of specs) {
      for (const match of text.matchAll(spec.regex)) {
        if (spec.accept && !spec.accept(text, match)) {
          continue;
        }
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

/*
 * @param auth
 * @param categories
@returns {'allowed' | 'ambiguous' | 'missing'}
 */
export function authorizationStatus(auth, categories) {
  if (categories.some((category) => auth.allowed.has(category))) {
    return 'allowed';
  }
  if (categories.some((category) => auth.ambiguous.has(category))) {
    return 'ambiguous';
  }
  return 'missing';
}

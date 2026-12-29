import path from 'node:path';

/* eslint-disable complexity, max-depth, max-lines-per-function, security/detect-object-injection,
  security/detect-possible-timing-attacks, sonarjs/cognitive-complexity -- bounded token-index
  loops over caller-provided command strings; the tokenizer and parsers enumerate grammar states
  and policy token comparisons are not secret comparisons. */

const OPERATORS = new Set([';', '\n', '\r', '|', '&']);
const CD_COMMANDS = new Set(['cd', 'chdir', 'set-location', 'sl']);
const INFO_OPTIONS = new Set(['--version', '-v', '--help', '-h']);
const READ_ONLY_GLOBAL_OPTIONS = new Set([
  '--no-pager',
  '--paginate',
  '-P',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
]);

/*
Split a PowerShell/Bash command line into simple-command segments on
unquoted control operators. Quotes are removed from tokens, so arguments such
as a commit message containing ";" stay inside one token.
 * @param command
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: character-by-character quote-aware tokenizer
export function splitShellSegments(command) {
  const text = typeof command === 'string' ? command : '';
  const segments = [];
  let tokens = [];
  let token = '';
  let hasToken = false;
  let quote = null;

  const pushToken = () => {
    if (!hasToken) {
      return;
    }
    tokens.push(token);
    token = '';
    hasToken = false;
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
    }
    tokens = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote !== null) {
      if (ch === quote) {
        if (quote === "'" && text[index + 1] === "'") {
          token += "'";
          index += 1;
        } else {
          quote = null;
        }
      } else if (
        quote === '"' &&
        index + 1 < text.length &&
        (ch === '`' || (ch === '\\' && text[index + 1] === '"'))
      ) {
        token += text[index + 1];
        index += 1;
      } else {
        token += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '`' && index + 1 < text.length) {
      const next = text[index + 1];
      if (next === '\n' || next === '\r') {
        index += 1;
        if (next === '\r' && text[index + 1] === '\n') {
          index += 1;
        }
        continue;
      }
      token += next;
      hasToken = true;
      index += 1;
      continue;
    }
    if (ch === '\\' && index + 1 < text.length) {
      const next = text[index + 1];
      if (next === '\n' || next === '\r') {
        index += 1;
        if (next === '\r' && text[index + 1] === '\n') {
          index += 1;
        }
        continue;
      }
    }
    if (OPERATORS.has(ch)) {
      pushSegment();
      if ((ch === '|' || ch === '&') && text[index + 1] === ch) {
        index += 1;
      }
      continue;
    }
    if (/\s/u.test(ch)) {
      pushToken();
      continue;
    }
    token += ch;
    hasToken = true;
  }
  pushSegment();
  return segments;
}

function normalizeExecutable(token = '') {
  const base = String(token).split(/[\\/]/u).pop()?.toLowerCase() || '';
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/u, '');
}

/*
Skip PowerShell call operators, `env`, and leading VAR=value assignments.
 * @param tokens
 */
export function locateCommand(tokens) {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === '&' || token === '.') {
      index += 1;
      continue;
    }
    if (/^[A-Za-z_]\w*=/u.test(token)) {
      index += 1;
      continue;
    }
    break;
  }
  return index >= tokens.length
    ? null
    : { name: tokens[index], executable: normalizeExecutable(tokens[index]), next: index + 1 };
}

export function isChangeDirectoryCommand(invocation) {
  return (
    invocation !== null &&
    (CD_COMMANDS.has(invocation.executable) || CD_COMMANDS.has(invocation.name.toLowerCase()))
  );
}

/*
Recognize `git ...` and return the subcommand, remaining arguments, and the
effective working directory after applying any leading `-C <path>` options.
 * @param invocation
 * @param tokens
 * @param baseCwd
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Git global-option grammar parser
function parseGitInvocation(invocation, tokens, baseCwd) {
  if (invocation.executable !== 'git') {
    return null;
  }
  let cwd = path.resolve(baseCwd);
  let isIndirect = false;
  let isInfoOnly = false;
  let index = invocation.next;
  let invalid = null;

  while (index < tokens.length) {
    const token = tokens[index];
    if (token === '-C') {
      if (index + 1 >= tokens.length) {
        invalid = 'git -C is missing its path';
        break;
      }
      cwd = path.resolve(cwd, tokens[index + 1]);
      index += 2;
      continue;
    }
    if (token.startsWith('-C') && token.length > 2) {
      cwd = path.resolve(cwd, token.slice(2));
      index += 1;
      continue;
    }
    if (token === '-c' || token === '--config-env') {
      if (index + 1 >= tokens.length) {
        invalid = `git ${token} is missing its value`;
        break;
      }
      index += 2;
      continue;
    }
    if ((token.startsWith('-c') || token.startsWith('--config-env=')) && token.length > 2) {
      index += 1;
      continue;
    }
    if (token === '--git-dir' || token === '--work-tree') {
      isIndirect = true;
      if (index + 1 >= tokens.length) {
        invalid = `git ${token} is missing its value`;
        break;
      }
      index += 2;
      continue;
    }
    if (token.startsWith('--git-dir=') || token.startsWith('--work-tree=')) {
      isIndirect = true;
      index += 1;
      continue;
    }
    if (INFO_OPTIONS.has(token)) {
      isInfoOnly = true;
      index += 1;
      continue;
    }
    if (READ_ONLY_GLOBAL_OPTIONS.has(token)) {
      index += 1;
      continue;
    }
    if (token === '--') {
      index += 1;
      break;
    }
    if (token.startsWith('-')) {
      invalid = `unsupported global git option: ${token}`;
      break;
    }
    break;
  }

  if (invalid !== null) {
    return { kind: 'git', invalid, cwd, indirect: isIndirect, infoOnly: isInfoOnly };
  }
  if (isInfoOnly || index >= tokens.length) {
    return { kind: 'git', infoOnly: true, cwd, indirect: isIndirect };
  }
  return {
    kind: 'git',
    subcommand: tokens[index].toLowerCase(),
    args: tokens.slice(index + 1),
    cwd,
    indirect: isIndirect,
  };
}

/*
Recognize `gh ...`; the caller decides which subcommands are read-only.
 * @param invocation
 * @param tokens
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: explicit gh global-option and subcommand parser
function parseGhInvocation(invocation, tokens) {
  if (invocation.executable !== 'gh') {
    return null;
  }
  let index = invocation.next;
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const token = tokens[index];
    if (INFO_OPTIONS.has(token)) {
      return { kind: 'gh', infoOnly: true };
    }
    if (token === '--repo' || token === '-R') {
      index += 2;
      continue;
    }
    if (token.startsWith('--repo=')) {
      index += 1;
      continue;
    }
    return { kind: 'gh', invalid: `unsupported global gh option: ${token}` };
  }
  if (index >= tokens.length) {
    return { kind: 'gh', infoOnly: true };
  }
  const main = tokens[index].toLowerCase();
  // `gh api` takes its endpoint and flags directly; it has no nested
  // subcommand like `gh pr view` or `gh issue list`.
  if (main === 'api') {
    return { kind: 'gh', main, sub: null, args: tokens.slice(index + 1) };
  }
  const sub = tokens[index + 1]?.toLowerCase() ?? null;
  return { kind: 'gh', main, sub, args: tokens.slice(index + 2) };
}

export function parseInvocation(tokens, baseCwd) {
  const invocation = locateCommand(tokens);
  return invocation === null
    ? null
    : (parseGitInvocation(invocation, tokens, baseCwd) ?? parseGhInvocation(invocation, tokens));
}

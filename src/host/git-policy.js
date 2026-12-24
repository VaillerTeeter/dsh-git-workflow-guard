import { allowDecision, decideAuthorization, denyDecision } from './decisions.js';
import { inspectRepository as defaultInspectRepository, isFeatureBranch, isProtectedBranch } from './git-state.js';

const READ_ONLY_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'show', 'rev-parse']);
const BRANCH_READ_FLAGS = new Set(['-a', '--all', '-r', '--remotes', '-v', '-vv', '--list', '--show-current', '--no-color']);
const COMMIT_VALUE_LONG_OPTIONS = new Set([
  '--message', '--file', '--reuse-message', '--reedit-message', '--author', '--date',
  '--template', '--cleanup', '--trailer', '--fixup', '--squash', '--pathspec-from-file',
]);
const COMMIT_VALUE_SHORT = new Set(['m', 'F', 'C', 'c', 't']);
const PUSH_VALUE_LONG_OPTIONS = new Set(['--repo', '--receive-pack', '--exec', '--push-option', '--recurse-submodules']);
const TERMINAL_WRITE_MESSAGE = 'Git workflow rule: Git/GitHub writes through terminal_send are not audited and are blocked. Use the one-shot pwsh tool for an explicitly authorized write.';

function isReadOnlyBranch(args) {
  return args.every((arg) => BRANCH_READ_FLAGS.has(arg));
}

function isReadOnlyRemote(args) {
  return args.length === 0 || args.every((arg) => arg === '-v' || arg === '--verbose');
}

function shortClusterProblem(token, valueOptions, banned, reasonFor) {
  for (let index = 1; index < token.length; index += 1) {
    const flag = token[index];
    if (banned.has(flag)) return { reason: reasonFor(flag), takesNext: false };
    if (valueOptions.has(flag)) {
      // The rest of this token is the attached value; only an exact final
      // option letter takes the following argv token as its value.
      return { reason: null, takesNext: index === token.length - 1 };
    }
  }
  return { reason: null, takesNext: false };
}

/**
 * Reject forms of git commit that bypass the user's index (all/include/only
 * or pathspec arguments). A message supplied through -m/-F is still fine.
 */
export function commitArgumentsProblem(args) {
  let skipNext = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token === '--') {
      if (index + 1 < args.length) {
        return 'git commit pathspec arguments bypass the staging area and are not allowed; the user must stage files with git add.';
      }
      continue;
    }
    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      const name = equals >= 0 ? token.slice(0, equals) : token;
      if (name === '--all' || name === '--include' || name === '--only') {
        return `git commit ${name} bypasses the user's staged index and is not allowed.`;
      }
      if (name === '--pathspec-from-file' || name === '--pathspec-file-nul') {
        return 'git commit pathspec-from-file arguments bypass the staging area and are not allowed.';
      }
      if (COMMIT_VALUE_LONG_OPTIONS.has(name) && equals < 0) skipNext = true;
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      const parsed = shortClusterProblem(
        token,
        COMMIT_VALUE_SHORT,
        new Set(['a', 'i', 'o']),
        (flag) => `git commit -${flag} bypasses the user's staged index and is not allowed.`,
      );
      if (parsed.reason !== null) return parsed.reason;
      if (parsed.takesNext) skipNext = true;
      continue;
    }
    return `git commit pathspec argument "${token}" bypasses the staging area and is not allowed; the user must stage files with git add.`;
  }
  return null;
}

function isProtectedPushTarget(token) {
  if (typeof token !== 'string' || token.startsWith('-')) return false;
  let target = token.replace(/^\+/u, '');
  const colon = target.lastIndexOf(':');
  if (colon >= 0) target = target.slice(colon + 1);
  return isProtectedBranch(target);
}

/**
 * Inspect push arguments for force/destructive flags and protected refs.
 * @returns {string | null} a denial reason, or null when no forbidden form is present.
 */
export function pushArgumentsProblem(args) {
  let skipNext = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token === '--') {
      for (const rest of args.slice(index + 1)) {
        if (isProtectedPushTarget(rest)) return 'Git workflow rule: never push to master or main.';
      }
      break;
    }
    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      const name = equals >= 0 ? token.slice(0, equals) : token;
      if (name === '--force' || name === '--force-with-lease' || name === '--force-if-includes') {
        return 'Git workflow rule: never force push.';
      }
      if (name === '--all' || name === '--branches' || name === '--mirror' || name === '--tags' || name === '--prune' || name === '--delete') {
        return `Git workflow rule: git push ${name} is not allowed; only a single feature branch may be pushed.`;
      }
      if (PUSH_VALUE_LONG_OPTIONS.has(name) && equals < 0) skipNext = true;
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      for (let flagIndex = 1; flagIndex < token.length; flagIndex += 1) {
        const flag = token[flagIndex];
        if (flag === 'f') return 'Git workflow rule: never force push.';
        if (flag === 'd') return 'Git workflow rule: git push --delete is not allowed.';
        if (flag === 'o') {
          if (flagIndex === token.length - 1) skipNext = true;
          break;
        }
      }
      continue;
    }
    if (token.startsWith('+')) return 'Git workflow rule: never force push (a leading + refspec forces an update).';
    if (isProtectedPushTarget(token)) return 'Git workflow rule: never push to master or main.';
  }
  return null;
}

function parseSwitchArgs(args) {
  let create = false;
  let target = null;
  let extra = null;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '-c' || token === '--create') {
      if (create || target !== null) return { error: 'duplicate branch creation arguments' };
      if (index + 1 >= args.length) return { error: 'git switch -c is missing the new branch name' };
      create = true;
      target = args[index + 1];
      index += 1;
      continue;
    }
    if (token.startsWith('--create=')) {
      if (create || target !== null) return { error: 'duplicate branch creation arguments' };
      create = true;
      target = token.slice('--create='.length);
      if (target === '') return { error: 'git switch --create is missing the new branch name' };
      continue;
    }
    if (token === '--no-guess' || token === '--no-track') continue;
    if (token.startsWith('-')) {
      return { error: `git switch option "${token}" is not allowed by the guarded local branch flow` };
    }
    if (target === null) {
      target = token;
      continue;
    }
    if (create && extra === null) {
      extra = token;
      continue;
    }
    return { error: 'unexpected extra positional argument to git switch' };
  }
  if (target === null || target === '') return { error: 'git switch is missing a branch name' };
  return { create, target, extra };
}

function evaluateSwitch(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['branch', 'commit'], 'local branch switch', '本地分支切换');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded branch switches.');
  }
  const parsed = parseSwitchArgs(invocation.args);
  if (parsed.error) return denyDecision(`Git workflow rule: ${parsed.error}.`);
  const baselineTarget = parsed.create === false && isProtectedBranch(parsed.target);
  if (!isFeatureBranch(parsed.target) && !baselineTarget) {
    return denyDecision(
      `Git workflow rule: guarded git switch may only create or check out feature branches named `
      + `feat/<description>, fix/<description>, or chore/<description>, or switch to main/master as a baseline branch; `
      + `"${parsed.target}" does not match. Creating master/main via switch is forbidden.`,
    );
  }
  return allowDecision();
}

function parseBranchRenameArgs(args) {
  let target = null;
  if (args.length === 2 && (args[0] === '-m' || args[0] === '--move')) {
    target = args[1];
  } else if (args.length === 1 && args[0].startsWith('--move=')) {
    target = args[0].slice('--move='.length);
  } else {
    return {
      error: 'guarded git branch rename accepts only git branch -m <new-name> or '
        + 'git branch --move <new-name> for the current local branch',
    };
  }
  if (!target || target.startsWith('-')) return { error: 'git branch rename is missing the new branch name' };
  return { target };
}

function evaluateBranchRename(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['branch'], 'local branch rename', '本地分支改名');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded branch renames.');
  }
  const parsed = parseBranchRenameArgs(invocation.args);
  if (parsed.error) return denyDecision(`Git workflow rule: ${parsed.error}.`);
  if (!isFeatureBranch(parsed.target)) {
    return denyDecision(
      `Git workflow rule: guarded git branch -m may only rename the current local branch to a feature branch named `
      + `feat/<description>, fix/<description>, or chore/<description>; "${parsed.target}" does not match. `
      + 'Force rename -M, renaming another branch, branch deletion, and other branch writes remain forbidden.',
    );
  }
  return allowDecision();
}

const OBJECT_ID = /^[0-9a-f]{40,64}$/iu;
const EMPTY_TREE_OIDS = new Set([
  '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
]);

function isZeroOid(value) {
  return typeof value === 'string' && /^0{40,64}$/u.test(value);
}

function branchHistoryAuthorization(context) {
  return decideAuthorization(
    context.auth,
    ['history', 'graft'],
    'guarded branch history maintenance',
    '受控分支历史维护',
  );
}

function inspectCleanFeature(invocation, context, purpose, requireClean = true) {
  const inspect = context.inspectRepository || defaultInspectRepository;
  let repository;
  try {
    repository = inspect(invocation.cwd, { checkStaged: false, checkClean: requireClean });
  } catch (error) {
    return { decision: denyDecision(`Git workflow rule: could not verify the repository before ${purpose}: ${error.message}. Refusing the operation.`) };
  }
  if (!repository.ok) {
    return { decision: denyDecision(`Git workflow rule: could not verify the current branch and working tree before ${purpose} (${repository.reason}). Refusing the operation.`) };
  }
  if (!isFeatureBranch(repository.branch)) {
    return {
      decision: denyDecision(
        `Git workflow rule: ${purpose} is allowed only on a feature branch named feat/<description>, `
        + `fix/<description>, or chore/<description>; the current branch is "${repository.branch}".`,
      ),
    };
  }
  if (requireClean && repository.hasUncommittedChanges !== false) {
    return { decision: denyDecision(`Git workflow rule: ${purpose} requires a clean tracked working tree and index. Commit or discard tracked changes first.`) };
  }
  return { repository };
}

function evaluateCommitTree(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded commit-tree operations.');
  }
  const args = invocation.args;
  const messageFile = args.length === 3 ? args[2] : args[4];
  const validMessageFile = typeof messageFile === 'string' && messageFile !== '' && !messageFile.startsWith('-');
  const emptyMasterShape = (
    args.length === 3
    && EMPTY_TREE_OIDS.has(args[0]?.toLowerCase())
    && args[1] === '-F'
    && validMessageFile
  );
  if (emptyMasterShape) {
    return decideAuthorization(
      context.auth,
      ['emptyMaster', 'history'],
      'empty master baseline commit',
      '空 master 基线提交',
    );
  }
  const authorization = branchHistoryAuthorization(context);
  if (authorization.kind !== 'allow') return authorization;
  const shapeOk = (
    args.length === 3
    && OBJECT_ID.test(args[0])
    && args[1] === '-F'
  ) || (
    args.length === 5
    && OBJECT_ID.test(args[0])
    && args[1] === '-p'
    && OBJECT_ID.test(args[2])
    && args[3] === '-F'
  );
  if (!shapeOk || !validMessageFile) {
    return denyDecision(
      'Git workflow rule: guarded history maintenance accepts only '
      + 'git commit-tree <tree-oid> [-p <parent-oid>] -F <message-file>. Merge commits, extra options, and arbitrary treeish expressions are not allowed.',
    );
  }
  return allowDecision();
}

function evaluateUpdateRef(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded update-ref operations.');
  }
  const args = invocation.args;
  const emptyMasterShape = (
    args.length === 3
    && args[0] === 'refs/heads/master'
    && OBJECT_ID.test(args[1])
    && !isZeroOid(args[1])
    && args[2] === '0'.repeat(args[1].length)
  );
  if (emptyMasterShape) {
    const authorization = decideAuthorization(
      context.auth,
      ['emptyMaster'],
      'empty master branch creation',
      '空 master 分支创建',
    );
    if (authorization.kind !== 'allow') return authorization;
    // Creating a brand-new ref object does not touch the working tree or index,
    // so existing tracked changes are harmless for this baseline-only action.
    const inspected = inspectCleanFeature(invocation, context, 'guarded empty master branch creation', false);
    if (inspected.decision) return inspected.decision;
    return allowDecision();
  }
  const authorization = branchHistoryAuthorization(context);
  if (authorization.kind !== 'allow') return authorization;
  if (args.length !== 3 || !args[0].startsWith('refs/heads/') || !OBJECT_ID.test(args[1]) || !OBJECT_ID.test(args[2])) {
    return denyDecision(
      'Git workflow rule: guarded update-ref accepts only '
      + 'git update-ref refs/heads/<current-feature-branch> <new-oid> <expected-old-oid> with compare-and-swap.',
    );
  }
  const graftAuthorized = context.auth?.allowed?.has?.('graft') === true;
  const purpose = graftAuthorized ? 'guarded feature-branch re-parenting' : 'guarded update-ref';
  const inspected = inspectCleanFeature(invocation, context, purpose, !graftAuthorized);
  if (inspected.decision) return inspected.decision;
  if (args[0] !== `refs/heads/${inspected.repository.branch}`) {
    return denyDecision(`Git workflow rule: guarded update-ref may move only the current branch refs/heads/${inspected.repository.branch}; received "${args[0]}".`);
  }
  return allowDecision();
}

function initArgumentsProblem(args) {
  let positional = 0;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '-q' || token === '--quiet' || token === '--bare') continue;
    if (token === '-b' || token === '--initial-branch') {
      const value = args[index + 1];
      if (!value || value.startsWith('-')) return `git init ${token} requires a branch name.`;
      index += 1;
      continue;
    }
    if (token.startsWith('--initial-branch=')) {
      if (token.length === '--initial-branch='.length) return 'git init --initial-branch requires a branch name.';
      continue;
    }
    if (token.startsWith('-')) {
      return `git init option "${token}" is not allowed by the guarded initialization exception.`;
    }
    positional += 1;
    if (positional > 1) return 'git init accepts at most one target directory.';
  }
  return null;
}

function evaluateInit(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['init'], 'git init', 'git init 初始化仓库');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded git init.');
  }
  const problem = initArgumentsProblem(invocation.args);
  if (problem !== null) return denyDecision(`Git workflow rule: ${problem}`);
  return allowDecision();
}

function evaluateRemoteAdd(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['remote'], 'git remote add', 'git remote add 添加远程');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded remote changes.');
  }
  const args = invocation.args;
  if (args.length !== 3 || args[0]?.toLowerCase() !== 'add' || args[1].startsWith('-') || args[2].startsWith('-')) {
    return denyDecision(
      'Git workflow rule: only the plain form git remote add <name> <url> is allowed by the guarded remote exception; '
      + 'remote remove/rename/set-url/prune/update and extra options remain forbidden.',
    );
  }
  return allowDecision();
}

function evaluateFetch(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['sync'], 'git fetch', 'git fetch 同步远端');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded git fetch.');
  }
  const unsafe = invocation.args.find((arg) => /^(?:--upload-pack|--exec|--server-option|--config)(?:=|$)/u.test(arg));
  if (unsafe !== undefined) {
    return denyDecision(`Git workflow rule: git fetch option "${unsafe}" can override transport or execute helpers and is not allowed.`);
  }
  return allowDecision();
}

function evaluateCommit(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['commit'], 'git commit', 'git commit 提交');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded commits because the branch and staging area cannot be verified safely.');
  }
  const problem = commitArgumentsProblem(invocation.args);
  if (problem !== null) return denyDecision(`Git workflow rule: ${problem}`);

  const inspect = context.inspectRepository || defaultInspectRepository;
  let repository;
  try {
    repository = inspect(invocation.cwd, { checkStaged: true, checkHead: true });
  } catch (error) {
    return denyDecision(`Git workflow rule: could not verify the repository before git commit: ${error.message}. Refusing the commit.`);
  }
  if (!repository.ok) {
    return denyDecision(`Git workflow rule: could not verify the current branch and staging area before git commit (${repository.reason}). Refusing the commit.`);
  }
  const initialCommit = repository.hasCommits === false;
  if (!isFeatureBranch(repository.branch) && !initialCommit) {
    return denyDecision(
      `Git workflow rule: commits must be on a feature branch named feat/<description>, fix/<description>, or chore/<description>; `
      + `the current branch is "${repository.branch}". Create/switch to a feature branch first (with explicit authorization). `
      + 'Never commit directly to master/main.',
    );
  }
  if (!repository.hasStagedChanges) {
    return denyDecision('Git workflow rule: Staging area is empty. Please stage files with git add first.');
  }
  return allowDecision();
}

function evaluatePush(invocation, context) {
  if (context.terminal) return denyDecision(TERMINAL_WRITE_MESSAGE);
  const authorization = decideAuthorization(context.auth, ['push'], 'git push', 'git push 推送');
  if (authorization.kind !== 'allow') return authorization;
  if (invocation.indirect) {
    return denyDecision('Git workflow rule: --git-dir/--work-tree overrides are not allowed for guarded pushes because the branch cannot be verified safely.');
  }
  const problem = pushArgumentsProblem(invocation.args);
  if (problem !== null) return denyDecision(problem);

  const inspect = context.inspectRepository || defaultInspectRepository;
  let repository;
  try {
    repository = inspect(invocation.cwd, { checkStaged: false });
  } catch (error) {
    return denyDecision(`Git workflow rule: could not verify the current branch before git push: ${error.message}. Refusing the push.`);
  }
  if (!repository.ok) {
    return denyDecision(`Git workflow rule: could not verify the current branch before git push (${repository.reason}). Refusing the push.`);
  }
  if (!isFeatureBranch(repository.branch)) {
    return denyDecision(
      `Git workflow rule: only a feature branch named feat/<description>, fix/<description>, or chore/<description> may be pushed; `
      + `the current branch is "${repository.branch}". Never push master/main.`,
    );
  }
  return allowDecision();
}

/**
 * Evaluate one parsed `git ...` command. Unknown or write-like subcommands
 * fail closed; only the documented reads and guarded writes are accepted.
 */
export function evaluateGitInvocation(invocation, context) {
  if (invocation.infoOnly) return allowDecision();
  if (invocation.invalid) {
    return denyDecision(`Git workflow rule: ${invocation.invalid}. Git commands must stay within the documented read-only allowlist and guarded writes.`);
  }
  const { subcommand, args } = invocation;
  if (READ_ONLY_SUBCOMMANDS.has(subcommand)) return allowDecision();
  if (subcommand === 'branch') {
    if (isReadOnlyBranch(args)) return allowDecision();
    return evaluateBranchRename(invocation, context);
  }
  if (subcommand === 'remote') {
    if (isReadOnlyRemote(args)) return allowDecision();
    if (args[0]?.toLowerCase() === 'add') return evaluateRemoteAdd(invocation, context);
    return denyDecision(
      'Git workflow rule: only git remote / git remote -v listing and an explicitly authorized '
      + 'git remote add <name> <url> are allowed; other remote changes are forbidden.',
    );
  }
  if (subcommand === 'stash') {
    return args[0]?.toLowerCase() === 'list'
      ? allowDecision()
      : denyDecision('Git workflow rule: only git stash list is allowed; creating, applying, dropping, or clearing stashes is forbidden.');
  }
  if (subcommand === 'add') {
    return denyDecision(
      'Git workflow rule: NEVER use git add — the user stages files manually. '
      + 'Do not stage files on the user\'s behalf; ask the user to stage them with git add.',
    );
  }
  if (subcommand === 'init') return evaluateInit(invocation, context);
  if (subcommand === 'fetch') return evaluateFetch(invocation, context);
  if (subcommand === 'commit-tree') return evaluateCommitTree(invocation, context);
  if (subcommand === 'update-ref') return evaluateUpdateRef(invocation, context);
  if (subcommand === 'switch') return evaluateSwitch(invocation, context);
  if (subcommand === 'commit') return evaluateCommit(invocation, context);
  if (subcommand === 'push') return evaluatePush(invocation, context);
  if (subcommand === 'checkout') {
    return denyDecision(
      'Git workflow rule: git checkout is forbidden. For the guarded local branch exception use '
      + 'git switch -c feat|fix|chore/<description> or git switch <existing-feature-branch>, with explicit authorization.',
    );
  }
  return denyDecision(
    `Git workflow rule: git ${subcommand || '(unknown)'} is not permitted. `
    + 'Only the documented read-only commands plus explicitly authorized guarded git init, branch rename, commit-tree/update-ref for commit-message maintenance or empty master baseline creation, remote add, fetch, switch, commit, and push are allowed; '
    + 'all other git write subcommands are forbidden.',
  );
}

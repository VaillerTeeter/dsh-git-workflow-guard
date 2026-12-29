import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/* eslint-disable complexity, max-lines-per-function, security/detect-non-literal-fs-filename,
  security/detect-unsafe-regex, sonarjs/cognitive-complexity, sonarjs/no-os-command-from-path,
  sonarjs/super-linear-regex -- repository probes intentionally handle every fail-closed branch;
  paths are resolved from the caller's working directory or a validated .git pointer, and
  read-only Git probes intentionally invoke the CLI resolved from PATH. */

const FEATURE_BRANCH_PATTERN =
  /^(?:feat|fix|chore)\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export function isFeatureBranch(branch) {
  return typeof branch === 'string' && FEATURE_BRANCH_PATTERN.test(branch);
}

/*
True for the protected integration branches; `feature/master` is not protected.
 * @param branch
 */
export function isProtectedBranch(branch) {
  if (typeof branch !== 'string') {
    return false;
  }
  const normalized = branch.replace(/^refs\/heads\//iu, '').toLowerCase();
  return normalized === 'master' || normalized === 'main';
}

/*
Locate the Git directory for a working directory, including linked worktrees
whose `.git` entry is a `gitdir:` pointer file.
 * @param startDir
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: walks ancestor directories safely
function findGitDirectory(startDir) {
  let current;
  try {
    current = path.resolve(startDir);
  } catch {
    return null;
  }
  while (true) {
    const dotGit = path.join(current, '.git');
    let info;
    try {
      info = statSync(dotGit);
    } catch {
      // No usable .git entry here; continue with the parent directory.
    }
    if (info?.isDirectory()) {
      return { root: current, gitDir: dotGit };
    }
    if (info?.isFile()) {
      try {
        const match = /^gitdir:\s*(.+?)\s*$/imu.exec(readFileSync(dotGit, 'utf8'));
        // eslint-disable-next-line max-depth -- pointer branch is already the uncommon path
        if (match) {
          return { root: current, gitDir: path.resolve(current, match[1]) };
        }
      } catch {
        // Unreadable pointer: treat the directory as not belonging to a repository.
      }
      return null;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/*
Read the current branch from HEAD without invoking Git.
 * @param gitDir
 */
function readCurrentBranch(gitDir) {
  try {
    const head = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const match = /^ref:\s*refs\/heads\/(.+)$/u.exec(head);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/*
Read-only check through Git itself. Uses ignored stdio (no pipes) so it also
works under restricted Windows sandboxes. Exit 1 means staged changes exist.
 * @param cwd
 */
function defaultHasStagedChanges(cwd) {
  const result = spawnSync('git', ['diff', '--cached', '--quiet'], {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    timeout: 5000,
  });
  if (result.error) {
    return { known: false, reason: result.error.message };
  }
  if (result.status === 0) {
    return { known: true, hasStagedChanges: false };
  }
  if (result.status === 1) {
    return { known: true, hasStagedChanges: true };
  }
  return {
    known: false,
    reason: `git diff --cached --quiet exited with status ${String(result.status)}`,
  };
}

/*
A history rewrite requires a clean tracked working tree and index. Untracked
files are ignored because Git leaves them alone during a rebase. Both checks
use ignored stdio for the same sandbox compatibility as staging detection.
 * @param cwd
 */
function defaultHasUncommittedChanges(cwd) {
  const unstaged = spawnSync('git', ['diff', '--quiet'], {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    timeout: 5000,
  });
  if (unstaged.error) {
    return { known: false, reason: unstaged.error.message };
  }
  if (unstaged.status !== 0 && unstaged.status !== 1) {
    return {
      known: false,
      reason: `git diff --quiet exited with status ${String(unstaged.status)}`,
    };
  }
  const staged = spawnSync('git', ['diff', '--cached', '--quiet'], {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    timeout: 5000,
  });
  if (staged.error) {
    return { known: false, reason: staged.error.message };
  }
  if (staged.status !== 0 && staged.status !== 1) {
    return {
      known: false,
      reason: `git diff --cached --quiet exited with status ${String(staged.status)}`,
    };
  }
  return { known: true, hasUncommittedChanges: unstaged.status === 1 || staged.status === 1 };
}

/*
Detect whether HEAD resolves to a commit. A fresh `git init` repository has
an unborn HEAD (exit 1); this is the only case where the first commit may
land on the initial default branch instead of a feature branch.
 * @param cwd
 */
function defaultHasCommits(cwd) {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    timeout: 5000,
  });
  if (result.error) {
    return { known: false, reason: result.error.message };
  }
  if (result.status === 0) {
    return { known: true, hasCommits: true };
  }
  if (result.status === 1) {
    return { known: true, hasCommits: false };
  }
  return {
    known: false,
    reason: `git rev-parse --verify --quiet HEAD exited with status ${String(result.status)}`,
  };
}

/*
Inspect the repository containing `cwd`. For commit checks the index is
queried too (and, when requested, whether HEAD has a commit yet); push
checks only need the branch. Unknown state is reported as `ok: false` so
the guard can fail closed instead of guessing.
 * @param cwd
 * @param options
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: cohesive fail-closed repository probe
export function inspectRepository(cwd, options = {}) {
  const {
    checkStaged = false,
    hasStagedChanges = defaultHasStagedChanges,
    checkHead = false,
    hasCommits = defaultHasCommits,
    checkClean = false,
    hasUncommittedChanges = defaultHasUncommittedChanges,
  } = options;
  const repository = findGitDirectory(cwd);
  if (repository === null) {
    return { ok: false, reason: `not inside a Git repository: ${cwd}` };
  }
  const branch = readCurrentBranch(repository.gitDir);
  if (branch === null) {
    return {
      ok: false,
      gitDir: repository.gitDir,
      reason: 'HEAD is detached or its branch cannot be read',
    };
  }
  const result = { ok: true, branch, root: repository.root, gitDir: repository.gitDir };
  if (checkStaged) {
    let staged;
    try {
      staged = hasStagedChanges(cwd);
    } catch (error) {
      return {
        ...result,
        ok: false,
        reason: `could not inspect the staging area: ${error.message}`,
      };
    }
    if (!staged?.known) {
      return {
        ...result,
        ok: false,
        reason: staged?.reason || 'could not inspect the staging area',
      };
    }
    result.hasStagedChanges = staged.hasStagedChanges === true;
  }
  if (checkHead) {
    let head;
    try {
      head = hasCommits(cwd);
    } catch (error) {
      return { ...result, ok: false, reason: `could not inspect HEAD: ${error.message}` };
    }
    if (!head?.known) {
      return { ...result, ok: false, reason: head?.reason || 'could not inspect HEAD' };
    }
    result.hasCommits = head.hasCommits === true;
  }
  if (checkClean) {
    let clean;
    try {
      clean = hasUncommittedChanges(cwd);
    } catch (error) {
      return {
        ...result,
        ok: false,
        reason: `could not inspect working tree cleanliness: ${error.message}`,
      };
    }
    if (!clean?.known) {
      return {
        ...result,
        ok: false,
        reason: clean?.reason || 'could not inspect working tree cleanliness',
      };
    }
    result.hasUncommittedChanges = clean.hasUncommittedChanges === true;
  }
  return result;
}

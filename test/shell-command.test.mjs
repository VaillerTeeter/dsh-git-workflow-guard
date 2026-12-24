import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { locateCommand, parseInvocation, splitShellSegments } from '../src/host/shell-command.js';

const cwd = path.resolve('/work/example');
const parse = (command, base = cwd) => {
  const segments = splitShellSegments(command);
  return segments.map((tokens) => parseInvocation(tokens, base));
};

test('shell tokenizer splits control operators but preserves quoted content', () => {
  assert.deepEqual(splitShellSegments('git status; git commit -m "fix: a; b && c"'), [
    ['git', 'status'],
    ['git', 'commit', '-m', 'fix: a; b && c'],
  ]);
  assert.deepEqual(splitShellSegments("git log --grep='x|y' | Select-Object -First 5"), [
    ['git', 'log', '--grep=x|y'],
    ['Select-Object', '-First', '5'],
  ]);
  assert.deepEqual(splitShellSegments("Write-Output 'not a separator ; &&'"), [
    ['Write-Output', 'not a separator ; &&'],
  ]);
  assert.deepEqual(splitShellSegments('git status &&\n git diff --staged'), [
    ['git', 'status'],
    ['git', 'diff', '--staged'],
  ]);
});

test('git global options are parsed, including -C, -c, and indirect repository flags', () => {
  const [status] = parse('git status');
  assert.equal(status.kind, 'git');
  assert.equal(status.subcommand, 'status');
  assert.equal(status.cwd, cwd);

  const [moved] = parse('git -C sub/dir status');
  assert.equal(moved.cwd, path.resolve(cwd, 'sub/dir'));
  assert.equal(path.basename(moved.cwd), 'dir');
  assert.equal(moved.subcommand, 'status');

  const [attached] = parse('git -Csub/dir log');
  assert.equal(attached.cwd, path.resolve(cwd, 'sub/dir'));

  const [configOverride] = parse('git -c color.ui=false --no-pager diff --staged');
  assert.equal(configOverride.subcommand, 'diff');
  assert.deepEqual(configOverride.args, ['--staged']);

  const [indirect] = parse('git --git-dir=C:/other/.git commit -m x');
  assert.equal(indirect.indirect, true);
  assert.equal(indirect.subcommand, 'commit');

  const [version] = parse('git --version');
  assert.equal(version.infoOnly, true);
  const [invalid] = parse('git --unknown-global status');
  assert.match(invalid.invalid, /unsupported global git option/);
  assert.equal(parseInvocation(['git'], cwd).infoOnly, true);
});

test('gh and executable paths are recognized; unrelated commands are ignored', () => {
  const [pr] = parse('gh pr view 123 --json title');
  assert.equal(pr.kind, 'gh');
  assert.equal(pr.main, 'pr');
  assert.equal(pr.sub, 'view');

  const [api] = parse('gh api -X POST repos/owner/repo/issues');
  assert.equal(api.main, 'api');
  assert.equal(api.sub, null);
  assert.deepEqual(api.args, ['-X', 'POST', 'repos/owner/repo/issues']);

  const [repoScoped] = parse('gh --repo owner/repo pr list');
  assert.equal(repoScoped.main, 'pr');
  assert.equal(repoScoped.sub, 'list');

  const [plain] = parse('Write-Output hello');
  assert.equal(plain, null);

  assert.equal(parseInvocation(['git.cmd', 'status'], cwd).subcommand, 'status');
  const absolute = '"C:\\Program Files\\Git\\cmd\\git.exe" status';
  assert.equal(parse(absolute)[0].subcommand, 'status');
  assert.equal(parse('& git status')[0].subcommand, 'status');
  assert.equal(parse('FOO=bar git status')[0].subcommand, 'status');
  assert.equal(locateCommand(['&', 'git', 'status']).executable, 'git');
});

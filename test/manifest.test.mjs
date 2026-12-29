import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('manifest exports and files describe the Host-only global bundle', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(manifest.name, 'dsh-git-workflow-guard');
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(manifest.exports['.'], './src/index.js');
  assert.equal(manifest.exports['./icon'], './assets/icon.svg');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.dsh.client, undefined);
  for (const relative of ['./src/index.js', './assets/icon.svg', './cordis.patch.yml']) {
    await access(path.join(root, relative));
    assert.ok(manifest.files.includes(relative.slice(2)), `${relative} must be listed in files`);
  }
  assert.ok(manifest.files.includes('src/host'));
  assert.ok(manifest.files.includes('locale/*.json'));
  for (const locale of ['zh', 'en']) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads a manifest-listed locale fixture
    const meta = JSON.parse(await readFile(path.join(root, 'locale', `${locale}.json`), 'utf8'));
    assert.equal(typeof meta.meta.title, 'string');
    assert.equal(typeof meta.meta.description, 'string');
  }
  const icon = await readFile(path.join(root, 'assets/icon.svg'), 'utf8');
  assert.match(icon, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(icon, /<\/svg>\s*$/);

  const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id: git-workflow-guard/);
  assert.match(patch, /dsh-git-workflow-guard/);
});

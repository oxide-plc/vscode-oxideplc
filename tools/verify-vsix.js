'use strict';
// Inspect our packaged artifact; only the declared runtime payload may ship.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const yauzl = require('yauzl');
const root = path.resolve(__dirname, '..');
const runtime = ['package.json', 'extension.js', 'core.js', 'README.md', 'CHANGELOG.md', 'LICENSE', 'NOTICE', 'assets/icon.png'];
const packaged = name => ({ 'README.md': 'readme.md', 'CHANGELOG.md': 'changelog.md', LICENSE: 'LICENSE.txt' }[name] || name);
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
async function verify(file) {
  const bytes = await fs.readFile(file);
  assert.ok(bytes.length > 0 && bytes.length <= 2 * 1024 * 1024, 'bounded VSIX size');
  const allowed = new Set(['[Content_Types].xml', 'extension.vsixmanifest', ...runtime.map(f => `extension/${packaged(f)}`)]);
  const entries = new Map();
  await new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    zip.on('error', reject);
    zip.on('entry', entry => {
      try {
        assert.ok(allowed.has(entry.fileName), `unexpected VSIX entry: ${JSON.stringify(entry.fileName.slice(0, 200))}`);
        assert.ok(!entries.has(entry.fileName), 'duplicate ZIP entry');
        assert.ok(entry.uncompressedSize <= 512 * 1024, 'bounded entry size');
        assert.notEqual((entry.externalFileAttributes >>> 16) & 0xf000, 0xa000, 'no symlinks');
      } catch (e) { zip.close(); reject(e); return; }
      zip.openReadStream(entry, (err, stream) => {
        if (err) { reject(err); return; }
        const chunks = []; let size = 0;
        stream.on('error', reject);
        stream.on('data', chunk => {
          size += chunk.length;
          if (size > 512 * 1024) { stream.destroy(Error('entry expansion limit')); return; }
          chunks.push(chunk);
        });
        stream.on('end', () => { entries.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
      });
    });
    zip.on('end', resolve);
    zip.readEntry();
  }));
  assert.deepEqual([...entries.keys()].sort(), [...allowed].sort());
  const source = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(entries.get('extension/package.json'));
  assert.deepEqual(manifest, source, 'packaged manifest must match reviewed source');
  assert.equal(manifest.publisher, 'oxide-plc');
  assert.equal(manifest.name, 'oxideplc');
  assert.equal(manifest.version, source.version);
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
  assert.equal(manifest.browser, undefined);
  assert.deepEqual(manifest.capabilities, source.capabilities);
  const xml = entries.get('extension.vsixmanifest').toString('utf8');
  assert.match(xml, /Id="Microsoft\.VisualStudio\.Code\.PreRelease" Value="true"/);
  assert.match(xml, /Publisher="oxide-plc"/);
  const hashes = {};
  for (const name of runtime.filter(f => !['package.json', 'README.md', 'CHANGELOG.md'].includes(f))) {
    const data = entries.get(`extension/${packaged(name)}`);
    assert.deepEqual(data, await fs.readFile(path.join(root, name)), `runtime bytes: ${name}`);
    hashes[name] = hash(data);
  }
  return { identity: `${manifest.publisher}.${manifest.name}`, version: manifest.version, prerelease: true,
    sha256: hash(bytes), entries: [...entries.keys()].sort(), runtime_sha256: hashes };
}
module.exports = { verify };
if (require.main === module) verify(process.argv[2]).then(async report => {
  const json = JSON.stringify(report, null, 2) + '\n';
  if (process.argv[3]) await fs.writeFile(process.argv[3], json);
  else process.stdout.write(json);
}).catch(error => { console.error(error.message); process.exitCode = 1; });

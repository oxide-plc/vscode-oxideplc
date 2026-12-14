'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const yauzl = require('yauzl');
const { ZipFile } = require('yazl');
const { verify } = require('./verify-vsix');
const run = promisify(execFile);
async function read(file) {
  const map = new Map();
  await new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    zip.on('error', reject); zip.on('end', resolve);
    zip.on('entry', entry => zip.openReadStream(entry, (err, stream) => {
      if (err) return reject(err);
      const chunks = []; stream.on('data', b => chunks.push(b)); stream.on('error', reject);
      stream.on('end', () => { map.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
    })); zip.readEntry();
  }));
  return map;
}
async function write(file, entries) {
  const zip = new ZipFile(); const chunks = [];
  const done = new Promise((resolve, reject) => {
    zip.outputStream.on('data', b => chunks.push(b));
    zip.outputStream.on('error', reject); zip.outputStream.on('end', resolve);
  });
  for (const [name, data] of entries) zip.addBuffer(data, name);
  zip.end(); await done; await fs.writeFile(file, Buffer.concat(chunks));
}
test('inspect actual VSIX and reject payload, licensing, runtime and manifest tampering', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'oxide-vsix-contract-'));
  try {
    const original = path.join(temporary, 'original.vsix');
    await run(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package', '--no-dependencies', '--pre-release', '--out', original], { cwd: path.resolve(__dirname, '..') });
    const report = await verify(original); assert.equal(report.identity, 'oxide-plc.oxideplc');
    const source = await read(original);
    const cases = [
      ['unexpected file', data => data.set('extension/tools/internal.txt', Buffer.from('not runtime'))],
      ['missing license', data => data.delete('extension/LICENSE.txt')],
      ['modified runtime', data => data.set('extension/core.js', Buffer.from('module.exports = {};'))],
      ['activation widened', data => { const p = JSON.parse(data.get('extension/package.json')); p.activationEvents = ['*']; data.set('extension/package.json', Buffer.from(JSON.stringify(p))); }],
      ['wrong channel', data => data.set('extension.vsixmanifest', Buffer.from(data.get('extension.vsixmanifest').toString().replace('Id="Microsoft.VisualStudio.Code.PreRelease" Value="true"', 'Id="Microsoft.VisualStudio.Code.PreRelease" Value="false"')))],
      ['oversized entry', data => data.set('extension/core.js', Buffer.alloc(512 * 1024 + 1))]
    ];
    for (const [name, mutate] of cases) await t.test(name, async () => {
      const altered = new Map(source); mutate(altered);
      const file = path.join(temporary, 'altered.vsix'); await write(file, altered);
      await assert.rejects(verify(file));
    });
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
});

'use strict';
// Explicit maintainer/CI tool. The extension runtime never downloads compilers.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
async function main() {
  const lock = require('./compiler-lock.json');
  const target = lock.targets[`${process.platform}-${process.arch}`];
  if (!target) throw Error('Unsupported native test host');
  const folder = `oxideplc-${lock.version}-${target.target}`;
  const suffix = process.platform === 'win32' ? '.zip' : '.tar.gz';
  const response = await fetch(`https://github.com/oxide-plc/oxide-plc/releases/download/v${lock.version}/${folder}${suffix}`, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`Compiler download HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 32 * 1024 * 1024 || crypto.createHash('sha256').update(bytes).digest('hex') !== target.sha256) throw Error('Compiler archive digest mismatch');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oxide-editor-compiler-'));
  const archive = path.join(directory, `compiler${suffix}`);
  await fs.writeFile(archive, bytes);
  if (process.platform === 'win32') {
    execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $env:OXIDE_ARCHIVE -DestinationPath $env:OXIDE_DIRECTORY"], { env: { ...process.env, OXIDE_ARCHIVE: archive, OXIDE_DIRECTORY: directory }, timeout: 60000 });
  } else execFileSync('tar', ['-xzf', archive, '-C', directory], { timeout: 60000 });
  const compiler = path.join(directory, folder, process.platform === 'win32' ? 'oxideplc.exe' : 'oxideplc');
  const provenance = JSON.parse(await fs.readFile(path.join(directory, folder, 'BUILD.json'), 'utf8'));
  if (provenance.commit !== lock.source_commit) throw Error('Compiler source mismatch');
  if (execFileSync(compiler, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim() !== `oxideplc ${lock.version}`) throw Error('Compiler identity mismatch');
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `compiler=${compiler}\n`);
  console.log(compiler);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });

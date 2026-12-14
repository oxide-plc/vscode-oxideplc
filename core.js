'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs/promises');

const VERSION = 'oxideplc 1.0.0-alpha.3';
const SUPPORTED_VERSIONS = Object.freeze([VERSION, 'oxideplc 1.0.0-alpha.2', 'oxideplc 1.0.0-alpha.1', 'oxideplc 1.0.0-alpha']);
const compatibleVersion = value => SUPPORTED_VERSIONS.includes(value);
const TARGETS = ['s7-1200', 's7-1500', 'iec-st'];
const MAX_SOURCE = 256 * 1024;
const MAX_OUTPUT = 8 * 1024 * 1024;

function clean(text) {
  return String(text).slice(0, 4096).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}
async function readBounded(file, limit) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw Error('Expected a bounded regular file.');
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(limit + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > limit) throw Error('File exceeded the size limit.');
    return buffer.subarray(0, used);
  } finally { await handle.close(); }
}
async function savedSource(file, root, text) {
  if (!inside(await fs.realpath(root), await fs.realpath(file))) throw Error('Source must be inside the selected local workspace.');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > MAX_SOURCE) throw Error('Source must be a regular file of at most 256 KiB.');
  const bytes = await readBounded(file, MAX_SOURCE);
  if (bytes.length > MAX_SOURCE || bytes.toString('utf8') !== text) throw Error('Save the source before running the PLC command.');
}
function argumentsFor(action, input, target, output) {
  if (!['check', 'build'].includes(action) || !TARGETS.includes(target) || !path.isAbsolute(input)) throw Error('Invalid PLC request.');
  const args = [action, input, '--target', target, '--message-format', 'json'];
  if (action === 'build') {
    const ext = target === 'iec-st' ? '.st' : '.scl';
    if (!output || !path.isAbsolute(output) || path.extname(output) !== ext || path.resolve(output) === path.resolve(input)) throw Error(`Choose a new ${ext} output file.`);
    args.push('-o', output, '--source-map');
  }
  return args;
}
function runTool(executable, args, { cwd, signal, timeout = 30000, maxBytes = MAX_OUTPUT } = {}) {
  return new Promise((resolve, reject) => {
    if (!path.isAbsolute(executable)) return reject(Error('Configure a user-only absolute oxideplc.compilerPath.'));
    if (signal?.aborted) return reject(Error('PLC command cancelled.'));
    let child, timer, killTimer, done = false, size = 0;
    const stdout = [], stderr = [];
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error && child?.pid) {
        child.kill();
        // shortcut: terminate only this trusted executable; add process-tree isolation before supporting tools that spawn children.
        killTimer = setTimeout(() => child.kill('SIGKILL'), 1000);
        killTimer.unref();
      }
      error ? reject(error) : resolve(value);
    };
    const abort = () => finish(Error('PLC command cancelled.'));
    try {
      child = spawn(executable, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch { return finish(Error('Cannot start oxideplc; review the configured executable.')); }
    const collect = list => chunk => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) return finish(Error('PLC report exceeded the output limit.'));
      list.push(chunk);
    };
    child.stdout.on('error', () => finish(Error('Cannot read PLC report.')));
    child.stderr.on('error', () => finish(Error('Cannot read PLC report.')));
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.on('error', () => finish(Error('Cannot start oxideplc; review the configured executable.')));
    child.on('close', (code, endedBySignal) => {
      clearTimeout(killTimer);
      if (endedBySignal) return finish(Error('PLC process ended by signal.'));
      finish(null, { code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    });
    timer = setTimeout(() => finish(Error('PLC command timed out.')), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
function positions(text) {
  const lines = text.split('\n').map(s => s.endsWith('\r') ? s.slice(0, -1) : s);
  const offsets = new Map();
  return point => {
    if (!point || !Number.isSafeInteger(point.line) || !Number.isSafeInteger(point.column) || point.line < 1 || point.line > lines.length || point.column < 1) throw Error('Invalid PLC source position.');
    const line = point.line - 1;
    if (!offsets.has(line)) {
      const units = [0];
      for (const scalar of lines[line]) units.push(units.at(-1) + scalar.length);
      offsets.set(line, units);
    }
    const units = offsets.get(line);
    if (point.column > units.length) throw Error('Invalid PLC source column.');
    return { line, character: units[point.column - 1] };
  };
}
function report(result, { action, input, target, text, generated }) {
  let value;
  try { value = JSON.parse(result.code === 0 ? result.stdout : result.stderr); }
  catch { throw Error('Invalid PLC JSON report.'); }
  if (!value || value.schema_version !== 1 || (result.code === 0 ? result.stderr.trim() : result.stdout.trim())) throw Error('Unsupported or conflicting PLC report.');
  const identity = () => {
    if (!value.source || value.source.package !== null || value.source.path !== input) throw Error('PLC source identity mismatch.');
  };
  if (result.code !== 0) {
    if (value.kind !== 'diagnostic' || value.severity !== 'error' || typeof value.message !== 'string') throw Error('Invalid PLC error report.');
    if (value.code === null && value.location === null && value.source === null) return { kind: 'operational', message: clean(value.message) };
    if (!/^OXIDE-E\d{4}$/.test(value.code)) throw Error('Invalid PLC diagnostic code.');
    identity();
    return { kind: 'diagnostic', code: value.code, message: clean(value.message), point: positions(text)(value.location) };
  }
  identity();
  if (action === 'check') {
    if (value.kind !== 'success' || value.action !== 'check') throw Error('Invalid PLC success report.');
    return value;
  }
  if (value.kind !== 'source_map' || value.target !== target || !Buffer.isBuffer(generated) || value.generated_bytes !== generated.length || !Array.isArray(value.mappings) || value.mappings.length > 65536) throw Error('Invalid PLC source map.');
  const point = positions(text);
  let end = 0;
  for (const m of value.mappings) {
    const g = m?.generated;
    if (!g || !Number.isSafeInteger(g.start) || !Number.isSafeInteger(g.end) || g.start < end || g.end <= g.start || g.end > generated.length || typeof m.origin !== 'string' || m.origin.length > 64) throw Error('Invalid generated range.');
    for (const offset of [g.start, g.end]) {
      if (offset < generated.length && (generated[offset] & 0xc0) === 0x80) throw Error('Generated range splits UTF-8.');
    }
    const start = point(m.source?.start), stop = point(m.source?.end);
    if (stop.line < start.line || (stop.line === start.line && stop.character < start.character)) throw Error('Invalid source range.');
    end = g.end;
  }
  return value;
}
module.exports = { VERSION, SUPPORTED_VERSIONS, compatibleVersion, TARGETS, MAX_SOURCE, MAX_OUTPUT, clean, inside, readBounded, savedSource, argumentsFor, runTool, positions, report };

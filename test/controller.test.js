'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createController } = require('../extension');
const core = require('../core');

async function harness(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oxide-controller-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'logic.rs'), output = path.join(root, 'logic.st');
  const text = 'pub fn f() -> bool { true }\n';
  await fs.writeFile(input, text);
  const uri = file => ({ scheme: 'file', fsPath: file, toString: () => file });
  const document = { uri: uri(input), version: 1, isDirty: false, getText: () => text };
  const commands = new Map(), values = new Map(), messages = [], events = {}, calls = [];
  const disposable = { dispose() {} };
  const state = { target: 'iec-st', compiler: path.resolve('trusted-oxideplc'), report: 'success', token: { isCancellationRequested: false, onCancellationRequested(fn) { state.cancel = fn; return disposable; } } };
  class Position { constructor(line, character) { Object.assign(this, { line, character }); } }
  class Range { constructor(...args) { this.args = args; } }
  class Diagnostic { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } }
  const vscode = {
    env: {}, Uri: { file: uri }, Position, Range, Selection: Range, Diagnostic,
    DiagnosticSeverity: { Error: 0 }, ProgressLocation: { Notification: 15 },
    languages: { createDiagnosticCollection: () => ({ set: (uri, list) => values.set(uri.fsPath, list), delete: uri => values.delete(uri.fsPath), dispose() {} }) },
    commands: { registerCommand(name, fn) { commands.set(name, fn); return disposable; } },
    workspace: {
      isTrusted: true, getWorkspaceFolder: () => ({ uri: uri(root) }),
      getConfiguration: () => ({ inspect: () => ({ globalValue: state.compiler, workspaceValue: path.resolve('evil-override') }) }),
      onDidChangeTextDocument(fn) { events.change = fn; return disposable; },
      onDidCloseTextDocument(fn) { events.close = fn; return disposable; },
      async openTextDocument(value) { return value.fsPath ? document : { getText: () => value.content, uri: { fsPath: 'map.json' } }; }
    },
    window: {
      activeTextEditor: { document },
      createOutputChannel: () => ({ appendLine: message => messages.push(message), dispose() {} }),
      showQuickPick: async items => typeof items[0] === 'string' ? state.target : items[0],
      showSaveDialog: async () => uri(output),
      showErrorMessage: message => messages.push(message), showWarningMessage: message => messages.push(message), showInformationMessage: message => messages.push(message),
      withProgress: async (_options, fn) => fn({}, state.token),
      showTextDocument: async doc => { state.shown = doc; if (state.onShow) state.onShow(); return { revealRange: range => { state.revealed = range; } }; }
    }
  };
  const run = async (executable, args, options) => {
    calls.push({ executable, args, options });
    if (args[0] === '--version') return { code: 0, stdout: state.badVersion ? 'oxideplc wrong' : core.VERSION, stderr: '' };
    if (state.during) await state.during(options);
    if (state.report === 'malformed') return { code: 0, stdout: '{}', stderr: '' };
    const source = { package: null, path: input };
    if (state.report === 'diagnostic') return { code: 1, stdout: '', stderr: JSON.stringify({ schema_version: 1, kind: 'diagnostic', severity: 'error', code: 'OXIDE-E0003', source, location: { line: 1, column: 8 }, message: 'type error' }) };
    if (args[0] === 'build') {
      await fs.writeFile(output, 'code');
      return { code: 0, stderr: '', stdout: JSON.stringify({ schema_version: 1, kind: 'source_map', source, target: 'iec-st', generated_bytes: 4, mappings: [{ generated: { start: 0, end: 4 }, source: { start: { line: 1, column: 1 }, end: { line: 1, column: 4 } }, origin: 'return' }] }) };
    }
    return { code: 0, stdout: JSON.stringify({ schema_version: 1, kind: 'success', action: 'check', source }), stderr: '' };
  };
  const controller = createController(vscode, run);
  t.after(() => controller.subscriptions.forEach(s => s.dispose()));
  return { state, vscode, document, commands, values, messages, events, calls, output, input };
}
test('activation is inert; trust/local/dirty/config guards stop all tooling', async t => {
  const h = await harness(t);
  assert.equal(h.calls.length, 0);
  h.vscode.workspace.isTrusted = false;
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'error');
  h.vscode.workspace.isTrusted = true; h.vscode.env.remoteName = 'ssh';
  assert.equal((await h.commands.get('oxideplc.build')()).status, 'error');
  delete h.vscode.env.remoteName; h.document.isDirty = true;
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'error');
  h.document.isDirty = false; h.state.compiler = undefined;
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'error');
  assert.equal(h.calls.length, 0);
});
test('explicit requests use only user executable; diagnostics clear on edits and success', async t => {
  const h = await harness(t); h.state.report = 'diagnostic';
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'diagnostic');
  assert.equal(h.calls[0].executable, h.state.compiler);
  assert.equal(h.values.get(h.input)[0].code, 'OXIDE-E0003');
  assert.equal(h.values.get(h.input)[0].source, 'OxidePLC');
  assert.equal(h.values.get(h.input)[0].range.args[0].character, 7);
  h.events.change({ document: h.document }); assert.equal(h.values.size, 0);
  h.state.report = 'success';
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'success');
  assert.equal(h.values.size, 0);
});
test('target cancellation and incompatible/malformed tools fail without false success', async t => {
  const h = await harness(t); h.state.target = undefined;
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'cancelled');
  assert.equal(h.calls.length, 0);
  h.state.target = 'iec-st'; h.state.badVersion = true;
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'error');
  assert.equal(h.calls.length, 1);
  h.state.badVersion = false; h.state.report = 'malformed';
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'error');
});
test('progress cancellation, changed input and busy requests cannot publish success', async t => {
  const h = await harness(t);
  h.state.during = async () => {
    assert.equal((await h.commands.get('oxideplc.check')()).status, 'busy');
    h.state.cancel();
  };
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'cancelled');
  h.state.during = async () => { h.document.version++; h.events.change({ document: h.document }); };
  assert.equal((await h.commands.get('oxideplc.check')()).status, 'cancelled');
  assert.equal(h.values.size, 0);
  h.state.during = undefined;
  h.state.onShow = () => h.state.cancel();
  assert.equal((await h.commands.get('oxideplc.build')()).status, 'cancelled');
  assert.equal((await h.commands.get('oxideplc.showOrigin')()).status, 'error');
});
test('build map is displayed, navigates through UTF-16 ranges, and refuses stale source/output', async t => {
  const h = await harness(t);
  assert.equal((await h.commands.get('oxideplc.build')()).status, 'success');
  assert.equal(JSON.parse(h.state.shown.getText()).kind, 'source_map');
  assert.equal((await h.commands.get('oxideplc.showOrigin')()).status, 'success');
  assert.deepEqual(h.state.revealed.args, [0, 0, 0, 3]);
  await fs.writeFile(h.output, 'evil');
  assert.equal((await h.commands.get('oxideplc.showOrigin')()).status, 'error');
  assert.equal((await h.commands.get('oxideplc.build')()).status, 'success');
  h.events.change({ document: h.document });
  assert.equal((await h.commands.get('oxideplc.showOrigin')()).status, 'error');
  assert.equal((await h.commands.get('oxideplc.build')()).status, 'success');
  h.state.onShow = () => h.events.change({ document: h.document });
  assert.equal((await h.commands.get('oxideplc.showOrigin')()).status, 'error');
});

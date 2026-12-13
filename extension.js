'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('./core');
const messageFor = error => error.code ? 'Local file access failed; review source/output permissions.' : core.clean(error.message);
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function createController(vscode, run = core.runTool) {
  const diagnostics = vscode.languages.createDiagnosticCollection('oxideplc');
  const output = vscode.window.createOutputChannel('OxidePLC');
  let busy = false, current, lastMap;
  function localTrust() {
    if (!vscode.workspace.isTrusted) throw Error('Trust this workspace before running PLC commands.');
    if (vscode.env.remoteName) throw Error('Only local desktop workspaces are supported.');
  }
  function compiler() {
    // Deliberately ignore workspace, folder and language-specific executable overrides.
    const executable = vscode.workspace.getConfiguration('oxideplc').inspect('compilerPath')?.globalValue;
    if (typeof executable !== 'string' || !path.isAbsolute(executable)) throw Error('Set a user-only absolute oxideplc.compilerPath to the reviewed local oxideplc executable.');
    return executable;
  }
  function invalidate(document) {
    diagnostics.delete(document.uri);
    if (lastMap && [lastMap.input, lastMap.output].includes(document.uri.fsPath)) lastMap = undefined;
    if (current?.input === document.uri.fsPath) current.abort.abort();
  }
  async function execute(action) {
    let abort;
    if (busy) {
      void vscode.window.showWarningMessage('A PLC command is already running.');
      return { status: 'busy' };
    }
    try {
      localTrust();
      const document = vscode.window.activeTextEditor?.document;
      if (!document || document.uri.scheme !== 'file' || path.extname(document.uri.fsPath) !== '.rs' || document.isDirty) throw Error('Open a saved local .rs file inside a trusted workspace.');
      const folder = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!folder || folder.uri.scheme !== 'file') throw Error('Open the source in a local workspace.');
      const executable = compiler();
      busy = true;
      const input = document.uri.fsPath, text = document.getText(), version = document.version;
      diagnostics.delete(document.uri);
      lastMap = undefined;
      const target = await vscode.window.showQuickPick(core.TARGETS, { placeHolder: 'Select the explicit PLC source target' });
      if (!target) return { status: 'cancelled' };
      let destination;
      if (action === 'build') {
        const extension = target === 'iec-st' ? 'st' : 'scl';
        destination = await vscode.window.showSaveDialog({ title: 'Choose a new generated-source file (overwrites are refused)', filters: { 'PLC source': [extension] }, defaultUri: vscode.Uri.file(input.replace(/\.rs$/, `.${extension}`)) });
        if (!destination) return { status: 'cancelled' };
        if (destination.scheme !== 'file') throw Error('Output must be a local file.');
      }
      const args = core.argumentsFor(action, input, target, destination?.fsPath);
      await core.savedSource(input, folder.uri.fsPath, text);
      abort = new AbortController();
      current = { input, abort };
      return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `OxidePLC ${action}`, cancellable: true }, async (_progress, token) => {
        const cancelled = token.onCancellationRequested(() => abort.abort());
        if (token.isCancellationRequested) abort.abort();
        try {
          function unchanged() {
            localTrust();
            if (abort.signal.aborted) throw Error('PLC command cancelled.');
            if (document.isDirty || document.version !== version) throw Error('Source changed; run the command again after saving.');
          }
          unchanged();
          const options = { cwd: folder.uri.fsPath, signal: abort.signal };
          const versionResult = await run(executable, ['--version'], { ...options, timeout: 5000, maxBytes: 1024 });
          if (versionResult.code !== 0 || versionResult.stderr.trim() || !core.compatibleVersion(versionResult.stdout.trim())) throw Error(`Compiler version mismatch; expected ${core.SUPPORTED_VERSIONS.join(" or ")}.`);
          unchanged();
          const result = await run(executable, args, options);
          unchanged();
          await core.savedSource(input, folder.uri.fsPath, text);
          let generated;
          if (action === 'build' && result.code === 0) generated = await core.readBounded(destination.fsPath, core.MAX_OUTPUT);
          unchanged();
          const parsed = core.report(result, { action, input, target, text, generated });
          if (parsed.kind === 'diagnostic') {
            const point = new vscode.Position(parsed.point.line, parsed.point.character);
            const diagnostic = new vscode.Diagnostic(new vscode.Range(point, point), parsed.message, vscode.DiagnosticSeverity.Error);
            diagnostic.code = parsed.code;
            diagnostic.source = 'OxidePLC';
            diagnostics.set(document.uri, [diagnostic]);
            output.appendLine(`${parsed.code}: ${parsed.message}`);
            void vscode.window.showWarningMessage('PLC check failed; see OxidePLC diagnostics.');
            return { status: 'diagnostic' };
          }
          if (parsed.kind === 'operational') throw Error(parsed.message);
          if (action === 'build') {
            lastMap = { input, output: destination.fsPath, text, hash: digest(generated), report: parsed };
            const mapDocument = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(parsed, null, 2) });
            unchanged();
            await vscode.window.showTextDocument(mapDocument, { preview: true });
            unchanged();
          }
          output.appendLine(`${action} succeeded (${target}).`);
          void vscode.window.showInformationMessage(`PLC ${action} succeeded (${target}).`);
          return { status: 'success' };
        } finally { cancelled.dispose(); }
      });
    } catch (error) {
      lastMap = undefined;
      const message = messageFor(error);
      if (abort?.signal.aborted) {
        output.appendLine('PLC command cancelled; a completed output file may remain.');
        return { status: 'cancelled' };
      }
      output.appendLine(message);
      void vscode.window.showErrorMessage(message);
      return { status: 'error' };
    } finally { busy = false; current = undefined; }
  }
  async function showOrigin() {
    try {
      localTrust();
      const cached = lastMap;
      if (!cached) throw Error('Build a PLC file first to obtain a current source map.');
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(cached.input));
      if (document.isDirty || document.getText() !== cached.text || (await core.readBounded(cached.input, core.MAX_SOURCE)).toString('utf8') !== cached.text || digest(await core.readBounded(cached.output, core.MAX_OUTPUT)) !== cached.hash) throw Error('Source/map output changed; build again into a new output file.');
      const choice = await vscode.window.showQuickPick(cached.report.mappings.map(m => ({ label: `Bytes ${m.generated.start}–${m.generated.end}: ${core.clean(m.origin)}`, description: `Rust ${m.source.start.line}:${m.source.start.column}`, mapping: m })), { placeHolder: 'Select a generated range to reveal its Rust origin' });
      if (!choice) return { status: 'cancelled' };
      localTrust();
      if (lastMap !== cached || document.isDirty || document.getText() !== cached.text || (await core.readBounded(cached.input, core.MAX_SOURCE)).toString('utf8') !== cached.text || digest(await core.readBounded(cached.output, core.MAX_OUTPUT)) !== cached.hash) throw Error('Source map is stale; build again.');
      const point = core.positions(cached.text), start = point(choice.mapping.source.start), end = point(choice.mapping.source.end);
      const editor = await vscode.window.showTextDocument(document);
      localTrust();
      if (lastMap !== cached || document.isDirty || document.getText() !== cached.text) throw Error('Source map is stale; build again.');
      editor.selection = new vscode.Selection(start.line, start.character, end.line, end.character);
      editor.revealRange(new vscode.Range(start.line, start.character, end.line, end.character));
      return { status: 'success' };
    } catch (error) {
      void vscode.window.showErrorMessage(messageFor(error));
      return { status: 'error' };
    }
  }
  const subscriptions = [diagnostics, output,
    vscode.commands.registerCommand('oxideplc.check', () => execute('check')),
    vscode.commands.registerCommand('oxideplc.build', () => execute('build')),
    vscode.commands.registerCommand('oxideplc.showOrigin', showOrigin),
    vscode.workspace.onDidChangeTextDocument(event => invalidate(event.document)),
    vscode.workspace.onDidCloseTextDocument(invalidate),
    { dispose() { current?.abort.abort(); lastMap = undefined; } }
  ];
  return { diagnostics, subscriptions };
}
function activate(context) {
  const controller = createController(require('vscode'));
  context.subscriptions.push(...controller.subscriptions);
  return { diagnostics: controller.diagnostics };
}
module.exports = { activate, createController };

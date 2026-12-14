'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');


async function run() {
  const cases = [];
  const extension = vscode.extensions.getExtension('oxide-plc.oxideplc');
  assert.ok(extension, 'development extension is installed');
  await extension.activate();
  const { createController } = require(path.join(extension.extensionPath, 'extension.js'));
  const commands = await vscode.commands.getCommands(true);
  for (const id of ['oxideplc.check', 'oxideplc.build', 'oxideplc.showOrigin']) assert.ok(commands.includes(id));
  cases.push('actual extension activation and command registration');
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const input = path.join(root, 'src/logic.rs');
  let document = await vscode.workspace.openTextDocument(vscode.Uri.file(input));
  await vscode.window.showTextDocument(document);
  const expectedTrust = process.env.OXIDEPLC_HOST_TRUST === 'trusted';
  assert.equal(vscode.workspace.isTrusted, expectedTrust);
  let target = 'iec-st', output, invoked = 0;
  const messages = [];
  const ui = {
    showQuickPick: async items => typeof items[0] === 'string' ? target : items[0],
    showSaveDialog: async () => vscode.Uri.file(output),
    showErrorMessage: message => { messages.push(message); },
    showWarningMessage: message => { messages.push(message); },
    showInformationMessage: message => { messages.push(message); }
  };
  const bridge = {
    env: vscode.env, workspace: vscode.workspace, languages: vscode.languages,
    Uri: vscode.Uri, Position: vscode.Position, Range: vscode.Range,
    Selection: vscode.Selection, Diagnostic: vscode.Diagnostic,
    DiagnosticSeverity: vscode.DiagnosticSeverity, ProgressLocation: vscode.ProgressLocation,
    commands: new Proxy(vscode.commands, { get(object, key) {
      return key === 'registerCommand' ? (id, fn) => object.registerCommand(`test.${id}`, fn) : object[key];
    } }),
    window: new Proxy(vscode.window, { get(object, key) { return ui[key] || object[key]; } })
  };
  const core = require(path.join(extension.extensionPath, 'core.js'));
  const controller = createController(bridge, (...args) => { invoked++; return core.runTool(...args); });
  try {
    if (!expectedTrust) {
      assert.equal((await vscode.commands.executeCommand('oxideplc.check')).status, 'error');
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.check')).status, 'error');
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.build')).status, 'error');
      assert.equal(invoked, 0);
      assert.ok(messages.some(s => s.includes('Trust')));
      cases.push('real Restricted Mode denies command execution with zero compiler invocations');
    } else {
      const config = vscode.workspace.getConfiguration('oxideplc');
      const selectedCompiler = config.inspect('compilerPath').globalValue;
      await config.update('compilerPath', '', vscode.ConfigurationTarget.Global);
      assert.equal((await vscode.commands.executeCommand('oxideplc.check')).status, 'error');
      assert.equal(invoked, 0);
      await config.update('compilerPath', selectedCompiler, vscode.ConfigurationTarget.Global);
      cases.push('actual contributed command handles missing user compiler configuration');
      for (const profile of core.TARGETS) {
        target = profile;
        await vscode.window.showTextDocument(document);
        assert.equal((await vscode.commands.executeCommand('test.oxideplc.check')).status, 'success');
        output = path.join(root, `out-${profile}.${profile === 'iec-st' ? 'st' : 'scl'}`);
        assert.equal((await vscode.commands.executeCommand('test.oxideplc.build')).status, 'success');
        assert.equal(JSON.parse(vscode.window.activeTextEditor.document.getText()).kind, 'source_map');
        assert.equal((await vscode.commands.executeCommand('test.oxideplc.showOrigin')).status, 'success');
        assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, input);
        assert.ok(!vscode.window.activeTextEditor.selection.isEmpty);
        cases.push(`${profile}: real CLI check/build, JSON editor map and origin selection`);
      }
      await vscode.window.showTextDocument(document);
      target = 'iec-st';
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.build')).status, 'error');
      cases.push('existing generated output refused without false success');
      async function replace(text) {
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
        assert.equal(await vscode.workspace.applyEdit(edit), true);
        assert.equal(await document.save(), true);
      }
      const original = document.getText();
      const invalid = '/* 😀 */ pub fn broken() -> bool { 1 }\n';
      await replace(invalid);
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.check')).status, 'diagnostic');
      const [diagnostic] = controller.diagnostics.get(document.uri);
      assert.equal(diagnostic.source, 'OxidePLC');
      assert.equal(diagnostic.code, 'OXIDE-E0003');
      assert.equal(diagnostic.range.start.character, invalid.indexOf('1'));
      cases.push('real Problems diagnostic has PLC code and UTF-16 position after astral Unicode');
      await replace(original);
      assert.equal((controller.diagnostics.get(document.uri) || []).length, 0);
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.check')).status, 'success');
      cases.push('saved edit clears stale diagnostics and valid restoration succeeds');
      await config.update('compilerPath', path.join(root, 'missing-oxideplc'), vscode.ConfigurationTarget.Global);
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.check')).status, 'error');
      await config.update('compilerPath', selectedCompiler, vscode.ConfigurationTarget.Global);
      cases.push('missing executable fails without a crash or fallback tool');
      const block = path.join(root, 'src/block.rs');
      await fs.copyFile(path.resolve(__dirname, '../../../crates/cargo-oxideplc/templates/function-block/logic.rs'), block);
      document = await vscode.workspace.openTextDocument(vscode.Uri.file(block));
      await vscode.window.showTextDocument(document);
      target = 's7-1500'; output = path.join(root, 'block.scl');
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.check')).status, 'success');
      assert.equal((await vscode.commands.executeCommand('test.oxideplc.build')).status, 'success');
      cases.push('annotated function-block source builds without Cargo or native macro execution');

    }
    await fs.writeFile(process.env.OXIDEPLC_HOST_REPORT, JSON.stringify({ result: 'PASS', mode: process.env.OXIDEPLC_HOST_TRUST, vscode: vscode.version, node: process.version, cases }, null, 2));
  } finally { controller.subscriptions.forEach(s => s.dispose()); }
}
module.exports = { run };

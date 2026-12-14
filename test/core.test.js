'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const core = require('../core');
const repo = path.resolve(__dirname, '../../..');
const cli = process.env.OXIDEPLC_TEST_COMPILER || path.join(repo, 'target/release', process.platform === 'win32' ? 'oxideplc.exe' : 'oxideplc');
const source = { package: null, path: path.resolve('input.rs') };
const encode = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });

test('argv preserves spaces, quotes and shell metacharacters without interpolation', () => {
  const input = path.resolve('a $(touch injected) "quoted".rs');
  const output = path.resolve('out ; literal.st');
  assert.deepEqual(core.argumentsFor('build', input, 'iec-st', output), ['build', input, '--target', 'iec-st', '--message-format', 'json', '-o', output, '--source-map']);
  assert.throws(() => core.argumentsFor('build', input, 'iec-st', input));
  assert.throws(() => core.argumentsFor('build', input, 'iec-st', path.resolve('out.scl')));
  assert.throws(() => core.argumentsFor('check', input, 'unknown'));
  assert.throws(() => core.argumentsFor('check', 'relative.rs', 'iec-st'));
});
test('Unicode scalar coordinates convert to UTF-16 with CRLF and strict bounds', () => {
  const position = core.positions('a😀b\r\nnext');
  assert.deepEqual(position({ line: 1, column: 3 }), { line: 0, character: 3 });
  assert.deepEqual(position({ line: 2, column: 5 }), { line: 1, character: 4 });
  for (const p of [{line:0,column:1},{line:1,column:5},{line:3,column:1},{line:1,column:1.2}]) assert.throws(() => position(p));
});
test('schema, identity, diagnostics, stream conflicts and operational errors are checked', () => {
  const options = { action:'check', input:source.path, target:'iec-st', text:'fn f() {}' };
  const success = { schema_version:1,kind:'success',action:'check',source };
  assert.equal(core.report(encode(success),options).kind,'success');
  for (const value of [{...success,schema_version:2},{...success,source:{...source,path:'outside.rs'}},{...success,action:'build'},{...success,source:{...source,package:'other'}}]) assert.throws(() => core.report(encode(value),options));
  assert.throws(() => core.report({...encode(success),stderr:'error'},options));
  assert.throws(() => core.report({code:0,stdout:'not json',stderr:''},options));
  const diagnostic = {schema_version:1,kind:'diagnostic',severity:'error',code:'OXIDE-E0003',source,location:{line:1,column:4},message:'bad\u202e'};
  const error = value => ({code:1,stdout:'',stderr:JSON.stringify(value)});
  assert.equal(core.report(error(diagnostic),options).message,'bad\\u202e');
  assert.throws(() => core.report(error({...diagnostic,location:{line:999,column:1}}),options));
  assert.equal(core.report(error({...diagnostic,source:null,code:null,location:null}),options).kind,'operational');
});
test('maps require matching target/bytes, ordered UTF-8 ranges and valid origins', () => {
  const value = {schema_version:1,kind:'source_map',source,target:'iec-st',generated_bytes:4,mappings:[{generated:{start:0,end:4},source:{start:{line:1,column:1},end:{line:1,column:2}},origin:'return'}]};
  const options = {action:'build',input:source.path,target:'iec-st',text:'a',generated:Buffer.from('😀')};
  assert.equal(core.report(encode(value),options).kind,'source_map');
  for (const bad of [{...value,target:'s7-1500'},{...value,generated_bytes:3},{...value,mappings:[{...value.mappings[0],generated:{start:1,end:4}}]},{...value,mappings:[...value.mappings,...value.mappings]},{...value,mappings:[{...value.mappings[0],source:{start:{line:1,column:2},end:{line:1,column:1}}}]}]) assert.throws(() => core.report(encode(bad),options));
});
test('runner bounds, missing executable, cancellation and timeout are nonfatal', async () => {
  await assert.rejects(core.runTool(path.resolve('does-not-exist'),[]),/Cannot start/);
  await assert.rejects(core.runTool('relative',[]),/absolute/);
  await assert.rejects(core.runTool(process.execPath,['-e','process.stdout.write("x".repeat(4096))'],{maxBytes:32}),/output limit/);
  await assert.rejects(core.runTool(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:50}),/timed out/);
  const abort = new AbortController();
  const pending = core.runTool(process.execPath,['-e','setInterval(()=>{},1000)'],{signal:abort.signal});
  abort.abort();
  await assert.rejects(pending,/cancelled/);
  await assert.rejects(core.runTool(process.execPath,[],{signal:abort.signal}),/cancelled/);
});
test('real compiler check/build reports and failure paths work on a quoted temporary project', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'oxide-vscode-')));
  try {
    const input=path.join(root, process.platform === 'win32' ? 'plant $(literal) spaces.rs' : 'plant $(literal) "quoted".rs'), output=path.join(root,'plant output.st');
    const text='pub fn gate(a: bool, b: bool) -> bool { a && b }\n';
    await fs.writeFile(input,text);
    await core.savedSource(input,root,text);
    const other = path.join(root, 'other');
    await fs.mkdir(other);
    await assert.rejects(core.savedSource(input, other, text), /inside/);
    if (process.platform !== 'win32') {
      const escaped = path.join(other, 'escaped.rs'), alias = path.join(root, 'alias.rs');
      await fs.symlink(input, escaped);
      await assert.rejects(core.savedSource(escaped, other, text), /inside/);
      await fs.symlink(input, alias);
      await assert.rejects(core.savedSource(alias, root, text), /regular/);
      await fs.unlink(escaped); await fs.unlink(alias);
    }
    await fs.rmdir(other);
    const version=await core.runTool(cli,['--version']);
    assert.ok(core.compatibleVersion(version.stdout.trim()));
    for (const action of ['check','build']) {
      const result=await core.runTool(cli,core.argumentsFor(action,input,'iec-st',output),{cwd:root});
      const parsed=core.report(result,{action,input,target:'iec-st',text,generated: action==='build' ? await fs.readFile(output) : undefined});
      assert.equal(parsed.kind,action==='build'?'source_map':'success');
    }
    const exists=await core.runTool(cli,core.argumentsFor('build',input,'iec-st',output));
    assert.equal(core.report(exists,{action:'build',input,target:'iec-st',text}).kind,'operational');
    const bad='pub fn broken() -> bool { 1 }\n'; await fs.writeFile(input,bad);
    const failed=await core.runTool(cli,core.argumentsFor('check',input,'iec-st'));
    assert.equal(core.report(failed,{action:'check',input,target:'iec-st',text:bad}).code,'OXIDE-E0003');
    await assert.rejects(core.savedSource(input,root,text),/Save/);
    await fs.writeFile(input,'x'.repeat(core.MAX_SOURCE+1));
    await assert.rejects(core.readBounded(input,core.MAX_SOURCE),/bounded/);
    assert.deepEqual((await fs.readdir(root)).sort(),[path.basename(input),path.basename(output)].sort());
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('Marketplace manifest declares trust, user-only configuration and no dependency or language ownership', () => {
  const manifest = require('../package.json');
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.publisher, 'oxide-plc');
  assert.equal(manifest.name, 'oxideplc');
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.version, '0.1.0');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
  assert.equal(manifest.contributes.languages, undefined);
  assert.equal(manifest.contributes.configuration.properties['oxideplc.compilerPath'].scope, 'machine');
  assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
  assert.deepEqual(manifest.capabilities.untrustedWorkspaces.restrictedConfigurations, ['oxideplc.compilerPath']);
  assert.ok(manifest.contributes.commands.every(c => c.enablement === 'isWorkspaceTrusted'));
});

test('additive schema fields remain compatible while deliberate breaking revisions fail', () => {
  const options = { action: 'check', input: source.path, target: 'iec-st', text: 'true' };
  const compatible = { schema_version: 1, kind: 'success', action: 'check', source, future_metadata: { ignored: true } };
  assert.equal(core.report(encode(compatible), options).kind, 'success');
  for (const breaking of [
    { ...compatible, schema_version: 2 },
    { ...compatible, kind: 'renamed_success' },
    { ...compatible, source: { package: 'new_implicit_package', path: source.path } }
  ]) assert.throws(() => core.report(encode(breaking), options));
  const oldPoint = { code: 1, stdout: '', stderr: JSON.stringify({ schema_version: 1, kind: 'diagnostic', severity: 'error', code: 'OXIDE-E0003', message: 'type error', source, location: { line: 0, column: 0 } }) };
  assert.throws(() => core.report(oldPoint, options), /position/);
});


test('compiler compatibility is an explicit reviewed allowlist', () => {
  for (const version of ['oxideplc 1.0.0-alpha', 'oxideplc 1.0.0-alpha.1', 'oxideplc 1.0.0-alpha.2', 'oxideplc 1.0.0-alpha.3']) assert.ok(core.compatibleVersion(version));
  for (const version of ['oxidec 1.0.0-alpha', 'oxideplc 1.0.0-alpha.4', 'oxideplc 1.0.0', '']) assert.equal(core.compatibleVersion(version), false);
});

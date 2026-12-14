'use strict';
const fs = require('node:fs/promises');
const { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } = require('@vscode/test-electron');
async function main() {
  const version = process.argv[2];
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Explicit stable VS Code version required');
  const executable = await downloadAndUnzipVSCode(version);
  const cli = resolveCliPathFromVSCodeExecutablePath(executable);
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `cli=${cli}\nexecutable=${executable}\n`);
  console.log(cli);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });

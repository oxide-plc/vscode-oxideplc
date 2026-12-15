# OxidePLC

Check bounded Rust and generate experimental Siemens SCL or scalar IEC Structured
Text from explicit commands in VS Code. Standard Rust editing stays with
[rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer).

This is the **0.1.1 prerelease candidate** extension. It uses a separately installed local
OxidePLC compiler; the extension does not download or bundle a compiler.

## Get started

1. Install a reviewed compiler using the
   [installation guide](https://github.com/oxide-plc/oxide-plc/blob/main/docs/installation.md).
   For example, with Rust 1.95+ and your platform's native build tools:

   ```sh
   cargo install oxideplc-cli --version 1.0.0-alpha.3 --locked
   oxideplc --version
   ```

2. In VS Code **user settings**, set `oxideplc.compilerPath` to its absolute path.
   Find it with `command -v oxideplc`, or `(Get-Command oxideplc).Source` in PowerShell.

   ```json
   {
     "oxideplc.compilerPath": "/absolute/path/to/oxideplc"
   }
   ```

3. Open a local workspace you trust, then open a saved Rust PLC source file.
   Run **OxidePLC: Check Active PLC File** from the Command Palette.

Accepted compiler identities are `1.0.0-alpha.3`, `1.0.0-alpha.2`,
`1.0.0-alpha.1` and `1.0.0-alpha`, with JSON schema 1. Other versions fail explicitly.
VS Code 1.100 or newer is required. Remote sessions, virtual workspaces and
Restricted Mode cannot run PLC tools. Compiler paths from workspace settings are
ignored; use a reviewed executable selected in your user settings.

## Commands

- **OxidePLC: Check Active PLC File** selects `s7-1200`, `s7-1500` or `iec-st` and
  reports PLC diagnostics in Problems.
- **OxidePLC: Build Active PLC File** selects a target and a new `.scl` or `.st`
  output file. Existing output files are refused. A successful build opens its
  source map as JSON.
- **OxidePLC: Show Generated Source Origin** navigates from a generated range to
  its Rust source span. Source edits or changed output invalidate stale maps.

Save the input file before running a command. Builds never run automatically on
open, save or edit. You can cancel an active compiler request in its progress
notification. Inputs must be regular local files inside the workspace and fit the
compiler's bounded subset and size limits.

## What the extension does

The extension invokes the selected compiler directly, with no shell, and uses
bounded structured diagnostics and source maps. It adds no language server,
telemetry, source upload, Cargo build, native macro execution or physical deployment.
Normal native Rust tooling has its own execution/trust requirements.

Generated source needs engineering review. TIA Portal, PLCSIM, vendor runtime,
hardware compatibility, production readiness and safety certification remain
unvalidated. See the [target limits](https://github.com/oxide-plc/oxide-plc/blob/main/docs/target-platforms.md).

## Help and licensing

- [Rust-to-STEP 7 workflow](https://github.com/oxide-plc/oxide-plc#from-rust-to-step-7--tia-portal)
- [Editor setup and troubleshooting](https://github.com/oxide-plc/oxide-plc/blob/main/docs/vscode.md)
- [Report an issue](https://github.com/oxide-plc/vscode-oxideplc/issues)
- [Security reporting](https://github.com/oxide-plc/oxide-plc/security/policy)

Apache-2.0. Your PLC applications and generated SCL/ST may remain proprietary;
see [licensing and output permissions](https://github.com/oxide-plc/oxide-plc/blob/main/LICENSING.md).

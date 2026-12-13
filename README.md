# OxidePLC Local (source-only extension)

Use the installed local oxideplc CLI from explicit VS Code commands. No Rust language
server, Cargo invocation, native compilation, accounts, telemetry, source upload or
physical deployment is supplied. rust-analyzer retains Rust language ownership.
The extension is Apache-2.0. See [license scopes and proprietary-output permissions](../../LICENSING.md).
Private package metadata disables publication; it does not restrict licensed use.

Install the direct compiler via [Cargo/Homebrew or source](../../docs/installation.md),
then set its absolute path in the extension's user settings.

See the repository's [setup and trust guide](../../docs/vscode.md) and
[testing](../../docs/testing.md).

The extension is plain CommonJS with no npm dependencies or compilation step.
Run `node --test test/*.test.js` here after building the repository's release
oxideplc; tests launch that reviewed local compiler only in temporary test projects.
Use OXIDEPLC_TEST_COMPILER for an alternate absolute compiler path.
Do not publish this package or create a marketplace listing.

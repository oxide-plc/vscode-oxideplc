# Extension development tools

These tools are separate from the dependency-free extension runtime and excluded
from its VSIX. Use Node 22+ and `npm ci --ignore-scripts` in this directory.
The lockfile pins official VS Code packaging/test tooling. Packaging commands use
`--no-dependencies` and `--pre-release`; the installed extension runs plain CommonJS.

`npm test` builds a real prerelease VSIX and verifies rejection of extra payload,
missing license, changed runtime/activation metadata, wrong channel and oversized
ZIP entries. `verify-vsix.js <vsix> [report.json]` enforces the complete runtime
allowlist and reviewed manifest/module/icon bytes. CI packages once, then tests
that same artifact in disposable trusted/restricted editor profiles on native
Linux, Windows and macOS, plus the minimum VS Code version on Linux.

Run `node tools/download-compiler.js` from the repository root to explicitly fetch
and verify the published compiler pinned in compiler-lock.json. Set the printed
absolute path as OXIDEPLC_TEST_COMPILER, then run `node --test test/*.test.js`.
The Rust host checker is a private standalone tool in tools/host-check; it does
not require a compiler source checkout. Run its fmt, Clippy, tests and release
build with Cargo 1.95+. It accepts --code (editor CLI), --code-executable (native
application), --oxideplc, --vsix and --report absolute paths.

The Marketplace workflow consumes a successful source-matching CI push-run VSIX,
checks an immutable numeric extension tag included in main and publishes the exact
reviewed bytes with OIDC from the main-only vscode-marketplace environment.
No Marketplace PAT is stored. The publisher identity remains oxide-plc.oxideplc.
A separate owner-created Trusted Publishing policy must authorize this repository
and publish.yml before the old repository policy is retired.

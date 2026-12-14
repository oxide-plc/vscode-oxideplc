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

The Marketplace workflow consumes a successful source-matching push run, requires
a published compiler release, independently checks the artifact, and publishes
with `vsce --oidc` from the main-only `vscode-marketplace` environment. No Marketplace
PAT is stored. Creating its publisher and exact Trusted Publishing policy is a
separate authenticated Marketplace administration step.

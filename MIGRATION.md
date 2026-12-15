# Repository extraction

Marketplace identity remains `oxide-plc.oxideplc`; installed users receive ordinary updates.
The runtime still accepts the documented alpha–alpha.3 compiler identities and schema 1.
Extension version 0.1.1 is independent of compiler versions; no compiler alpha.4 release is made here.

History was split with `git subtree split --prefix=editors/vscode` from compiler source
4793340e224a685ec2b10eeeba81f8363e38f335a7ec234f7f54d41ba84180ad.
The extraction base is 4ba92102c88bf09f1ce152bb1f7fb5413f02be2ed2f529819bac21a3cb38dc18.
Apache LICENSE/NOTICE and the selected organization monogram are preserved.
The native block fixture is copied from the Apache-2.0 compiler template.

Maintainer tools explicitly download official editor builds and checksum-pinned compiler
release archives. The extension runtime never performs those downloads.
The Rust host checker is extracted from the tested compiler xtask harness; its private
Cargo package uses the same reviewed serde_json/sha2/tempfile/wait4 dependencies.
No tooling ships in the VSIX. See THIRD_PARTY_NOTICES.md for retained dependency notices.

Compiler CI must pin an immutable editor commit and run the dependency-free consumer
suite with the compiler candidate. Editor CI pins a published compiler checksum and runs
trusted/restricted native editor tests. Neither uses the other repository's latest main.
Do not remove the compiler's editor directory until standalone CI and this reverse
contract pass. Publishing permission must move to this repository's main-only environment
before the old publishing workflow/policy is retired; retain existing user installations.

The new GitHub repository uses SHA-1 object IDs. Git fast-export/import preserved
all ten extracted commits, authors, timestamps, messages and tracked file bytes;
HISTORY-MAP.json maps the original SHA-256 commit IDs to imported IDs.

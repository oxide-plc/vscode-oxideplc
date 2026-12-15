use crate::support::*;
use serde_json::json;
use std::{fs, path::Path, process::Command, time::Duration};

pub fn run(
    code: &Path,
    code_executable: Option<&Path>,
    oxideplc: &Path,
    vsix: Option<&Path>,
    report: &Path,
) -> Result<()> {
    require(
        code.is_absolute() && oxideplc.is_absolute(),
        "--code and --oxideplc require absolute installed executable paths",
    )?;
    if let Some(executable) = code_executable {
        require(
            executable.is_absolute(),
            "--code-executable requires an absolute editor binary",
        )?;
    }
    let repo = root();
    if let Some(vsix) = vsix {
        require(
            vsix.is_absolute(),
            "--vsix requires an absolute reviewed file path",
        )?;
    }
    let mut tested = [
        "core.js",
        "extension.js",
        "package.json",
        "README.md",
        "CHANGELOG.md",
        "assets/icon.png",
        ".vscodeignore",
        ".gitattributes",
        "test/host.js",
        "test/core.test.js",
        "test/controller.test.js",
        "tools/package.json",
        "tools/package-lock.json",
        "tools/verify-vsix.js",
        "tools/verify-vsix.test.js",
        "tools/download-code.js",
        "tools/download-compiler.js",
        "tools/compiler-lock.json",
        "tools/host-check/Cargo.toml",
        "tools/host-check/Cargo.lock",
        "test/fixtures/function-block.rs",
    ]
    .into_iter()
    .map(|p| repo.clone().join(p))
    .collect::<Vec<_>>();
    tested.extend(files(&repo.join("tools/host-check/src"))?);
    let before = hashes(&tested)?;
    let compiler_hash = sha(fs::read(oxideplc)?);
    let temporary = tempfile::Builder::new()
        .prefix("oxide-vscode-host-")
        .tempdir()?;
    let mut profiles = Vec::new();
    for mode in ["trusted", "restricted"] {
        let profile = temporary.path().join(mode);
        let project = profile.join("project");
        fs::create_dir_all(project.join("src"))?;
        fs::write(
            project.join("src/logic.rs"),
            "pub fn gate(a: bool, b: bool) -> bool { a && b }\n",
        )?;
        let user = profile.join("user/User");
        fs::create_dir_all(&user)?;
        write_json(
            &user.join("settings.json"),
            &json!({"oxideplc.compilerPath":oxideplc, "telemetry.telemetryLevel":"off",
            "update.mode":"none", "extensions.autoUpdate":false, "extensions.autoCheckUpdates":false,
            "extensions.ignoreRecommendations":true, "workbench.enableExperiments":false, "chat.disableAIFeatures":true,
            "security.workspace.trust.startupPrompt":"never"}),
        )?;
        let runtime = if let Some(vsix) = vsix {
            println!("Installing VSIX into {mode} disposable profile");
            command(
                Command::new(code)
                    .arg("--user-data-dir")
                    .arg(profile.join("user"))
                    .arg("--extensions-dir")
                    .arg(profile.join("extensions"))
                    .arg("--install-extension")
                    .arg(vsix),
                120,
            )
            .map_err(|error| format!("{mode} VSIX installation failed: {error}"))?;
            println!("Installed VSIX into {mode} profile");
            let expected = read_json(&repo.join("package.json"))?;
            let mut candidates = Vec::new();
            for entry in fs::read_dir(profile.join("extensions"))? {
                let directory = entry?.path();
                if directory.is_dir() {
                    let manifest = directory.join("package.json");
                    if manifest.is_file() {
                        let actual = read_json(&manifest)?;
                        if actual["publisher"] == expected["publisher"]
                            && actual["name"] == expected["name"]
                            && actual["version"] == expected["version"]
                        {
                            candidates.push(directory);
                        }
                    }
                }
            }
            require(
                candidates.len() == 1,
                "Expected one installed candidate extension",
            )?;
            let installed = candidates.remove(0);
            for name in ["core.js", "extension.js", "assets/icon.png"] {
                require(
                    fs::read(installed.join(name))? == fs::read(repo.clone().join(name))?,
                    format!("Installed VSIX runtime differs: {name}"),
                )?;
            }
            installed
        } else {
            repo.clone()
        };
        let result_path = profile.join("result.json");
        let launcher = code_executable.unwrap_or(code);
        println!("Launching {mode} editor host: {}", launcher.display());
        let mut cmd = Command::new(launcher);
        if code_executable.is_none() {
            cmd.arg("--wait");
        }
        cmd.args([
            "--new-window",
            "--skip-welcome",
            "--skip-release-notes",
            "--disable-extensions",
            "--user-data-dir",
        ])
        .arg(profile.join("user"))
        .arg("--extensions-dir")
        .arg(profile.join("extensions"))
        .arg(format!("--extensionDevelopmentPath={}", runtime.display()))
        .arg(format!(
            "--extensionTestsPath={}",
            repo.join("test/host.js").display()
        ))
        .arg("--verbose")
        .arg(project)
        .env("OXIDEPLC_HOST_TRUST", mode)
        .env("OXIDEPLC_HOST_REPORT", &result_path);
        if mode == "trusted" {
            cmd.arg("--disable-workspace-trust");
        }
        let output = capture(&mut cmd, Duration::from_secs(120), 8 * 1024 * 1024, false).map_err(
            |error| {
                format!(
                    "{mode} editor host failed: {error}; test report exists: {}",
                    result_path.exists()
                )
            },
        )?;
        let log = std::env::temp_dir().join(format!("oxide-vscode-host-{mode}.log"));
        fs::write(&log, [output.stdout, output.stderr].concat())?;
        require(
            output.status.success() && result_path.exists(),
            format!("Editor failed; see {}", log.display()),
        )?;
        let value = read_json(&result_path)?;
        require(
            value["result"] == "PASS",
            format!("Editor host check failed: {value}"),
        )?;
        profiles.push(value);
        println!("{mode} PASS");
    }
    require(
        before == hashes(&tested)? && compiler_hash == sha(fs::read(oxideplc)?),
        "Test files/compiler changed during editor run",
    )?;
    write_json(
        report,
        &json!({"suite":"editor-host-check", "result":"PASS", "host":host(), "architecture":std::env::consts::ARCH,
        "vsix_sha256":vsix.map(fs::read).transpose()?.map(sha),
        "installation": if vsix.is_some() { "VSIX installed into disposable profiles" } else { "development source" },
        "scope":"Extension Development Host and CLI; scripted selections/notifications, documents, diagnostics and navigation. Disposable trusted/restricted profiles; no manual UX certification.",
        "profiles":profiles, "tested_files_sha256":before, "compiler_sha256":compiler_hash}),
    )
}

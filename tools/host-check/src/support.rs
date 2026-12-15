#![allow(dead_code)]
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};
use wait4::Wait4;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub fn require(ok: bool, message: impl Into<String>) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(message.into().into())
    }
}

pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .unwrap()
        .to_path_buf()
}
pub fn host() -> &'static str {
    match std::env::consts::OS {
        "macos" => "Darwin",
        "linux" => "Linux",
        "windows" => "Windows",
        other => other,
    }
}
pub fn sha(data: impl AsRef<[u8]>) -> String {
    Sha256::digest(data.as_ref())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn read_json(path: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
pub fn write_json(path: &Path, value: &Value) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    fs::write(path, bytes)?;
    Ok(())
}
pub fn files(path: &Path) -> Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            found.extend(files(&entry.path())?);
        } else if kind.is_file() {
            found.push(entry.path());
        }
    }
    found.sort();
    Ok(found)
}
pub fn hashes(paths: &[PathBuf]) -> Result<Value> {
    let repo = root();
    let mut values = serde_json::Map::new();
    for path in paths {
        values.insert(
            path.strip_prefix(&repo)?
                .to_string_lossy()
                .replace('\\', "/"),
            sha(fs::read(path)?).into(),
        );
    }
    Ok(values.into())
}

/// Owns only a directly spawned trusted tool; never signals a reaped PID.
pub struct Running(pub Option<Child>);
impl Drop for Running {
    fn drop(&mut self) {
        if let Some(child) = &mut self.0 {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub struct Captured {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub elapsed_ms: f64,
    pub peak: Option<u64>,
}
fn read_capture(file: &mut File, limit: u64) -> Result<Vec<u8>> {
    file.seek(SeekFrom::Start(0))?;
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    require(bytes.len() as u64 <= limit, "Tool exceeded capture limit")?;
    Ok(bytes)
}

pub fn capture(
    command: &mut Command,
    timeout: Duration,
    limit: u64,
    memory: bool,
) -> Result<Captured> {
    let mut stdout = tempfile::tempfile()?;
    let mut stderr = tempfile::tempfile()?;
    command
        .stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?);
    let start = Instant::now();
    let mut running = Running(Some(command.spawn()?));
    let (status, peak) = loop {
        let child = running.0.as_mut().unwrap();
        if memory && matches!(host(), "Darwin" | "Linux" | "Windows") {
            if let Some(result) = child.try_wait4()? {
                // wait4 reaped the child: disarm Drop before any fallible operation.
                running.0.take();
                break (
                    result.status,
                    (result.rusage.maxrss > 0).then_some(result.rusage.maxrss),
                );
            }
        } else if let Some(status) = child.try_wait()? {
            running.0.take();
            break (status, None);
        }
        require(
            start.elapsed() < timeout,
            "Tool exceeded timeout (child terminated and reaped)",
        )?;
        thread::sleep(Duration::from_millis(1));
    };
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    Ok(Captured {
        status,
        stdout: read_capture(&mut stdout, limit)?,
        stderr: read_capture(&mut stderr, limit)?,
        elapsed_ms,
        peak,
    })
}

pub fn command(command: &mut Command, timeout: u64) -> Result<String> {
    let result = capture(
        command,
        Duration::from_secs(timeout),
        4 * 1024 * 1024,
        false,
    )?;
    require(
        result.status.success(),
        format!(
            "Trusted tool failed: {command:?}\n{}",
            String::from_utf8_lossy(&result.stderr)
        ),
    )?;
    Ok(String::from_utf8(result.stdout)?.trim().to_owned())
}

/// Percent-encoded local file URI, including Windows drive letters/UNC paths.
pub fn file_uri(path: &Path) -> Result<String> {
    let absolute = path.canonicalize()?.to_string_lossy().replace('\\', "/");
    let absolute = absolute
        .strip_prefix("//?/UNC/")
        .map(|p| format!("//{p}"))
        .unwrap_or_else(|| {
            absolute
                .strip_prefix("//?/")
                .unwrap_or(&absolute)
                .to_owned()
        });
    let mut result = if absolute.starts_with("//") {
        "file:".to_owned()
    } else if absolute.starts_with('/') {
        "file://".to_owned()
    } else {
        "file:///".to_owned()
    };
    for byte in absolute.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~:".contains(&byte) {
            result.push(byte as char);
        } else {
            result.push_str(&format!("%{byte:02X}"));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(mode: &str) -> Command {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "support::tests::child_fixture",
            "--ignored",
            "--nocapture",
        ])
        .env("OXIDE_XTASK_TEST_CHILD", mode);
        cmd
    }
    #[test]
    #[ignore = "subprocess fixture invoked by process-methodology tests"]
    fn child_fixture() {
        let Ok(mode) = std::env::var("OXIDE_XTASK_TEST_CHILD") else {
            return;
        };
        match mode.as_str() {
            "large" => {
                let data = vec![42u8; 64 * 1024 * 1024];
                std::hint::black_box(&data);
                thread::sleep(Duration::from_millis(100));
            }
            "small" => {
                let data = vec![42u8; 1024 * 1024];
                std::hint::black_box(&data);
                thread::sleep(Duration::from_millis(100));
            }
            "sleep" => {
                fs::write(
                    std::env::var_os("OXIDE_XTASK_TEST_STARTED").unwrap(),
                    std::process::id().to_string(),
                )
                .unwrap();
                thread::sleep(Duration::from_secs(2));
                fs::write(
                    std::env::var_os("OXIDE_XTASK_TEST_MARKER").unwrap(),
                    "leaked",
                )
                .unwrap();
            }
            "flood" => {
                println!("{}", "x".repeat(4096));
            }
            other => panic!("Unknown fixture {other}"),
        }
    }
    #[test]
    fn peak_memory_is_per_child_not_cumulative() {
        if !matches!(host(), "Darwin" | "Linux" | "Windows") {
            return;
        }
        let large = capture(&mut fixture("large"), Duration::from_secs(5), 8192, true).unwrap();
        let small = capture(&mut fixture("small"), Duration::from_secs(5), 8192, true).unwrap();
        assert!(large.status.success() && small.status.success());
        assert!(large.peak.unwrap() > small.peak.unwrap() + 32 * 1024 * 1024);
    }
    #[test]
    fn timeout_terminates_and_reaps_controlled_child() {
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("marker");
        let started = temp.path().join("started");
        let mut cmd = fixture("sleep");
        cmd.env("OXIDE_XTASK_TEST_MARKER", &marker)
            .env("OXIDE_XTASK_TEST_STARTED", &started);
        let error = capture(&mut cmd, Duration::from_millis(500), 8192, true)
            .err()
            .unwrap();
        assert!(error.to_string().contains("timeout"));
        assert!(started.exists(), "Fixture did not start");
        // Waiting past the child's planned write detects a surviving timed-out child.
        thread::sleep(Duration::from_millis(1800));
        assert!(!marker.exists());
    }
    #[test]
    fn capture_limits_and_sha256() {
        assert!(capture(&mut fixture("flood"), Duration::from_secs(5), 1024, false).is_err());
        assert_eq!(
            sha("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}

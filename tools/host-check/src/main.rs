#![forbid(unsafe_code)]
mod support;
mod vscode;
fn main() -> support::Result<()> {
    let mut args = std::env::args().skip(1);
    let mut values = std::collections::BTreeMap::new();
    while let Some(key) = args.next() {
        support::require(
            [
                "--code",
                "--code-executable",
                "--oxideplc",
                "--vsix",
                "--report",
            ]
            .contains(&key.as_str()),
            "Unknown option",
        )?;
        let value = args.next().ok_or("Missing option value")?;
        support::require(
            values
                .insert(key, std::path::PathBuf::from(value))
                .is_none(),
            "Duplicate option",
        )?;
    }
    let required = |key: &str| values.get(key).ok_or_else(|| format!("Required: {key}"));
    vscode::run(
        required("--code")?,
        values.get("--code-executable").map(|v| v.as_path()),
        required("--oxideplc")?,
        values.get("--vsix").map(|v| v.as_path()),
        required("--report")?,
    )
}

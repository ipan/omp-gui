use crate::contract::{AppError, AppResult, ProfileSelection};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

pub const PINNED_VERSION: &str = "18.14.0";

/// Resolve only the shipped sidecar, except for a deliberate debug override.
/// Release fetch verifies the upstream digest before signing; signing changes
/// Mach-O bytes, so a runtime upstream digest check would reject signed bundles.
pub fn resolve_executable() -> AppResult<PathBuf> {
    #[cfg(debug_assertions)]
    let path = match std::env::var_os("OMP_GUI_EXECUTABLE") {
        Some(path) => {
            let path = PathBuf::from(path);
            if !path.is_absolute() {
                return Err(AppError::new(
                    "invalidExecutable",
                    "OMP_GUI_EXECUTABLE must be an absolute path",
                ));
            }
            path
        }
        None => Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(debug_sidecar_name()?),
    };
    #[cfg(not(debug_assertions))]
    let path = std::env::current_exe()?
        .parent()
        .ok_or_else(|| AppError::new("missingBackend", "Cannot locate the application executable"))?
        .join(if cfg!(windows) { "omp.exe" } else { "omp" });
    let metadata = std::fs::metadata(&path).map_err(|_| {
        AppError::new(
            "missingBackend",
            "The bundled OMP executable is missing; fetch the pinned sidecar before launching",
        )
    })?;
    if !metadata.is_file() {
        return Err(AppError::new(
            "invalidExecutable",
            "The OMP sidecar is not a regular file",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err(AppError::new(
                "invalidExecutable",
                "The OMP sidecar does not have executable permission",
            ));
        }
    }
    backend_version(&path)?;
    Ok(path)
}

#[cfg(debug_assertions)]
fn debug_sidecar_name() -> AppResult<&'static str> {
    match (std::env::consts::ARCH, std::env::consts::OS) {
        ("aarch64", "macos") => Ok("omp-aarch64-apple-darwin"),
        ("x86_64", "macos") => Ok("omp-x86_64-apple-darwin"),
        _ => Err(AppError::new(
            "unsupportedPlatform",
            "No pinned OMP sidecar is configured for this platform",
        )),
    }
}

pub fn backend_version(executable: &Path) -> AppResult<String> {
    let output = Command::new(executable)
        .arg("--version")
        .output()
        .map_err(|_| {
            AppError::new(
                "backendVersion",
                "Unable to execute the bundled OMP version check",
            )
        })?;
    if !output.status.success() {
        return Err(AppError::new(
            "backendVersion",
            "The OMP version check failed",
        ));
    }
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| AppError::new("backendVersion", "The OMP version output was not UTF-8"))?;
    validate_version(text)
}

fn validate_version(text: &str) -> AppResult<String> {
    let text = text.trim();
    let version = text
        .strip_prefix("omp/")
        .or_else(|| text.strip_prefix("omp "))
        .unwrap_or(text);
    let version = version.strip_prefix('v').unwrap_or(version);
    if version != PINNED_VERSION {
        return Err(AppError::new(
            "incompatibleBackend",
            format!(
                "OMP {PINNED_VERSION} is required; the selected executable reported an incompatible version"
            ),
        ));
    }
    Ok(version.into())
}

/// Resolve catalog inheritance once, then store/use only the canonical result.
/// An explicitly empty primary value is the default profile, not a missing
/// value that may fall through to the legacy profile environment variable.
/// Encode the canonical default explicitly so a later selection cannot inherit again.
pub(super) fn effective_profile(
    selection: &ProfileSelection,
    env: &std::collections::HashMap<String, String>,
) -> AppResult<ProfileSelection> {
    let selected = selection
        .name
        .as_deref()
        .or_else(|| env.get("OMP_PROFILE").map(String::as_str))
        .or_else(|| env.get("PI_PROFILE").map(String::as_str))
        .unwrap_or("");
    Ok(ProfileSelection {
        name: Some(
            crate::sessions::roots::normalize_profile(selected)?
                .unwrap_or_else(|| "default".into()),
        ),
        session_root: selection.session_root.clone(),
    })
}

pub fn configure_profile(command: &mut Command, profile: &ProfileSelection) {
    // Explicit empty default overrides both inherited OMP_PROFILE and PI_PROFILE.
    command.env("OMP_PROFILE", profile.name.as_deref().unwrap_or(""));
}

pub(super) fn resume_command(
    executable: &Path,
    profile: &ProfileSelection,
    cwd: &Path,
    session: &Path,
) -> Command {
    let mut command = Command::new(executable);
    command
        .current_dir(cwd)
        .args(["--mode", "rpc-ui", "--resume"])
        .arg(session);
    configure_profile(&mut command, profile);
    command
}
pub(super) fn new_session_command(
    executable: &Path,
    profile: &ProfileSelection,
    cwd: &Path,
) -> Command {
    let mut command = Command::new(executable);
    command.current_dir(cwd).args(["--mode", "rpc-ui"]);
    if profile.session_root.is_some() {
        if let Some(root) = crate::sessions::roots::current(profile)
            .ok()
            .and_then(|roots| roots.session_roots.into_iter().next())
        {
            command.arg("--session-dir").arg(root);
        }
    }
    configure_profile(&mut command, profile);
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_oclif_version_output_is_accepted() {
        assert_eq!(validate_version("omp/18.14.0\n").unwrap(), "18.14.0");
    }

    #[test]
    fn version_parser_rejects_other_releases_and_version_substrings() {
        assert_eq!(validate_version("omp 18.14.0\n").unwrap(), "18.14.0");
        assert_eq!(validate_version("18.14.0\n").unwrap(), "18.14.0");
        assert!(validate_version("omp 18.14.01").is_err());
        assert!(validate_version("omp 18.15.0").is_err());
        assert!(validate_version("error: 18.14.0 unavailable").is_err());
    }

    #[test]
    fn explicit_default_profile_does_not_inherit_another_profile() {
        let mut command = Command::new("unused");
        configure_profile(&mut command, &ProfileSelection::default());
        let env: Vec<_> = command.get_envs().collect();
        assert!(
            env.iter()
                .any(|(key, value)| *key == "OMP_PROFILE" && value.is_some_and(|v| v == ""))
        );
    }

    #[test]
    fn inherited_profile_is_canonicalized_before_resume_and_context_storage() {
        let env = std::collections::HashMap::from([
            ("OMP_PROFILE".into(), "work".into()),
            ("PI_PROFILE".into(), "other".into()),
        ]);
        let incoming = ProfileSelection {
            name: None,
            session_root: Some("/sessions".into()),
        };
        let resolved = effective_profile(&incoming, &env).unwrap();
        assert_eq!(resolved.name.as_deref(), Some("work"));
        assert_eq!(resolved.session_root.as_deref(), Some("/sessions"));
        let command = resume_command(
            Path::new("/omp"),
            &resolved,
            Path::new("/project"),
            Path::new("/sessions/one.jsonl"),
        );
        assert!(
            command
                .get_envs()
                .any(|(key, value)| key == "OMP_PROFILE"
                    && value.is_some_and(|value| value == "work"))
        );
    }

    #[test]
    fn canonical_default_round_trip_does_not_reinherit_another_profile() {
        let env = std::collections::HashMap::from([
            ("OMP_PROFILE".into(), "work".into()),
            ("PI_PROFILE".into(), "other".into()),
        ]);
        let selected = ProfileSelection {
            name: Some("default".into()),
            session_root: None,
        };
        let canonical = effective_profile(&selected, &env).unwrap();
        let roots =
            crate::sessions::roots::resolve(&canonical, &env, Path::new("/fixture-home")).unwrap();
        assert_eq!(
            roots.session_roots,
            vec![PathBuf::from("/fixture-home/.omp/agent/sessions")]
        );
    }

    #[test]
    fn explicit_empty_primary_profile_does_not_fall_back_to_legacy_profile() {
        let env = std::collections::HashMap::from([
            ("OMP_PROFILE".into(), "".into()),
            ("PI_PROFILE".into(), "work".into()),
        ]);
        let canonical = effective_profile(&ProfileSelection::default(), &env).unwrap();
        let roots =
            crate::sessions::roots::resolve(&canonical, &env, Path::new("/fixture-home")).unwrap();
        assert_eq!(
            roots.session_roots,
            vec![PathBuf::from("/fixture-home/.omp/agent/sessions")]
        );
        let explicit = ProfileSelection {
            name: Some(" default ".into()),
            session_root: None,
        };
        let canonical = effective_profile(&explicit, &env).unwrap();
        let roots =
            crate::sessions::roots::resolve(&canonical, &env, Path::new("/fixture-home")).unwrap();
        assert_eq!(
            roots.session_roots,
            vec![PathBuf::from("/fixture-home/.omp/agent/sessions")]
        );
        let legacy = std::collections::HashMap::from([("PI_PROFILE".into(), "legacy".into())]);
        assert_eq!(
            effective_profile(&ProfileSelection::default(), &legacy)
                .unwrap()
                .name
                .as_deref(),
            Some("legacy")
        );
        let invalid = ProfileSelection {
            name: Some("../work".into()),
            session_root: None,
        };
        assert!(effective_profile(&invalid, &env).is_err());
    }
    #[test]
    fn fresh_session_command_uses_workspace_cwd_without_resume() {
        let cwd = Path::new("/selected/workspace");
        let command = new_session_command(
            Path::new("/omp"),
            &ProfileSelection::default(),
            cwd,
        );
        assert_eq!(command.get_current_dir(), Some(cwd));
        let args: Vec<_> = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args, ["--mode", "rpc-ui"]);
    }
    #[test]
    fn fresh_session_command_uses_custom_session_root() {
        let cwd = Path::new("/selected/workspace");
        let profile = ProfileSelection {
            name: Some("work".into()),
            session_root: Some("/sessions/custom".into()),
        };
        let command = new_session_command(Path::new("/omp"), &profile, cwd);
        let args: Vec<_> = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            ["--mode", "rpc-ui", "--session-dir", "/sessions/custom"]
        );
    }
}

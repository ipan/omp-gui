use crate::contract::{AppError, AppResult, ApprovalStatus};
use serde::Deserialize;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

const BRIDGE: &str = include_str!("../../resources/approval-bridge.ts");
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(3);

/// Private control of the one OMP process this instance launches. No setting
/// is persisted, and approval dialogs never pass through this channel.
pub struct ApprovalControl {
    directory: PathBuf,
    request_lock: Mutex<()>,
}

#[derive(Deserialize)]
struct Response {
    id: String,
    status: Option<ApprovalStatus>,
    error: Option<String>,
}

impl ApprovalControl {
    pub fn new() -> AppResult<Self> {
        let directory = std::env::temp_dir().join(format!("omp-gui-approval-{}", uuid::Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&directory)?;
        let control = Self {
            directory,
            request_lock: Mutex::new(()),
        };
        private_write(&control.directory.join("approval-bridge.ts"), BRIDGE.as_bytes())?;
        Ok(control)
    }

    pub fn configure(&self, command: &mut Command) {
        command
            .arg("--extension")
            .arg(self.directory.join("approval-bridge.ts"))
            .env("OMP_GUI_APPROVAL_CONTROL", &self.directory);
    }

    /// Return only an acknowledged read of the live process's registry handle.
    pub fn request(&self, enabled: Option<bool>) -> AppResult<ApprovalStatus> {
        let _request = self.request_lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let id = uuid::Uuid::new_v4().to_string();
        let request = serde_json::json!({"id":id,"enabled":enabled});
        let pending = self.directory.join("request.next");
        let request_path = self.directory.join("request.json");
        let response_path = self.directory.join("response.json");
        private_write(&pending, &serde_json::to_vec(&request)?)?;
        fs::rename(pending, &request_path)?;
        let deadline = Instant::now() + RESPONSE_TIMEOUT;
        loop {
            match fs::read(&response_path) {
                Ok(bytes) => {
                    let response: Response = serde_json::from_slice(&bytes)?;
                    if response.id == id {
                        if response.error.is_some() {
                            return Err(AppError::new(
                                "approvalControl",
                                "OMP could not apply the approval policy",
                            ));
                        }
                        let status = response.status.ok_or_else(|| AppError::new(
                            "approvalControl",
                            "OMP did not return its active approval policy",
                        ))?;
                        return validate_status(status);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            if Instant::now() >= deadline {
                // Still holding request_lock: no newer request can own this
                // file. A stalled OMP must not apply it after this call fails.
                match fs::remove_file(&request_path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error.into()),
                }
                return Err(AppError::new(
                    "approvalTimeout",
                    "OMP did not acknowledge its active approval policy; the current mode could not be confirmed",
                ));
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for ApprovalControl {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

fn private_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)?.write_all(bytes)?;
    Ok(())
}

fn validate_status(status: ApprovalStatus) -> AppResult<ApprovalStatus> {
    if !matches!(status.mode.as_str(), "always-ask" | "always-ask-cached" | "write" | "yolo")
        || status.enabled != (status.mode == "yolo")
    {
        return Err(AppError::new("approvalControl", "OMP returned an invalid approval policy"));
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use super::*;

    #[test]
    fn private_control_files_are_removed_on_drop() {
        let control = ApprovalControl::new().unwrap();
        let directory = control.directory.clone();
        assert!(directory.join("approval-bridge.ts").is_file());
        drop(control);
        assert!(!directory.exists());
    }

    #[cfg(unix)]
    #[test]
    fn control_directory_and_extension_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let control = ApprovalControl::new().unwrap();
        assert_eq!(std::fs::metadata(&control.directory).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(control.directory.join("approval-bridge.ts")).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn readback_rejects_inconsistent_or_unknown_approval_modes() {
        assert!(validate_status(ApprovalStatus { enabled: true, mode: "always-ask".into() }).is_err());
        assert!(validate_status(ApprovalStatus { enabled: false, mode: "future-mode".into() }).is_err());
        assert!(validate_status(ApprovalStatus { enabled: true, mode: "yolo".into() }).is_ok());
        assert!(validate_status(ApprovalStatus { enabled: false, mode: "always-ask-cached".into() }).is_ok());
    }

    #[test]
    fn control_requires_matching_live_response_before_returning_status() {
        let control = Arc::new(ApprovalControl::new().unwrap());
        std::fs::write(control.directory.join("response.json"), r#"{"id":"stale","status":{"enabled":false,"mode":"always-ask"}}"#).unwrap();
        let responder = control.clone();
        let worker = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(1);
            loop {
                if let Ok(bytes) = std::fs::read(responder.directory.join("request.json")) {
                    let request: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(request["enabled"], true);
                    let response = serde_json::json!({"id":request["id"],"status":{"enabled":true,"mode":"yolo"}});
                    private_write(&responder.directory.join("response.next"), &serde_json::to_vec(&response).unwrap()).unwrap();
                    std::fs::rename(responder.directory.join("response.next"), responder.directory.join("response.json")).unwrap();
                    break;
                }
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let status = control.request(Some(true)).unwrap();
        assert!(status.enabled);
        assert_eq!(status.mode, "yolo");
        worker.join().unwrap();
    }

    #[test]
    fn missing_live_acknowledgement_is_a_bounded_error_not_an_optimistic_status() {
        let control = ApprovalControl::new().unwrap();
        let started = Instant::now();
        let error = control.request(Some(true)).unwrap_err();
        assert_eq!(error.code, "approvalTimeout");
        assert!(!control.directory.join("request.json").exists());
        assert!(started.elapsed() >= RESPONSE_TIMEOUT);
        assert!(started.elapsed() < RESPONSE_TIMEOUT + Duration::from_secs(2));
    }
}

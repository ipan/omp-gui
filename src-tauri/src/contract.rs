use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
}
pub type AppResult<T> = Result<T, AppError>;
impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}
impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        Self::new("ioError", e.to_string())
    }
}
impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        Self::new("invalidData", e.to_string())
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSelection {
    pub name: Option<String>,
    pub session_root: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRef {
    pub path: String,
    pub id: String,
    pub cwd: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub path: String,
    pub id: String,
    pub cwd: String,
    pub title: String,
    pub modified_ms: u64,
    pub status: Option<String>,
    pub additional_directories: Vec<String>,
    pub problem: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionToken {
    pub generation: u64,
    pub session: Option<SessionRef>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuiEnvelope {
    pub generation: u64,
    pub sequence: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub payload: Value,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum GuiAction {
    SendPrompt {
        #[serde(rename = "requestId")]
        request_id: String,
        text: String,
    },
    Abort,
    AnswerDialog {
        #[serde(rename = "requestId")]
        request_id: String,
        answer: Value,
    },
    SetModel {
        provider: String,
        #[serde(rename = "modelId")]
        model_id: String,
    },
    SetThinking {
        level: String,
    },
    SetAutoApprove {
        enabled: bool,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalStatus {
    pub enabled: bool,
    pub mode: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRoot {
    pub id: String,
    pub path: String,
    pub available: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    pub root_id: String,
    pub relative_path: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetadata {
    pub name: String,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeEntry {
    pub file: FileRef,
    pub name: String,
    pub kind: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub path: String,
    pub latest_time: i64,
    pub order: u64,
    pub operations: Vec<String>,
    pub status: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewInfo {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub kind: String,
    pub mime: String,
    pub modified_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_base: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingRow {
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(rename = "type")]
    pub setting_type: Value,
    pub description: String,
    pub redacted: bool,
    pub credential: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub global_value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_value: Option<Value>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingWrite {
    pub key: String,
    pub value: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overridden_by: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferences {
    pub pane_widths: [f64; 3],
    pub browser_mode: String,
    pub profile: ProfileSelection,
    pub thinking_visible: bool,
}
#[derive(Debug, Clone)]
pub struct SessionContext {
    pub generation: u64,
    pub profile: ProfileSelection,
    pub cwd: PathBuf,
    pub session_file: PathBuf,
    pub session_id: String,
    pub additional_directories: Vec<PathBuf>,
}

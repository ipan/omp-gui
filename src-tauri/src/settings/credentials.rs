use crate::contract::{AppError, AppResult, SessionContext, SettingWrite};
use omp_rpc::{Client, ClientOptions, EarlySender, Event, RpcInbound};
use serde_json::{Value, json};
use std::{
    path::Path,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

const INPUT_TITLE: &str = "OMP GUI confidential credential input";
// Credential definitions queried from the release-pinned public OMP registry.
// The helper also validates the actual registry handle before requesting input.
pub fn is_credential(key: &str) -> bool {
    matches!(
        key,
        "auth.broker.token"
            | "dev.autoqaPush.token"
            | "mnemopi.embeddingApiKey"
            | "mnemopi.llmApiKey"
            | "hindsight.apiToken"
            | "searxng.token"
            | "searxng.basicPassword"
            | "images.urls.credentials"
    )
}
fn failure() -> AppError {
    AppError::new(
        "credentialUpdateFailed",
        "OMP could not save the credential. No credential was placed in command-line arguments. Check the profile configuration and try again.",
    )
}
fn input_response(frame: &Value, secret: &mut Option<String>) -> AppResult<RpcInbound> {
    if frame.get("type").and_then(Value::as_str) != Some("extension_ui_request")
        || frame.get("method").and_then(Value::as_str) != Some("input")
        || frame.get("title").and_then(Value::as_str) != Some(INPUT_TITLE)
        || frame.get("secret").and_then(Value::as_bool) != Some(true)
    {
        return Err(failure());
    }
    let id = frame
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(failure)?;
    let value = secret.take().ok_or_else(failure)?;
    serde_json::from_value(json!({"type":"extension_ui_response","id":id,"value":value}))
        .map_err(|_| failure())
}
fn consume_events(
    sender: EarlySender,
    events: mpsc::Receiver<Event>,
    value: String,
) -> AppResult<Option<String>> {
    let mut secret = Some(value);
    for event in events {
        let frame = match event {
            Event::Notification(notification) => {
                serde_json::to_value(notification).map_err(|_| failure())?
            }
            Event::Undecodable { .. } => return Err(failure()),
            Event::UnmatchedResponse(_) => continue,
        };
        if frame.get("type").and_then(Value::as_str) == Some("extension_error") {
            sender.cancel_connect();
            return Err(failure());
        }
        if frame.get("type").and_then(Value::as_str) != Some("extension_ui_request") {
            continue;
        }
        match frame.get("method").and_then(Value::as_str) {
            Some("input") => match input_response(&frame, &mut secret) {
                Ok(response) => sender.send(&response).map_err(|_| failure())?,
                Err(error) => {
                    sender.cancel_connect();
                    return Err(error);
                }
            },
            Some("notify") => {
                let result = frame
                    .get("message")
                    .and_then(Value::as_str)
                    .and_then(|message| serde_json::from_str::<Value>(message).ok());
                if let Some(result) = result.filter(|value| {
                    value.get("type").and_then(Value::as_str) == Some("omp_gui_credential_result")
                }) {
                    if result.get("ok").and_then(Value::as_bool) == Some(true) && secret.is_none() {
                        return Ok(result
                            .get("overriddenBy")
                            .and_then(Value::as_str)
                            .map(String::from));
                    }
                    sender.cancel_connect();
                    return Err(failure());
                }
            }
            Some("confirm" | "select" | "editor" | "ask") => {
                sender.cancel_connect();
                return Err(failure());
            }
            _ => {}
        }
    }
    Err(failure())
}
pub fn save_credential(
    executable: &Path,
    bridge: &Path,
    context: &SessionContext,
    key: &str,
    value: String,
) -> AppResult<SettingWrite> {
    if !is_credential(key) || !bridge.is_file() {
        return Err(failure());
    }
    let mut command = Command::new(executable);
    crate::omp::process::configure_profile(&mut command, &context.profile);
    command
        .current_dir(&context.cwd)
        .args([
            "--mode",
            "rpc-ui",
            "--no-session",
            "--no-extensions",
            "--extension",
        ])
        .arg(bridge)
        .args([
            "--no-skills",
            "--no-rules",
            "--no-context-files",
            "--no-lsp",
            "--no-tools",
        ])
        .env("OMP_GUI_SETTING_KEY", key)
        // Validation details can reflect credentials; structured helper results
        // are the only error channel exposed for this confidential operation.
        .stderr(Stdio::null());
    let (complete, received) = mpsc::sync_channel(1);
    let options = ClientOptions {
        ready_timeout: Duration::from_secs(20),
        default_timeout: Duration::from_secs(20),
        ..ClientOptions::default()
    };
    let client = Client::spawn_with_events(command, options, move |sender, events| {
        thread::spawn(move || {
            let _ = complete.send(consume_events(sender, events, value));
        });
    })
    .map_err(|_| failure())?;
    let outcome = received
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| failure());
    let closed = client.close().map_err(|_| failure());
    let overridden_by = outcome??;
    closed?;
    Ok(SettingWrite {
        key: key.into(),
        value: Value::Null,
        overridden_by,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_expected_masked_input_can_receive_the_credential() {
        let mut secret = Some("private-fixture".to_string());
        for frame in [
            json!({"type":"extension_ui_request","method":"input","id":"a","title":"Unexpected","secret":true}),
            json!({"type":"extension_ui_request","method":"input","id":"b","title":INPUT_TITLE,"secret":false}),
        ] {
            assert!(input_response(&frame, &mut secret).is_err());
            assert_eq!(secret.as_deref(), Some("private-fixture"));
        }
        let frame = json!({"type":"extension_ui_request","method":"input","id":"c","title":INPUT_TITLE,"secret":true});
        let response = serde_json::to_value(input_response(&frame, &mut secret).unwrap()).unwrap();
        assert_eq!(response["value"], "private-fixture");
        assert!(secret.is_none());
        assert!(input_response(&frame, &mut secret).is_err());
    }
}

use crate::contract::{AppError, AppResult, SessionContext, SettingRow, SettingWrite};
use serde_json::Value;
use std::{path::Path, process::Command};

pub fn parse_list_row(key: &str, row: Value) -> AppResult<SettingRow> {
    let object = row
        .as_object()
        .ok_or_else(|| AppError::new("invalidConfig", "OMP returned an invalid settings row"))?;
    let redacted = object
        .get("redacted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(SettingRow {
        key: key.into(),
        value: if redacted || super::credentials::is_credential(key) {
            None
        } else {
            object.get("value").cloned()
        },
        setting_type: object.get("type").cloned().unwrap_or(Value::Null),
        description: object
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
        redacted,
        credential: redacted || super::credentials::is_credential(key),
        global_value: None,
        project_value: None,
    })
}
fn run(executable: &Path, context: &SessionContext, args: &[&str]) -> AppResult<Value> {
    let mut command = Command::new(executable);
    crate::omp::process::configure_profile(&mut command, &context.profile);
    command.current_dir(&context.cwd).arg("config").args(args);
    let output = command.output()?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(AppError::new(
            "configError",
            if detail.is_empty() {
                "OMP rejected the settings operation".into()
            } else {
                detail
            },
        ));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| AppError::new("invalidConfig", "OMP returned an invalid settings response"))
}
fn merge_rows(effective: Value, global: Value, project: Value) -> AppResult<Vec<SettingRow>> {
    let object = effective
        .as_object()
        .ok_or_else(|| AppError::new("invalidConfig", "OMP settings list was not an object"))?;
    let mut rows = Vec::with_capacity(object.len());
    for (key, data) in object {
        let mut row = parse_list_row(key, data.clone())?;
        if !row.credential {
            row.global_value = global.get(key).and_then(|v| v.get("value")).cloned();
            row.project_value = project.get(key).and_then(|v| v.get("value")).cloned();
        }
        rows.push(row);
    }
    rows.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(rows)
}
pub fn list_settings(executable: &Path, context: &SessionContext) -> AppResult<Vec<SettingRow>> {
    let effective = run(executable, context, &["list", "--json"])?;
    let global = run(
        executable,
        context,
        &["list", "--scope", "global", "--json"],
    )?;
    let project = run(
        executable,
        context,
        &["list", "--scope", "project", "--json"],
    )?;
    merge_rows(effective, global, project)
}
pub fn set_setting(
    executable: &Path,
    credential_bridge: &Path,
    context: &SessionContext,
    key: &str,
    value: Value,
) -> AppResult<SettingWrite> {
    let rows = list_settings(executable, context)?;
    let row = rows
        .iter()
        .find(|row| row.key == key)
        .ok_or_else(|| AppError::new("unknownSetting", "Unknown registered OMP setting"))?;
    if row.credential {
        let Value::String(value) = value else {
            return Err(AppError::new(
                "invalidCredential",
                "Credentials must be strings",
            ));
        };
        return super::credentials::save_credential(
            executable,
            credential_bridge,
            context,
            key,
            value,
        );
    }
    let serialized = serde_json::to_string(&value)?;
    let result = run(executable, context, &["set", key, &serialized, "--json"])?;
    Ok(SettingWrite {
        key: key.into(),
        value: result.get("value").cloned().unwrap_or(value),
        overridden_by: result
            .get("overriddenBy")
            .and_then(Value::as_str)
            .map(String::from),
    })
}
pub fn reset_setting(
    executable: &Path,
    context: &SessionContext,
    key: &str,
) -> AppResult<SettingWrite> {
    let rows = list_settings(executable, context)?;
    let row = rows
        .iter()
        .find(|r| r.key == key)
        .ok_or_else(|| AppError::new("unknownSetting", "Unknown registered OMP setting"))?;
    let result = run(executable, context, &["reset", key, "--json"])?;
    Ok(SettingWrite {
        key: key.into(),
        value: if row.credential || result.get("redacted").and_then(Value::as_bool) == Some(true) {
            Value::Null
        } else {
            result.get("value").cloned().unwrap_or(Value::Null)
        },
        overridden_by: result
            .get("overriddenBy")
            .and_then(Value::as_str)
            .map(String::from),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn secrets_are_removed_even_if_the_cli_includes_a_value() {
        let row = parse_list_row(
            "provider.token",
            json!({"type":"string","redacted":true,"value":"private"}),
        )
        .unwrap();
        assert!(row.value.is_none());
        let encoded = serde_json::to_string(&row).unwrap();
        assert!(!encoded.contains("private"));
    }
    #[test]
    fn unset_credentials_are_not_exposed_as_ordinary_text_fields() {
        let row = parse_list_row("searxng.token", json!({"type":"string","value":""})).unwrap();
        assert!(row.value.is_none());
    }

    #[test]
    fn project_override_does_not_replace_the_saved_global_value() {
        let rows = merge_rows(
            json!({"choice":{"value":false,"type":"boolean"}}),
            json!({"choice":{"value":true}}),
            json!({"choice":{"value":false}}),
        )
        .unwrap();
        assert_eq!(rows[0].value, Some(json!(false)));
        assert_eq!(rows[0].global_value, Some(json!(true)));
        assert_eq!(rows[0].project_value, Some(json!(false)));
    }
}

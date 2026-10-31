use crate::contract::{AppError, AppPreferences, AppResult, ProfileSelection};
use std::{fs, io::Write, path::Path};
fn defaults() -> AppPreferences {
    let name = std::env::var("OMP_PROFILE")
        .ok()
        .or_else(|| std::env::var("PI_PROFILE").ok())
        .map(|name| {
            if name.trim().is_empty() {
                "default".into()
            } else {
                name
            }
        });
    AppPreferences {
        pane_widths: [260.0, 680.0, 440.0],
        browser_mode: "tree".into(),
        profile: ProfileSelection {
            name,
            session_root: None,
        },
        thinking_visible: false,
    }
}
fn validate(mut preferences: AppPreferences) -> AppResult<AppPreferences> {
    if preferences.pane_widths.iter().any(|v| !v.is_finite()) {
        return Err(AppError::new(
            "invalidPreferences",
            "Pane widths must be finite",
        ));
    }
    for (index, width) in preferences.pane_widths.iter_mut().enumerate() {
        *width = width.clamp(if index == 1 { 320.0 } else { 180.0 }, 2400.0);
    }
    if !matches!(preferences.browser_mode.as_str(), "tree" | "recent") {
        return Err(AppError::new(
            "invalidPreferences",
            "Unknown file browser mode",
        ));
    }
    if let Some(name) = &preferences.profile.name {
        crate::sessions::roots::normalize_profile(name)?;
    }
    Ok(preferences)
}
pub fn read_preferences(path: &Path) -> AppResult<AppPreferences> {
    match fs::read(path) {
        Ok(bytes) => {
            if bytes.len() > 65536 {
                return Err(AppError::new(
                    "invalidPreferences",
                    "Preferences file is too large",
                ));
            }
            Ok(serde_json::from_slice::<AppPreferences>(&bytes)
                .ok()
                .and_then(|v| validate(v).ok())
                .unwrap_or_else(defaults))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(defaults()),
        Err(error) => Err(error.into()),
    }
}
pub fn write_preferences(path: &Path, preferences: AppPreferences) -> AppResult<()> {
    let preferences = validate(preferences)?;
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("invalidPreferences", "Invalid preferences location"))?;
    fs::create_dir_all(parent)?;
    let temporary = parent.join(format!("preferences-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> AppResult<()> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        serde_json::to_writer_pretty(&mut file, &preferences)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_preferences_do_not_destroy_the_original_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        fs::write(&path, b"{broken").unwrap();
        let value = read_preferences(&path).unwrap();
        assert_eq!(value.browser_mode, "tree");
        assert_eq!(fs::read(&path).unwrap(), b"{broken");
    }
    #[test]
    fn layout_roundtrip_preserves_profile_without_touching_omp_config() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        let mut value = defaults();
        value.profile.name = Some("work".into());
        value.browser_mode = "recent".into();
        value.pane_widths[0] = 340.0;
        write_preferences(&path, value).unwrap();
        let loaded = read_preferences(&path).unwrap();
        assert_eq!(loaded.profile.name.as_deref(), Some("work"));
        assert_eq!(loaded.browser_mode, "recent");
        assert_eq!(loaded.pane_widths[0], 340.0);
    }
}

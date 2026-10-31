use crate::contract::{AppError, AppResult, ProfileSelection};
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone)]
pub struct ResolvedRoots {
    pub session_roots: Vec<PathBuf>,
    pub registry: PathBuf,
}

pub fn normalize_profile(value: &str) -> AppResult<Option<String>> {
    let value = value.trim();
    if value.is_empty() || value == "default" {
        return Ok(None);
    }
    let base = value.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && base.as_bytes()[3].is_ascii_digit());
    if value.len() > 64
        || value.ends_with('.')
        || reserved
        || !value.as_bytes()[0].is_ascii_lowercase() && !value.as_bytes()[0].is_ascii_digit()
        || !value.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
    {
        return Err(AppError::new("invalidProfile", "Invalid OMP profile name"));
    }
    Ok(Some(value.to_owned()))
}

pub fn resolve(
    selection: &ProfileSelection,
    env: &HashMap<String, String>,
    home: &Path,
) -> AppResult<ResolvedRoots> {
    let selected = selection
        .name
        .as_deref()
        .or_else(|| {
            env.get("OMP_PROFILE")
                .or_else(|| env.get("PI_PROFILE"))
                .map(String::as_str)
        })
        .unwrap_or("");
    let profile = normalize_profile(selected)?;
    let config = env
        .get("PI_CONFIG_DIR")
        .filter(|s| !s.is_empty())
        .map(String::as_str)
        .unwrap_or(".omp");
    let base = home.join(config);
    let config_root = match profile.as_deref() {
        Some(name) => base.join("profiles").join(name),
        None => base,
    };
    let default_agent = config_root.join("agent");
    let inherited_profile_agent = env
        .get("PI_PROFILE")
        .and_then(|p| normalize_profile(p).ok().flatten())
        .map(|p| home.join(config).join("profiles").join(p).join("agent"));
    let override_agent = env
        .get("PI_CODING_AGENT_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .filter(|v| inherited_profile_agent.as_ref() != Some(v));
    let agent = if profile.is_none() {
        override_agent
            .map(|p| absolute(&p))
            .transpose()?
            .unwrap_or_else(|| default_agent.clone())
    } else {
        default_agent.clone()
    };
    let xdg = |key: &str| -> Option<PathBuf> {
        if !cfg!(any(target_os = "macos", target_os = "linux")) || agent != default_agent {
            return None;
        }
        let value = env.get(key).filter(|v| !v.is_empty())?;
        let mut candidate = PathBuf::from(value).join("omp");
        if let Some(name) = &profile {
            candidate = candidate.join("profiles").join(name);
        }
        candidate.exists().then_some(candidate)
    };
    let session_root = match selection.session_root.as_deref() {
        Some(root) => {
            if root.trim().is_empty() {
                return Err(AppError::new(
                    "invalidSessionRoot",
                    "Session root cannot be empty",
                ));
            }
            let path = if root == "~" {
                home.to_path_buf()
            } else if let Some(suffix) = root.strip_prefix("~/") {
                home.join(suffix)
            } else {
                PathBuf::from(root)
            };
            absolute(&path)?
        }
        None => xdg("XDG_DATA_HOME")
            .unwrap_or_else(|| agent.clone())
            .join("sessions"),
    };
    Ok(ResolvedRoots {
        session_roots: vec![session_root],
        registry: xdg("XDG_STATE_HOME")
            .unwrap_or(agent)
            .join("custom-session-files"),
    })
}

pub(crate) fn absolute(path: &Path) -> AppResult<PathBuf> {
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    Ok(out)
}

pub(crate) fn current(selection: &ProfileSelection) -> AppResult<ResolvedRoots> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::new("homeUnavailable", "Cannot resolve OMP home directory"))?;
    resolve(selection, &std::env::vars().collect(), &home)
}

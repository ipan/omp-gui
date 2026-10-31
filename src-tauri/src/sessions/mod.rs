mod catalog;
mod metadata;
pub mod roots;
mod watch;

use crate::contract::{AppError, AppResult, ProfileSelection, SessionInfo};
pub use metadata::read_metadata;
use std::path::Path;
pub use watch::CatalogWatcher;

pub fn list_sessions(profile: &ProfileSelection) -> AppResult<Vec<SessionInfo>> {
    catalog::list_resolved(&roots::current(profile)?)
}

pub fn validate_selection(profile: &ProfileSelection, path: &Path) -> AppResult<SessionInfo> {
    let target = std::fs::canonicalize(path).map_err(|_| {
        AppError::new(
            "sessionUnavailable",
            "Selected session journal is unavailable",
        )
    })?;
    let row = list_sessions(profile)?
        .into_iter()
        .find(|row| Path::new(&row.path) == target)
        .ok_or_else(|| {
            AppError::new(
                "invalidSessionSelection",
                "Selected path is not in this profile's session catalog",
            )
        })?;
    if let Some(problem) = &row.problem {
        return Err(AppError::new("sessionUnavailable", problem.clone()));
    }
    // Re-read the selected header after catalog validation: the stat cache is only a listing optimization.
    let row = read_metadata(&target)?;
    if let Some(problem) = &row.problem {
        return Err(AppError::new("workspaceUnavailable", problem.clone()));
    }
    std::fs::read_dir(&row.cwd).map_err(|_| {
        AppError::new(
            "workspaceUnavailable",
            "Recorded session working directory cannot be accessed",
        )
    })?;
    Ok(row)
}

#[cfg(test)]
mod tests;

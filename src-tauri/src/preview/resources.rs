use crate::contract::{AppError, AppResult};
use std::path::{Path, PathBuf};

pub fn asset_request(uri: &str) -> AppResult<(String, PathBuf)> {
    let url = url::Url::parse(uri)
        .map_err(|_| AppError::new("permissionDenied", "Invalid preview asset URL"))?;
    if !((url.scheme() == "previewasset" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https")
            && url.host_str() == Some("previewasset.localhost")))
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(AppError::new(
            "permissionDenied",
            "Invalid preview asset origin",
        ));
    }
    let mut segments = url
        .path_segments()
        .ok_or_else(|| AppError::new("permissionDenied", "Invalid asset path"))?;
    let token = segments.next().unwrap_or("").to_owned();
    let mut path = PathBuf::new();
    for encoded in segments {
        let bytes = encoded.as_bytes();
        let mut decoded = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if i + 2 >= bytes.len() {
                    return Err(AppError::new("invalidPath", "Invalid URL encoding"));
                }
                let pair = std::str::from_utf8(&bytes[i + 1..i + 3])
                    .map_err(|_| AppError::new("invalidPath", "Invalid URL encoding"))?;
                decoded.push(
                    u8::from_str_radix(pair, 16)
                        .map_err(|_| AppError::new("invalidPath", "Invalid URL encoding"))?,
                );
                i += 3;
            } else {
                decoded.push(bytes[i]);
                i += 1;
            }
        }
        let segment = String::from_utf8(decoded)
            .map_err(|_| AppError::new("invalidPath", "Asset path must be UTF-8"))?;
        if segment.is_empty() || segment.contains(['\\', '\0']) || Path::new(&segment).is_absolute()
        {
            return Err(AppError::new("permissionDenied", "Invalid asset path"));
        }
        path.push(segment);
    }
    if token.is_empty() || path.as_os_str().is_empty() {
        return Err(AppError::new(
            "permissionDenied",
            "Missing asset token or path",
        ));
    }
    Ok((token, path))
}

pub fn resolve_asset(parent: &Path, relative: &Path) -> AppResult<PathBuf> {
    let mut resolved = PathBuf::new();
    for component in parent.join(relative).components() {
        match component {
            std::path::Component::Normal(name) => resolved.push(name),
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if !resolved.pop() {
                    return Err(AppError::new(
                        "permissionDenied",
                        "Asset path leaves its granted workspace",
                    ));
                }
            }
            _ => {
                return Err(AppError::new(
                    "permissionDenied",
                    "Asset path must be relative",
                ));
            }
        }
    }
    Ok(resolved)
}

pub fn image_mime(path: &Path) -> AppResult<&'static str> {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => Ok("image/png"),
        "jpg" | "jpeg" => Ok("image/jpeg"),
        "gif" => Ok("image/gif"),
        "webp" => Ok("image/webp"),
        "avif" => Ok("image/avif"),
        _ => Err(AppError::new(
            "permissionDenied",
            "Only passive raster images may be embedded as local resources",
        )),
    }
}

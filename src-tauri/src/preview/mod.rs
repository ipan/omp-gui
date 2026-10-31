pub mod content;
pub mod resources;
use crate::contract::{AppError, AppResult, FileRef, PreviewInfo};
use cap_std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::time::SystemTime;

pub struct PreviewHandle {
    pub info: PreviewInfo,
    pub file_ref: FileRef,
    file: File,
    modified: Option<SystemTime>,
}

impl PreviewHandle {
    pub fn open(mut file: File, file_ref: FileRef) -> AppResult<Self> {
        let metadata = file
            .metadata()
            .map_err(crate::workspace::access::io_error)?;
        let size = metadata.len();
        let modified = metadata.modified().ok().map(|time| time.into_std());
        let name = std::path::Path::new(&file_ref.relative_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("File")
            .to_owned();
        let mut prefix_buffer = [0u8; 8192];
        let prefix_length = size.min(prefix_buffer.len() as u64) as usize;
        file.read_exact(&mut prefix_buffer[..prefix_length])
            .map_err(crate::workspace::access::io_error)?;
        let prefix = &prefix_buffer[..prefix_length];
        let (mut kind, mime) = content::classify(&name, prefix)?;
        if (kind == "pdf" && size > content::PDF_LIMIT)
            || (matches!(kind, "text" | "html" | "markdown") && size > content::TEXT_LIMIT)
        {
            return Err(AppError::new(
                "tooLarge",
                format!(
                    "File exceeds the {} MiB embedded preview limit",
                    if kind == "pdf" { 128 } else { 4 }
                ),
            ));
        }
        if matches!(kind, "text" | "markdown" | "html") {
            file.seek(SeekFrom::Start(0))
                .map_err(crate::workspace::access::io_error)?;
            if let Err(error) = content::validate_text(&mut file, size, prefix) {
                if error.code == "binary" {
                    kind = "binary";
                } else {
                    return Err(error);
                }
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        let asset_base = if matches!(kind, "html" | "markdown") {
            Some(format!("previewasset://localhost/{id}/"))
        } else {
            None
        };
        let info = PreviewInfo {
            id,
            name,
            size,
            kind: kind.into(),
            mime: mime.into(),
            modified_ms: modified
                .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            asset_base,
        };
        Ok(Self {
            info,
            file_ref,
            file,
            modified,
        })
    }
    pub fn read(&mut self, offset: u64, length: usize) -> AppResult<Vec<u8>> {
        if length > 1024 * 1024 {
            return Err(AppError::new("invalidRange", "A read may not exceed 1 MiB"));
        }
        if offset > self.info.size {
            return Err(AppError::new(
                "invalidRange",
                "Read offset exceeds file size",
            ));
        }
        let metadata = self
            .file
            .metadata()
            .map_err(crate::workspace::access::io_error)?;
        if metadata.len() != self.info.size
            || metadata.modified().ok().map(|t| t.into_std()) != self.modified
        {
            return Err(AppError::new(
                "fileChanged",
                "File changed; reopen the preview",
            ));
        }
        let count = (self.info.size - offset).min(length as u64) as usize;
        let mut bytes = vec![0; count];
        self.file
            .seek(SeekFrom::Start(offset))
            .map_err(crate::workspace::access::io_error)?;
        self.file
            .read_exact(&mut bytes)
            .map_err(crate::workspace::access::io_error)?;
        Ok(bytes)
    }
}

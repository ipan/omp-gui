use super::access::io_error;
use crate::{
    contract::{AppError, AppResult},
    preview::content,
};
#[cfg(unix)]
use cap_std::fs::{DirBuilderExt, MetadataExt as CapMetadataExt, OpenOptionsExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, DirBuilder, OpenOptions},
};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt as StdMetadataExt, PermissionsExt};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const CACHE_NAME: &str = "omp-gui-read-only-documents";
const LOCK_NAME: &str = ".cache.lock";
const CACHE_LIMIT: u64 = 256 * 1024 * 1024;
const CACHE_FILES: usize = 16;

#[derive(Clone, Copy)]
enum Kind {
    Text,
    Pdf,
    Png,
    Jpeg,
    Gif,
    Webp,
    Avif,
    OfficeZip,
    OfficeOle,
}
struct Policy {
    extension: &'static str,
    kind: Kind,
    limit: u64,
}

fn document_policy(name: &str) -> AppResult<Policy> {
    let extension = Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (extension, kind, limit) = match extension.as_str() {
        // Text copies deliberately use .txt, not the original application's association.
        "txt" | "md" | "markdown" | "csv" | "tsv" | "json" | "log" => {
            ("txt", Kind::Text, content::TEXT_LIMIT)
        }
        "pdf" => ("pdf", Kind::Pdf, content::PDF_LIMIT),
        "png" => ("png", Kind::Png, 16 * 1024 * 1024),
        "jpg" | "jpeg" => ("jpg", Kind::Jpeg, 16 * 1024 * 1024),
        "gif" => ("gif", Kind::Gif, 16 * 1024 * 1024),
        "webp" => ("webp", Kind::Webp, 16 * 1024 * 1024),
        "avif" => ("avif", Kind::Avif, 16 * 1024 * 1024),
        "docx" => ("docx", Kind::OfficeZip, content::PDF_LIMIT),
        "pptx" => ("pptx", Kind::OfficeZip, content::PDF_LIMIT),
        "xlsx" => ("xlsx", Kind::OfficeZip, content::PDF_LIMIT),
        "doc" => ("doc", Kind::OfficeOle, content::PDF_LIMIT),
        "ppt" => ("ppt", Kind::OfficeOle, content::PDF_LIMIT),
        "xls" => ("xls", Kind::OfficeOle, content::PDF_LIMIT),
        _ => {
            return Err(AppError::new(
                "unsafeDocument",
                "Only passive text, PDF, raster images, and supported Office documents can be opened as read-only copies. Scripts, executables, launchers, HTML, SVG, and macro-enabled extensions are not supported.",
            ));
        }
    };
    Ok(Policy {
        extension,
        kind,
        limit,
    })
}

fn validate_document(file: &mut File, size: u64, kind: Kind) -> AppResult<()> {
    file.seek(SeekFrom::Start(0)).map_err(io_error)?;
    let mut buffer = [0u8; 8192];
    let count = size.min(buffer.len() as u64) as usize;
    file.read_exact(&mut buffer[..count]).map_err(io_error)?;
    let prefix = &buffer[..count];
    let executable_magic = prefix.starts_with(b"MZ")
        || prefix.starts_with(b"\x7fELF")
        || prefix.starts_with(b"\0asm")
        || [
            b"\xfe\xed\xfa\xce",
            b"\xce\xfa\xed\xfe",
            b"\xfe\xed\xfa\xcf",
            b"\xcf\xfa\xed\xfe",
            b"\xca\xfe\xba\xbe",
            b"\xbe\xba\xfe\xca",
            b"\xca\xfe\xba\xbf",
            b"\xbf\xba\xfe\xca",
        ]
        .iter()
        .any(|magic| prefix.starts_with(magic.as_slice()));
    let text = if prefix.starts_with(&[0xff, 0xfe]) {
        encoding_rs::UTF_16LE
            .decode_without_bom_handling(&prefix[2..])
            .0
    } else if prefix.starts_with(&[0xfe, 0xff]) {
        encoding_rs::UTF_16BE
            .decode_without_bom_handling(&prefix[2..])
            .0
    } else {
        String::from_utf8_lossy(prefix)
    };
    let text = text.trim_start_matches('\u{feff}').trim_start();
    if executable_magic
        || [
            "#!",
            "@echo",
            "[desktop entry]",
            "[internetshortcut]",
            "tell application",
            "%!ps",
            "<hta:application",
        ]
        .iter()
        .any(|signature| {
            text.get(..signature.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(signature))
        })
    {
        return Err(AppError::new(
            "unsafeDocument",
            "Executable, script, or launcher content cannot be opened by the document viewer",
        ));
    }
    let valid = match kind {
        Kind::Text => {
            file.seek(SeekFrom::Start(0)).map_err(io_error)?;
            content::validate_text(file, size, prefix)?;
            true
        }
        Kind::Pdf => prefix.starts_with(b"%PDF-"),
        Kind::Png => prefix.starts_with(b"\x89PNG\r\n\x1a\n"),
        Kind::Jpeg => prefix.starts_with(b"\xff\xd8\xff"),
        Kind::Gif => prefix.starts_with(b"GIF87a") || prefix.starts_with(b"GIF89a"),
        Kind::Webp => prefix.starts_with(b"RIFF") && prefix.get(8..12) == Some(b"WEBP".as_slice()),
        Kind::Avif => {
            prefix.get(4..8) == Some(b"ftyp".as_slice())
                && (prefix.get(8..12) == Some(b"avif".as_slice())
                    || prefix.get(8..12) == Some(b"avis".as_slice()))
        }
        Kind::OfficeZip => prefix.starts_with(b"PK\x03\x04") || prefix.starts_with(b"PK\x05\x06"),
        Kind::OfficeOle => prefix.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
    };
    if !valid {
        return Err(AppError::new(
            "malformed",
            "The document contents do not match the permitted file type",
        ));
    }
    Ok(())
}

pub(super) struct DocumentCache {
    directory: Dir,
    path: PathBuf,
    owned: Vec<String>,
    // Keep one stable lock inode for cross-instance budget accounting; never unlink it.
    _lock: File,
}

impl DocumentCache {
    pub fn new(base: &Path) -> AppResult<Self> {
        let base = std::fs::canonicalize(base).map_err(io_error)?;
        let parent = Dir::open_ambient_dir(&base, ambient_authority()).map_err(io_error)?;
        let mut builder = DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        match parent.create_dir_with(CACHE_NAME, &builder) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(io_error(error)),
        }
        let metadata = parent.symlink_metadata(CACHE_NAME).map_err(io_error)?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(AppError::new(
                "cacheUnavailable",
                "The document cache must be a private, real directory",
            ));
        }
        #[cfg(unix)]
        let directory = {
            let mut options = OpenOptions::new();
            options
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW);
            Dir::from_std_file(
                parent
                    .open_with(CACHE_NAME, &options)
                    .map_err(io_error)?
                    .into_std(),
            )
        };
        #[cfg(not(unix))]
        let directory = parent.open_dir(CACHE_NAME).map_err(io_error)?;
        #[cfg(unix)]
        {
            let metadata = directory.dir_metadata().map_err(io_error)?;
            if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o777 != 0o700 {
                return Err(AppError::new(
                    "cacheUnavailable",
                    "The document cache must be owned by this user with permissions 0700",
                ));
            }
        }
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true);
        #[cfg(unix)]
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        let lock = directory
            .open_with(LOCK_NAME, &options)
            .map_err(io_error)?
            .into_std();
        if !lock.metadata().map_err(io_error)?.is_file() {
            return Err(AppError::new(
                "cacheUnavailable",
                "Invalid document cache lock",
            ));
        }
        lock.try_lock().map_err(|_| {
            AppError::new(
                "cacheBusy",
                "Another OMP GUI instance is using the read-only document cache",
            )
        })?;
        Ok(Self {
            directory,
            path: base.join(CACHE_NAME),
            owned: Vec::new(),
            _lock: lock,
        })
    }

    fn check_budget(&self, additional: u64) -> AppResult<()> {
        let mut count = 0usize;
        let mut size = additional;
        for entry in self.directory.entries().map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            if entry.file_name() == LOCK_NAME {
                continue;
            }
            // Count unknown files rather than deleting or trusting them.
            if !entry.file_type().map_err(io_error)?.is_file() {
                return Err(AppError::new(
                    "cacheUnavailable",
                    "The document cache contains an unexpected entry; no files have been removed",
                ));
            }
            count += 1;
            size = size.saturating_add(entry.metadata().map_err(io_error)?.len());
            if count >= CACHE_FILES || size > CACHE_LIMIT {
                return Err(AppError::new(
                    "cacheFull",
                    "The read-only document cache is full (16 copies or 256 MiB). Close OMP GUI to release its copies. Crash remnants must be removed manually from the app's document cache.",
                ));
            }
        }
        if size > CACHE_LIMIT {
            return Err(AppError::new(
                "cacheFull",
                "The read-only document cache exceeds its 256 MiB budget",
            ));
        }
        Ok(())
    }

    pub fn snapshot(&mut self, source: cap_std::fs::File, name: &str) -> AppResult<PathBuf> {
        let policy = document_policy(name)?;
        let mut source = source.into_std();
        let before = source.metadata().map_err(io_error)?;
        if !before.is_file() {
            return Err(AppError::new(
                "notFile",
                "Only regular documents can be opened",
            ));
        }
        #[cfg(unix)]
        if before.mode() & 0o111 != 0 {
            return Err(AppError::new(
                "unsafeDocument",
                "Executable files cannot be opened by the document viewer",
            ));
        }
        if before.len() > policy.limit {
            return Err(AppError::new(
                "tooLarge",
                format!(
                    "Document exceeds the {} MiB read-only copy limit",
                    policy.limit / (1024 * 1024)
                ),
            ));
        }
        self.check_budget(before.len())?;
        let name = format!("{}.{}", uuid::Uuid::new_v4(), policy.extension);
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut output = self
            .directory
            .open_with(&name, &options)
            .map_err(io_error)?
            .into_std();
        let prepared = (|| {
            source.seek(SeekFrom::Start(0)).map_err(io_error)?;
            let copied = std::io::copy(&mut (&mut source).take(policy.limit + 1), &mut output)
                .map_err(io_error)?;
            let after = source.metadata().map_err(io_error)?;
            if copied != before.len()
                || after.len() != before.len()
                || after.modified().ok() != before.modified().ok()
            {
                return Err(AppError::new(
                    "fileChanged",
                    "The document changed while making its read-only copy",
                ));
            }
            // Validate the actual snapshot, not a prefix from the mutable workspace.
            validate_document(&mut output, copied, policy.kind)?;
            output.flush().map_err(io_error)?;
            #[cfg(unix)]
            output
                .set_permissions(std::fs::Permissions::from_mode(0o400))
                .map_err(io_error)?;
            #[cfg(not(unix))]
            {
                let mut permissions = output.metadata().map_err(io_error)?.permissions();
                permissions.set_readonly(true);
                output.set_permissions(permissions).map_err(io_error)?;
            }
            output.sync_all().map_err(io_error)?;
            Ok(())
        })();
        drop(output);
        if let Err(error) = prepared {
            let _ = self.directory.remove_file(&name);
            return Err(error);
        }
        let path = self.path.join(&name);
        self.owned.push(name);
        Ok(path)
    }
}

impl Drop for DocumentCache {
    fn drop(&mut self) {
        // Never sweep this directory: remove only snapshots this instance created.
        for name in &self.owned {
            let _ = self.directory.remove_file(name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scoped_file(root: &Path, name: &str) -> cap_std::fs::File {
        Dir::open_ambient_dir(root, ambient_authority())
            .unwrap()
            .open(name)
            .unwrap()
    }

    #[test]
    fn snapshots_pin_the_opened_document_even_when_the_workspace_path_is_replaced() {
        let workspace = tempfile::tempdir().unwrap();
        let storage = tempfile::tempdir().unwrap();
        let original = workspace.path().join("document.txt");
        fs::write(&original, b"approved descriptor").unwrap();
        let opened = scoped_file(workspace.path(), "document.txt");
        fs::rename(&original, workspace.path().join("old.txt")).unwrap();
        fs::write(&original, b"replacement must not be opened").unwrap();
        let mut cache = DocumentCache::new(storage.path()).unwrap();
        let snapshot = cache.snapshot(opened, "document.txt").unwrap();
        assert!(!snapshot.starts_with(workspace.path()));
        assert_eq!(snapshot.extension().unwrap(), "txt");
        assert_ne!(snapshot.file_name().unwrap(), "document.txt");
        assert_eq!(fs::read(&snapshot).unwrap(), b"approved descriptor");
        fs::write(&original, b"changed again").unwrap();
        assert_eq!(fs::read(&snapshot).unwrap(), b"approved descriptor");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&snapshot).unwrap().permissions().mode() & 0o777,
                0o400
            );
            assert_eq!(
                fs::metadata(snapshot.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
    }

    #[test]
    fn document_policy_rejects_launchers_executables_and_script_content_even_under_text_names() {
        let workspace = tempfile::tempdir().unwrap();
        let storage = tempfile::tempdir().unwrap();
        let mut cache = DocumentCache::new(storage.path()).unwrap();
        let cases: &[(&str, &[u8])] = &[
            ("run.command", b"echo unsafe"),
            ("run.sh", b"echo unsafe"),
            ("run.scpt", b"tell application \"Terminal\""),
            ("run.desktop", b"[Desktop Entry]"),
            ("run.url", b"[InternetShortcut]"),
            ("run.lnk", b"shortcut"),
            ("script.txt", b"#!/bin/sh\necho unsafe"),
            ("windows.txt", b"@echo off\r\n"),
            ("utf16-script.txt", b"\xff\xfe#\0!\0/\0b\0i\0n\0/\0s\0h\0"),
            ("launcher.txt", b"[Desktop Entry]\nExec=sh"),
            ("binary.txt", b"MZ executable bytes"),
            ("binary.pdf", b"\x7fELF executable bytes"),
            ("binary.docx", b"\xcf\xfa\xed\xfe native executable"),
            ("active.html", b"<script>alert(1)</script>"),
            ("macro.docm", b"PK\x03\x04"),
        ];
        for (name, contents) in cases {
            fs::write(workspace.path().join(name), contents).unwrap();
            let error = cache
                .snapshot(scoped_file(workspace.path(), name), name)
                .unwrap_err();
            assert_eq!(error.code, "unsafeDocument", "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn executable_permission_is_rejected_in_addition_to_content_and_extension_checks() {
        use std::os::unix::fs::PermissionsExt;
        let workspace = tempfile::tempdir().unwrap();
        let storage = tempfile::tempdir().unwrap();
        let path = workspace.path().join("readme.txt");
        fs::write(&path, b"ordinary text").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let mut cache = DocumentCache::new(storage.path()).unwrap();
        assert_eq!(
            cache
                .snapshot(scoped_file(workspace.path(), "readme.txt"), "readme.txt")
                .unwrap_err()
                .code,
            "unsafeDocument"
        );
    }

    #[test]
    fn required_office_extensions_need_their_document_container_and_remain_read_only_copies() {
        let workspace = tempfile::tempdir().unwrap();
        let storage = tempfile::tempdir().unwrap();
        let mut cache = DocumentCache::new(storage.path()).unwrap();
        for extension in ["docx", "pptx", "xlsx", "doc", "ppt", "xls"] {
            let name = format!("document.{extension}");
            let bytes: &[u8] = if extension.ends_with('x') {
                b"PK\x03\x04office container"
            } else {
                b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1office container"
            };
            fs::write(workspace.path().join(&name), bytes).unwrap();
            let snapshot = cache
                .snapshot(scoped_file(workspace.path(), &name), &name)
                .unwrap();
            assert_eq!(snapshot.extension().unwrap(), extension);
            assert_eq!(fs::read(snapshot).unwrap(), bytes);
        }
        fs::write(
            workspace.path().join("wrong.docx"),
            b"not an Office container",
        )
        .unwrap();
        assert_eq!(
            cache
                .snapshot(scoped_file(workspace.path(), "wrong.docx"), "wrong.docx")
                .unwrap_err()
                .code,
            "malformed"
        );
    }

    #[test]
    fn cache_limits_fail_closed_and_cleanup_never_removes_unrelated_files() {
        let workspace = tempfile::tempdir().unwrap();
        let storage = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join("tiny.txt"), b"tiny").unwrap();
        let mut cache = DocumentCache::new(storage.path()).unwrap();
        let root = cache.path.clone();
        let unrelated = root.join("unrelated.keep");
        fs::write(&unrelated, b"preserve").unwrap();
        let first = cache
            .snapshot(scoped_file(workspace.path(), "tiny.txt"), "tiny.txt")
            .unwrap();
        for _ in 0..14 {
            cache
                .snapshot(scoped_file(workspace.path(), "tiny.txt"), "tiny.txt")
                .unwrap();
        }
        assert_eq!(
            cache
                .snapshot(scoped_file(workspace.path(), "tiny.txt"), "tiny.txt")
                .unwrap_err()
                .code,
            "cacheFull"
        );
        drop(cache);
        assert!(!first.exists());
        assert_eq!(fs::read(unrelated).unwrap(), b"preserve");
        let mut oversized = fs::File::create(workspace.path().join("huge.pdf")).unwrap();
        std::io::Write::write_all(&mut oversized, b"%PDF-1.7\n").unwrap();
        oversized.set_len(128 * 1024 * 1024 + 1).unwrap();
        let mut cache = DocumentCache::new(storage.path()).unwrap();
        assert_eq!(
            cache
                .snapshot(scoped_file(workspace.path(), "huge.pdf"), "huge.pdf")
                .unwrap_err()
                .code,
            "tooLarge"
        );
        fs::File::create(root.join("old-cache.keep"))
            .unwrap()
            .set_len(CACHE_LIMIT)
            .unwrap();
        assert_eq!(
            cache
                .snapshot(scoped_file(workspace.path(), "tiny.txt"), "tiny.txt")
                .unwrap_err()
                .code,
            "cacheFull"
        );
        drop(cache);
        assert_eq!(
            fs::metadata(root.join("old-cache.keep")).unwrap().len(),
            CACHE_LIMIT
        );
    }

    #[cfg(unix)]
    #[test]
    fn cache_refuses_preexisting_symlinks_and_nonprivate_directories() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let storage = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        symlink(other.path(), storage.path().join(CACHE_NAME)).unwrap();
        assert!(DocumentCache::new(storage.path()).is_err());
        fs::remove_file(storage.path().join(CACHE_NAME)).unwrap();
        fs::create_dir(storage.path().join(CACHE_NAME)).unwrap();
        fs::set_permissions(
            storage.path().join(CACHE_NAME),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        assert!(DocumentCache::new(storage.path()).is_err());
    }
}

#[cfg(test)]
mod cache_lock_tests {
    use super::*;
    #[test]
    fn a_second_instance_cannot_race_the_shared_cache_budget() {
        let storage = tempfile::tempdir().unwrap();
        let first = DocumentCache::new(storage.path()).unwrap();
        let error = match DocumentCache::new(storage.path()) {
            Ok(_) => panic!("the second instance must not acquire the cache lock"),
            Err(error) => error,
        };
        assert_eq!(error.code, "cacheBusy");
        drop(first);
        assert!(DocumentCache::new(storage.path()).is_ok());
    }
}

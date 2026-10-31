use omp_gui_lib::{contract::FileRef, workspace::FileService};
use std::{fs, io::Write};

#[test]
fn handles_reject_modified_files_invalid_ranges_and_oversize_pdf_without_reading_it() {
    let temp = tempfile::tempdir().unwrap();
    fs::write(temp.path().join("file.txt"), b"original").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![temp.path().into()]).unwrap();
    let file = |path: &str| FileRef {
        root_id: roots[0].id.clone(),
        relative_path: path.into(),
    };
    let info = service.open_preview(1, &file("file.txt")).unwrap();
    assert_eq!(
        service.read_preview_chunk(&info.id, 9, 1).unwrap_err().code,
        "invalidRange"
    );
    assert_eq!(
        service
            .read_preview_chunk(&info.id, 0, 1024 * 1024 + 1)
            .unwrap_err()
            .code,
        "invalidRange"
    );
    assert!(
        service
            .read_preview_chunk(&info.id, 8, 1)
            .unwrap()
            .is_empty()
    );
    fs::write(temp.path().join("file.txt"), b"changed size").unwrap();
    assert_eq!(
        service.read_preview_chunk(&info.id, 0, 1).unwrap_err().code,
        "fileChanged"
    );
    let mut huge = fs::File::create(temp.path().join("large.pdf")).unwrap();
    huge.write_all(b"%PDF-1.7\n").unwrap();
    huge.set_len(128 * 1024 * 1024 + 1).unwrap();
    assert_eq!(
        service
            .open_preview(1, &file("large.pdf"))
            .unwrap_err()
            .code,
        "tooLarge"
    );
}

#[cfg(unix)]
#[test]
fn a_fifo_is_rejected_without_waiting_for_a_writer() {
    use std::os::unix::ffi::OsStrExt;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("pipe");
    let name = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let mut service = FileService::default();
    let roots = service.reset(1, vec![temp.path().into()]).unwrap();
    let error = service
        .open_preview(
            1,
            &FileRef {
                root_id: roots[0].id.clone(),
                relative_path: "pipe".into(),
            },
        )
        .unwrap_err();
    assert_eq!(error.code, "notFile");
}

#[test]
fn external_changes_emit_workspace_invalidation_after_the_final_write() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("watched.txt");
    fs::write(&path, b"old").unwrap();
    let mut service = FileService::default();
    service.reset(1, vec![temp.path().into()]).unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    service.set_change_callback(std::sync::Arc::new(move || {
        let _ = sender.send(());
    }));
    fs::write(&path, b"first").unwrap();
    fs::write(&path, b"final").unwrap();
    receiver
        .recv_timeout(std::time::Duration::from_secs(5))
        .expect("workspace change notification");
    assert_eq!(fs::read(path).unwrap(), b"final");
}

#[test]
fn text_validation_preserves_multibyte_sequences_across_read_boundaries() {
    let temp = tempfile::tempdir().unwrap();
    let mut utf8 = vec![b'a'; 8191];
    utf8.extend_from_slice("€".as_bytes());
    fs::write(temp.path().join("utf8.txt"), utf8).unwrap();
    let mut utf16 = vec![0xff, 0xfe];
    for _ in 0..4094 {
        utf16.extend_from_slice(&[b'a', 0]);
    }
    utf16.extend_from_slice(&[0x3d, 0xd8, 0x00, 0xde]);
    fs::write(temp.path().join("utf16.txt"), &utf16).unwrap();
    utf16.pop();
    fs::write(temp.path().join("truncated.txt"), utf16).unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![temp.path().into()]).unwrap();
    let file = |path: &str| FileRef {
        root_id: roots[0].id.clone(),
        relative_path: path.into(),
    };
    assert_eq!(
        service.open_preview(1, &file("utf8.txt")).unwrap().kind,
        "text"
    );
    assert_eq!(
        service.open_preview(1, &file("utf16.txt")).unwrap().kind,
        "text"
    );
    assert_eq!(
        service
            .open_preview(1, &file("truncated.txt"))
            .unwrap_err()
            .code,
        "unsupportedEncoding"
    );
}

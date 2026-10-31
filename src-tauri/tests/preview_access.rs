use omp_gui_lib::{contract::FileRef, workspace::FileService};
use std::fs;

#[test]
fn generation_change_revokes_chunks_and_asset_tokens() {
    let temp = tempfile::tempdir().unwrap();
    fs::write(temp.path().join("page.html"), b"hello").unwrap();
    fs::write(temp.path().join("image.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![temp.path().into()]).unwrap();
    let info = service
        .open_preview(
            1,
            &FileRef {
                root_id: roots[0].id.clone(),
                relative_path: "page.html".into(),
            },
        )
        .unwrap();
    let url = format!("{}image.png", info.asset_base.unwrap());
    assert!(service.serve_asset(&url).is_ok());
    service.reset(2, vec![temp.path().into()]).unwrap();
    assert_eq!(
        service.read_preview_chunk(&info.id, 0, 5).unwrap_err().code,
        "stalePreview"
    );
    assert!(service.serve_asset(&url).is_err());
}

#[test]
fn bounds_encoding_binary_and_regular_file_rules_are_enforced() {
    let temp = tempfile::tempdir().unwrap();
    fs::write(
        temp.path().join("utf16.txt"),
        [0xff, 0xfe, 0x48, 0, 0x69, 0],
    )
    .unwrap();
    fs::write(temp.path().join("invalid.txt"), [0xff, 0xfd]).unwrap();
    fs::write(temp.path().join("binary.bin"), [0, 1, 2, 3]).unwrap();
    fs::write(
        temp.path().join("huge.txt"),
        vec![b'x'; 4 * 1024 * 1024 + 1],
    )
    .unwrap();
    fs::write(temp.path().join("broken.pdf"), b"not a pdf").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![temp.path().into()]).unwrap();
    let file = |name: &str| FileRef {
        root_id: roots[0].id.clone(),
        relative_path: name.into(),
    };
    assert_eq!(
        service.open_preview(1, &file("utf16.txt")).unwrap().kind,
        "text"
    );
    assert_eq!(
        service
            .open_preview(1, &file("invalid.txt"))
            .unwrap_err()
            .code,
        "unsupportedEncoding"
    );
    assert_eq!(
        service.open_preview(1, &file("binary.bin")).unwrap().kind,
        "binary"
    );
    assert_eq!(
        service.open_preview(1, &file("huge.txt")).unwrap_err().code,
        "tooLarge"
    );
    assert_eq!(
        service
            .open_preview(1, &file("broken.pdf"))
            .unwrap_err()
            .code,
        "malformed"
    );
    assert!(service.open_preview(1, &file("")).is_err());
}

#[test]
fn assets_cannot_leave_the_grant_or_serve_active_documents() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("page.html"), b"hello").unwrap();
    fs::write(root.join("evil.svg"), b"<svg onload='alert(1)'/>").unwrap();
    fs::write(temp.path().join("secret.png"), b"secret").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![root]).unwrap();
    let info = service
        .open_preview(
            1,
            &FileRef {
                root_id: roots[0].id.clone(),
                relative_path: "page.html".into(),
            },
        )
        .unwrap();
    let base = info.asset_base.unwrap();
    assert!(service.serve_asset(&format!("{base}evil.svg")).is_err());
    assert!(
        service
            .serve_asset(&format!("{base}%2e%2e/secret.png"))
            .is_err()
    );
    assert!(
        service
            .serve_asset(&format!("{base}..%2Fsecret.png"))
            .is_err()
    );
    service.close_preview(&info.id).unwrap();
    assert!(service.read_preview_chunk(&info.id, 0, 1).is_err());
}

#[test]
fn sibling_resources_are_resolved_relative_to_the_document_within_its_grant() {
    let temp = tempfile::tempdir().unwrap();
    fs::create_dir(temp.path().join("docs")).unwrap();
    fs::create_dir(temp.path().join("images")).unwrap();
    fs::write(temp.path().join("docs/page.html"), b"content").unwrap();
    fs::write(temp.path().join("images/local.png"), b"local image").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![temp.path().into()]).unwrap();
    let info = service
        .open_preview(
            1,
            &FileRef {
                root_id: roots[0].id.clone(),
                relative_path: "docs/page.html".into(),
            },
        )
        .unwrap();
    let (bytes, mime) = service
        .serve_asset(&format!(
            "{}..%2Fimages%2Flocal.png",
            info.asset_base.unwrap()
        ))
        .unwrap();
    assert_eq!(bytes, b"local image");
    assert_eq!(mime, "image/png");
}

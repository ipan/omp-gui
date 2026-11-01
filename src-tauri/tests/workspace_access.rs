use omp_gui_lib::{
    contract::{FileMetadata, FileRef},
    workspace::FileService,
};
use std::fs;

#[test]
fn roots_isolate_equal_names_and_reject_parent_escape() {
    let temp = tempfile::tempdir().unwrap();
    let a = temp.path().join("a");
    let b = temp.path().join("b");
    fs::create_dir(&a).unwrap();
    fs::create_dir(&b).unwrap();
    fs::write(a.join("same.txt"), b"alpha").unwrap();
    fs::write(b.join("same.txt"), b"beta").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(7, vec![a, b]).unwrap();
    for (index, expected) in [b"alpha".as_slice(), b"beta".as_slice()]
        .into_iter()
        .enumerate()
    {
        let info = service
            .open_preview(
                7,
                &FileRef {
                    root_id: roots[index].id.clone(),
                    relative_path: "same.txt".into(),
                },
            )
            .unwrap();
        assert_eq!(
            service.read_preview_chunk(&info.id, 0, 100).unwrap(),
            expected
        );
    }
    assert!(
        service
            .open_preview(
                7,
                &FileRef {
                    root_id: roots[0].id.clone(),
                    relative_path: "../b/same.txt".into()
                }
            )
            .is_err()
    );
    assert!(service.roots(6).is_err());
}

#[cfg(unix)]
#[test]
fn symlink_swaps_cannot_redirect_an_open_handle_or_escape_a_root() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("good.txt"), b"safe").unwrap();
    fs::write(temp.path().join("secret"), b"secret").unwrap();
    std::os::unix::fs::symlink("good.txt", root.join("link")).unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![root.clone()]).unwrap();
    let file = FileRef {
        root_id: roots[0].id.clone(),
        relative_path: "link".into(),
    };
    let preview = service.open_preview(1, &file).unwrap();
    fs::remove_file(root.join("link")).unwrap();
    std::os::unix::fs::symlink("../secret", root.join("link")).unwrap();
    assert_eq!(
        service.read_preview_chunk(&preview.id, 0, 99).unwrap(),
        b"safe"
    );
    assert!(service.open_preview(1, &file).is_err());
}

#[test]
fn missing_roots_remain_visible_without_substituting_a_directory() {
    let temp = tempfile::tempdir().unwrap();
    let missing = temp.path().join("absent");
    let mut service = FileService::default();
    let roots = service.reset(1, vec![missing.clone()]).unwrap();
    assert_eq!(roots[0].path, missing.to_string_lossy());
    assert!(!roots[0].available);
    assert!(
        service
            .list_directory(
                1,
                &FileRef {
                    root_id: roots[0].id.clone(),
                    relative_path: String::new()
                }
            )
            .is_err()
    );
}

#[cfg(unix)]
#[test]
fn absolute_symlinks_are_resolved_only_when_the_target_remains_in_the_grant() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("target.txt"), b"inside").unwrap();
    fs::write(temp.path().join("outside.txt"), b"outside").unwrap();
    std::os::unix::fs::symlink(root.join("target.txt"), root.join("inside-link")).unwrap();
    std::os::unix::fs::symlink(temp.path().join("outside.txt"), root.join("outside-link")).unwrap();
    let mut service = FileService::default();
    let roots = service.reset(1, vec![root]).unwrap();
    let file = |path: &str| FileRef {
        root_id: roots[0].id.clone(),
        relative_path: path.into(),
    };
    let info = service.open_preview(1, &file("inside-link")).unwrap();
    assert_eq!(
        service.read_preview_chunk(&info.id, 0, 99).unwrap(),
        b"inside"
    );
    assert!(service.open_preview(1, &file("outside-link")).is_err());
}
#[test]
fn file_metadata_reports_authorized_attributes_and_rejects_escape() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("notes.txt"), b"content").unwrap();
    fs::write(temp.path().join("secret.txt"), b"secret").unwrap();
    let mut service = FileService::default();
    let roots = service.reset(12, vec![root.clone()]).unwrap();
    let file = FileRef {
        root_id: roots[0].id.clone(),
        relative_path: "notes.txt".into(),
    };
    let metadata: FileMetadata = service.file_metadata(12, &file).unwrap();
    assert_eq!(metadata.name, "notes.txt");
    assert_eq!(metadata.size, 7);
    assert!(metadata.modified_ms > 0);
    assert!(
        service
            .file_metadata(
                12,
                &FileRef {
                    root_id: roots[0].id.clone(),
                    relative_path: "../secret.txt".into(),
                },
            )
            .is_err()
    );
    assert!(service.file_metadata(11, &file).is_err());

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(temp.path().join("secret.txt"), root.join("outside-link"))
            .unwrap();
        assert!(
            service
                .file_metadata(
                    12,
                    &FileRef {
                        root_id: roots[0].id.clone(),
                        relative_path: "outside-link".into(),
                    },
                )
                .is_err()
        );
    }
}

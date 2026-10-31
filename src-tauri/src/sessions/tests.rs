use super::*;
use serde_json::json;
use std::{collections::HashMap, fs};

fn journal(path: &std::path::Path, extra: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, format!("{}\n{}", json!({"type":"session","version":3,"id":"legacy-id","cwd":path.parent().unwrap(),"timestamp":"2026-10-31T00:00:00Z"}), extra)).unwrap();
}

#[test]
fn partial_append_preserves_metadata_without_rewriting_the_journal() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    journal(&path, "{\"type\":\"message\",\"id\":");
    let before = fs::read(&path).unwrap();
    let row = read_metadata(&path).unwrap();
    assert_eq!(row.id, "legacy-id");
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn fixed_title_slot_overrides_legacy_title_and_last_complete_message_sets_status() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    let mut slot = json!({"type":"title","v":1,"title":"Current title","updatedAt":"2026-10-31T00:00:00Z","pad":""});
    let padding = 255 - serde_json::to_string(&slot).unwrap().len();
    slot["pad"] = json!(" ".repeat(padding));
    fs::write(&path, format!("{}\n{}\n{}\n{{\"type\":", slot,
        json!({"type":"session","id":"id","cwd":dir.path(),"title":"Stale","additionalDirectories":["/other"]}),
        json!({"type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"done"}]}}))).unwrap();
    let row = read_metadata(&path).unwrap();
    assert_eq!(row.title, "Current title");
    assert_eq!(row.status.as_deref(), Some("complete"));
    assert_eq!(row.additional_directories, vec!["/other"]);
}

#[test]
fn complete_malformed_header_is_reported_not_salvaged_from_fragments() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bad.jsonl");
    fs::write(&path, "{\"type\":\"session\",\"id\":\"broken\",garbage}\n").unwrap();
    assert!(read_metadata(&path).is_err());
    let rows = catalog::scan_paths(&[path], &[]);
    assert_eq!(rows.len(), 1);
    assert!(rows[0].problem.is_some());
}

#[test]
fn profiles_preserve_empty_env_precedence_and_xdg_category_boundaries() {
    let home = tempfile::tempdir().unwrap();
    let xdg = home.path().join("data");
    let state = home.path().join("state");
    fs::create_dir_all(xdg.join("omp")).unwrap();
    fs::create_dir_all(state.join("omp")).unwrap();
    let mut env = HashMap::from([
        ("OMP_PROFILE".into(), "".into()),
        ("PI_PROFILE".into(), "work".into()),
        ("XDG_DATA_HOME".into(), xdg.to_string_lossy().into_owned()),
        (
            "XDG_STATE_HOME".into(),
            state.to_string_lossy().into_owned(),
        ),
    ]);
    let resolved = roots::resolve(&ProfileSelection::default(), &env, home.path()).unwrap();
    assert_eq!(resolved.session_roots, vec![xdg.join("omp/sessions")]);
    assert_eq!(resolved.registry, state.join("omp/custom-session-files"));
    let named = ProfileSelection {
        name: Some("work".into()),
        session_root: None,
    };
    let resolved = roots::resolve(&named, &env, home.path()).unwrap();
    assert_eq!(
        resolved.session_roots,
        vec![home.path().join(".omp/profiles/work/agent/sessions")]
    );
    fs::create_dir_all(xdg.join("omp/profiles/work")).unwrap();
    env.insert("PI_CODING_AGENT_DIR".into(), "/ignored".into());
    let resolved = roots::resolve(&named, &env, home.path()).unwrap();
    assert_eq!(
        resolved.session_roots,
        vec![xdg.join("omp/profiles/work/sessions")]
    );
    let explicit = ProfileSelection {
        name: Some("work".into()),
        session_root: Some(home.path().join("explicit").to_string_lossy().into_owned()),
    };
    assert_eq!(
        roots::resolve(&explicit, &env, home.path())
            .unwrap()
            .session_roots,
        vec![home.path().join("explicit")]
    );
    for name in ["../escape", "Work", "con", "lpt1.txt", "trailing."] {
        assert!(roots::normalize_profile(name).is_err(), "{name}");
    }
}

#[test]
fn custom_registry_deduplicates_and_keeps_unavailable_rows_without_listing_children() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join("sessions");
    let top = root.join("project/main.jsonl");
    journal(&top, "");
    fs::write(
        root.join("project/fork.jsonl"),
        format!(
            "{}\n",
            json!({"type":"session","id":"fork","cwd":home.path(),"parentSession":top})
        ),
    )
    .unwrap();
    journal(&root.join("project/main.v1.jsonl"), "");
    journal(&root.join("project/main.v1/Child.jsonl"), "");
    let registry = home.path().join("registry");
    fs::create_dir_all(&registry).unwrap();
    fs::write(registry.join("duplicate"), top.to_str().unwrap()).unwrap();
    fs::write(
        registry.join("child"),
        root.join("project/main.v1/Child.jsonl").to_str().unwrap(),
    )
    .unwrap();
    let missing = home.path().join("gone.jsonl");
    fs::write(registry.join("missing"), missing.to_str().unwrap()).unwrap();
    let resolved = roots::ResolvedRoots {
        session_roots: vec![root],
        registry,
    };
    let rows = catalog::list_resolved(&resolved).unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(
        rows.iter()
            .filter(|r| r.path == fs::canonicalize(&top).unwrap().to_str().unwrap())
            .count(),
        1
    );
    assert!(
        rows.iter()
            .any(|r| r.path == missing.to_str().unwrap() && r.problem.is_some())
    );
    assert!(rows.iter().any(|r| r.id == "fork"));
}

#[test]
fn selection_rejects_uncatalogued_files_and_unavailable_workspaces() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("sessions");
    let path = root.join("project/main.jsonl");
    journal(&path, "");
    let profile = ProfileSelection {
        name: Some("default".into()),
        session_root: Some(root.to_str().unwrap().into()),
    };
    assert_eq!(validate_selection(&profile, &path).unwrap().id, "legacy-id");
    let outside = dir.path().join("outside.jsonl");
    journal(&outside, "");
    assert!(validate_selection(&profile, &outside).is_err());
    fs::write(
        &path,
        "{\"type\":\"session\",\"id\":\"id\",\"cwd\":\"/not/a/real/omp/workspace\"}\n",
    )
    .unwrap();
    assert!(validate_selection(&profile, &path).is_err());
}

#[cfg(unix)]
#[test]
fn symlinked_registry_aliases_do_not_duplicate_the_same_journal() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("sessions");
    let original = root.join("project/main.jsonl");
    journal(&original, "");
    let alias = dir.path().join("alias.jsonl");
    std::os::unix::fs::symlink(&original, &alias).unwrap();
    let registry = dir.path().join("registry");
    fs::create_dir_all(&registry).unwrap();
    fs::write(registry.join("alias"), alias.to_str().unwrap()).unwrap();
    let rows = catalog::list_resolved(&roots::ResolvedRoots {
        session_roots: vec![root],
        registry,
    })
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "legacy-id");
}

#[test]
fn default_agent_override_disables_xdg_without_leaking_into_named_profiles() {
    let home = tempfile::tempdir().unwrap();
    let custom = home.path().join("custom-agent");
    let xdg = home.path().join("data");
    fs::create_dir_all(xdg.join("omp")).unwrap();
    let env = HashMap::from([
        (
            "PI_CODING_AGENT_DIR".into(),
            custom.to_str().unwrap().into(),
        ),
        ("XDG_DATA_HOME".into(), xdg.to_str().unwrap().into()),
        ("PI_CONFIG_DIR".into(), ".alternate".into()),
    ]);
    let default = roots::resolve(&ProfileSelection::default(), &env, home.path()).unwrap();
    assert_eq!(default.session_roots, vec![custom.join("sessions")]);
    assert_eq!(default.registry, custom.join("custom-session-files"));
    let named = roots::resolve(
        &ProfileSelection {
            name: Some("work".into()),
            session_root: None,
        },
        &env,
        home.path(),
    )
    .unwrap();
    assert_eq!(
        named.session_roots,
        vec![home.path().join(".alternate/profiles/work/agent/sessions")]
    );
}

#[test]
fn malformed_complete_records_are_visible_but_partial_tails_are_not_errors() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    journal(&path, "{\"type\":\"message\",garbage}\n");
    assert!(read_metadata(&path).unwrap().problem.is_some());
    journal(&path, "{\"type\":\"message\",");
    assert!(read_metadata(&path).unwrap().problem.is_none());
}

#[test]
fn watcher_reports_external_journal_changes_without_writing_omp_storage() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("sessions");
    let path = root.join("project/main.jsonl");
    journal(&path, "");
    let profile = ProfileSelection {
        name: Some("default".into()),
        session_root: Some(root.to_str().unwrap().into()),
    };
    let (tx, rx) = std::sync::mpsc::channel();
    let _watcher = CatalogWatcher::start(
        profile.clone(),
        std::sync::Arc::new(move || {
            let _ = tx.send(());
        }),
    )
    .unwrap();
    fs::write(
        &path,
        format!(
            "{}\n",
            json!({"type":"session","id":"updated","cwd":dir.path(),"title":"External title"})
        ),
    )
    .unwrap();
    let after_write = fs::read(&path).unwrap();
    rx.recv_timeout(std::time::Duration::from_secs(8))
        .expect("catalog watcher did not report the external write");
    assert_eq!(
        list_sessions(&profile)
            .unwrap()
            .iter()
            .find(|r| r.id == "updated")
            .unwrap()
            .title,
        "External title"
    );
    assert_eq!(fs::read(&path).unwrap(), after_write);
}

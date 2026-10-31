use super::*;
use serde_json::{Value, json};
use std::fs;

fn entry(id: &str, parent: Option<&str>, message: Value) -> Value {
    json!({"type":"message","id":id,"parentId":parent,"timestamp":"2026-10-31T00:00:00Z","message":message})
}
fn call(id: &str, name: &str, args: Value) -> Value {
    json!({"type":"toolCall","id":id,"name":name,"arguments":args})
}
fn result(id: &str, details: Value, failed: bool) -> Value {
    json!({"role":"toolResult","toolCallId":id,"isError":failed,"content":[{"type":"text","text":"result"}],"details":details})
}
fn roots(path: &std::path::Path) -> Vec<WorkspaceRoot> {
    vec![WorkspaceRoot {
        id: "root".into(),
        path: path.to_string_lossy().into_owned(),
        available: true,
    }]
}

#[test]
fn abandoned_branches_failed_calls_and_requests_without_results_do_not_count() {
    let dir = tempfile::tempdir().unwrap();
    let entries = vec![
        entry("user", None, json!({"role":"user","content":"do work"})),
        entry(
            "abandoned",
            Some("user"),
            json!({"role":"assistant","content":[call("old", "read", json!({"path":"old.txt"}))]}),
        ),
        entry(
            "old-result",
            Some("abandoned"),
            result(
                "old",
                json!({"resolvedPath":dir.path().join("old.txt")}),
                false,
            ),
        ),
        entry(
            "selected",
            Some("user"),
            json!({"role":"assistant","content":[call("bad", "read", json!({"path":"bad.txt"})),call("edit", "edit", json!({"path":"new.txt"})),call("pending", "write", json!({"path":"pending.txt"}))]}),
        ),
        entry(
            "failure",
            Some("selected"),
            result(
                "bad",
                json!({"resolvedPath":dir.path().join("bad.txt")}),
                true,
            ),
        ),
        entry(
            "success",
            Some("failure"),
            result(
                "edit",
                json!({"path":dir.path().join("new.txt"),"diff":"+hello","op":"create"}),
                false,
            ),
        ),
    ];
    let rows = recent_files(&entries, Some("success"), dir.path(), &roots(dir.path())).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].path, dir.path().join("new.txt").to_str().unwrap());
    assert_eq!(rows[0].operations, vec!["created"]);
    assert_eq!(rows[0].status, "missing");
    assert!(
        recent_files(&entries, None, dir.path(), &[])
            .unwrap()
            .is_empty()
    );
}

#[test]
fn missing_parent_and_cycles_report_incomplete_history_instead_of_using_append_order() {
    let entries = vec![entry("one", Some("missing"), json!({"role":"user"}))];
    assert_eq!(
        active_entries(&entries, Some("one")).unwrap_err().code,
        "incompleteHistory"
    );
    let cycle = vec![
        entry("a", Some("b"), json!({})),
        entry("b", Some("a"), json!({})),
    ];
    assert_eq!(
        active_entries(&cycle, Some("a")).unwrap_err().code,
        "invalidHistory"
    );
}

#[test]
fn relative_paths_use_operation_cwd_and_result_resolution_wins_over_arguments() {
    let dir = tempfile::tempdir().unwrap();
    let operation = dir.path().join("work");
    fs::create_dir_all(&operation).unwrap();
    fs::write(operation.join("right.txt"), "yes").unwrap();
    let entries = vec![
        entry(
            "call",
            None,
            json!({"role":"assistant","cwd":operation,"content":[call("id","read",json!({"path":"wrong.txt:5-10"}))]}),
        ),
        entry(
            "result",
            Some("call"),
            result("id", json!({"resolvedPath":"right.txt"}), false),
        ),
    ];
    let rows = recent_files(&entries, Some("result"), dir.path(), &roots(dir.path())).unwrap();
    assert_eq!(
        rows[0].path,
        fs::canonicalize(operation.join("right.txt"))
            .unwrap()
            .to_str()
            .unwrap()
    );
    assert_eq!(rows[0].status, "available");
}

#[test]
fn failures_directories_network_internal_urls_and_shell_prose_are_excluded() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = RecordedFileCall {
        tool_name: "read".into(),
        arguments: json!({"path":"some.txt"}),
        result: json!({"isError":true,"details":{"resolvedPath":"some.txt"}}),
        cwd: dir.path().into(),
        timestamp_ms: 1,
        journal_order: 1,
    };
    assert!(extract_file_operation(&input).is_none());
    input.result = json!({"isError":false,"details":{"resolvedPath":"some.txt"}});
    assert!(extract_file_operation(&input).is_some());
    for path in [
        "https://example.com/file",
        "artifact://a",
        "local://file",
        "file:///tmp/x",
        "ssh://host/file",
    ] {
        input.arguments = json!({"path":path});
        assert!(extract_file_operation(&input).is_none(), "{path}");
    }
    input.arguments = json!({"path":"folder"});
    input.result =
        json!({"isError":false,"details":{"isDirectory":true,"resolvedPath":"deleted-folder"}});
    assert!(extract_file_operation(&input).is_none());
    input.tool_name = "bash".into();
    input.arguments = json!({"command":"cat some.txt"});
    input.result = json!({"isError":false,"details":{"resolvedPath":"some.txt"}});
    assert!(extract_file_operation(&input).is_none());
}

#[cfg(unix)]
#[test]
fn canonical_aliases_merge_badges_and_latest_order_and_require_grant_outside_roots() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("target.txt");
    let alias = dir.path().join("alias.txt");
    fs::write(&target, "content").unwrap();
    std::os::unix::fs::symlink(&target, &alias).unwrap();
    let mut index = RecentIndex::default();
    index.apply(FileOperation {
        path: target.clone(),
        timestamp_ms: 10,
        journal_order: 1,
        kind: OperationKind::Read,
    });
    index.apply(FileOperation {
        path: alias,
        timestamp_ms: 20,
        journal_order: 2,
        kind: OperationKind::Edited,
    });
    index.apply(FileOperation {
        path: target,
        timestamp_ms: 5,
        journal_order: 3,
        kind: OperationKind::Read,
    });
    let rows = index.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].latest_time, 20);
    assert_eq!(rows[0].order, 2);
    assert_eq!(rows[0].operations, vec!["read", "edited"]);
    assert_eq!(rows[0].status, "permissionRequired");
}

#[test]
fn write_does_not_guess_creation_and_partial_edit_results_exclude_failed_files() {
    let dir = tempfile::tempdir().unwrap();
    let input = RecordedFileCall {
        tool_name: "write".into(),
        arguments: json!({"path":"new.txt","content":"content"}),
        result: json!({"isError":false,"details":{"resolvedPath":"new.txt"}}),
        cwd: dir.path().into(),
        timestamp_ms: 1,
        journal_order: 1,
    };
    assert_eq!(
        extract_file_operation(&input).unwrap().kind,
        OperationKind::Edited
    );
    let input = RecordedFileCall {
        tool_name: "edit".into(),
        result: json!({"isError":false,"details":{"perFileResults":[{"path":"good.txt","op":"create","diff":"+yes"},{"path":"bad.txt","isError":true,"errorText":"unseen","diff":""}]}}),
        ..input
    };
    let operations = extract_file_operations(&input);
    assert_eq!(operations.len(), 1);
    assert_eq!(operations[0].kind, OperationKind::Created);
}

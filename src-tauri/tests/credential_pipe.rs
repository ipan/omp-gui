#![cfg(all(unix, target_os = "macos"))]
use omp_gui_lib::{
    contract::{ProfileSelection, SessionContext},
    settings::credentials::save_credential,
};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, process::Command};

fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

#[test]
#[ignore = "uses the fetched real OMP sidecar; run explicitly after npm run fetch:omp"]
fn credential_is_persisted_through_private_rpc_without_entering_argv() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let asset = if cfg!(target_arch = "aarch64") {
        "omp-aarch64-apple-darwin"
    } else {
        "omp-x86_64-apple-darwin"
    };
    let binary = manifest.join("binaries").join(asset);
    assert!(
        binary.is_file(),
        "fetch the release-pinned OMP sidecar first"
    );
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let agent = root.join("agent");
    let workspace = root.join("workspace");
    fs::create_dir(&workspace).unwrap();
    let arguments = root.join("arguments.txt");
    let wrapper = root.join("isolated-omp");
    fs::write(&wrapper, format!(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > {}\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME={} PI_CODING_AGENT_DIR={} PI_CONFIG_DIR=.omp OMP_PROFILE='' PI_PROFILE='' XDG_DATA_HOME={} XDG_STATE_HOME={} XDG_CACHE_HOME={} OMP_GUI_SETTING_KEY=\"${{OMP_GUI_SETTING_KEY-}}\" {} \"$@\"\n",
        quote(&arguments), quote(root), quote(&agent), quote(&root.join("data")), quote(&root.join("state")), quote(&root.join("cache")), quote(&binary)
    )).unwrap();
    fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700)).unwrap();
    let context = SessionContext {
        generation: 1,
        profile: ProfileSelection::default(),
        cwd: workspace,
        session_file: root.join("unused.jsonl"),
        session_id: "credential-probe".into(),
        additional_directories: Vec::new(),
    };
    let fixture = "pipe-only-fixture-never-real-auth";
    let result = save_credential(
        &wrapper,
        &manifest.join("resources/credential-bridge.ts"),
        &context,
        "searxng.token",
        fixture.into(),
    )
    .unwrap();
    assert!(result.value.is_null());
    let invocation = fs::read_to_string(&arguments).unwrap();
    assert!(
        !invocation.contains(fixture),
        "credential escaped into process arguments"
    );
    let output = Command::new(&wrapper)
        .args(["config", "get", "searxng.token", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let readback: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(readback["value"], fixture);
    assert!(
        !root.join("unused.jsonl").exists(),
        "credential updates must not create a conversation"
    );
}

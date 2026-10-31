fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "backend_info",
            "list_sessions",
            "subscribe_catalog",
            "select_session",
            "dispatch_action",
            "session_options",
            "list_workspace_roots",
            "list_directory",
            "grant_file_access",
            "resolve_file",
            "get_recent_files",
            "open_preview",
            "read_preview_chunk",
            "close_preview",
            "open_external",
            "open_url",
            "list_settings",
            "set_setting",
            "reset_setting",
            "read_preferences",
            "write_preferences",
        ]),
    ))
    .expect("Tauri build configuration failed");
}

pub mod activity;
#[cfg(target_os = "macos")]
mod app_menu;
pub mod contract;
pub mod omp;
pub mod preview;
pub mod sessions;
pub mod settings;
pub mod workspace;

use contract::*;
use omp::Supervisor;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use tauri::{Manager, ipc::Channel};
use tauri_plugin_dialog::DialogExt;
use workspace::FileService;

struct FileState {
    generation: Option<u64>,
    service: FileService,
}
struct CatalogState {
    profile: Option<ProfileSelection>,
    watcher: Option<sessions::CatalogWatcher>,
    stream: Option<Channel<GuiEnvelope>>,
}
#[derive(Default)]
struct JournalCache {
    generation: Option<u64>,
    entries: Vec<Value>,
    since: Option<String>,
}
struct AppState {
    supervisor: Arc<Supervisor>,
    executable: PathBuf,
    credential_bridge: PathBuf,
    files: Mutex<FileState>,
    journal: Mutex<JournalCache>,
    catalog: Mutex<CatalogState>,
    catalog_sequence: AtomicU64,
    preferences: PathBuf,
    exiting: AtomicBool,
}
impl AppState {
    fn files<T>(
        &self,
        generation: u64,
        operation: impl FnOnce(&mut FileService) -> AppResult<T>,
    ) -> AppResult<T> {
        let context = self.supervisor.context(generation)?;
        let mut files = self
            .files
            .lock()
            .map_err(|_| AppError::new("internalError", "File service is unavailable"))?;
        if files.generation != Some(generation) {
            let mut roots = vec![context.cwd];
            roots.extend(context.additional_directories);
            files.service.reset(generation, roots)?;
            files.generation = Some(generation);
        }
        operation(&mut files.service)
    }
    fn watch_catalog(self: &Arc<Self>, profile: &ProfileSelection) -> AppResult<()> {
        {
            let catalog = self
                .catalog
                .lock()
                .map_err(|_| AppError::new("internalError", "Session catalog is unavailable"))?;
            if catalog
                .profile
                .as_ref()
                .is_some_and(|p| p.name == profile.name && p.session_root == profile.session_root)
                && catalog.watcher.is_some()
            {
                return Ok(());
            }
        }
        let weak = Arc::downgrade(self);
        let watcher = sessions::CatalogWatcher::start(
            profile.clone(),
            Arc::new(move || {
                if let Some(state) = weak.upgrade() {
                    let stream = state.catalog.lock().ok().and_then(|v| v.stream.clone());
                    if let Some(stream) = stream {
                        let _ = stream.send(GuiEnvelope {
                            generation: 0,
                            sequence: state.catalog_sequence.fetch_add(1, Ordering::Relaxed),
                            kind: "catalogChanged".into(),
                            payload: json!({"changed":true}),
                        });
                    }
                }
            }),
        )?;
        let previous = {
            let mut catalog = self
                .catalog
                .lock()
                .map_err(|_| AppError::new("internalError", "Session catalog is unavailable"))?;
            catalog.profile = Some(profile.clone());
            catalog.watcher.replace(watcher)
        };
        drop(previous);
        Ok(())
    }
}
fn main_only(window: &tauri::WebviewWindow) -> AppResult<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(AppError::new(
            "permissionDenied",
            "This view cannot access desktop commands",
        ))
    }
}
async fn blocking<T: Send + 'static>(
    action: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(action)
        .await
        .map_err(|_| AppError::new("internalError", "Desktop operation terminated unexpectedly"))?
}

#[tauri::command]
async fn backend_info(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
) -> AppResult<Value> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move||Ok(json!({"version":omp::process::backend_version(&state.executable)?,"executable":state.executable}))).await
}
#[tauri::command]
async fn list_sessions(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    profile: ProfileSelection,
) -> AppResult<Vec<SessionInfo>> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        let rows = sessions::list_sessions(&profile)?;
        state.watch_catalog(&profile)?;
        Ok(rows)
    })
    .await
}
#[tauri::command]
fn subscribe_catalog(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    stream: Channel<GuiEnvelope>,
) -> AppResult<()> {
    main_only(&window)?;
    state
        .catalog
        .lock()
        .map_err(|_| AppError::new("internalError", "Session catalog is unavailable"))?
        .stream = Some(stream);
    Ok(())
}
#[tauri::command]
async fn pick_folder(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> AppResult<Option<String>> {
    main_only(&window)?;
    blocking(move || {
        app.dialog()
            .file()
            .set_title("Open Folder")
            .blocking_pick_folder()
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|_| AppError::new("invalidPath", "Please choose a local folder"))
            })
            .transpose()
    })
    .await
}
#[tauri::command]
async fn start_folder_session(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    profile: ProfileSelection,
    cwd: String,
    confirm_stop: bool,
    stream: Channel<GuiEnvelope>,
) -> AppResult<ConnectionToken> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        let token = state
            .supervisor
            .start_folder(&profile, Path::new(&cwd), confirm_stop, stream)?;
        state.files(token.generation, |service| {
            let generation = token.generation;
            let supervisor = state.supervisor.clone();
            service.set_change_callback(Arc::new(move || {
                let _ = supervisor.workspace_changed(generation);
            }));
            Ok(())
        })?;
        state.watch_catalog(&profile)?;
        Ok(token)
    })
    .await
}
#[tauri::command]
async fn select_session(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    profile: ProfileSelection,
    path: String,
    confirm_stop: bool,
    stream: Channel<GuiEnvelope>,
) -> AppResult<ConnectionToken> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        let token =
            state
                .supervisor
                .select(&profile, Path::new(&path), confirm_stop, stream.clone())?;
        state.files(token.generation, |service| {
            let generation = token.generation;
            let supervisor = state.supervisor.clone();
            service.set_change_callback(Arc::new(move || {
                let _ = supervisor.workspace_changed(generation);
            }));
            Ok(())
        })?;
        Ok(token)
    })
    .await
}
#[tauri::command]
async fn dispatch_action(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    action: GuiAction,
) -> AppResult<()> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.supervisor.action(generation, action)).await
}
#[tauri::command]
async fn session_options(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
) -> AppResult<Value> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.supervisor.options(generation)).await
}
#[tauri::command]
async fn session_usage(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
) -> AppResult<Value> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        let client = state.supervisor.client(generation)?;
        let stats = client
            .call(&omp_rpc::GetSessionStatsCommand {})
            .map_err(|error| AppError::new("rpcError", error.to_string()))?;
        state.supervisor.context(generation)?;
        Ok(serde_json::to_value(stats)?)
    })
    .await
}
#[tauri::command]
async fn list_workspace_roots(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
) -> AppResult<Vec<WorkspaceRoot>> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.files(generation, |f| f.roots(generation))).await
}
#[tauri::command]
async fn list_directory(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    directory: FileRef,
) -> AppResult<Vec<TreeEntry>> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.files(generation, |f| f.list_directory(generation, &directory))).await
}
#[tauri::command]
async fn resolve_file(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    path: String,
) -> AppResult<FileRef> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        let requested = Path::new(&path);
        let resolved = if requested.is_absolute() {
            requested.to_path_buf()
        } else {
            state.supervisor.context(generation)?.cwd.join(requested)
        };
        state.files(generation, |files| {
            files.resolve_file(generation, &resolved)
        })
    })
    .await
}
#[tauri::command]
async fn get_file_metadata(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    file: FileRef,
) -> AppResult<crate::contract::FileMetadata> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.files(generation, |files| files.file_metadata(generation, &file))).await
}

#[tauri::command]
async fn grant_file_access(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
) -> AppResult<Option<WorkspaceRoot>> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        state.supervisor.context(generation)?;
        let selection = app
            .dialog()
            .file()
            .set_title("Allow this session to view another folder")
            .blocking_pick_folder();
        match selection {
            Some(path) => {
                let path = path
                    .into_path()
                    .map_err(|_| AppError::new("invalidPath", "Please choose a local folder"))?;
                state
                    .files(generation, |f| f.grant_root(generation, &path))
                    .map(Some)
            }
            None => Ok(None),
        }
    })
    .await
}
#[tauri::command]
async fn get_recent_files(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
) -> AppResult<Vec<RecentFile>> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        let context = state.supervisor.context(generation)?;
        let client = state.supervisor.client(generation)?;
        let mut cache = state
            .journal
            .lock()
            .map_err(|_| AppError::new("internalError", "Session activity is unavailable"))?;
        if cache.generation != Some(generation) {
            *cache = JournalCache {
                generation: Some(generation),
                ..JournalCache::default()
            };
        }
        let mut replace = cache.since.is_none();
        let snapshot = match client.call(&omp_rpc::GetEntriesCommand {
            since: cache.since.clone(),
        }) {
            Ok(snapshot) => snapshot,
            Err(omp_rpc::Error::Command {
                code: Some(code), ..
            }) if code == "unknown_since" => {
                replace = true;
                client
                    .call(&omp_rpc::GetEntriesCommand { since: None })
                    .map_err(|error| AppError::new("rpcError", error.to_string()))?
            }
            Err(error) => return Err(AppError::new("rpcError", error.to_string())),
        };
        state.supervisor.context(generation)?;
        if replace {
            cache.entries.clear();
        }
        cache
            .entries
            .extend(snapshot.entries.into_iter().map(Value::Object));
        cache.since = cache
            .entries
            .last()
            .and_then(|entry| entry.get("id"))
            .and_then(Value::as_str)
            .map(String::from);
        let roots = state.files(generation, |files| files.roots(generation))?;
        activity::recent_files(
            &cache.entries,
            snapshot.leaf_id.as_deref(),
            &context.cwd,
            &roots,
        )
    })
    .await
}
#[tauri::command]
async fn open_preview(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    file: FileRef,
) -> AppResult<PreviewInfo> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.files(generation, |f| f.open_preview(generation, &file))).await
}
#[tauri::command]
async fn read_preview_chunk(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    preview_id: String,
    offset: u64,
    length: usize,
) -> AppResult<tauri::ipc::Response> {
    main_only(&window)?;
    if length > 1024 * 1024 {
        return Err(AppError::new(
            "tooLarge",
            "Preview chunks must not exceed 1 MiB",
        ));
    }
    let state = state.inner().clone();
    blocking(move || {
        let generation = state.supervisor.generation();
        state
            .files(generation, |f| {
                f.read_preview_chunk(&preview_id, offset, length)
            })
            .map(tauri::ipc::Response::new)
    })
    .await
}
#[tauri::command]
fn close_preview(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    preview_id: String,
) -> AppResult<()> {
    main_only(&window)?;
    state
        .files
        .lock()
        .map_err(|_| AppError::new("internalError", "File service is unavailable"))?
        .service
        .close_preview(&preview_id)
}
#[tauri::command]
async fn open_external(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    file: FileRef,
) -> AppResult<()> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || state.files(generation, |f| f.open_external(generation, &file))).await
}
#[tauri::command]
async fn open_url(window: tauri::WebviewWindow, url: String) -> AppResult<()> {
    main_only(&window)?;
    blocking(move || {
        let parsed = url::Url::parse(&url)
            .map_err(|_| AppError::new("invalidUrl", "Invalid external URL"))?;
        if !matches!(parsed.scheme(), "https" | "http")
            || parsed.scheme() == "http"
                && !matches!(
                    parsed.host_str(),
                    Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
                )
        {
            return Err(AppError::new(
                "permissionDenied",
                "Only HTTPS and local authentication URLs can be opened",
            ));
        }
        let status = std::process::Command::new("/usr/bin/open")
            .arg("--")
            .arg(parsed.as_str())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(AppError::new(
                "openFailed",
                "The operating system could not open this URL",
            ))
        }
    })
    .await
}
#[tauri::command]
async fn list_settings(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
) -> AppResult<Vec<SettingRow>> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        settings::list_settings(&state.executable, &state.supervisor.context(generation)?)
    })
    .await
}
#[tauri::command]
async fn set_setting(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    key: String,
    value: Value,
) -> AppResult<SettingWrite> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        settings::set_setting(
            &state.executable,
            &state.credential_bridge,
            &state.supervisor.context(generation)?,
            &key,
            value,
        )
    })
    .await
}
#[tauri::command]
async fn reset_setting(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    generation: u64,
    key: String,
) -> AppResult<SettingWrite> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || {
        settings::reset_setting(
            &state.executable,
            &state.supervisor.context(generation)?,
            &key,
        )
    })
    .await
}
#[tauri::command]
async fn read_preferences(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
) -> AppResult<AppPreferences> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || settings::read_preferences(&state.preferences)).await
}
#[tauri::command]
async fn write_preferences(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    preferences: AppPreferences,
) -> AppResult<()> {
    main_only(&window)?;
    let state = state.inner().clone();
    blocking(move || settings::write_preferences(&state.preferences, preferences)).await
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol("previewasset", |context, request| {
            let result = (|| -> AppResult<(Vec<u8>, String)> {
                let state = context.app_handle().state::<Arc<AppState>>();
                let generation = state.supervisor.generation();
                state.files(generation, |f| f.serve_asset(&request.uri().to_string()))
            })();
            match result {
                Ok((body, mime)) => tauri::http::Response::builder()
                    .header("Content-Type", mime)
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(body)
                    .unwrap(),
                Err(_) => tauri::http::Response::builder()
                    .status(403)
                    .header("Content-Type", "text/plain")
                    .body(b"Preview resource is unavailable".to_vec())
                    .unwrap(),
            }
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app_menu::install(app)?;
            let executable =
                omp::process::resolve_executable().map_err(|e| std::io::Error::other(e.message))?;
            #[cfg(debug_assertions)]
            let credential_bridge =
                Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/credential-bridge.ts");
            #[cfg(not(debug_assertions))]
            let credential_bridge = app
                .path()
                .resource_dir()?
                .join("resources/credential-bridge.ts");
            let state = Arc::new(AppState {
                supervisor: Arc::new(Supervisor::new(executable.clone())),
                executable,
                credential_bridge,
                files: Mutex::new(FileState {
                    generation: None,
                    service: FileService::default(),
                }),
                journal: Mutex::new(JournalCache::default()),
                catalog: Mutex::new(CatalogState {
                    profile: None,
                    watcher: None,
                    stream: None,
                }),
                catalog_sequence: AtomicU64::new(1),
                preferences: app.path().app_config_dir()?.join("preferences.json"),
                exiting: AtomicBool::new(false),
            });
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backend_info,
            list_sessions,
            subscribe_catalog,
            pick_folder,
            start_folder_session,
            select_session,
            dispatch_action,
            session_options,
            session_usage,
            list_workspace_roots,
            list_directory,
            grant_file_access,
            get_file_metadata,

            resolve_file,
            get_recent_files,
            open_preview,
            read_preview_chunk,
            close_preview,
            open_external,
            open_url,
            list_settings,
            set_setting,
            reset_setting,
            read_preferences,
            write_preferences
        ])
        .build(tauri::generate_context!())
        .expect("Unable to initialize OMP GUI");
    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if let Some(state) = app.try_state::<Arc<AppState>>() {
                if !state.exiting.swap(true, Ordering::SeqCst) {
                    api.prevent_exit();
                    let supervisor = state.supervisor.clone();
                    let handle = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Err(error) = supervisor.close() {
                            eprintln!("OMP shutdown: {}", error.message);
                        }
                        handle.exit(0);
                    });
                }
            }
        }
    });
}

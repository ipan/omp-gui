use super::{events::Interactions, process};
use crate::contract::{
    AppError, AppResult, ApprovalStatus, ConnectionToken, GuiAction, GuiEnvelope, ProfileSelection,
    SessionContext, SessionRef,
};
use crate::settings::approval::ApprovalControl;
use omp_rpc::{Client, ClientOptions, EarlySender, Event};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

#[derive(Clone)]
pub struct Supervisor {
    inner: Arc<Inner>,
}

struct Inner {
    executable: PathBuf,
    generation: AtomicU64,
    selecting: AtomicBool,
    closed: AtomicBool,
    active: Mutex<Option<Active>>,
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Connecting,
    Ready,
    Disconnected,
}

struct Active {
    generation: u64,
    phase: Phase,
    context: SessionContext,
    client: Option<Arc<Client>>,
    sender: Option<EarlySender>,
    interactions: Interactions,
    emitter: Arc<Emitter>,
    refresh: SyncSender<()>,
    approval: Arc<ApprovalControl>,
}

struct Emitter {
    generation: u64,
    stream: Channel<GuiEnvelope>,
    // Only channel sends are serialized here, never a backend call.
    order: Mutex<(u64, bool)>,
}

impl Emitter {
    fn send(&self, kind: &str, payload: Value) {
        let mut order = lock(&self.order);
        if order.1 {
            return;
        }
        order.0 += 1;
        let _ = self.stream.send(GuiEnvelope {
            generation: self.generation,
            sequence: order.0,
            kind: kind.into(),
            payload,
        });
        if kind == "disconnected" {
            order.1 = true;
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn rpc_error(error: omp_rpc::Error) -> AppError {
    match &error {
        omp_rpc::Error::Closed => AppError::new("disconnected", "The OMP backend is disconnected"),
        omp_rpc::Error::Timeout { .. } => AppError::new("backendTimeout", error.to_string()),
        omp_rpc::Error::Command {
            code: Some(code), ..
        } => AppError::new(code, error.to_string()),
        _ => AppError::new("backendError", error.to_string()),
    }
}

struct SelectionGuard<'a>(&'a AtomicBool);
impl Drop for SelectionGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Supervisor {
    pub fn new(executable: PathBuf) -> Self {
        Self {
            inner: Arc::new(Inner {
                executable,
                generation: AtomicU64::new(0),
                selecting: AtomicBool::new(false),
                closed: AtomicBool::new(false),
                active: Mutex::new(None),
            }),
        }
    }

    pub fn generation(&self) -> u64 {
        self.inner.generation.load(Ordering::SeqCst)
    }

    pub fn select(
        &self,
        profile: &ProfileSelection,
        path: &Path,
        confirm_stop: bool,
        stream: Channel<GuiEnvelope>,
    ) -> AppResult<ConnectionToken> {
        if self.inner.closed.load(Ordering::SeqCst) {
            return Err(AppError::new(
                "disconnected",
                "The backend supervisor is closed",
            ));
        }
        if self
            .inner
            .selecting
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(AppError::new(
                "connecting",
                "Another session selection is in progress",
            ));
        }
        let _selection = SelectionGuard(&self.inner.selecting);
        let info = crate::sessions::validate_selection(profile, path)?;
        let profile = process::effective_profile(profile, &std::env::vars().collect())?;
        let (working, previous) = {
            let active = lock(&self.inner.active);
            match active.as_ref() {
                Some(active) => (
                    active.phase == Phase::Connecting
                        || (active.phase == Phase::Ready && !active.interactions.settled),
                    active.client.clone(),
                ),
                None => (false, None),
            }
        };
        if working && !confirm_stop {
            return Err(AppError::new(
                "confirmationRequired",
                "Switching sessions will stop the active OMP work",
            ));
        }
        if working {
            if let Some(client) = previous.as_ref() {
                // The old receiver remains active while abort waits; approvals
                // and final events can still be delivered to the old channel.
                if let Err(error) = client.call(&omp_rpc::AbortCommand {}) {
                    let _ = self.refresh(self.generation());
                    return Err(rpc_error(error));
                }
                let _ = self.refresh(self.generation());
            }
        }
        drop(previous);
        self.stop_current()?;
        // Version validation is repeated for a deliberate development override
        // that may have changed since the application started.
        process::backend_version(&self.inner.executable)?;
        let generation = self.inner.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let emitter = Arc::new(Emitter {
            generation,
            stream,
            order: Mutex::new((0, false)),
        });
        let (refresh, refresh_rx) = mpsc::sync_channel(1);
        let context = SessionContext {
            generation,
            profile: profile.clone(),
            cwd: PathBuf::from(&info.cwd),
            session_file: PathBuf::from(&info.path),
            session_id: info.id,
            additional_directories: info
                .additional_directories
                .into_iter()
                .map(PathBuf::from)
                .collect(),
        };
        let approval = Arc::new(ApprovalControl::new()?);
        let mut command = process::resume_command(
            &self.inner.executable,
            &context.profile,
            &context.cwd,
            &context.session_file,
        );
        approval.configure(&mut command);
        {
            let mut active = lock(&self.inner.active);
            if self.inner.closed.load(Ordering::SeqCst) {
                return Err(AppError::new(
                    "disconnected",
                    "The application closed during session selection",
                ));
            }
            *active = Some(Active {
                generation,
                phase: Phase::Connecting,
                context,
                client: None,
                sender: None,
                interactions: Interactions::default(),
                emitter: emitter.clone(),
                refresh,
                approval: approval.clone(),
            });
        }
        // This precedes even spawning OMP, so startup UI has a generation while
        // the select_session invocation is still unresolved.
        emitter.send("connection", json!({"phase":"connecting"}));
        Self::spawn_refresh_worker(Arc::downgrade(&self.inner), generation, refresh_rx);
        let connected =
            Client::spawn_with_events(command, ClientOptions::default(), |sender, events| {
                self.attach_startup(generation, sender, events)
            });
        let client = match connected {
            Ok(client) => Arc::new(client),
            Err(error) => {
                self.disconnected(generation, Some(error.to_string()));
                return Err(rpc_error(error));
            }
        };
        let initialized = (|| -> AppResult<(Value, Value)> {
            if client.protocol_version() != 2 {
                return Err(AppError::new(
                    "incompatibleBackend",
                    "The pinned backend must negotiate lossless RPC protocol v2",
                ));
            }
            client
                .call(&omp_rpc::SetAskDialogCommand { enabled: true })
                .map_err(rpc_error)?;
            let messages = serde_json::to_value(client.get_messages().map_err(rpc_error)?)?;
            let mut state = serde_json::to_value(
                client
                    .call(&omp_rpc::GetStateCommand {})
                    .map_err(rpc_error)?,
            )?;
            state["approval"] = serde_json::to_value(approval.request(None)?)?;
            Ok((messages, state))
        })();
        let (messages, mut state) = match initialized {
            Ok(result) => result,
            Err(error) => {
                self.disconnected(generation, Some(error.message.clone()));
                self.cancel_transport(generation);
                let _ = close_client(client);
                return Err(error);
            }
        };
        let finalized = (|| -> AppResult<ConnectionToken> {
            let mut active = lock(&self.inner.active);
            let active = self.current_mut(&mut active, generation)?;
            if active.phase != Phase::Connecting {
                return Err(AppError::new(
                    "disconnected",
                    "Connection was cancelled during startup",
                ));
            }
            update_identity(&mut active.context, &state)?;
            active
                .interactions
                .apply_state(state["isSettled"].as_bool() == Some(true));
            state["isSettled"] = json!(active.interactions.settled);
            active.client = Some(client.clone());
            active.phase = Phase::Ready;
            Ok(ConnectionToken {
                generation,
                session: Some(session_ref(&active.context)),
            })
        })();
        let token = match finalized {
            Ok(token) => token,
            Err(error) => {
                self.disconnected(generation, Some(error.message.clone()));
                self.cancel_transport(generation);
                let _ = close_client(client);
                return Err(error);
            }
        };
        drop(client);
        let profile = self.context(generation)?.profile;
        emitter.send(
            "backend",
            json!({"type":"history","messages":messages,"state":state}),
        );
        emitter.send(
            "connection",
            json!({"phase":"ready","session":token.session,"state":state,"profile":profile}),
        );
        emitter.send("backend", json!({"type":"approval_status","enabled":state["approval"]["enabled"],"mode":state["approval"]["mode"]}));
        Ok(token)
    }
    pub fn start_folder(
        &self,
        profile: &ProfileSelection,
        cwd: &Path,
        confirm_stop: bool,
        stream: Channel<GuiEnvelope>,
    ) -> AppResult<ConnectionToken> {
        if self.inner.closed.load(Ordering::SeqCst) {
            return Err(AppError::new(
                "disconnected",
                "The backend supervisor is closed",
            ));
        }
        if self
            .inner
            .selecting
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(AppError::new(
                "connecting",
                "Another session selection is in progress",
            ));
        }
        let _selection = SelectionGuard(&self.inner.selecting);
        let cwd = std::fs::canonicalize(cwd)
            .map_err(|_| AppError::new("invalidFolder", "The selected folder is unavailable"))?;
        if !std::fs::metadata(&cwd)
            .map_err(|_| AppError::new("invalidFolder", "The selected folder is unavailable"))?
            .is_dir()
        {
            return Err(AppError::new(
                "invalidFolder",
                "The selected location is not a directory",
            ));
        }
        std::fs::read_dir(&cwd)
            .map_err(|_| AppError::new("invalidFolder", "The selected folder is not accessible"))?;
        let profile = process::effective_profile(profile, &std::env::vars().collect())?;
        if profile.session_root.is_some() {
            crate::sessions::roots::current(&profile)?;
        }
        let (working, previous) = {
            let active = lock(&self.inner.active);
            match active.as_ref() {
                Some(active) => (
                    active.phase == Phase::Connecting
                        || (active.phase == Phase::Ready && !active.interactions.settled),
                    active.client.clone(),
                ),
                None => (false, None),
            }
        };
        if working && !confirm_stop {
            return Err(AppError::new(
                "confirmationRequired",
                "Opening a folder will stop the active OMP work",
            ));
        }
        if working {
            if let Some(client) = previous.as_ref() {
                if let Err(error) = client.call(&omp_rpc::AbortCommand {}) {
                    let _ = self.refresh(self.generation());
                    return Err(rpc_error(error));
                }
                let _ = self.refresh(self.generation());
            }
        }
        drop(previous);
        self.stop_current()?;
        process::backend_version(&self.inner.executable)?;
        let generation = self.inner.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let emitter = Arc::new(Emitter {
            generation,
            stream,
            order: Mutex::new((0, false)),
        });
        let (refresh, refresh_rx) = mpsc::sync_channel(1);
        let approval = Arc::new(ApprovalControl::new()?);
        let pending_context = SessionContext {
            generation,
            profile: profile.clone(),
            cwd: cwd.clone(),
            session_file: PathBuf::new(),
            session_id: String::new(),
            additional_directories: vec![],
        };
        {
            let mut active = lock(&self.inner.active);
            if self.inner.closed.load(Ordering::SeqCst) {
                return Err(AppError::new(
                    "disconnected",
                    "The application closed during session startup",
                ));
            }
            *active = Some(Active {
                generation,
                phase: Phase::Connecting,
                context: pending_context,
                client: None,
                sender: None,
                interactions: Interactions::default(),
                emitter: emitter.clone(),
                refresh,
                approval: approval.clone(),
            });
        }
        emitter.send("connection", json!({"phase":"connecting"}));
        Self::spawn_refresh_worker(Arc::downgrade(&self.inner), generation, refresh_rx);
        let mut command = process::new_session_command(&self.inner.executable, &profile, &cwd);
        approval.configure(&mut command);
        let connected =
            Client::spawn_with_events(command, ClientOptions::default(), |sender, events| {
                self.attach_startup(generation, sender, events)
            });
        let client = match connected {
            Ok(client) => Arc::new(client),
            Err(error) => {
                self.disconnected(generation, Some(error.to_string()));
                return Err(rpc_error(error));
            }
        };
        let initialized = (|| -> AppResult<(SessionContext, Value, Value)> {
            if client.protocol_version() != 2 {
                return Err(AppError::new(
                    "incompatibleBackend",
                    "The pinned backend must negotiate lossless RPC protocol v2",
                ));
            }
            client
                .call(&omp_rpc::SetAskDialogCommand { enabled: true })
                .map_err(rpc_error)?;
            let result = client
                .call(&omp_rpc::NewSessionCommand::default())
                .map_err(rpc_error)?;
            if result.cancelled {
                return Err(AppError::new(
                    "sessionCancelled",
                    "OMP cancelled creation of the new session",
                ));
            }
            let mut state = serde_json::to_value(
                client
                    .call(&omp_rpc::GetStateCommand {})
                    .map_err(rpc_error)?,
            )?;
            state["approval"] = serde_json::to_value(approval.request(None)?)?;
            let context = fresh_session_context(generation, profile.clone(), cwd.clone(), &state)?;
            let messages = serde_json::to_value(client.get_messages().map_err(rpc_error)?)?;
            Ok((context, messages, state))
        })();
        let (context, messages, mut state) = match initialized {
            Ok(result) => result,
            Err(error) => {
                self.cancel_transport(generation);
                let _ = close_client(client);
                if error.code != "sessionCancelled" {
                    self.disconnected(generation, Some(error.message.clone()));
                }
                let _ = self.stop_current();
                return Err(error);
            }
        };
        let finalized = (|| -> AppResult<ConnectionToken> {
            let mut active = lock(&self.inner.active);
            let active = self.current_mut(&mut active, generation)?;
            if active.phase != Phase::Connecting {
                return Err(AppError::new(
                    "disconnected",
                    "Connection was cancelled during startup",
                ));
            }
            active.context = context;
            active
                .interactions
                .apply_state(state["isSettled"].as_bool() == Some(true));
            state["isSettled"] = json!(active.interactions.settled);
            active.client = Some(client.clone());
            active.phase = Phase::Ready;
            Ok(ConnectionToken {
                generation,
                session: Some(session_ref(&active.context)),
            })
        })();
        let token = match finalized {
            Ok(token) => token,
            Err(error) => {
                self.disconnected(generation, Some(error.message.clone()));
                self.cancel_transport(generation);
                let _ = close_client(client);
                return Err(error);
            }
        };
        drop(client);
        emitter.send(
            "backend",
            json!({"type":"history","messages":messages,"state":state}),
        );
        emitter.send(
            "connection",
            json!({"phase":"ready","session":token.session,"state":state,"profile":profile}),
        );
        emitter.send("backend", json!({"type":"approval_status","enabled":state["approval"]["enabled"],"mode":state["approval"]["mode"]}));
        Ok(token)
    }

    fn current_mut<'a>(
        &self,
        slot: &'a mut Option<Active>,
        generation: u64,
    ) -> AppResult<&'a mut Active> {
        if generation != self.generation() {
            return Err(AppError::new(
                "staleGeneration",
                "This action belongs to an earlier session",
            ));
        }
        slot.as_mut()
            .filter(|active| active.generation == generation)
            .ok_or_else(|| AppError::new("disconnected", "No OMP session is connected"))
    }

    pub fn context(&self, generation: u64) -> AppResult<SessionContext> {
        let mut slot = lock(&self.inner.active);
        let active = self.current_mut(&mut slot, generation)?;
        match active.phase {
            Phase::Ready => Ok(active.context.clone()),
            Phase::Connecting => Err(AppError::new(
                "connecting",
                "The session is still connecting",
            )),
            Phase::Disconnected => Err(AppError::new(
                "disconnected",
                "The OMP session is disconnected",
            )),
        }
    }

    pub fn workspace_changed(&self, generation: u64) -> AppResult<()> {
        let emitter = {
            let mut slot = lock(&self.inner.active);
            let active = self.current_mut(&mut slot, generation)?;
            if active.phase == Phase::Disconnected {
                return Err(AppError::new(
                    "disconnected",
                    "The OMP session is disconnected",
                ));
            }
            active.emitter.clone()
        };
        emitter.send("workspaceChanged", json!({"changed":true}));
        Ok(())
    }

    pub fn client(&self, generation: u64) -> AppResult<Arc<Client>> {
        let mut slot = lock(&self.inner.active);
        let active = self.current_mut(&mut slot, generation)?;
        if active.phase == Phase::Connecting {
            return Err(AppError::new(
                "connecting",
                "The session is still connecting",
            ));
        }
        if active.phase == Phase::Disconnected {
            return Err(AppError::new(
                "disconnected",
                "The OMP session is disconnected",
            ));
        }
        active
            .client
            .clone()
            .ok_or_else(|| AppError::new("disconnected", "The OMP backend is unavailable"))
    }

    pub fn approval_status(&self, generation: u64) -> AppResult<ApprovalStatus> {
        self.context(generation)?;
        let approval = {
            let mut slot = lock(&self.inner.active);
            self.current_mut(&mut slot, generation)?.approval.clone()
        };
        let status = approval.request(None)?;
        self.context(generation)?;
        Ok(status)
    }

    pub fn action(&self, generation: u64, action: GuiAction) -> AppResult<()> {
        // Startup answer/cancel must never wait behind a blocking Client::call.
        match action {
            GuiAction::AnswerDialog { request_id, answer } => {
                let (sender, frame, emitter) = {
                    let mut slot = lock(&self.inner.active);
                    let active = self.current_mut(&mut slot, generation)?;
                    if active.phase == Phase::Disconnected {
                        return Err(AppError::new(
                            "disconnected",
                            "The OMP session is disconnected",
                        ));
                    }
                    let frame = active.interactions.take_answer(&request_id, &answer)?;
                    (
                        active.sender.clone().ok_or_else(|| {
                            AppError::new("connecting", "The startup transport is not yet attached")
                        })?,
                        frame,
                        active.emitter.clone(),
                    )
                };
                sender.send(&frame).map_err(rpc_error)?;
                emitter.send("backend", json!({"type":"extension_ui_request","method":"cancel","id":format!("gui-answered:{request_id}"),"targetId":request_id}));
                Ok(())
            }
            GuiAction::Abort => {
                let connecting = {
                    let mut slot = lock(&self.inner.active);
                    let active = self.current_mut(&mut slot, generation)?;
                    (active.phase == Phase::Connecting, active.sender.clone())
                };
                if connecting.0 {
                    if let Some(sender) = connecting.1 {
                        sender.cancel_connect();
                    }
                    self.disconnected(generation, Some("Connection cancelled".into()));
                    return Ok(());
                }
                let client = self.client(generation)?;
                client.call(&omp_rpc::AbortCommand {}).map_err(rpc_error)?;
                drop(client);
                self.refresh(generation)
            }
            GuiAction::SendPrompt { request_id, text } => {
                let client = self.client(generation)?;
                {
                    let mut slot = lock(&self.inner.active);
                    self.current_mut(&mut slot, generation)?
                        .interactions
                        .begin_prompt(&request_id, &text)?;
                }
                if let Err(error) = client.queue_command(
                    &request_id,
                    &omp_rpc::PromptCommand {
                        message: text,
                        images: None,
                        streaming_behavior: None,
                    },
                ) {
                    self.disconnected(generation, Some(error.to_string()));
                    return Err(rpc_error(error));
                }
                Ok(())
            }
            GuiAction::SetAutoApprove { enabled } => {
                self.context(generation)?;
                let (approval, emitter) = {
                    let mut slot = lock(&self.inner.active);
                    let active = self.current_mut(&mut slot, generation)?;
                    (active.approval.clone(), active.emitter.clone())
                };
                let status = approval.request(Some(enabled))?;
                self.context(generation)?;
                emitter.send("backend", json!({"type":"approval_status","enabled":status.enabled,"mode":status.mode}));
                Ok(())
            }
            GuiAction::SetModel { provider, model_id } => {
                let client = self.client(generation)?;
                client
                    .call(&omp_rpc::SetModelCommand { provider, model_id })
                    .map_err(rpc_error)?;
                drop(client);
                self.refresh(generation)
            }
            GuiAction::SetThinking { level } => {
                let level = serde_json::from_value(json!(level)).map_err(|_| {
                    AppError::new(
                        "invalidThinkingLevel",
                        "This thinking level is not recognized by OMP",
                    )
                })?;
                let client = self.client(generation)?;
                let supported = client
                    .call(&omp_rpc::GetAvailableThinkingLevelsCommand {})
                    .map_err(rpc_error)?;
                if !supported.contains(&level) {
                    return Err(AppError::new(
                        "invalidThinkingLevel",
                        "This thinking level is unavailable for the active model",
                    ));
                }
                client
                    .call(&omp_rpc::SetThinkingLevelCommand { level })
                    .map_err(rpc_error)?;
                drop(client);
                self.refresh(generation)
            }
        }
    }

    pub fn options(&self, generation: u64) -> AppResult<Value> {
        let client = self.client(generation)?;
        let models = client
            .call(&omp_rpc::GetAvailableModelsCommand {})
            .map_err(rpc_error)?;
        let thinking = client
            .call(&omp_rpc::GetAvailableThinkingLevelsCommand {})
            .map_err(rpc_error)?;
        drop(client);
        let state = self.refresh_state(generation)?;
        let approval = self.approval_status(generation)?;
        Ok(json!({"models":models,"thinkingLevels":thinking,"state":state,"approval":approval}))
    }

    fn refresh(&self, generation: u64) -> AppResult<()> {
        self.refresh_state(generation).map(|_| ())
    }

    fn refresh_state(&self, generation: u64) -> AppResult<Value> {
        let (client, revision) = {
            let client = self.client(generation)?;
            let mut slot = lock(&self.inner.active);
            let revision = self
                .current_mut(&mut slot, generation)?
                .interactions
                .revision;
            (client, revision)
        };
        let mut state = serde_json::to_value(
            client
                .call(&omp_rpc::GetStateCommand {})
                .map_err(rpc_error)?,
        )?;
        let emitter = {
            let mut slot = lock(&self.inner.active);
            let active = self.current_mut(&mut slot, generation)?;
            if active.phase != Phase::Ready {
                return Err(AppError::new(
                    "disconnected",
                    "The OMP session is no longer ready",
                ));
            }
            update_identity(&mut active.context, &state)?;
            if active.interactions.revision == revision {
                active
                    .interactions
                    .apply_state(state["isSettled"].as_bool() == Some(true));
            }
            state["isSettled"] = json!(active.interactions.settled);
            active.emitter.clone()
        };
        emitter.send("backend", json!({"type":"state","state":state}));
        Ok(state)
    }

    fn attach_startup(&self, generation: u64, sender: EarlySender, events: Receiver<Event>) {
        {
            let mut slot = lock(&self.inner.active);
            let Ok(active) = self.current_mut(&mut slot, generation) else {
                sender.cancel_connect();
                return;
            };
            if active.phase != Phase::Connecting {
                sender.cancel_connect();
                return;
            }
            active.sender = Some(sender.clone());
        }
        // ask is opt-in even in rpc-ui; enable it using the existing early send
        // path so an extension can ask during initialization, before negotiation.
        if let Ok(frame) = omp_rpc::encode_command(
            "gui-startup-ask",
            &omp_rpc::SetAskDialogCommand { enabled: true },
        )
        .and_then(serde_json::from_value)
        {
            if let Err(error) = sender.send(&frame) {
                self.disconnected(generation, Some(error.to_string()));
                sender.cancel_connect();
                return;
            }
        }
        let weak = Arc::downgrade(&self.inner);
        thread::spawn(move || Self::event_worker(weak, generation, sender, events));
    }

    fn event_worker(
        weak: Weak<Inner>,
        generation: u64,
        sender: EarlySender,
        events: Receiver<Event>,
    ) {
        loop {
            let event = match events.recv_timeout(Duration::from_millis(100)) {
                Ok(event) => Some(event),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => {
                    if let Some(inner) = weak.upgrade() {
                        Supervisor { inner }.disconnected(generation, None);
                    }
                    return;
                }
            };
            let Some(inner) = weak.upgrade() else {
                sender.cancel_connect();
                return;
            };
            let supervisor = Supervisor { inner };
            let payload = event
                .map(|event| match event {
                    Event::Notification(frame) => serde_json::to_value(frame),
                    Event::UnmatchedResponse(frame) => serde_json::to_value(frame),
                    Event::Undecodable { raw, error } => {
                        Ok(json!({"type":"undecodable","raw":raw,"error":error}))
                    }
                })
                .transpose();
            let payload = match payload {
                Ok(payload) => payload,
                Err(error) => Some(json!({"type":"transport_error","message":error.to_string()})),
            };
            let (emitter, refresh, expired) = {
                let mut slot = lock(&supervisor.inner.active);
                let Ok(active) = supervisor.current_mut(&mut slot, generation) else {
                    return;
                };
                if active.phase == Phase::Disconnected {
                    continue;
                }
                if let Some(payload) = &payload {
                    active.interactions.observe(payload);
                }
                (
                    active.emitter.clone(),
                    active.refresh.clone(),
                    active.interactions.expire(Instant::now()),
                )
            };
            if let Some(payload) = payload {
                let should_refresh = matches!(
                    payload["type"].as_str(),
                    Some(
                        "prompt_result"
                            | "session_settled"
                            | "session_info_update"
                            | "config_update"
                            | "agent_end"
                            | "tool_execution_end"
                    )
                ) || (payload["type"] == "response"
                    && payload["command"] == "prompt");
                emitter.send("backend", payload);
                if should_refresh {
                    let _ = refresh.try_send(());
                }
            }
            for (id, frame) in expired {
                let _ = sender.send(&frame);
                emitter.send("backend", json!({"type":"extension_ui_request","method":"cancel","id":format!("gui-timeout:{id}"),"targetId":id,"timedOut":true}));
            }
        }
    }

    fn spawn_refresh_worker(weak: Weak<Inner>, generation: u64, receiver: Receiver<()>) {
        thread::spawn(move || {
            while receiver.recv().is_ok() {
                let Some(inner) = weak.upgrade() else {
                    break;
                };
                let supervisor = Supervisor { inner };
                if supervisor.generation() != generation {
                    break;
                }
                if let Err(error) = supervisor.refresh(generation) {
                    if error.code == "connecting" {
                        continue;
                    }
                    if error.code == "disconnected" || error.code == "staleGeneration" {
                        break;
                    }
                    if let Some(active) = lock(&supervisor.inner.active)
                        .as_ref()
                        .filter(|a| a.generation == generation)
                    {
                        active.emitter.send(
                            "backend",
                            json!({"type":"state_refresh_error","message":error.message}),
                        );
                    }
                }
            }
        });
    }

    fn cancel_transport(&self, generation: u64) {
        let sender = lock(&self.inner.active)
            .as_ref()
            .filter(|active| active.generation == generation)
            .and_then(|active| active.sender.clone());
        if let Some(sender) = sender {
            sender.cancel_connect();
        }
    }

    fn disconnected(&self, generation: u64, error: Option<String>) {
        let emitter = {
            let mut slot = lock(&self.inner.active);
            let Ok(active) = self.current_mut(&mut slot, generation) else {
                return;
            };
            active.phase = Phase::Disconnected;
            active.interactions.clear();
            active.emitter.clone()
        };
        emitter.send(
            "disconnected",
            json!({"phase":"disconnected","error":error}),
        );
    }

    fn stop_current(&self) -> AppResult<()> {
        let previous = lock(&self.inner.active).take();
        if let Some(mut previous) = previous {
            if let Some(sender) = previous.sender.take() {
                sender.cancel_connect();
            }
            previous.interactions.clear();
            previous.emitter.send(
                "disconnected",
                json!({"phase":"disconnected","reason":"closed"}),
            );
            if let Some(client) = previous.client.take() {
                close_client(client)?;
            }
        }
        Ok(())
    }

    pub fn close(&self) -> AppResult<()> {
        // Invalidate handlers/preview capabilities even if startup is pending.
        self.inner.closed.store(true, Ordering::SeqCst);
        self.inner.generation.fetch_add(1, Ordering::SeqCst);
        self.stop_current()
    }
}

fn session_ref(context: &SessionContext) -> SessionRef {
    SessionRef {
        path: context.session_file.to_string_lossy().into_owned(),
        id: context.session_id.clone(),
        cwd: context.cwd.to_string_lossy().into_owned(),
    }
}

fn update_identity(context: &mut SessionContext, state: &Value) -> AppResult<()> {
    let id = state["sessionId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| {
            AppError::new(
                "invalidBackendState",
                "OMP did not report an authoritative session ID",
            )
        })?;
    let path = state["sessionFile"]
        .as_str()
        .filter(|path| !path.is_empty())
        .ok_or_else(|| {
            AppError::new(
                "invalidBackendState",
                "OMP did not report an authoritative session file",
            )
        })?;
    context.session_id = id.into();
    let path = PathBuf::from(path);
    context.session_file = if path.is_absolute() {
        path
    } else {
        context.cwd.join(path)
    };
    Ok(())
}
fn fresh_session_context(
    generation: u64,
    profile: ProfileSelection,
    cwd: PathBuf,
    state: &Value,
) -> AppResult<SessionContext> {
    let mut context = SessionContext {
        generation,
        profile,
        cwd,
        session_file: PathBuf::new(),
        session_id: String::new(),
        additional_directories: vec![],
    };
    update_identity(&mut context, state)?;
    Ok(context)
}

fn close_client(mut client: Arc<Client>) -> AppResult<()> {
    // Closing the shared transport wakes other short-lived call holders first.
    // No mutex is held while waiting for those workers or process-group teardown.
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match Arc::try_unwrap(client) {
            Ok(client) => return client.close().map_err(rpc_error),
            Err(shared) => client = shared,
        }
        if Instant::now() >= deadline {
            return Err(AppError::new(
                "backendInUse",
                "The old transport is closed, but a backend operation still owns its process handle",
            ));
        }
        thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_actions_cannot_reach_a_replacement_backend() {
        let supervisor = Supervisor::new(PathBuf::from("unused"));
        supervisor.inner.generation.store(2, Ordering::SeqCst);
        assert_eq!(
            supervisor.action(1, GuiAction::Abort).unwrap_err().code,
            "staleGeneration"
        );
        assert_eq!(supervisor.context(1).unwrap_err().code, "staleGeneration");
        assert!(matches!(supervisor.client(1), Err(error) if error.code == "staleGeneration"));
        assert_eq!(supervisor.approval_status(1).unwrap_err().code, "staleGeneration");
        assert_eq!(
            supervisor.action(1, GuiAction::SetAutoApprove { enabled: true }).unwrap_err().code,
            "staleGeneration"
        );
    }

    fn connecting_supervisor() -> Supervisor {
        let supervisor = Supervisor::new(PathBuf::from("unused"));
        supervisor.inner.generation.store(3, Ordering::SeqCst);
        let (refresh, _) = mpsc::sync_channel(1);
        *lock(&supervisor.inner.active) = Some(Active {
            generation: 3,
            phase: Phase::Connecting,
            context: SessionContext {
                generation: 3,
                profile: ProfileSelection::default(),
                cwd: PathBuf::from("/project"),
                session_file: PathBuf::from("/session"),
                session_id: "selected".into(),
                additional_directories: vec![],
            },
            client: None,
            sender: None,
            interactions: Interactions::default(),
            refresh,
            approval: Arc::new(ApprovalControl::new().unwrap()),
            emitter: Arc::new(Emitter {
                generation: 3,
                stream: Channel::new(|_| Ok(())),
                order: Mutex::new((0, false)),
            }),
        });
        supervisor
    }

    #[test]
    fn context_and_prompt_are_gated_until_startup_is_ready() {
        let supervisor = connecting_supervisor();
        assert_eq!(supervisor.context(3).unwrap_err().code, "connecting");
        assert_eq!(supervisor.approval_status(3).unwrap_err().code, "connecting");
        assert_eq!(
            supervisor.action(3, GuiAction::SetAutoApprove { enabled: true }).unwrap_err().code,
            "connecting"
        );
        assert_eq!(
            supervisor
                .action(
                    3,
                    GuiAction::SendPrompt {
                        request_id: "first".into(),
                        text: "do work".into()
                    }
                )
                .unwrap_err()
                .code,
            "connecting"
        );
    }

    #[test]
    fn cancellation_before_sender_attachment_does_not_wait_for_startup() {
        let supervisor = connecting_supervisor();
        supervisor.action(3, GuiAction::Abort).unwrap();
        assert_eq!(supervisor.context(3).unwrap_err().code, "disconnected");
        assert!(
            lock(&supervisor.inner.active)
                .as_ref()
                .unwrap()
                .interactions
                .prompts
                .is_empty()
        );
    }

    #[test]
    fn close_invalidates_generation_even_while_startup_is_pending() {
        let supervisor = connecting_supervisor();
        supervisor.close().unwrap();
        assert_eq!(supervisor.generation(), 4);
        assert_eq!(
            supervisor.action(3, GuiAction::Abort).unwrap_err().code,
            "staleGeneration"
        );
        assert!(lock(&supervisor.inner.active).is_none());
    }

    #[test]
    fn prompt_is_queued_without_waiting_for_ack_and_keeps_gui_correlation() {
        use std::io::{BufRead, BufReader, Write};

        let (host_read, mut server_write) = std::io::pipe().unwrap();
        let (server_read, host_write) = std::io::pipe().unwrap();
        writeln!(server_write, "{}", json!({"type":"ready"})).unwrap();
        let (client, events) =
            Client::from_io(host_read, host_write, ClientOptions::default()).unwrap();
        let supervisor = connecting_supervisor();
        {
            let mut slot = lock(&supervisor.inner.active);
            let active = slot.as_mut().unwrap();
            active.phase = Phase::Ready;
            active.client = Some(Arc::new(client));
            active.interactions.apply_state(true);
        }

        // The peer has not acknowledged anything: admission must only queue.
        supervisor
            .action(
                3,
                GuiAction::SendPrompt {
                    request_id: "gui-regression".into(),
                    text: "hello".into(),
                },
            )
            .expect("a prompt is a command, not an extension UI response");
        let mut line = String::new();
        BufReader::new(server_read).read_line(&mut line).unwrap();
        let frame: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(frame["type"], "prompt");
        assert_eq!(frame["id"], "gui-regression");
        writeln!(
            server_write,
            "{}",
            json!({"type":"response","id":"gui-regression","command":"prompt","success":true,"data":{"agentInvoked":false}})
        )
        .unwrap();
        let reply = loop {
            match events.recv_timeout(Duration::from_secs(2)).unwrap() {
                Event::UnmatchedResponse(response) => break response,
                Event::Notification(_) => continue,
                event => panic!("unexpected transport event: {event:?}"),
            }
        };
        assert_eq!(
            reply.id.as_deref(),
            Some("gui-regression"),
            "the GUI, not an SDK waiter, must receive its prompt acknowledgement"
        );
        supervisor.close().unwrap();
    }
    #[test]
    fn fresh_session_context_requires_authoritative_identity_and_keeps_selected_cwd() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = std::fs::canonicalize(temp.path()).unwrap();
        let context = fresh_session_context(
            9,
            ProfileSelection::default(),
            cwd.clone(),
            &json!({"sessionId":"new-session","sessionFile":"/sessions/new.jsonl"}),
        )
        .unwrap();
        assert_eq!(context.generation, 9);
        assert_eq!(context.cwd, cwd);
        assert_eq!(context.session_id, "new-session");
        assert_eq!(context.session_file, PathBuf::from("/sessions/new.jsonl"));

        for state in [
            json!({"sessionFile":"/sessions/new.jsonl"}),
            json!({"sessionId":"new-session"}),
        ] {
            assert_eq!(
                fresh_session_context(
                    9,
                    ProfileSelection::default(),
                    context.cwd.clone(),
                    &state,
                )
                .unwrap_err()
                .code,
                "invalidBackendState"
            );
        }
    }
}

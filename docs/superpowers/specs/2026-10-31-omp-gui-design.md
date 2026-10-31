# OMP GUI design

Date: 2026-10-31

Status: Architecture and written specification approved by the user on 2026-10-31. Autonomous implementation, local native acceptance, and local ad-hoc macOS packaging completed. Developer ID signing/notarization remains blocked by the absence of a valid installed signing identity.

## 1. Goal and decisions

Build a standalone Tauri application around OMP, replacing the terminal conversation with a web-rendered interface. The application combines session navigation, conversation, and file viewing in three resizable panes.

Approved requirements:

- Left: automatically discover existing OMP sessions and load a selected conversation.
- Center: initially preserve OMP's message and tool structure, with minimal visual redesign; support later visual customization without replacing the agent integration.
- Right: file browser with Tree and Recent modes, plus a viewer that opens the selected file.
- Recent means files OMP read, created, or edited in the selected session, not application viewing history or workspace modification times.
- Primary viewers: plain text/source, rendered Markdown, rendered HTML, and PDF.
- Word, PowerPoint, and Excel are secondary formats, not part of the initial embedded-viewer acceptance criteria.
- Expose OMP settings and session options through the GUI.
- Bundle OMP rather than requiring an existing terminal installation in the distributed application.

Technology decisions:

| Layer | Choice |
| --- | --- |
| Desktop shell | Tauri 2 |
| Frontend | React and TypeScript |
| Privileged backend | Rust |
| Agent transport | OMP RPC over subprocess stdio, using `--mode rpc-ui` |
| Transport implementation | OMP's documented Rust RPC client, behind an application adapter |
| PDF rendering | PDF.js |
| Distribution | Pinned OMP executable bundled as a sidecar for the target platform |

Initial development and verification target macOS. This is a cross-platform architecture, not a promise of Windows/Linux release support before those platforms are exercised.

## 2. Scope boundaries

The app is a new presentation layer, not an OMP fork or replacement agent runtime. OMP remains responsible for tools, model requests, context management, extensions, MCP connections, and session persistence.

The initial product is a file viewer, not an editor. File modification happens through OMP or an external editor. Embedded Office viewers and custom terminal-only extension components are outside initial scope.

No terminal emulator is required for the conversation surface. The app does not parse ANSI output or claim to reuse OMP's terminal renderer inside a webview.

## 3. Window and navigation

The window contains three horizontally arranged, resizable panes. The right pane has its own vertically split browser and viewer regions. Pane sizes and the selected browser mode are application presentation preferences.

An application toolbar provides settings access and session actions. Settings do not become a fourth permanent pane.

The selected session establishes the project context. The conversation header shows the project and active model; the file browser uses the session's recorded working directory and additional workspace roots. Missing or unavailable roots produce explicit unavailable states rather than substituting another directory.

Selecting a different session resets the right pane's file selection and Recent list to the new session. Re-selecting a file in either browser mode opens the same viewer surface; browsing files never changes the selected session.

## 4. Left pane: session browser

### Discovery

Discover metadata at application startup and watch for additions, modifications, and removals while running. Default storage is `~/.omp/agent/sessions/<encoded-cwd>/*.jsonl`, not simply the current project's `.omp` directory.

Resolve the active OMP profile and configured session roots rather than hardcoding only the default path. Support selecting an alternate profile or session root in settings. Do not merge credentials and runtime configuration across profiles.

Read metadata first; do not load every transcript or start one agent process per discovered session. Discovery reads must not rewrite OMP files or mutate OMP's session index. Keep any application discovery cache outside OMP's authoritative storage.

The discovery reader must recognize current title-slot files and legacy header-first files, tolerate an incomplete final JSONL record while another process is appending, and expose malformed files without crashing the list. Only complete metadata records are indexed. Filesystem watcher events invalidate cached metadata; debounce and coalesce repeated events.

### Presentation

Show title or first-prompt fallback, project, modification time, and recorded lifecycle status when available. Search session metadata and filter by project. Metadata-derived status is historical information, not proof that an external process is currently alive.

Sessions created in the terminal appear without manual import. Do not expose internal subagent journals as independent top-level conversations merely because they are JSONL files.

### Selection and ownership

On selection, resume the chosen session through OMP in its recorded project context, without submitting a prompt. Load the reconstructed conversation through RPC. Opening a session through OMP can invoke its normal initialization and migration behavior; this is not an immutable archival reader.

Use one active GUI-managed conversation process initially. If selecting another session would interrupt active work, require confirmation before stopping and switching. Cancel keeps the current session and run intact. A failed switch leaves the application on the actual backend session, not the optimistically selected row.

Never write session JSONL directly. OMP owns journal writes and process leases. Current OMP documentation states that a second writer creates a sibling session instead of overwriting the live owner's session. If OMP changes the session identity or path for this reason, update the selected row, project state, and user-visible notice from the authoritative backend state. Do not hide this as continuation of the original journal.

## 5. Center pane: conversation

### Initial renderer

Use straightforward web components that preserve the existing conversation structure:

- User messages and assistant responses.
- Streamed Markdown and code blocks.
- Optional thinking display.
- Tool calls with expandable arguments and results, including running, completed, failed, and interrupted states.
- OMP questions and approval requests with real response and cancellation handling.
- Errors and notices without replacing them with generic success or empty output.
- Composer with send and stop controls, model selection, and supported thinking-level selection.

This is structural fidelity, not pixel-identical terminal output. Unsupported terminal-only extension components are disclosed rather than emulated inaccurately.

### State and rendering boundary

The Rust adapter owns protocol communication and exposes application commands and events through a narrow Tauri bridge. A frontend conversation store tracks session identity, messages, tool activity, pending dialogs, and execution state. Presentation components consume that store instead of independently interpreting raw transport frames.

Preserve unknown message payloads in the data layer and provide a bounded readable fallback in the UI. Do not lose historical content just because a specialized renderer is not available.

Render the active conversation using OMP's reconstructed message APIs, not every raw journal line in append order. Session journals contain branches, compaction, and other metadata. Paginate history and virtualize long lists; apply live updates to the same stable message identities without duplicating completed messages.

### Execution lifecycle

Distinguish process startup, ready, working, yielded/background-active, settled, interrupted, error, and disconnected states. A successful prompt acknowledgement is admission, not completion. A single `agent_end` is not necessarily a fully settled session. Correlate prompt results to request IDs and use OMP's settled signal for complete quiescence.

Dialog handling must already be active during extension startup, before awaiting protocol negotiation or declaring the conversation ready. The integration must not disable extension UI or automatically answer approvals to avoid startup waits.

Drain stdout continuously, including during shutdown. Handle the negotiated transport framing and limits through the supported client rather than implementing an ad hoc JSONL decoder in React.

On process failure, retain the visible transcript, mark connection and pending operations accurately, and offer an explicit reconnect/resume action. Never automatically resubmit an unanswered prompt after reconnect, because its tools may already have produced side effects.

## 6. Right pane: browser and viewer

### Tree mode

Display the session workspace roots and expand directories lazily. File selection opens the viewer. Filesystem changes refresh affected directory listings and invalidate the selected file's preview as needed.

Resolve filesystem access in Rust. Follow explicit workspace permissions, handle symlinks by resolved target, and do not silently grant access to unrelated paths through relative-path traversal. A recorded session operation outside approved roots may be listed in Recent, but opening it requires an explicit access grant.

### Recent mode

Derive a session-scoped list from recorded, successful local file operations whose paths are identified reliably. Reconstruct it when reopening a session, then update it as live operations complete. Use the selected conversation's active branch so files exclusive to abandoned branches do not appear as current work.

Each entry contains a resolved path, latest operation time, and read/created/edited badges supported by the recorded operation. A write is labeled created only when the record establishes creation; otherwise label it written/edited without guessing.

Normalize relative paths against the operation's recorded working directory. Deduplicate existing files by canonical path; for unavailable paths retain the normalized absolute path. Order by most recent qualifying operation, with deterministic journal/event order for ties. Failed calls do not count as successful activity. Keep deleted, moved, or unavailable files visible with an appropriate status; do not imply that an unavailable path is viewable.

Only count actual local files. Directory reads, network URLs, and internal OMP URI schemes are not ordinary workspace files. Do not infer file access from arbitrary shell command text, unstructured prose, or a directory listing. Compaction or missing historical tool detail may limit recoverable activity; disclose that limitation rather than claiming complete filesystem auditing.

Changing Tree/Recent mode preserves the currently open file. Opening a file in the viewer alone does not add it to this OMP-activity list.

### Primary viewers

| Format | Behavior |
| --- | --- |
| Plain text and source | Read-only selectable text, syntax highlighting where supported, explicit unsupported-encoding/binary state |
| Markdown | Rendered view plus source toggle; sanitized output and controlled links/resources |
| HTML | Sandboxed rendered view plus source toggle; scripts and external network access disabled by default |
| PDF | PDF.js viewer with page navigation, zoom, search, and selectable text where the document contains a text layer |

Load preview content on demand. Apply format-appropriate size limits and show explicit too-large, loading, malformed, encrypted, permission-denied, or unavailable states. Do not read every file in full just to populate the tree or Recent list. Cancel or discard stale preview results if selection changes during loading.

HTML and rendered Markdown never receive the privileged application bridge. Broker allowed local resources through controlled backend access. Explicit links to external content open through a restricted OS-opening command rather than granting previews ambient network or shell access.

### Secondary formats

Word, PowerPoint, and Excel receive file metadata and an explicit Open read-only copy action initially. The backend validates an allowed document type and materializes a bounded private snapshot from the capability-opened descriptor before OS handoff. It never dispatches executable/launcher files or hands a mutable workspace pathname to the OS. Copies are for viewing, not editing the original, and have a 16-copy/256 MiB cache budget with application-owned cleanup. Do not display container bytes as text or pretend embedded Office support exists. Embedded Office-format viewing is a separate capability requiring its own approved design.

## 7. Settings and options

Keep application presentation preferences separate from OMP configuration. App preferences include pane geometry and viewer display choices, not copies of OMP credentials or session history.

Use supported RPC commands for session controls such as model and thinking level. Use `omp config list --json`, `set`, and `reset` for ordinary non-credential persistent settings, executed under the same profile and project context as the selected conversation.

Label whether a setting is session-only, saved globally, or overridden by another layer. Ordinary OMP config setters write global settings, not arbitrary project settings. Do not present a global write as a project-local edit.

Use OMP-provided type information and backend validation. The documented list response exposes value, type, and description; do not assume it supplies every panel editor or conditional UI rule. Common controls can be explicitly mapped while advanced registered settings remain searchable and editable with validation feedback.

Respect credential redaction, including classification of unset credential fields. Do not routinely use the single-key getter to prefill secret controls. Do not mirror the auth store or put credentials in frontend persistent storage. Credential entry is transient and masked. Its dedicated backend operation runs a short-lived, explicit-only OMP settings helper and sends the replacement through private RPC input, never argv or environment. The trusted helper uses the public SDK registry setter and flush; the main conversation's extensions and approval policies remain intact.

## 8. Security and distribution

Expose typed, narrow backend commands for session actions, approved file reads, configuration changes, and restricted external opening. The frontend must not receive arbitrary shell execution or unrestricted filesystem APIs.

Ship a pinned, compatible OMP executable as a Tauri sidecar. Development may explicitly select the installed executable. Display the effective backend version and surface incompatibility before accepting work; do not silently substitute a different backend or runtime.

The installed CLI observed during design was OMP 18.14.0. That is a compatibility reference, not evidence that a packaged sidecar has been tested. Validate the bundled executable and RPC client together before choosing a release pin.

Preserve OMP's own profile, auth, and session discovery conventions. Bundling does not mean creating a disconnected copy of the user's OMP data.

For macOS distribution, sign and notarize the app and nested executables correctly. OMP's Bun-based binary has documented JIT/native-library entitlement requirements. A successful unsigned development launch does not prove that the signed bundle can run tools. Verify launch and actual tool use under the final distribution signature.

## 9. Known OMP boundaries

- Terminal-only extension components do not automatically transfer to RPC.
- Plain `rpc-ui` supports extension and tool dialogs. Do not use `--no-ui` to hide a terminal: it disables the extension UI path used by approvals.
- MCP authentication challenges currently do not have a full RPC UI handler. Report this limitation and provide an explicit terminal-auth setup instruction where applicable; do not claim complete in-app MCP authentication.
- `rpc-ui` disables PTY-based bash by default. Do not claim interactive-terminal parity.
- Provider login has documented RPC restrictions; do not imply every provider authentication flow works in-app.
- Historical Recent coverage is bounded by reliably recorded file operations, not full filesystem auditing.

## 10. Acceptance and verification

The initial implementation must demonstrate all of the following on the actual macOS Tauri surface:

1. Start with existing OMP data and populate the session pane without manual import or a model request per listed session.
2. Display current and legacy session metadata, tolerate a partially appended tail, and refresh when an external session is added or changed.
3. Select a session, reconstruct the correct active conversation, and display its project and workspace roots.
4. Send a real prompt, stream the response, render a real tool operation, answer a question/approval, stop a run, and reopen the persisted conversation.
5. Distinguish background-active/yielded work from a settled session; reject stale events after a session transition.
6. Protect active work with confirmation when switching sessions. Reflect authoritative identity/path changes, including OMP's concurrent-writer sibling behavior.
7. Expand the file tree lazily and open a selected file without changing sessions.
8. Reconstruct and live-update Recent from successful recorded file activity, deduplicate paths, and keep viewer-only opens out of the list.
9. Display text/source, rendered Markdown, sandboxed HTML, and PDF. Exercise PDF navigation/search and unavailable/too-large/malformed states. Verify that untrusted preview content cannot call the privileged bridge or run scripts.
10. Show explicit external-opening behavior for Office documents without claiming embedded rendering.
11. Change a non-secret persistent OMP setting, show its scope/override state, and verify the effective value after restart. Exercise session-only controls without incorrectly persisting them.
12. Launch the bundled OMP executable from the packaged app and exercise a real tool operation. Before distribution, repeat this under the final macOS signature.

Use focused behavior tests for uncertain boundaries: session metadata formats, branch-aware Recent derivation, lifecycle transitions, stale events, path permissions, and preview isolation. Mock rendering tests alone are not runtime proof. Use browser-level inspection where possible for the frontend and launch the actual Tauri app for native process/filesystem integration.

This specification defines acceptance, not a substitute for runtime evidence. Record observed verification in the user documentation; do not claim signed-distribution acceptance without exercising the final signed application.

## 11. Delivery order and next gate

Implementation order follows the integration dependencies:

1. Tauri-to-OMP process/RPC connection and one real conversation loop.
2. Session discovery, selection, reconstructed history, and ownership/lifecycle behavior.
3. Minimal conversation renderer with real dialogs and settings controls.
4. Workspace tree, branch-aware Recent, and the primary viewers.
5. End-to-end packaged-app verification and distribution signing checks.

These are implementation slices, not permission to omit any initial acceptance criteria from the completed deliverable. Do not add Office conversion services, terminal emulation, remote collaboration, or an editor without a separate scope decision.

After the user reviews this written specification, prepare an implementation plan. Do not scaffold the application or write implementation code before that review gate.

## 12. Evidence consulted

- [OMP RPC reference](omp://rpc.md): structured protocol, history, dialogs, lifecycle, clients, and limitations.
- [OMP session storage](omp://session.md): storage roots, title slots, branch model, persistence, and process leases.
- [OMP session listing and switching](omp://session-switching-and-recent-listing.md): discovery, metadata, and project-context switching.
- [OMP settings](omp://settings.md): scopes, CLI commands, redaction, and live reload.
- [OMP macOS signing](omp://macos-signing-notarization.md): executable entitlements and final-signature runtime requirements.
- [Tauri architecture](https://v2.tauri.app/concept/architecture/): webview frontend and Rust backend.

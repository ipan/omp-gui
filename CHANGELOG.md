# Changelog

## Unreleased

### Added

- Tauri 2 desktop frontend with session browser, structured conversation, and file browser/viewer panes.
- Automatic discovery of OMP sessions across projects, profiles, XDG locations, and registered custom paths, without importing or rewriting journals.
- Startup-safe OMP RPC integration, streamed messages/tool activity, real questions/approvals, stop/reconnect, and session model/thinking controls.
- Tree and branch-aware Recent modes with capability-scoped filesystem access and revocable preview handles.
- Read-only text/source, isolated Markdown/HTML, and PDF page/zoom/search/text-layer viewers; Office formats use explicit external read-only copies.
- Scoped OMP settings UI and separate persisted presentation preferences. Credentials use a trusted short-lived SDK helper and private RPC input rather than subprocess arguments.
- Release-pinned OMP executable fetching with checksums, vendored matching Rust client, and macOS signing/notarization tooling.
- Added slash-command and workspace-file composer suggestions, fresh sessions from chosen folders, conversation-wide completed-output collapse, and metadata-first file selection with double-click preview and Back navigation.

### Corrected during integration

- Accepted the bundled CLI's actual `omp/18.14.0` version output while retaining exact-version enforcement.
- Kept distinct live transcript IDs separate even when timestamps/content collide; disclosed sibling-journal identity changes during initial resume.
- Preserved catalog watchers after cancelled scope changes; reconnect uses the active runtime profile without overwriting discovery preferences.
- Matched active sessions by unique identity when macOS path aliases differ, scoped to the profile request that produced the catalog; exact paths remain preferred.
- Resolved relative conversation file paths against the session's actual working directory.
- Bounded pane layout to the native viewport so the composer remains visible and panes scroll independently.
- Replaced mutable-path OS opening with vetted private snapshots; executable/launcher dispatch is refused.
- Classified unset credentials as credentials, removed secret argv exposure, and retained masked transient entry.
- Used explicit PDF text readers instead of assuming browser support for stream async iteration; text search cancels replaced reads.
- Queued prompt commands through the typed SDK API rather than the host-reply enum; completed locally handled commands without leaving the composer stuck.
- Retained freeform edit arguments when execution-progress events omit them, and preserved explicit default-profile identity across reconnects.
- Applied native-addon entitlements to local ad-hoc sidecars as well as Developer ID builds; full CLI startup now catches failures hidden by `--version`.
- Excluded nested Git worktrees and dependency trees from root-level Vitest discovery.
- Declared and granted the folder-picker, fresh-folder-session, and file-metadata bridge commands so Tauri ACL checks no longer reject those actions.
- Let Tree and Recent fill the file pane, keep metadata at the bottom, and remove the obsolete browser/preview height slider.
- Collapsed harness messages with the completed-output control, respected hidden custom/hook messages, and omitted advisor-cost bookkeeping.
- Grouped tools and harness messages into one collapsed activity section per user request, with live running/failure counts and no empty tool-only OMP headers; conversation text remains outside the group.
- Added a session-local Auto approve control using acknowledged live OMP policy overrides, without bypassing explicit tool/user prompt or deny policies.
- Added a session USD total in the shared application header from native usage stats, with estimate/billing caveats and stale-session response isolation.
- Added local charts beneath numeric assistant tables, preserving the source table, excluding summary rows from bars, and deferring unfinished streaming tables without enabling raw SVG or remote resources.
- Moved runtime diagnostics into a separate session-scoped drawer with repeated-event counts, receipt times, and warning badges; errors and requested actions remain inline, independent of Tool activity.
- Consolidated branding/version and session information into one compact header above all panes, removing redundant pane headers; moved Settings into the native macOS application menu with Command-comma and preserved standard menu roles.
- Classified extension failures and dropped RPC events as inline error notices rather than hidden informational diagnostics, preserving extension/event context and disclosing potentially incomplete updates without falsely aborting the session.

### Verification boundaries

- Native acceptance and behavioral checks are recorded in README after execution; a build alone does not prove UI behavior.
- Initial target is Apple Silicon macOS. Intel, Windows/Linux, embedded Office conversion, OCR, and unsupported OMP RPC authentication flows are not claimed as exercised capabilities.
- Developer ID signing/notarization requires actual Apple credentials and a real tool run under the final signed bundle. Local ad-hoc builds are not notarized releases.

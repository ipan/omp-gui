# OMP GUI

A Tauri desktop frontend for existing OMP conversations. The terminal conversation is replaced by a React interface; OMP runs as a bundled subprocess over its structured RPC protocol.

## Workspace

- **Above the panes:** one compact 64px header contains OMP branding/version, session title/path, runtime profile, status, and estimated USD cost. Long metadata is ellipsized with the full value available on hover.
- **Left:** automatically discovered sessions, metadata search, and project filtering, without a duplicate branding/settings block.
- **Center:** streamed messages, Markdown/code, tool calls/results, thinking display, questions, approvals, interruption, and explicit reconnect. Model and thinking controls affect the selected session, not global defaults.
- **Right:** a full-height lazy workspace tree or session-scoped Recent list. Single-click shows metadata at the bottom; double-click opens the full-pane read-only viewer, and Back restores the browser.

On macOS, open **OMP GUI → Settings…** in the application menu, or press **⌘,**. Native menu selection opens the existing Settings dialog in the main window and preserves standard About/Services/Hide/Quit, Edit, and Window menu behavior.

Recent contains reliably recorded successful OMP file reads/writes/edits on the active conversation branch. It is not OS modification-time sorting or complete filesystem auditing; arbitrary shell commands and unavailable historical tool details cannot establish file activity.

Tool calls/results and harness messages share one collapsed **Tool activity** section per user request. Its summary keeps running/failure counts visible; open the group to inspect individual tools, or use **Expand completed output** for all groups. **Show thinking** reveals reasoning blocks already returned by OMP; the separate thinking-level selector changes reasoning effort.

**Runtime activity** is a separate, initially closed drawer in the conversation toolbar, not a series of transcript cards. It keeps the latest 30 runtime events, groups identical repeats, shows local receipt times and a warning badge, and closes on Escape, an outside click, or a session change. Errors and requested links remain visible inline; approval/question dialogs are unchanged. Extension failures and dropped RPC events are explicitly classified as errors, with source context and an incomplete-updates warning for dropped events; these notices do not invent a session abort or replay work. Tool activity and its expand/collapse control remain independent of runtime diagnostics.

Numeric Markdown tables in assistant replies also get local, theme-aware bar charts beneath the table when category labels and measurements are unambiguous. Total/summary rows stay out of the bars and remain visible as chart notes. Missing values are not treated as zero, mixed-unit columns are not compared on one scale, and tables over 100 body rows or 12 columns remain tables without truncation. A still-streaming tail table is charted only after it closes or the message ends. Charts use fixed SVG primitives and literal labels; this does not enable arbitrary SVG, scripts, or remote images, and makes no extra model/vendor request.

The shared application header displays **Session cost (estimate)** in USD from OMP's native `get_session_stats` aggregate, including reported subagent usage. OMP prefers provider-reported charges where supplied and otherwise uses token-price estimates, but does not tag their provenance in the aggregate. This is the active transcript/branch total, not a guaranteed lifetime invoice; OAuth/subscription billing may differ. Credit/ACU meters are not converted to dollars, and account quota APIs do not identify this GUI session's exact billed cost.

## File viewers

| Format | Behavior |
| --- | --- |
| Text/source | Selectable read-only text; common-language highlighting; UTF-8 and BOM UTF-16 |
| Markdown | Rendered/source views in an isolated preview |
| HTML | Rendered/source views; scripts, automatic navigation, and remote resources removed |
| PDF | On-demand PDF.js viewer with pages, zoom, embedded-text search, and selectable text layers |
| Word, PowerPoint, Excel | File metadata and an explicit **Open read-only copy** action |

Text/markup previews are limited to 4 MiB and PDFs to 128 MiB. Scanned PDFs do not gain OCR; encrypted PDFs have an explicit unavailable/external-copy state. Local raster images can be brokered into markup previews only within their approved workspace root. SVG, active embeds, and remote assets are not embedded.

External viewing opens a validated private **snapshot**, not the mutable workspace pathname. Only supported document types are eligible; executable/launcher content is rejected. Copies have read-only file permissions, a 16-copy/256 MiB cache budget, and application-owned cleanup. They are for viewing, not editing the original. A crash can leave bounded private cache remnants; do not delete unrelated files when cleaning the app cache.

## Settings and credentials

Ordinary persistent settings use `omp config`; writes are explicitly global, and project overrides are shown separately. Runtime model/thinking selections remain session-scoped. Pane geometry, browser mode, profile/root selection, and thinking visibility are stored in the app's own preferences, not in a second OMP configuration store.

**Auto approve**, beside Show thinking, changes ordinary tier-based approval for the running session only; it is not saved globally. OMP still enforces explicit tool/user prompt and deny policies. It does not answer questions or pending consent dialogs. Turning it off restores the startup conservative mode, or `always-ask` if the process started in `yolo`; changes apply to subsequent decisions, not already executing calls.

Credential values are never prefilled. Configured values are redacted, and unset credential fields are still classified and masked. Credential updates use an isolated, short-lived OMP process with a trusted SDK extension and a one-shot private RPC input response. The replacement does not enter argv, environment variables, logs, or frontend persistent storage. The helper uses OMP's registry validation and persistence; it does not rewrite OMP's stores itself.

Normal conversations retain the selected profile's extensions and tool-approval policy. Autonomous development of this app does **not** turn off OMP approvals. Session switching requires an in-app confirmation if it would interrupt active work. OMP remains the only writer of its journals and manages concurrent-writer sibling sessions; the GUI follows and discloses authoritative identity changes.

## Build

Development prerequisites: macOS build tools, Rust via rustup, asdf with its Node.js plugin, and GitHub CLI access to the public OMP release. This repository pins Node 24.22.2 and Rust 1.98.0. Node/Rust/GitHub CLI are build prerequisites, not dependencies of the distributed app.

```sh
asdf install
asdf exec npm ci
asdf exec npm run fetch:omp
asdf exec npm run tauri -- dev
```

The fetch script verifies the architecture-specific SHA-256 of OMP 18.14.0 before installing the sidecar. The Rust client is vendored from the matching source revision with narrow early-event startup and caller-correlated command-queue patches; see `vendor/omp-rpc/UPSTREAM`. Never replace the sidecar with an arbitrary version or rely on PATH in a packaged build.

Build and install the standalone application in `~/Applications`:

```sh
asdf exec npm run build:install
open "$HOME/Applications/OMP GUI.app"
```

This macOS-only command verifies or fetches the pinned OMP sidecar, builds the app bundle, stages a metadata-preserving copy, and replaces `~/Applications/OMP GUI.app`. The old installation stays in place if the build or staging copy fails; a failed final move restores it. `npm run build` remains the frontend-only build used by Tauri.

The app uses existing OMP data rather than importing credentials or conversations into a separate store. The usual session root is `~/.omp/agent/sessions`; named profiles, configured agent roots, XDG paths, and explicit session roots are respected. The GUI and terminal can share storage, but continuing a journal already owned by another OMP process can create a sibling conversation under OMP's ownership rules.

## Verification

```sh
asdf exec npm run build
asdf exec npm test
cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path vendor/omp-rpc/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --test credential_pipe -- --ignored
```

Final local checks on 2026-10-31: 44 frontend tests, 59 native tests, 63 vendored SDK tests, and the separately invoked real-sidecar credential test passed. One native and two SDK tests remain opt-in in the ordinary suites. The minified production build succeeds with Vite's existing 500 kB chunk-size advisory.

On 2026-11-01, 130 frontend tests and 68 native tests passed (one real-credential test remains opt-in). Chromium smoke checks with mocked IPC exercised grouped tools, numeric-table graphs, live USD updates, stale-session response isolation, and the Auto approve control without answering required consent dialogs. The chart fixture reproduced all 12 categories and Total: 94 from the reported example, including narrow-pane containment and streaming completion. Runtime drawer checks covered repeat grouping, actionable errors/links, session isolation, outside-click/Escape dismissal, and focus restoration; a separate smoke verified extension and dropped-frame failures remain inline while the session stays working. Shared-header checks verified long metadata at 1040×640 and, at 1440×960, reclaimed 103px above the transcript and 83px above session controls. A disposable native Tauri app imported the production menu implementation, inspected actual AppKit menu roles and Command-comma, selected Settings through NSMenu, and verified exclusive main-window event delivery and showing a hidden main window; the integrated React smoke verified that event opens one Settings dialog idempotently. Separate no-inference sidecar probes verified live approval policy overrides, explicit prompt/deny enforcement, conservative restoration, USD retrieval, and the Rust supervisor's fresh-session/control/usage flow. These checks do not claim a new full production macOS WebView or provider-billing acceptance run.

The explicit credential test uses the fetched real OMP sidecar with a disposable home/config root, no model request, and a non-secret fixture. It verifies persistence through private RPC and absence of the replacement in argv. Ordinary tests cover session formats/branches, stale events/dialogs, scoped file access, snapshots, encoding/ranges, markup isolation, and PDF text matching. Model-backed/native UI acceptance is separate from these tests; do not infer it from a successful build.

### Observed native acceptance — 2026-10-31

The actual macOS WebView and bundled OMP were exercised with disposable sessions/files and the configured provider, not a mock agent:

- Live text streaming, successful structured read/edit calls, one-shot tool approvals, an answered ask question, foreground interruption, cancel/confirm switching, competing-writer sibling identity, external session creation, and retained transcript after reopen.
- A real asynchronous shell job yielded with pending work, then drained and settled. Recent showed read/edit activity and excluded viewer-only navigation.
- Text, rendered Markdown/HTML, brokered local raster images, PDF pages/zoom/search/selectable text, and an OS-accepted read-only Office-copy handoff.
- UTF-16 decoding, over-limit text, malformed/encrypted PDFs, image-only PDF search/OCR boundary, out-of-root symlink denial, and a selected file disappearing without retaining stale contents.
- Global save/reset with project-override precedence, blank masked credential editors, actual model/thinking controls, backend-termination recovery, unchanged discovery preferences during reconnect, and persisted presentation fields in a fresh process. Original setting/model/presentation values were restored.

The automation host reported hidden WebViews. Acceptance used temporary native observation hooks, a timer-driven frame clock, and a test-only background-throttling override. These are not part of the production app. Native screenshots and programmatic controls were observed; physical keyboard/accessibility automation and production background scheduling were not certified. The credential write check used an isolated home, never a real user credential.

Initial platform verification targets macOS 26.7.1 on Apple Silicon. Windows/Linux and Intel macOS are not advertised as exercised.

The clean local ad-hoc package was built without acceptance hooks or scheduler overrides. Its nested/outer signatures passed strict verification; full bundled CLI startup and the actual bundled `read` tool successfully read a disposable fixture after signing. No shared OMP cache was changed to make signing work. Developer ID/notarized distribution remains unverified because no valid signing identity is installed.

## Distribution

```sh
asdf exec node scripts/release-macos.mjs --unsigned
```

This produces a local ad-hoc app, **not a notarized release**. Developer ID distribution requires `APPLE_SIGNING_IDENTITY` and an existing keychain profile named by `OMP_GUI_NOTARY_PROFILE`:

```sh
asdf exec node scripts/release-macos.mjs
```

The release script verifies upstream assets before signing and applies the required native-addon entitlements to the nested OMP executable in both local ad-hoc and Developer ID modes; the GUI does not receive those sidecar permissions. It verifies signatures and exercises full CLI startup with `--help`, since `--version` returns before native-addon loading. Signed distribution additionally notarizes, staples, and rebuilds the archive. Signing changes Mach-O bytes, so the upstream digest is not rechecked against the re-signed runtime executable. A real tool operation under the final Developer ID-signed app is still required before publishing; local ad-hoc checks do not certify that release.

## OMP compatibility boundaries

- Terminal-specific extension components do not become web components automatically.
- MCP authentication challenges and some provider login flows have documented RPC limitations; configure unsupported authentication through OMP's supported terminal workflow.
- RPC UI mode disables PTY bash by default; there is no embedded terminal emulator.
- File editing, OCR, embedded Office conversion, and remote collaboration are outside this design.

Design: [approved specification](docs/superpowers/specs/2026-10-31-omp-gui-design.md). Execution detail: [implementation plan](docs/superpowers/plans/2026-10-31-omp-gui.md).

# OMP GUI

A Tauri desktop frontend for existing OMP conversations. The terminal conversation is replaced by a React interface; OMP runs as a bundled subprocess over its structured RPC protocol.

## Workspace

- **Left:** automatically discovered sessions, metadata search, and project filtering. Profiles and custom session roots are selectable in Settings.
- **Center:** streamed messages, Markdown/code, tool calls/results, thinking display, questions, approvals, interruption, and explicit reconnect. Model and thinking controls affect the selected session, not global defaults.
- **Right:** a lazy workspace tree or session-scoped Recent list, with a read-only file viewer below.

Recent contains reliably recorded successful OMP file reads/writes/edits on the active conversation branch. It is not OS modification-time sorting or complete filesystem auditing; arbitrary shell commands and unavailable historical tool details cannot establish file activity.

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

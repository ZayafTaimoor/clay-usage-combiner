# Clay Desktop 0.3.0 · developer notes

This source started from Clay Desktop 0.2.0 (candidate 6). It adds Clay Drive (chat sync between PCs through your own private GitHub repository) plus the 0.3.0 features below. Releases are published at <https://github.com/ZayafTaimoor/clay-usage-combiner/releases>.

## New in 0.3.0

- **GPT usage-limit fallback.** Before each GPT/Codex turn, Clay asks the local gateway's free token-count endpoint whether any signed-in GPT credential can still serve the model.
  - If one can, the turn runs on GPT.
  - If every credential is exhausted (`usage_limit_reached`, `insufficient_quota`, a credit balance error), Clay says so with the reset time, switches the chat to **Claude Opus 5.5** and runs the turn there.
  - If the limit hits mid-turn before any output, the turn is retried once on Opus.
  - After a tool has run, nothing is replayed: Clay shows the notice and the next message goes to Opus.
  - Clay never buys credits or changes billing. Limited models show **Limit reached · resets HH:MM** in the model picker. Code: `desktop/assets/quota.mjs`, wired in `desktop.mjs`.
- **Per-chat Bypass.** **Ask before tools / ⚠ Bypass on** sits next to the composer. It is off for every new chat and after restart, requires confirmation, and shows a red badge while on. It applies only to the chat it was enabled in. It is never synced through Drive.
- **Effort sliders per provider.**
  - Claude: Low, Medium, High (default), Extra high, Max. Sent as the Agent SDK `effort` option.
  - GPT/Codex: Minimal, Low, Medium (default), High, Extra high. Sent as the gateway's `model(level)` suffix.
  - Levels are saved per model on this PC.
- **Live progress panel.** While a prompt runs, a 3–5 line panel at the side shows:
  - elapsed time
  - **Chunk n/N** from the agent's to-do list, with a bar
  - the current action
  - the last completed steps
  It fades out after completion.
- **In-app updates.**
  - Clay checks the latest GitHub release of this repository at startup and every 6 hours. You can also check from **Check for updates** in Connections or Ctrl K.
  - A release is accepted only if `latest.json` has a valid Ed25519 signature from the release key, and the downloaded installer matches its SHA-256.
  - **Restart to update** closes Clay, runs the installer silently, and reopens Clay. Your data folder (`%LOCALAPPDATA%\Clay\Installed`) is not touched.
- **Workspace.**
  - Ctrl K command palette and Ctrl Shift P project switcher.
  - Organize chats: local names, tags, pin, archive.
  - Markdown or print-to-PDF export.
  - Per-chat draft recovery and last-chat restore.
  - Resizable sidebar, focus mode (Ctrl Shift F), theme and reading-size controls, and an activity tray.
  - Reduced-motion support.

## Clay Drive setup

1. **App owner, once:** register a [GitHub App](https://github.com/settings/apps/new) with **Device Flow** enabled.
   - Permissions: **Contents: Read and write** and **Metadata: Read-only** only. Webhooks off.
   - Installable by any account.
   - Share only its public client ID (`Iv23…`). Never put a client secret or token in Clay.
2. **Each user, once:** create a **private**, non-fork repository named `clay-sync` with a README. Install the GitHub App on **only that repository**.
3. **On each PC:** open **Drive** and enter the public client ID. Sign in with GitHub's device code at `github.com/login/device`. The access token stays in Clay's server memory only.
4. Link a local project folder to a project key (for example `planning`), using the same key on every PC. Hostnames and paths are never used as identity.
5. Choose which chats to share. **Review** shows the exact text, flags likely secrets and lets you exclude chats. On another PC, **Continue here** opens the chat as a new local session. Your next message carries a bounded, clearly labelled text history.
   - Remote text is reference only: it never runs tools or grants approvals.
   - Conflicting edits keep both copies.
   - Checkpoints let you restore an older version as a copy.

Only plain chat text, roles, titles, optional handoff notes and the model preference are uploaded. Tool calls, attachments, credentials and session files stay local. GitHub keeps history; this is not end-to-end encryption. Use separate Windows profiles for different people.

## Building

- Tests (no network, isolated temp profiles):
  - `node --test desktop/drive.test.mjs desktop/quota.test.mjs desktop/updater.test.mjs`
  - `node --test desktop/preview.test.mjs desktop/ui.test.mjs` (needs a staged preview and Microsoft Edge)
  - `cargo test --release --target x86_64-pc-windows-msvc` in `desktop/`
- Preview: `python -I desktop/preview.py "<candidate 6 folder>"` stages `desktop/target/Clay-Drive-Next`.
- Release stage on candidate 6 with a new shell:
  1. `cargo build --release --locked --target x86_64-pc-windows-msvc`
  2. `python -I desktop/preview.py "<candidate 6>" desktop/target/x86_64-pc-windows-msvc/release/clay.exe desktop/target/Clay-<version>-stage`
  3. Build with `desktop/installer.py` (`build(stage, release/ClaySetup-<version>-x64.exe)`).
  `desktop/release.py` is the from-scratch path.
- Publishing an update:
  1. Bump `VERSION` in `desktop/assets/updater.mjs`, `installer.iss` and `Cargo.toml`.
  2. Build the installer.
  3. Run `node desktop/sign-release.mjs release/ClaySetup-<version>-x64.exe "notes"`. The private key lives outside the repository in `%LOCALAPPDATA%\Clay\release-key`.
  4. Run `gh release create v<version>` with the installer, `latest.json` and `latest.json.sig`.

## Known limits

- Clay cannot see OpenAI account balances directly. "Credits available" means the gateway can still route the model to one of your signed-in accounts.
- Live two-PC Drive validation needs two physical PCs and a registered GitHub App.

# Clay Desktop

**One desktop workspace for Claude and GPT / Codex.** Sign in with your own Claude and ChatGPT accounts, work in your local project folders, and let Clay keep you going when one provider's usage runs out.

**[Download Clay for Windows](https://github.com/ZayafTaimoor/clay-usage-combiner/releases/latest)** · [Website](https://zayaftaimoor.github.io/clay-usage-combiner/) · [Developer notes](CLAY-DRIVE.md)

## Features

- **Combined usage:** Claude and GPT / Codex models in one chat. Switch models with one click.
- **GPT limit fallback:** when your included GPT usage and any available GPT credits are used up, Clay tells you when the limit resets and moves the chat to **Claude Opus 5.5**. Clay never buys credits.
- **Effort sliders:** Claude (Low → Max) and GPT (Minimal → Extra high) each get their own reasoning levels.
- **Per-chat Bypass:** optionally let tools run without asking in one chat. It is off by default and shows a clear warning badge.
- **Live progress:** a small side panel shows the current chunk, action and elapsed time while a prompt runs.
- **Clay Drive:** continue chats on another PC through your own private GitHub repository.
- **Workspace:** command palette (Ctrl K), project switcher, pinned and tagged chats, export, focus mode and themes.
- **Signed in-app updates:** Clay checks this repository's releases and installs only updates signed by the release key.

## Install

1. Requirements: Windows 10 1809 or later (x64), [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/consumer/) (preinstalled on Windows 11), [Git for Windows](https://git-scm.com/download/win) and [Claude Code](https://docs.claude.com/en/docs/claude-code/setup).
2. Download `ClaySetup-<version>-x64.exe` from the [latest release](https://github.com/ZayafTaimoor/clay-usage-combiner/releases/latest) and run it. No administrator rights are needed; Clay installs to `%LOCALAPPDATA%\Programs\Clay`.
   - The installer is not code-signed yet, so Windows SmartScreen may warn you. Choose **More info → Run anyway** only if you downloaded it from this page.
   - You can compare its SHA-256 with `latest.json` in the release.
3. Open **Clay Desktop** from the Start menu or desktop.
4. In **Connections**:
   - Choose a trusted project folder.
   - Connect **Claude** and/or **GPT · ChatGPT / Codex**. Sign-in happens in your browser.
   - Click **Open workspace**.

### Updating

Clay checks for updates automatically. When one is available, a prompt appears in the bottom-left corner: **Download update → Restart to update**. You can also check from **Connections → Check for updates** or the Ctrl K palette. Your chats, accounts and settings stay in `%LOCALAPPDATA%\Clay\Installed` and are kept across updates.

### Uninstalling

Use **Settings → Apps → Clay Desktop → Uninstall**. To also remove your data, delete `%LOCALAPPDATA%\Clay` afterwards.

## Privacy and safety

- Provider sign-ins stay on your PC in Clay's private data folder.
- Coding tools run as you, not in a sandbox. Review tool requests, and use Bypass only in projects you trust.
- Clay Drive uploads only the chats you choose, as plain text, to **your own private** `clay-sync` repository.

## Building from source

See [CLAY-DRIVE.md](CLAY-DRIVE.md). Run the tests with `node --test desktop/*.test.mjs`. The shell is Rust (`desktop/src`). The local server and UI hooks live in `desktop/assets`.

## License

Clay includes a modified version of [CloudCLI UI](https://github.com/siteboon/claudecodeui) (© 2025–2026 Siteboon AI B.V. and contributors), licensed under AGPL-3.0-or-later. The installer bundles the corresponding source and third-party licenses in its `source` and `licenses` folders. Provider limits and terms apply to your Claude and OpenAI accounts.

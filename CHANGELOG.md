# Changelog

All notable changes to cc-wechat-remote will be documented here.

## [0.2.0] — 2026-06-13

### Added
- **合盖续航 / Lid-awake (macOS, optional)** — keep Claude Code tasks running with the laptop lid closed, then auto-restore so the Mac sleeps naturally when done. Plugs the hole where closing the lid kills WeChat notify/managed (the Mac + claude-to-im daemon both sleep).
  - New password `合盖续航on` / `合盖续航off`, handled by the `awake` role itself (decoupled from the WeChat `toggle` so it can be installed additively on machines that already run other hooks).
  - New `awake` role on `UserPromptSubmit`: handles the password above and, when enabled, spawns a per-session guardian that holds idle sleep via `caffeinate -dimsu -w <ClaudePID>` (bound to the Claude process, so it auto-cleans on crash/exit) and blocks lid-close sleep via `pmset disablesleep`. Multi-session ref-counting — only the last session to finish restores. Released on `Stop`.
  - One-time scoped sudoers authorization via `cc-wm.mjs awake-setup` / `awake-teardown`: a narrow `NOPASSWD: /usr/bin/pmset … disablesleep` rule, validated with `visudo -cf`, installed to `/etc/sudoers.d/cc-wm-awake`. Without it the feature degrades to idle-only (no lid control). Auth marker at `~/.claude-to-im/awake-authorized`.
  - Display blanked on lid close (`pmset displaysleepnow`) since `disablesleep` keeps the panel powered.
  - Optional WeChat status: pings when the lid actually closes ("still running") and when the task finishes and sleep is restored ("you can sleep now"). Degrades silently if WeChat isn't configured.
  - `install.mjs --check` now reports `AWAKE: AUTHORIZED | NOT_AUTHORIZED | N/A(non-mac)`; installer adds the `awake` hook and exposes `awake-setup` / `awake-teardown`.
- `hooks/lib.mjs` gained macOS power helpers: `setDisableSleep`, `lidClosed`, `displaySleepNow`, `resolveClaudePid`, `pidAlive`, `otherGuardiansAlive`, plus `awakeMode` / `awakeGuard` / `awakeAuthorized`.

### Notes
- Lid-awake is macOS-only for now (uses `caffeinate` / `pmset` / `ioreg`). Linux (`systemd-inhibit`) and Windows (`powercfg`) backends can follow the same cross-platform dispatch later.

## [0.1.0] — 2026-06-08

### Added
- Cross-platform (macOS / Linux / Windows) hook layer implemented in **Node.js** — no bash / jq / sed dependency. Hooks run via exec form `{"command":"node","args":["…/cc-wm.mjs","<role>"]}`, which the docs confirm works on every platform.
- `install.mjs` — cross-platform installer: `--check` (detect node / claude-to-im / WeChat / CA), `notify`, `managed`. Copies hooks to `~/.claude/hooks/`, backs up and merges `settings.json`, never double-adds.
- `hooks/lib.mjs` — shared helpers: paths (`os.tmpdir()` sentinels, `~/.claude-to-im/cc-wm-ask/` IPC), credential reading, `sendWeixin()`, conditional CA via self re-exec.
- `hooks/wx-notify.mjs` — CLI sender: `node wx-notify.mjs "text"`.
- `hooks/cc-wm.mjs` — single hook dispatcher: `toggle` / `choice` / `notify` / `stop` / `ask`.
- `skill.md` — installation wizard. Detects via `install.mjs --check`; when claude-to-im is missing, asks the user's permission first, then walks them step-by-step through install + WeChat QR login + daemon start (no bare "go to this URL" dead-ends).
- `docs/daemon-patch.md` — managed-mode daemon patch; IPC dir resolved via `os.homedir()` for daemon/hook parity across platforms.
- Notification hooks: AskUserQuestion, Notification, Stop (≥5 min tasks).
- Managed mode: PreToolUse blocking on **every** bash command (not just dangerous ones), with "全部放行" session unlock and 180s timeout fallback (default-mode prompt / bypass auto-allow).
- Per-session sentinel file pattern for zero-overhead when inactive.
- Bilingual README: `README.md` (Chinese, default) + `README_EN.md` (English), cross-linked via a top language bar.

### Notes
- Renamed from the earlier macOS-only bash prototype (`cc-wechat-managed`); this is the cross-platform Node rewrite.

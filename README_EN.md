<!-- lang-bar -->
[中文](README.md) · **English**

# cc-wechat-remote

Drive Claude Code from WeChat. Cross-platform: **macOS / Linux / Windows**.

You hand Claude Code a task, hit enter, and walk off to a meeting — or just close the laptop and head out. Partway there your phone buzzes: Claude has hit a fork and needs your call — can this command run, which option to pick. You reply 「准」 in WeChat and it carries on; you send a number and the choice is made. When the work is done, one more message tells you it has wrapped up. You never touched the keyboard.

cc-wechat-remote wires up that loop, in three parts:

- **Notify** — Claude pings your WeChat on choice prompts, permission requests, or when a long task (≥5 min) finishes.
- **Managed** — once on, every bash command goes to WeChat for approval, and you answer choice prompts right there. Away from the terminal, still in control.
- **Lid-awake** (macOS only) — start a long task, close the lid, and walk away; it keeps running, then auto-restores and lets the Mac sleep when done — plugging the hole where closing the lid kills the whole link.

The whole hook layer is implemented in **Node.js** (`node` is a dependency anyway), with no bash / jq / sed — so it runs on all three platforms.

```
Claude Code ──event──▶ cc-wm.mjs ──▶ wx-notify ──▶ WeChat (your phone)
                                                       │
                                                  you reply "准"
                                                       │
WeChat daemon ◀── managed-relay ◀──────────────────────┘
     │
     └──▶ write .ans ──▶ cc-wm.mjs ask unblocks ──▶ Claude Code continues/aborts
```

---

## Features

| Feature | Trigger | Password |
|---------|---------|----------|
| **Notify: choice prompt** | When Claude calls AskUserQuestion | `微信通知on` |
| **Notify: permission request** | When Claude asks to run a sensitive action | `微信通知on` |
| **Notify: long task done** | When a task finishes after ≥5 min | `微信通知on` |
| **Managed: approve commands** | Before every bash command | `微信托管on` |
| **Managed: answer choices** | Blocks on Claude's prompt, waits for you | `微信托管on` |
| **Lid-awake** (anti-sleep · macOS only) | Keep tasks running with the lid shut; auto-restore when done | `合盖续航on` |

> The passwords above (`微信通知on` etc.) are literal trigger strings the hook matches — type them exactly, in Chinese, regardless of your UI language.

---

## Screenshots

**📱 Real messages in WeChat** — lid-awake status, long-task completion, a choice prompt, a permission request, all pushed to your phone:

<p align="center">
  <img src="assets/wechat-demo.png" width="420" alt="Messages received in WeChat">
</p>

**Toggling it on** (just type the password in a CC session — transparent to Claude):

<img src="assets/enable-notify.png" width="660" alt="Enable WeChat notifications">

<img src="assets/enable-lidawake.png" width="660" alt="Enable lid-awake">

---

## Prerequisites

- **Node.js ≥ 20**
- **[claude-to-im](https://github.com/op7418/Claude-to-IM-skill)** installed and configured, so Claude Code is already bound to a WeChat account. This tool reuses that logged-in account — no extra QR scan.

> If you haven't set up claude-to-im yet, the installer wizard will **ask your permission first, then walk you through installing it and scanning the WeChat QR login step by step** — it won't just throw a link at you.

---

## Install

Send this to Claude Code (in any session):

```
请安装并配置这个 skill：https://github.com/FanxingTree/cc-wechat-remote

读取 skill.md，按照其中的向导步骤逐一执行。
```

Or via CC's skill install command:

```
npx skills add https://github.com/FanxingTree/cc-wechat-remote
```

Then type `/cc-wechat-remote` in CC to start the wizard.

**Manual install:**

```bash
git clone https://github.com/FanxingTree/cc-wechat-remote ~/.claude/skills/cc-wechat-remote
```

Then type `/cc-wechat-remote` in CC to start the wizard.

The wizard will:
1. Run `node install.mjs --check` to detect claude-to-im / the WeChat account / your Node version
2. If not set up, ask your permission and then guide you through installing claude-to-im and scanning the QR login
3. Ask which mode you want (notify only / notify + managed)
4. Run `node install.mjs <mode>`: copy hooks to `~/.claude/hooks/`, back up and merge `~/.claude/settings.json`
5. Send a test message to verify the link

**Or install directly, without the wizard:**

```bash
node ~/.claude/skills/cc-wechat-remote/install.mjs managed   # or notify
```

---

## Usage

After install, send a password in a Claude Code session to toggle state:

```
微信通知on      # enable WeChat push for this session
微信通知off     # disable
微信托管on      # enable managed mode (also enables notifications)
微信托管off     # back to notify-only
合盖续航on      # keep running with the lid closed (macOS; one-time setup)
合盖续航off     # disable, restore normal sleep
```

While managed mode waits, reply in WeChat: `准` to approve / `否` to deny / a number to answer a choice / `全部放行` to allow all remaining commands in this session.

Passwords are matched exactly and are transparent to Claude (they never enter the conversation).

> 💡 **New here?** Before your CC is dialed in (lots of commands not yet allowlisted), default permission mode fires frequent permission prompts — and once WeChat notify/managed is on, every one of them is pushed to WeChat and can flood you. **Get CC running smoothly and your common commands allowlisted before turning WeChat on**, or switch CC to `bypassPermissions` mode with your own custom prompts for sensitive actions, so only genuinely risky operations reach you.

---

## Uninstall

```bash
node ~/.claude/skills/cc-wechat-remote/install.mjs uninstall
```

Removes all of this tool's hooks from `~/.claude/settings.json` (backed up first) and deletes the three scripts under `~/.claude/hooks/`. Per-session sentinels live in the system temp dir and clear on reboot. If you enabled lid-awake, run `awake-teardown` once more to revoke the sudoers rule.

---

## Cross-platform notes

- **How hooks are invoked**: settings.json uses the exec form `"command":"node","args":["…/cc-wm.mjs","<role>"]`. The docs confirm this form is reliable on all three platforms (`node.exe` is a real binary).
- **Paths**: per-session sentinels live in `os.tmpdir()`; managed-mode IPC lives in `~/.claude-to-im/cc-wm-ask/` (located via `os.homedir()`, so the daemon and the hook agree).
- **Certificates**: on Windows / Linux, Node's fetch uses the system trust store by default, so no CA bundle is usually needed. Only if you hit a TLS error behind a corporate proxy / self-signed cert, export the root cert to PEM at `~/.claude-to-im/ca-bundle.pem` and the scripts will pick it up automatically. On macOS you can generate it with `security find-certificate`.

---

## Managed mode

Managed mode needs a small patch to the claude-to-im daemon so it can route your WeChat replies back to the waiting hook request. See [docs/daemon-patch.md](docs/daemon-patch.md).

**Notify mode needs no daemon patch** — it works right after the wizard finishes.

---

## Lid-awake (anti-sleep · optional · macOS only)

The biggest hole in remote managed mode: you kick off a long task, **close the lid and walk away** — the Mac sleeps, the claude-to-im daemon sleeps with it, and WeChat notify/managed both die. Lid-awake plugs that hole: **keep the task running with the lid shut, then auto-restore and let the Mac sleep when it's done.**

> ⚠️ **Lid-awake only keeps the machine from sleeping — it does not keep it online.** WeChat notify and managed both ride the network, so the machine must **stay connected** with the lid shut. 

```
合盖续航on      # enable for this session (macOS)
合盖续航off     # disable
```

**One-time setup** (silent ever after). Idle sleep is held by `caffeinate` (a process — auto-expires); blocking **lid-close** sleep needs the kernel-level `pmset disablesleep`, which requires one narrowly-scoped passwordless sudo rule. Run once in a terminal:

```bash
node ~/.claude/hooks/cc-wm.mjs awake-setup      # install (visudo-validated, only pmset disablesleep)
node ~/.claude/hooks/cc-wm.mjs awake-teardown   # revoke anytime, restore normal sleep
```

> It still works without authorizing, but then it can only block idle sleep, **not lid-close**.

**Why it can never strand the Mac awake:** on each turn it spawns a per-session guardian that runs `caffeinate -w <Claude PID>`, binding the keep-awake to the Claude process itself — when Claude exits (cleanly or by crashing) the sleep setting is restored automatically. Multiple sessions are ref-counted; only the last one to finish restores. Normal exit, crash, or force-quit — the switch always gets flipped back.

**WeChat status:** when lid-awake is active and you **actually close the lid**, it sends `💻 lid closed, task still running`; when the task finishes and it restores, `🔋 you can sleep now`. A menu-bar icon is invisible with the lid shut — your phone is the right place to tell you. (Works without WeChat too; it just won't message.)

> ⚠️ Running with the lid closed heats the machine and drains the battery in a bag — keep it ventilated, or use it on AC only.

---

## Known limitations

- **Concurrent sessions**: when multiple CC sessions wait at once, a WeChat reply without `#reqid` goes to the newest request. Keep one managed session at a time, or include the reqid shown in parentheses.
- **Managed asks per command**: once managed mode is on, every bash command in the session is sent to WeChat. Reply `全部放行` to allow all remaining commands and stop the per-command prompts. On a bypass-mode machine, when managed is **off**, ordinary commands run automatically as usual — no interference.
- **While managed mode waits**: the terminal shows no picker — this is the "away from keyboard" mode. On timeout (180s default) it falls back to the local permission flow (default-mode prompt / bypass auto-allow).
- **Depends on claude-to-im**: hooks read credentials from `~/.claude-to-im/data/`; the claude-to-im daemon must stay running.

---

## File layout

```
install.mjs        cross-platform installer: node install.mjs [--check|notify|managed]
hooks/
  lib.mjs          shared lib: paths, credential reading, sendWeixin, CA handling (no external commands)
  wx-notify.mjs    CLI sender: node wx-notify.mjs "text"
  cc-wm.mjs        hook dispatcher: node cc-wm.mjs <toggle|choice|notify|stop|ask|awake>
                   lid-awake also: awake-setup / awake-teardown (manual terminal auth), awake-guardian (internal)
docs/
  daemon-patch.md  daemon-side patch for managed mode
```

---

## License

MIT

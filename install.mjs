#!/usr/bin/env node
// install.mjs — cc-wechat-remote 跨平台安装器（macOS / Linux / Windows）
// 用法：
//   node install.mjs --check     检测 node 版本 / claude-to-im 微信账号 / CA bundle
//   node install.mjs notify      安装「仅通知」hooks
//   node install.mjs managed     安装「通知 + 托管」hooks
// 无任何外部命令依赖；自动备份 settings.json，且不重复添加已存在的 hook。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_HOOKS = path.join(HERE, 'hooks');
const DST_HOOKS = path.join(HOME, '.claude', 'hooks');
const SETTINGS = path.join(HOME, '.claude', 'settings.json');
const DATA = path.join(HOME, '.claude-to-im', 'data');
const CA = path.join(HOME, '.claude-to-im', 'ca-bundle.pem');
const CCWM = path.join(DST_HOOKS, 'cc-wm.mjs');

const arg = process.argv[2] || 'notify';

// ── 检测模式 ───────────────────────────────────────────────────────────────
if (arg === '--check' || arg === 'check') {
  const major = parseInt(process.versions.node.split('.')[0], 10);
  console.log('NODE_VERSION: ' + process.versions.node + (major >= 20 ? ' (OK)' : ' (需要 >= 20)'));
  let linked = 'MISSING';
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA, 'weixin-accounts.json'), 'utf8'));
    const accts = Array.isArray(raw) ? raw : (raw.accounts || []);
    linked = accts.some((a) => a && a.token && a.enabled !== false) ? 'LINKED' : 'NO_ACCOUNT';
  } catch { linked = 'MISSING'; }
  console.log('WEIXIN: ' + linked);
  console.log('CA_BUNDLE: ' + (fs.existsSync(CA) ? 'CA_OK' : 'CA_MISSING'));
  const awakeAuth = path.join(HOME, '.claude-to-im', 'awake-authorized');
  console.log('AWAKE: ' + (process.platform !== 'darwin' ? 'N/A(non-mac)' : (fs.existsSync(awakeAuth) ? 'AUTHORIZED' : 'NOT_AUTHORIZED')));
  console.log('PLATFORM: ' + process.platform);
  process.exit(0);
}

// ── 合盖续航：一次性授权的安装/卸载（委托给 cc-wm.mjs，交互式 sudo）──────────
if (arg === 'awake-setup' || arg === 'awake-teardown') {
  const target = fs.existsSync(CCWM) ? CCWM : path.join(SRC_HOOKS, 'cc-wm.mjs');
  const r = spawnSync(process.execPath, [target, arg], { stdio: 'inherit' });
  process.exit(r.status ?? 0);
}

// ── 卸载模式 ─────────────────────────────────────────────────────────────────
// 从 settings.json 摘掉本工具的所有 hook（先备份），再删除复制到 ~/.claude/hooks/ 的三个脚本。
if (arg === 'uninstall' || arg === 'remove') {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { s = {}; }
  let removed = 0;
  if (s.hooks && typeof s.hooks === 'object') {
    for (const event of Object.keys(s.hooks)) {
      if (!Array.isArray(s.hooks[event])) continue;
      const kept = s.hooks[event].filter((entry) => {
        const ours = (entry.hooks || []).some((h) =>
          (h.args || []).some((x) => String(x).includes('cc-wm.mjs')));
        if (ours) removed++;
        return !ours;
      });
      if (kept.length) s.hooks[event] = kept; else delete s.hooks[event];
    }
  }
  if (removed) {
    const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    const bak = SETTINGS + '.bak-' + stamp;
    fs.copyFileSync(SETTINGS, bak);
    console.log('✅ 已备份 settings.json → ' + bak);
    fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n');
    console.log(`✅ 已从 settings.json 移除 ${removed} 个 cc-wm hook。`);
  } else {
    console.log('ℹ️  settings.json 里没有 cc-wm 的 hook，无需移除。');
  }
  let filesGone = 0;
  for (const f of ['lib.mjs', 'wx-notify.mjs', 'cc-wm.mjs']) {
    const p = path.join(DST_HOOKS, f);
    try { if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); filesGone++; } } catch {}
  }
  if (filesGone) console.log(`✅ 已删除 ${filesGone} 个 hook 脚本（${DST_HOOKS}）。`);
  console.log('\n卸载完成。每会话哨兵在系统临时目录、重启即清，无需处理。');
  if (process.platform === 'darwin' && fs.existsSync(path.join(HOME, '.claude-to-im', 'awake-authorized'))) {
    console.log('注意：合盖续航的 sudoers 授权仍在。要一并撤销，运行：');
    console.log('  node "' + path.join(HERE, 'install.mjs') + '" awake-teardown');
  }
  process.exit(0);
}

const MODE = (arg === 'managed') ? 'managed' : 'notify';

// ── 1. 复制 hook 脚本到 ~/.claude/hooks/ ──────────────────────────────────
fs.mkdirSync(DST_HOOKS, { recursive: true });
for (const f of ['lib.mjs', 'wx-notify.mjs', 'cc-wm.mjs']) {
  fs.copyFileSync(path.join(SRC_HOOKS, f), path.join(DST_HOOKS, f));
}
console.log('✅ 已复制 hook 脚本到 ' + DST_HOOKS);

// ── 2. 合并 settings.json ─────────────────────────────────────────────────
let s = {};
try { s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { s = {}; }
if (!s.hooks) s.hooks = {};

function hasHook(event, role) {
  for (const entry of (s.hooks[event] || [])) {
    for (const h of (entry.hooks || [])) {
      const a = h.args || [];
      if (a.some((x) => String(x).includes('cc-wm.mjs')) && a.includes(role)) return true;
    }
  }
  return false;
}

function addHook(event, matcher, role, timeout, statusMessage) {
  if (!s.hooks[event]) s.hooks[event] = [];
  const h = { type: 'command', command: 'node', args: [CCWM, role], timeout };
  if (statusMessage) h.statusMessage = statusMessage;
  const entry = { hooks: [h] };
  if (matcher) entry.matcher = matcher;
  s.hooks[event].push(entry);
}

const want = [
  ['UserPromptSubmit', null, 'toggle', 5, '微信开关：通知/托管'],
  ['UserPromptSubmit', null, 'awake', 5, null],
  ['PreToolUse', 'AskUserQuestion', 'choice', 12, null],
  ['Notification', null, 'notify', 12, null],
  ['Stop', null, 'stop', 12, null],
];
if (MODE === 'managed') want.push(['PreToolUse', 'Bash|AskUserQuestion', 'ask', 200, null]);

const added = [];
for (const [event, matcher, role, timeout, sm] of want) {
  if (!hasHook(event, role)) { addHook(event, matcher, role, timeout, sm); added.push(`${event}/${role}`); }
}

if (!added.length) {
  console.log('ℹ️  所有 hook 已存在，无需重复添加。');
} else {
  if (fs.existsSync(SETTINGS)) {
    const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    const bak = SETTINGS + '.bak-' + stamp;
    fs.copyFileSync(SETTINGS, bak);
    console.log('✅ 已备份 settings.json → ' + bak);
  }
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n');
  console.log(`✅ settings.json 已更新，新增 ${added.length} 个 hook：`);
  for (const a of added) console.log('   + ' + a);
}

console.log('\n模式：' + MODE);
console.log('完成。在 CC 会话里输入「微信通知on」开启推送' + (MODE === 'managed' ? '，「微信托管on」开启托管。' : '。'));
process.exit(0);

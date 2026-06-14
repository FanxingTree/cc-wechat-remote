// lib.mjs — cc-wechat-remote 共享库（跨平台：macOS / Linux / Windows）
// 不依赖任何外部命令（无 jq/sed/grep）；路径全部走 node 内置 API。
// Part of cc-wechat-remote: https://github.com/FanxingTree/cc-wechat-remote

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const HOME = os.homedir();
export const DATA = path.join(HOME, '.claude-to-im', 'data');
export const CA = path.join(HOME, '.claude-to-im', 'ca-bundle.pem');

// 每会话开关用的哨兵文件 → 放系统临时目录（重启即清，天然 per-session）。
export const sentinel = (name, sid) => path.join(os.tmpdir(), `claude-${name}-${sid}`);

// 托管 IPC（hook 与 daemon 之间）→ 放 ~/.claude-to-im 下的固定目录。
// 不用 os.tmpdir()，因为 daemon 与 CC 子进程的 TMPDIR 可能不一致；homedir 两边一定相同。
export const ASKDIR = path.join(HOME, '.claude-to-im', 'cc-wm-ask');

export const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
export const touch = (p) => { try { fs.writeFileSync(p, ''); } catch {} };
export const rm = (p) => { try { fs.rmSync(p, { force: true }); } catch {} };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 若存在自定义 CA（公司代理 / 自签证书）且尚未注入，则带上它重启当前主脚本。
// 必须在「读取 stdin 和任何网络请求」之前调用：此时 stdin 未被消费，子进程可继承读取。
export function ensureCa() {
  if (exists(CA) && !process.env.NODE_EXTRA_CA_CERTS && process.argv[1]) {
    const r = spawnSync(process.execPath, [process.argv[1], ...process.argv.slice(2)], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: CA },
      stdio: 'inherit',
    });
    process.exit(r.status ?? 0);
  }
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8')); }
  catch { return fallback; }
}

// 读 hook 的 stdin（JSON）。读不到则返回空对象。
export async function readStdin() {
  try {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

// 给当前微信账号发一条文本消息。成功返回 true，任何失败都吞掉返回 false（绝不抛错）。
export async function sendWeixin(text) {
  text = (text || '').toString().trim();
  if (!text) return false;
  try {
    const accountsRaw = readJson('weixin-accounts.json', []);
    const accounts = (Array.isArray(accountsRaw) ? accountsRaw : accountsRaw.accounts || [])
      .filter((a) => a && a.token && a.enabled !== false)
      .sort((a, b) =>
        String(b.lastLoginAt || b.updatedAt || '').localeCompare(String(a.lastLoginAt || a.updatedAt || '')));
    if (!accounts.length) return false;

    const acc = accounts[0];
    const botToken = acc.token;
    const baseUrl = (acc.baseUrl || 'https://ilinkai.weixin.qq.com').replace(/\/+$/, '');
    const accountId = acc.accountId;

    let toUserId = acc.userId || '';
    const bindings = readJson('bindings.json', {});
    const entries = Array.isArray(bindings) ? bindings : Object.values(bindings);
    for (const e of entries) {
      const v = e && e.value ? e.value : e;
      if (!v) continue;
      const cid = v.chatId || (e && e.key) || '';
      if (v.channelType !== 'weixin' && !cid.includes('weixin::')) continue;
      const i = cid.indexOf('weixin::');
      if (i < 0) continue;
      const rest = cid.slice(i + 8);
      const j = rest.indexOf('::');
      if (j < 0) continue;
      const peer = rest.slice(j + 2);
      if (peer) { toUserId = peer; break; }
    }
    if (!toUserId) return false;

    const tokens = readJson('weixin-context-tokens.json', {});
    const contextToken = tokens[`${accountId}::${toUserId}`] || '';

    const body = {
      msg: {
        from_user_id: '', to_user_id: toUserId,
        client_id: `cti-weixin-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        message_type: 2, message_state: 2,
        item_list: [{ type: 1, text_item: { text } }],
        context_token: contextToken || undefined,
      },
      base_info: { channel_version: 'cc-wechat-remote/1.0' },
    };

    const res = await fetch(`${baseUrl}/ilink/bot/sendmessage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        AuthorizationType: 'ilink_bot_token',
        Authorization: `Bearer ${botToken}`,
        'X-WECHAT-UIN': crypto.randomBytes(4).toString('base64'),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    await res.text().catch(() => {});
    return res.ok; // 只有 HTTP 2xx 才算成功；4xx/5xx（鉴权失败/限流等）返回 false，与函数注释一致
  } catch { return false; }
}

// ── 合盖续航（防睡）：仅 macOS 有意义 ────────────────────────────────────────
// 思路：caffeinate 挡闲置休眠（进程持有，自动失效，安全）；pmset disablesleep
// 挡合盖休眠（持久开关，必须有人扳回）。守护进程用 `caffeinate -w <ClaudePID>`
// 把命系在 Claude 进程上——Claude 一退（正常或崩溃）就触发还原，绝不卡死。

export const isDarwin = process.platform === 'darwin';

// 一次性 scoped sudoers 授权完成后由 awake-setup 写入的标记。
export const AWAKE_AUTH = path.join(HOME, '.claude-to-im', 'awake-authorized');
export const awakeAuthorized = () => exists(AWAKE_AUTH);

// 「合盖续航on」置位的模式开关（per-session）。
export const awakeMode = (sid) => sentinel('awakemode', sid);
// 守护进程登记：文件内容 = "<guardianPid> <claudePid>"。
export const awakeGuard = (sid) => sentinel('awakeguard', sid);

// 轻封装 spawnSync，永不抛错。
export function sh(cmd, args, opts = {}) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, ...opts });
    return { code: r.status ?? 1, out: (r.stdout || '').toString(), err: (r.stderr || '').toString() };
  } catch { return { code: 1, out: '', err: '' }; }
}

export function pidAlive(pid) {
  pid = parseInt(pid, 10);
  if (!pid || pid <= 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // EPERM=存在但无权限；ESRCH=不存在
}

// 从起始 pid 往上爬父进程链，找真正的 claude（Claude Code CLI）进程。
// hook 的父进程通常就是 claude，但中间可能隔了 shell；最多爬 12 层，找不到就回退。
export function resolveClaudePid(startPid) {
  let pid = parseInt(startPid, 10) || 0;
  for (let i = 0; i < 12 && pid > 1; i++) {
    const cmd = sh('ps', ['-o', 'command=', '-p', String(pid)]).out.trim();
    if (/claude/i.test(cmd) && !/cc-wm\.mjs/.test(cmd)) return pid; // 命中，且排除我们自己的 hook
    const ppid = parseInt(sh('ps', ['-o', 'ppid=', '-p', String(pid)]).out.trim(), 10);
    if (!ppid || ppid === pid) break;
    pid = ppid;
  }
  return parseInt(startPid, 10) || 0; // 兜底：起始 pid 通常就是 claude
}

// 合盖检测：ioreg 读 AppleClamshellState。true=已合盖。
export function lidClosed() {
  const { out } = sh('ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '4']);
  const m = out.match(/"AppleClamshellState"\s*=\s*(Yes|No)/i);
  return m ? /yes/i.test(m[1]) : false;
}

// 扳动合盖休眠开关：on=true → disablesleep 1（禁止合盖休眠）；false → 0（恢复正常）。
// 走 sudo -n（非交互），依赖一次性 scoped sudoers；成功返回 true。
export function setDisableSleep(on) {
  const { code } = sh('sudo', ['-n', '/usr/bin/pmset', '-a', 'disablesleep', on ? '1' : '0']);
  return code === 0;
}

// 合盖时主动熄屏（disablesleep 会让屏幕一直亮）。无需 root。
export function displaySleepNow() { sh('/usr/bin/pmset', ['displaysleepnow']); }

// 是否还有别的会话的守护进程活着（引用计数：归零才还原），顺手清理死登记。
export function otherGuardiansAlive(exceptSid) {
  try {
    const dir = os.tmpdir();
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith('claude-awakeguard-')) continue;
      if (f.slice('claude-awakeguard-'.length) === exceptSid) continue;
      const gpid = (fs.readFileSync(path.join(dir, f), 'utf8').split(/\s+/)[0] || '').trim();
      if (pidAlive(gpid)) return true;
      try { fs.rmSync(path.join(dir, f), { force: true }); } catch {}
    }
  } catch {}
  return false;
}

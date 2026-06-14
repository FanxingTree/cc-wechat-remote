#!/usr/bin/env node
// cc-wm.mjs — cc-wechat-remote 的 hook 调度器（跨平台）
// 由 settings.json 以 exec form 调用：{"command":"node","args":[".../cc-wm.mjs","<role>"]}
//   role = toggle  口令开关（UserPromptSubmit）
//          choice  选择题通知（PreToolUse / AskUserQuestion，纯通知模式）
//          notify  权限请求通知（Notification）
//          stop    长任务完成通知（Stop，≥5 分钟）
//          ask     托管阻塞中继（PreToolUse / Bash|AskUserQuestion）
// Part of cc-wechat-remote: https://github.com/FanxingTree/cc-wechat-remote

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  ensureCa, readStdin, sendWeixin, sentinel, ASKDIR,
  exists, touch, rm, sleep,
  isDarwin, AWAKE_AUTH, awakeAuthorized, awakeGuard, awakeMode,
  resolveClaudePid, lidClosed, setDisableSleep, displaySleepNow,
  pidAlive, otherGuardiansAlive,
} from './lib.mjs';

const role = process.argv[2] || '';

// 合盖续航：一次性授权的安装/卸载（在终端手动运行，交互式 sudo；不读 stdin）。
if (role === 'awake-setup' || role === 'awake-teardown') {
  process.exit(await awakeSetup(role === 'awake-setup'));
}
// 合盖续航：守护进程（由 awake 角色 spawn 出来，长期运行；不读 stdin）。
if (role === 'awake-guardian') {
  ensureCa(); // 有自定义 CA 时带上它重启自身（在任何网络请求前）
  await runGuardian(process.argv[3], parseInt(process.argv[4], 10), process.argv[5] || 'claude');
  process.exit(0);
}

// 只有会发网络请求的角色才在读 stdin 前注入 CA 并可能重启（toggle 不发网络，跳过以免无谓重启）。
if (['choice', 'notify', 'stop', 'ask'].includes(role)) ensureCa();

const IN = await readStdin();
const sid = IN.session_id || 'default';
const cwd = IN.cwd || '';
const base = cwd ? path.basename(cwd) : 'claude';

const notifyOn = () => exists(sentinel('notify', sid));
const managedOn = () => exists(sentinel('managed', sid));
const write = (obj) => process.stdout.write(JSON.stringify(obj));

const TIMEOUT = parseInt(process.env.WX_ASK_TIMEOUT || '180', 10);

async function waitAns(ansf) {
  for (let i = 0; i < TIMEOUT; i++) {
    if (exists(ansf)) { try { return fs.readFileSync(ansf, 'utf8'); } catch { return ''; } }
    await sleep(1000);
  }
  return null; // 超时
}

const emit = (decision, reason) =>
  write({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });

switch (role) {

  // ── 口令开关：通知 / 托管 ────────────────────────────────────────────────
  case 'toggle': {
    const t = (IN.prompt || '').trim();
    const tl = t.toLowerCase(); // 中文不受影响，仅归一化 ON/Off 等
    const nf = sentinel('notify', sid);
    const mf = sentinel('managed', sid);
    const startf = sentinel('notify-start', sid);
    const ulf = sentinel('unlocked', sid);

    if (tl === '微信通知on') {
      touch(nf);
      write({ decision: 'block', reason: '📱 微信推送已开启（本会话：选择题/权限请求/≥5分钟长任务完成）。打「微信通知off」可关。' });
      break;
    }
    if (tl === '微信通知off') {
      rm(nf); rm(startf);
      write({ decision: 'block', reason: '🔕 微信推送已关闭' });
      break;
    }
    if (tl === '微信托管on') {
      touch(mf); touch(nf); rm(ulf);
      write({ decision: 'block', reason: '🤝 微信托管已开启（本会话）：每条 bash 命令、每道选择题都会发到微信等你回，超时（180s）自动退回本机。\n💡 嫌逐条批太烦？微信直接回「全部放行」，本会话后续命令一律放行。\n打「微信托管off」退回纯通知。' });
      break;
    }
    if (tl === '微信托管off') {
      rm(mf); rm(ulf);
      write({ decision: 'block', reason: '🤝 微信托管已关闭（退回纯通知）' });
      break;
    }
    // 合盖续航的口令由独立的 `awake` 角色处理（与微信 toggle 解耦，便于在已有别套 hook 的机器上additive 安装）。
    // 非口令：通知开着就记录本轮开始时间，供 Stop 计算时长
    if (exists(nf)) fs.writeFileSync(startf, String(Math.floor(Date.now() / 1000)));
    break;
  }

  // ── 合盖续航：口令开关 + 开工挂守护（UserPromptSubmit）──────────────────────
  case 'awake': {
    if (!isDarwin) break;
    const p = (IN.prompt || '').trim();
    if (p === '合盖续航on') {
      touch(awakeMode(sid));
      if (awakeAuthorized()) {
        write({ decision: 'block', reason: '💻 合盖续航已开启（本会话）：合盖也让任务跑完，跑完自动还原、机器自然睡。打「合盖续航off」可关。' });
      } else {
        write({ decision: 'block', reason: '💻 合盖续航已开启，但还差一次性授权才能控制合盖休眠。请在终端运行一次：\n  node ~/.claude/hooks/cc-wm.mjs awake-setup\n它只开放「sudo pmset disablesleep」这一条免密、用 visudo 校验。授权后即静默生效；未授权时只能挡闲置休眠、挡不住合盖。' });
      }
      break;
    }
    if (p === '合盖续航off') {
      rm(awakeMode(sid));
      releaseGuardian(sid);
      write({ decision: 'block', reason: '💤 合盖续航已关闭（本会话）' });
      break;
    }
    // 普通 prompt：已开启才挂守护
    if (!exists(awakeMode(sid))) break;
    if (['微信通知on', '微信通知off', '微信托管on', '微信托管off'].includes(p)) break; // 其它口令不触发引擎
    const gf = awakeGuard(sid);
    if (exists(gf)) {
      const gpid = parseInt((readFirst(gf)).split(/\s+/)[0] || '', 10);
      if (pidAlive(gpid)) break; // 已有守护在跑，去重
    }
    const claudePid = resolveClaudePid(process.ppid);
    if (!claudePid) break;
    const child = spawn(process.execPath, [process.argv[1], 'awake-guardian', sid, String(claudePid), base], {
      detached: true, stdio: 'ignore',
    });
    child.unref();
    break;
  }

  // ── 选择题通知（纯通知模式）──────────────────────────────────────────────
  case 'choice': {
    if (!notifyOn()) break;
    if (managedOn()) break; // 托管模式由 ask 角色阻塞处理
    const q = IN.tool_input?.questions?.[0]?.question || '需要你做个选择';
    const n = IN.tool_input?.questions?.length || 1;
    const sfx = n > 1 ? `（共 ${n} 题）` : '';
    await sendWeixin(`🔀 [${base}] 选择题${sfx}：${q}`);
    break;
  }

  // ── 权限请求通知 ──────────────────────────────────────────────────────────
  case 'notify': {
    if (!notifyOn()) break;
    const msg = IN.message || '需要你的授权';
    if (/waiting|等待|等你输入/i.test(msg)) break;
    await sendWeixin(`🔐 [${base}] 需要授权：${msg}`);
    break;
  }

  // ── 长任务完成通知（≥5 分钟）─────────────────────────────────────────────
  case 'stop': {
    // 合盖续航：本会话收工 → 放掉守护（守护内部按引用计数决定是否还原）。独立于通知开关。
    if (isDarwin && exists(awakeMode(sid))) releaseGuardian(sid);
    if (!notifyOn()) break;
    const startf = sentinel('notify-start', sid);
    if (!exists(startf)) break;
    let s = 0;
    try { s = parseInt(fs.readFileSync(startf, 'utf8').trim() || '0', 10); } catch {}
    rm(startf);
    if (!s) break;
    const el = Math.floor(Date.now() / 1000) - s;
    if (el < 300) break;
    const m = Math.floor(el / 60);
    await sendWeixin(`✅ [${base}] 长任务完成（约 ${m} 分钟），等你查看`);
    break;
  }

  // ── 托管阻塞中继：每条 bash 命令 / 选择题，发微信等回复 ────────────────────
  case 'ask': {
    if (!managedOn()) break;
    fs.mkdirSync(ASKDIR, { recursive: true });
    const tn = IN.tool_name || '';
    const reqid = process.env.WX_ASK_REQID || crypto.randomBytes(3).toString('hex');
    const reqf = path.join(ASKDIR, `${sid}.${reqid}.req`);
    const ansf = path.join(ASKDIR, `${sid}.${reqid}.ans`);

    if (tn === 'AskUserQuestion') {
      const qobj = IN.tool_input?.questions?.[0] || {};
      const q = qobj.question || '需要你做个选择';
      const opts = qobj.options || [];
      fs.writeFileSync(reqf, JSON.stringify({ type: 'choice', sid, reqid, question: q, options: opts.map((o) => o.label) }));
      const optlines = opts.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
      await sendWeixin(`🔀 [${base}] 选择题：${q}\n${optlines}\n回数字选其一；或直接打字作为「其他」 (#${reqid})`);
      const a = await waitAns(ansf);
      let label = '';
      if (a !== null && /^[0-9]+$/.test(a.trim())) label = opts[parseInt(a.trim(), 10) - 1]?.label || '';
      rm(reqf); rm(ansf);
      if (a === null) break; // 超时 → 退回桌面选择器
      emit('deny', label ? `用户在微信选择：${a}. ${label}` : `用户在微信回答：${a}`);
      break;
    }

    if (tn === 'Bash') {
      if (exists(sentinel('unlocked', sid))) break; // 已「全部放行」
      const cmd = IN.tool_input?.command || '';
      fs.writeFileSync(reqf, JSON.stringify({ type: 'perm', sid, reqid, command: cmd }));
      await sendWeixin(`🔐 [${base}] 请批准命令：\n${cmd}\n回「准」批准 / 「否」拒绝 / 「全部放行」放行本会话后续所有命令 (#${reqid})`);
      const a = await waitAns(ansf);
      rm(reqf); rm(ansf);
      if (a === null) break; // 超时 → 退回本机权限流程
      const ans = a.trim();
      // 精确判定，杜绝前缀误放行（旧版 ^可/^好 会把「可不可以」「好的不要」误当批准）。
      // 先去掉尾部标点（「准！」「好的。」），再整词匹配；批准从严，拿不准一律拒绝（拒绝只退回本机流程，代价低）。
      const norm = ans.replace(/[\s。.!！，,、~]+$/u, '').toLowerCase();
      const APPROVE = new Set(['准', '批准', '同意', '通过', '可以', '好', '好的', '行', '是', '对', 'y', 'ok', 'okay', 'yes', '1']);
      const UNLOCK = new Set(['全部放行', '全部允许', '都放行', 'unlock']);
      if (UNLOCK.has(norm)) {
        touch(sentinel('unlocked', sid));
        emit('allow', '微信已批准（本会话后续命令全部放行）');
      } else if (APPROVE.has(norm)) {
        emit('allow', '微信已批准');
      } else {
        emit('deny', `微信已拒绝：${ans}`);
      }
      break;
    }
    break;
  }
}

process.exit(0);

// ── 合盖续航：辅助函数（声明会提升，供文件顶部的早期分支调用）────────────────

function readFirst(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }

// 向某会话的守护进程发 SIGTERM，让它自行清理（按引用计数决定是否还原）。
function releaseGuardian(sid) {
  try {
    const gf = awakeGuard(sid);
    if (!exists(gf)) return;
    const gpid = parseInt(readFirst(gf).split(/\s+/)[0] || '', 10);
    if (gpid) { try { process.kill(gpid, 'SIGTERM'); } catch {} }
  } catch {}
}

// 守护进程主体：随会话存活，挡睡 + 合盖兜底 + 引用计数还原。
async function runGuardian(sid, claudePid, base) {
  claudePid = parseInt(claudePid, 10);
  const gf = awakeGuard(sid);
  let released = false;
  let lidWasClosed = false;
  let notifiedClosed = false;
  let caff = null;

  try { fs.writeFileSync(gf, `${process.pid} ${claudePid}`); } catch {}

  const cleanup = async () => {
    if (released) return;
    released = true;
    try { fs.rmSync(gf, { force: true }); } catch {}
    if (caff && !caff.killed) { try { caff.kill('SIGTERM'); } catch {} }
    if (!otherGuardiansAlive(sid)) setDisableSleep(false); // 没有别的会话还要醒着，才还原
    if (notifiedClosed) { try { await sendWeixin(`🔋 [${base}] 合盖续航：任务已结束，设置已还原，机器可以睡了。`); } catch {} }
    process.exit(0);
  };

  process.on('SIGTERM', () => { cleanup(); });
  process.on('SIGINT', () => { cleanup(); });

  // 挡闲置 + 绑定 Claude 进程：caffeinate -dimsu -w <ClaudePID>，Claude 一退（正常/崩溃）它就退。
  try {
    caff = spawn('/usr/bin/caffeinate', ['-dimsu', '-w', String(claudePid)], { stdio: 'ignore' });
    caff.on('exit', () => { cleanup(); }); // Claude 没了 → 触发还原
  } catch {}

  const lidOk = setDisableSleep(true); // 扳上合盖开关（未授权时返回 false → 仅挡闲置）

  while (!released) {
    if (!pidAlive(claudePid)) { await cleanup(); break; }
    if (lidOk) setDisableSleep(true); // 每拍重申，自愈多会话竞态
    const closed = lidClosed();
    if (lidOk && closed && !lidWasClosed) {
      // 刚合盖：熄屏省电 + 发微信。每次合盖都发——开盖时会把标志重置。
      displaySleepNow();
      notifiedClosed = true;
      try { await sendWeixin(`💻 [${base}] 已合盖，任务继续在跑（合盖续航）；跑完会自动还原、让机器睡。`); } catch {}
    } else if (lidOk && !closed && lidWasClosed) {
      // 刚开盖：重置标志，下次合盖再提醒（修复「合盖→开盖→合盖」后收不到通知）。
      notifiedClosed = false;
    }
    lidWasClosed = closed;
    await sleep(2000);
  }
}

// 合盖续航：一次性 scoped sudoers 授权的安装/卸载（交互式，在终端运行）。
async function awakeSetup(install) {
  if (process.platform !== 'darwin') { console.error('合盖续航仅支持 macOS。'); return 1; }
  const SUDOERS = '/etc/sudoers.d/cc-wm-awake';
  const user = os.userInfo().username;

  if (install) {
    const rule =
      `${user} ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep *, ` +
      `/usr/bin/pmset -b disablesleep *, /usr/bin/pmset -c disablesleep *\n`;
    const tmp = path.join(os.tmpdir(), `cc-wm-awake-${process.pid}.sudoers`);
    fs.writeFileSync(tmp, rule, { mode: 0o440 });

    const v = spawnSync('/usr/sbin/visudo', ['-cf', tmp], { encoding: 'utf8' });
    if ((v.status ?? 1) !== 0) {
      console.error('❌ sudoers 规则校验失败，已中止（未改动系统）：\n' + (v.stderr || v.stdout || ''));
      try { fs.rmSync(tmp, { force: true }); } catch {}
      return 1;
    }

    console.error('将安装一条「免密」规则到 ' + SUDOERS);
    console.error('它只允许：sudo pmset -a/-b/-c disablesleep（控制合盖休眠），别的一概不授权。');
    console.error('系统会要你输入一次登录密码 ↓');
    const r = spawnSync('sudo', ['install', '-m', '0440', '-o', 'root', '-g', 'wheel', tmp, SUDOERS], { stdio: 'inherit' });
    try { fs.rmSync(tmp, { force: true }); } catch {}
    if ((r.status ?? 1) !== 0) { console.error('❌ 安装失败（可能你取消了授权）。'); return 1; }

    const t = spawnSync('sudo', ['-n', '/usr/bin/pmset', '-a', 'disablesleep', '0'], { encoding: 'utf8' });
    if ((t.status ?? 1) !== 0) { console.error('⚠️ 规则已写入，但免密验证未通过，建议重开终端再试。'); return 1; }

    fs.mkdirSync(path.dirname(AWAKE_AUTH), { recursive: true });
    fs.writeFileSync(AWAKE_AUTH, new Date().toISOString() + '\n');
    console.error('✅ 合盖续航已授权。现在在 CC 里打「合盖续航on」即可静默生效。');
    console.error('   撤销随时运行：node ~/.claude/hooks/cc-wm.mjs awake-teardown');
    return 0;
  }

  // teardown
  console.error('将移除 ' + SUDOERS + ' 并还原休眠设置，系统会要你输入一次密码 ↓');
  spawnSync('sudo', ['-n', '/usr/bin/pmset', '-a', 'disablesleep', '0'], {}); // 尽量先还原
  const r = spawnSync('sudo', ['rm', '-f', SUDOERS], { stdio: 'inherit' });
  try { fs.rmSync(AWAKE_AUTH, { force: true }); } catch {}
  if ((r.status ?? 1) !== 0) { console.error('❌ 移除失败。'); return 1; }
  console.error('✅ 合盖续航授权已移除，休眠恢复正常。');
  return 0;
}

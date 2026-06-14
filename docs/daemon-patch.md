# 托管模式 daemon patch 说明

微信**托管**模式（远程批准命令/回答选择题）需要在 claude-to-im 的 daemon 侧打一个 patch，使 daemon 能把你的微信回复路由到等待中的 hook 请求，而不是把它当作普通聊天消息送进 Claude。

> **仅托管模式需要此 patch。** 如果你只用通知功能（推送消息到微信），完全不需要改 daemon，安装向导已帮你配置完毕。

---

## 工作原理

```
你在微信回复 "准" 或 "1"
       ↓
claude-to-im daemon 收到消息
       ↓
managed-relay.ts 检查 ~/.claude-to-im/cc-wm-ask/ 是否有待答请求 (.req 文件)
       ↓
有 → 写入 .ans 文件，cc-wm.mjs ask 解除阻塞，返回 allow/deny 给 Claude
无 → 正常走 LLM 处理（普通聊天，零影响）
```

---

## 前置条件

- claude-to-im 克隆在本地（本文假设路径为 `~/code/Claude-to-IM-skill`，根据实际调整）
- 可以运行 `npm run build` 重新构建 daemon

---

## patch 步骤

### 1. 新增 `src/managed-relay.ts`

在 claude-to-im 的 `src/` 目录下新建此文件：

```typescript
// src/managed-relay.ts
// Routes incoming WeChat messages to blocking cc-wm.mjs `ask` requests.
// Called by streamChat() in llm-provider.ts before normal LLM handling.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 必须与 hook 侧 lib.mjs 的 ASKDIR 完全一致：用 homedir 定位（跨平台，
// daemon 进程与 CC 子进程都解析到同一个用户目录，避免 TMPDIR 不一致）。
const ASK_DIR = path.join(os.homedir(), '.claude-to-im', 'cc-wm-ask');

/**
 * Look for a pending .req file in ~/.claude-to-im/cc-wm-ask/.
 * If found and the incoming message looks like an answer, write the .ans file
 * and return a short acknowledgement string (used as the reply to WeChat).
 * If no pending request, return null (let normal chat handling proceed).
 */
export function tryRouteManagedAnswer(
  incomingText: string,
  sessionId?: string,
): string | null {
  if (!fs.existsSync(ASK_DIR)) return null;

  const text = incomingText.trim();

  // Find matching .req file: prefer #reqid in message, else pick newest
  let reqFile: string | null = null;
  const reqidMatch = text.match(/#([0-9a-f]{6,})/i);

  try {
    const files = fs
      .readdirSync(ASK_DIR)
      .filter((f) => f.endsWith('.req'))
      .map((f) => ({ name: f, mtime: fs.statSync(path.join(ASK_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);

    if (reqidMatch) {
      const target = files.find((f) => f.name.includes(reqidMatch[1]));
      reqFile = target ? path.join(ASK_DIR, target.name) : null;
    } else {
      reqFile = files.length > 0 ? path.join(ASK_DIR, files[0].name) : null;
    }
  } catch {
    return null;
  }

  if (!reqFile || !fs.existsSync(reqFile)) return null;

  // Write the answer — strip any trailing #reqid hint the user might have included
  const cleanAnswer = text.replace(/#[0-9a-f]{6,}/gi, '').trim();
  const ansFile = reqFile.replace(/\.req$/, '.ans');
  try {
    fs.writeFileSync(ansFile, cleanAnswer, 'utf8');
    fs.unlinkSync(reqFile);
  } catch {
    return null;
  }

  return `✅ 已收到你的回复：${cleanAnswer}`;
}
```

### 2. 修改 `src/llm-provider.ts`

在 `streamChat()` 函数（或等效的消息入口）的**最开头**加入 managed relay 短路：

```typescript
// 在文件顶部 import 区加：
import { tryRouteManagedAnswer } from './managed-relay.js';

// 在 streamChat() 函数体最开头加（return 之前）：
const managedReply = tryRouteManagedAnswer(userMessage);
if (managedReply !== null) {
  // 必须 yield 一个包含 result 事件的流，否则 bridge 不发货
  yield { type: 'result', subtype: 'success', result: managedReply, is_error: false,
          duration_ms: 0, duration_api_ms: 0, num_turns: 0,
          session_id: '', total_cost_usd: 0 };
  return;
}
```

> 具体函数名和参数取决于 claude-to-im 当前版本，请根据实际代码调整。关键逻辑不变：消息先经 `tryRouteManagedAnswer` 过滤，有待答请求就短路返回，否则继续走正常 LLM 流程。

### 3. 重新构建并重启

```bash
cd ~/code/Claude-to-IM-skill   # 根据实际路径调整
npm run build
bash scripts/daemon.sh stop
bash scripts/daemon.sh start
bash scripts/daemon.sh status
```

---

## 注意事项

- **`git pull` 会覆盖 patch**：上游更新后需重新打。建议把修改保存为 `.patch` 文件或单独 branch。
- **并发会话**：多个会话同时等待回复时，不带 `#reqid` 的回复会投给最新的那条请求。如果同时运行多个托管会话，建议在微信回复时带上括号里的 reqid。
- **超时行为**：`cc-wm.mjs ask` 默认等待 180 秒（`WX_ASK_TIMEOUT` 可调）。超时后退回本机权限流程：default 模式弹终端权限框，bypass 模式按其规则自动放行。
- **daemon 在 Windows 上**：claude-to-im 自带 `scripts/daemon.ps1` / `supervisor-windows.ps1`，patch 后用对应脚本重启即可；IPC 目录走 `os.homedir()`，三平台一致。

---

## 快速验证

打开托管模式后（在 CC 里发「微信托管on」），让 Claude 运行**任意** bash 命令（如 `ls`），就应该收到微信消息并阻塞等待你回复——托管开启后每条命令都会问。

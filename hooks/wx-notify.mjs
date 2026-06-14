#!/usr/bin/env node
// wx-notify.mjs — 命令行发送器：node wx-notify.mjs "要发的文字"
// 跨平台（macOS / Linux / Windows）；安装向导用它发测试消息，也可单独调用。
// Part of cc-wechat-remote: https://github.com/FanxingTree/cc-wechat-remote

import { ensureCa, sendWeixin } from './lib.mjs';

ensureCa(); // 有自定义 CA 时带上它重启自身（必须在网络请求前）

const text = (process.argv[2] || '').trim();
if (text) await sendWeixin(text);
process.exit(0);

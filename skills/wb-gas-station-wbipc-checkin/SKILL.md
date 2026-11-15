---
name: wb-gas-station-wbipc-checkin
display_name: Buddy 加油站每日签到
display_name_en: Buddy Gas Station Daily Check-in
description: 每天自动领取 WorkBuddy「Buddy 加油站」的每日积分，通过官方端上 WBIPC 宿主通道调用签到接口，鉴权由客户端注入、无需读取登录令牌。当用户提到 Buddy 加油站、签到、领取每日积分、自动签到、薅积分时使用此技能。
description_zh: 一键领取 Buddy 加油站每日积分。走 WorkBuddy 官方端上通道，不读不存任何登录令牌，自动查询状态、领取并二次复核结果，幂等防重复。
description_en: Claim the daily Buddy Gas Station credits automatically through WorkBuddy's built-in host channel, with authentication injected by the client and no login token ever read or stored.
category: 效率工具
version: 1.0.0
author: sayelf
license: MIT
allowed-tools: Bash, Read
metadata:
  agent_created: true
---
# Buddy 加油站每日签到（WBIPC 宿主通道版）

通过 WorkBuddy 桌面端的 WBIPC 命名管道通道调用官方签到接口，由宿主注入用户鉴权。
**不需要**读取或解密本机登录令牌（`%LOCALAPPDATA%\CodeBuddyExtension\...\workbuddy-desktop.info`
新版格式为 `$wbEncrypted` AES-256-GCM 加密信封，社区旧脚本的明文读取路径已失效，不要走那条路）。

## Use this skill when

- 用户要求领取 Buddy 加油站每日积分 / 自动签到
- 自动化任务在每天固定时间执行签到（WorkBuddy 客户端必然在运行，IPC 通道可用）

## Operating contract

```bash
python scripts/checkin_wbipc.py    # 纯标准库；在 WorkBuddy 客户端内运行
```

流程：连接 `~/.workbuddy/wbipc/endpoint.json` 中的命名管道 → 握手（ticket 双向证明）→
`wb.request/http.fetch` 调 `/v2/billing/meter/checkin-activity-status` →
若 `active=true` 且 `today_checked_in=false` 则 POST `/v2/billing/meter/daily-checkin` → 复核。

输出 JSON 摘要；退出码 0 = 成功/已签/活动未开启，1 = 失败。

关键响应字段：`active`（活动是否开启）、`today_checked_in`（今日是否已签）、
`streak_days`（连续天数）、`total_credits`（积分余额）、`activity_name` / `start_time` / `end_time`（活动期）。

## AI Harness boundary

- WBIPC 通道仅在 WorkBuddy 桌面客户端运行中可用（endpoint.json 存在且管道活着）。
- 客户端未运行时 `connect` 抛 `NotWorkBuddyEnv` → 报告"客户端未运行"后结束，不要重试风暴。
- 接口幂等：已签时领取返回 code=10001，不会重复领取；但仍以二次状态复核为准。
- 不打印、不落盘任何 token；宿主注入鉴权，脚本自身不接触凭据。

## Validation before handoff

2026-09-26 实测通过：状态查询 200，`today_checked_in=true` 正确跳过；
活动「高校新生攻略」（2026-09-16 ~ 2026-09-29），连续 6 天，累计 600 积分。
每日 13:00 自动化（86a8e788）已接入本脚本。

## Handoff shape

`{code, msg, data}`：code=0 成功/跳过；msg 为人类可读结果（含 +积分/连续天数/余额）；
data 为原始 status 关键字段。

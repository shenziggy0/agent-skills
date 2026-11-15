# Buddy 加油站 · 每日自动签到

一句话：让 WorkBuddy 每天替你领「Buddy 加油站」的每日积分——不用手点，不用管登录。

## 它解决什么问题

「Buddy 加油站」每天可领一次积分（通常 100 分/天，连续签到另有加成）。手动领容易忘，
而早期流传的签到脚本都是**直接读本机登录令牌**——新版客户端已把令牌改成加密存储，
那条路已经走不通。

本技能改走 **WorkBuddy 官方端上通道（WBIPC）**：脚本只负责发请求，
**鉴权由 WorkBuddy 客户端自己注入**。所以它不需要登录令牌，也不会碰到你的凭据。

## 能做什么

| 能力 | 说明 |
|---|---|
| 查状态 | 活动名称与起止时间、今日是否已签、连续天数、当前积分余额 |
| 自动领取 | 未签到时领取当日积分；已签则跳过，不重复请求 |
| 二次复核 | 领取后重新查询一次，确认积分真的到账 |
| 安全跳过 | 活动未开启或今日已签时直接结束，不空转、不报错 |

## 怎么用

```bash
# 在 WorkBuddy 桌面客户端运行中执行
python scripts/checkin_wbipc.py              # 查状态 → 未签则领取 → 复核
python scripts/checkin_wbipc.py --dry-run    # 只查状态，不领取
```

只需 Python 3.8+，**纯标准库，零第三方依赖**，无需 `pip install`。

退出码：

| 退出码 | 含义 |
|---|---|
| 0 | 领取成功 / 今日已签 / 活动未开启（均属正常） |
| 1 | 领取后复核失败 |
| 2 | 不在 WorkBuddy 环境（客户端未运行） |

## 输出示例

```
STATUS: {"active": true, "activity_name": "Buddy应用", "start_time": "2026-09-30 00:00:00",
         "end_time": "2026-10-15 23:59:59", "today_checked_in": false,
         "streak_days": 2, "daily_credit": 100, "streak_bonus_credit": 0, "total_credits": 200}
CHECKIN: 200 {"code": 0, "msg": "签到成功"}
VERIFY: True | streak=3 | balance=300
```

## 配合定时任务

在 WorkBuddy 里建一条**每天固定时间**的自动化任务，让它执行上面的命令即可。
任务时间建议放在白天（例如 13:00），此时客户端必然在运行，通道可用。

## 环境要求与限制

- **必须在 WorkBuddy 桌面客户端运行中执行**。客户端不在时脚本会明确报「未检测到宿主通道」并以退出码 2 结束，不会重试风暴。
- 脚本会自动在各磁盘的 `Program Files*\WorkBuddy` 下寻找内置库目录；装在非常规位置时可设环境变量 `WORKBUDDY_SKILL_LIB` 指定。
- 每日积分数量、连续签到加成、活动是否开启，**全部以官方活动规则为准**，本技能不做任何加成假设。
- 平台会按时轮换活动（一期结束自动接续下一期），脚本无需随活动改动。

## 安全性说明

| 项目 | 说明 |
|---|---|
| 凭据 | 不读取、不打印、不落盘任何 token；鉴权由 WorkBuddy 客户端注入 |
| 网络 | 只经官方宿主通道访问 WorkBuddy 官方接口，无任何第三方外发 |
| 文件 | 不写文件、不改配置、不删文件 |
| 幂等 | 已签到时接口返回重复领取错误码，脚本以二次状态复核为准 |

## 目录结构

```
wb-gas-station-wbipc-checkin/
├── SKILL.md                    # 技能定义与使用契约
├── README.md                   # 本文件
└── scripts/
    └── checkin_wbipc.py        # 签到脚本（纯标准库）
```

## 常见问题

**Q：报错「未检测到 WorkBuddy 宿主通道」？**
A：WorkBuddy 桌面客户端没有运行。启动客户端后重试。

**Q：报错「未找到 WorkBuddy 内置库目录」？**
A：客户端装在非常规路径。设置 `WORKBUDDY_SKILL_LIB` 指向客户端安装目录下的
`resources/app.asar.unpacked/resources/plugins/workbuddy-builtin/skills/library`。

**Q：可以领取多次吗？**
A：不能，也不建议尝试。接口对同一活动周期做幂等控制，脚本本身也会先查状态再决定是否领取。

**Q：会不会影响我在客户端里的账号？**
A：不会。它调用的是与客户端内「Buddy 加油站」完全相同的官方接口。

---

## English Summary

Buddy Gas Station daily check-in. A single standard-library Python script that talks to
WorkBuddy's built-in host channel (WBIPC) instead of reading or decrypting the local login
token — authentication is injected by the WorkBuddy desktop client itself. It queries the
official check-in status, claims the daily credits only when today is unchecked, and verifies
the result with a second status query. Idempotent, no third-party network calls, no credentials
touched. Requires the WorkBuddy desktop client to be running; pure Python 3.8+ standard library.

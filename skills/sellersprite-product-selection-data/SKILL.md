---
name: sellersprite-product-selection-data
description: "通过卖家精灵 Sellersprite 官方开放 API 获取 Amazon 选品关键词数据并标准化输出。Use when the user asks for Sellersprite keyword research, keyword miner, monthly search volume, competition, recommendation score, SellerSprite 选品数据、关键词挖掘、月搜索量、竞争度、推荐指数，或需要给后续选品分析提供结构化 JSON 数据源。"
---

# Sellersprite 选品数据获取

本技能是 Sellersprite 数据获取底层能力，默认通过官方开放 API 调用，不持有平台统一凭证，只把结果输出到 stdout 或 `--output` 指定的本地文件。网页登录 Cookie 路径只作为用户显式启用的受控 fallback。

## 快速使用

```bash
node skills/sellersprite-product-selection-data/scripts/sellersprite_selection.js \
  --mode keyword-miner \
  --marketplace US \
  --month 202507 \
  --keywords "child" \
  --pretty
```

官方 API 密钥从环境变量读取：

```bash
export SELLERSPRITE_SECRET_KEY="..."
```

输出只写 stdout JSON。调用方按顶层 `status` 判断后续动作：

| 状态 | 含义 | 后续 |
|---|---|---|
| `success` | 官方 API 返回成功且标准字段可映射 | 可交给选品分析或人工复核 |
| `partial_success` | API 成功但部分标准字段缺失 | 透传 `missingFields`，必要时换 `keyword-miner` 或启用 fallback |
| `auth_missing` | 未配置 `SELLERSPRITE_SECRET_KEY` | 配置客户自己的 Sellersprite 密钥后重试 |
| `auth_failed` | 密钥错误、过期或无效 | 轮换或重新配置 `SELLERSPRITE_SECRET_KEY` |
| `rate_limited` | API 次数或频控达到上限 | 等待额度恢复，或按排名/搜索量/类目拆分查询 |
| `invalid_request` | 请求参数错误 | 修正市场、月份、关键词、筛选条件或排序字段 |
| `network_failed` | DNS、TLS、连接或超时失败 | 稍后重试，保留 request id 排查 |
| `login_challenge_required` | fallback 登录遇到验证码、滑块、二次验证或风控 | 停止自动化，人工授权 Cookie 或改用官方 API |
| `login_failed` | fallback 登录失败或账号密码错误 | 停止 fallback，检查凭证或改用官方 API |
| `cookie_expired` | fallback Cookie 失效且刷新失败 | 用户重新授权或改用官方 API |

完整字段见 `references/output-contract.md`。

## 输入边界

- 默认支持 `keyword-research` 和 `keyword-miner` 两种模式。
- `marketplace` 必填，例如 `US`。
- `month` 使用 `yyyyMM`，脚本会按接口差异映射为 `month` 或 `historyDate`。
- `keywords` 用于单关键词或逗号分隔关键词；`keyword-miner` 也可用 `seedKeywords` 批量传入 `keywordList`。
- `filters` 可传 JSON 对象，用于官方 API 支持的筛选参数。
- `page` 从 1 开始；`keyword-research` 的 `size` 最大 15，`keyword-miner` 的 `size` 最大 100。

## API 优先策略

1. 优先调用 `https://api.sellersprite.com`。
2. 请求头包含 `secret-key`、`Content-Type: application/json;charset=utf-8` 和自动生成的 `x-request-id`。
3. 官方响应 `code = "OK"` 时标准化 `data.items[]`。
4. 官方错误码会稳定映射为 `auth_failed`、`rate_limited`、`invalid_request` 或 `failed`。
5. 不因 API 密钥缺失自动降级到网页登录；缺密钥时直接返回 `auth_missing`。

## Web 登录 fallback

仅当官方 API 无法覆盖目标字段，或用户明确要求 `--fallback web-login` 时，才允许使用网页登录 Cookie fallback。缺少 `SELLERSPRITE_SECRET_KEY` 时不会自动降级到网页登录。启用条件：

- `SELLERSPRITE_USERNAME` 和 `SELLERSPRITE_PASSWORD` 已注入。
- `SELLERSPRITE_COOKIE_FILE` 指向用户本地可写 Cookie 文件，或使用脚本的用户级临时默认路径。
- 默认使用经用户授权会话确认过的 `POST /v3/api/product-research`；如 Sellersprite 后续调整 endpoint，可用 `SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT` 覆盖。

示例：

```bash
SELLERSPRITE_USERNAME="..." \
SELLERSPRITE_PASSWORD="..." \
SELLERSPRITE_COOKIE_FILE="$HOME/.sellersprite/cookies.json" \
node skills/sellersprite-product-selection-data/scripts/sellersprite_selection.js \
  --mode keyword-miner \
  --marketplace US \
  --keywords "child" \
  --fallback web-login \
  --pretty
```

限制：

- 不绕过验证码、滑块、风控、套餐、付费权益和访问频控。
- Cookie 失效时最多重新登录一次，成功后写回 Cookie jar 并重试原请求。
- 验证码、滑块、二次验证或风控立即返回 `login_challenge_required`。
- 账号密码错误或无法确认登录成功返回 `login_failed`。
- 重新登录后仍失效返回 `cookie_expired`。
- Cookie 文件不得进入仓库，输出和日志不得打印 Cookie 值。

手工验收：

1. 首次运行上面的命令，普通登录无挑战时应保存 Cookie 并返回 `mode: "web_login"` 的标准化 `items[]`。
2. 再次运行同一命令，应复用 Cookie，不重新提交账号密码。
3. 删除或替换为失效 Cookie 后再次运行，应最多重新登录一次并刷新 Cookie；若 Sellersprite 触发挑战，应返回 `login_challenge_required`。

## 输出使用

下游技能读取 JSON 时只信任标准字段与 `raw`：

- `keyword`: 来自 `keywords` 或 `keyword`。
- `monthlySearchVolume`: 来自 `searches`。
- `competition`: 由 `products`、`supplyDemandRatio`、`titleDensity` / `titleDensityExact`、`adProducts` 等竞争相关字段组成。
- `recommendationScore`: 优先使用 `spr`，其次 `relevancy`；没有可解释字段时列入 `missingFields`，不填默认值。
- `raw`: 保留原始单条接口数据，排查字段变化时使用。

缺失字段必须透传给用户或下游；不要用 `0`、空字符串或 `null` 伪装为真实数据。

## 敏感信息规则

- 禁止在仓库、Skill 模板、测试 fixture、日志、最终报告中硬编码账号、密码、API key、Cookie、session token 或客户专属绝对路径。
- 默认每个客户使用自己的 Sellersprite 账号和密钥，不使用厂商统一高权限凭证。
- stdout/stderr 只允许出现脱敏后的 endpoint、request id、错误码和可执行建议。

## 验证

```bash
node --test skills/sellersprite-product-selection-data/scripts/*.test.js
```

仓库模板内联调：

```bash
node --test admin/agent-templates/cross-border-ecommerce-expert/skills/sellersprite-product-selection-data/scripts/*.test.js
```

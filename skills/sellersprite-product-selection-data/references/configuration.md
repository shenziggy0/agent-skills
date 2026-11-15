# Sellersprite Configuration

## 凭证归属

默认每个客户使用自己的 Sellersprite 账号和 secret key。不要把厂商统一高权限凭证下发到客户现场，也不要把凭证写进镜像、仓库、日志或测试 fixture。

## 环境变量

官方 API 默认路径：

| 变量 | 必填 | 说明 |
|---|---|---|
| `SELLERSPRITE_SECRET_KEY` | 是 | Sellersprite 开放 API secret key，写入请求头 `secret-key` |
| `SELLERSPRITE_API_BASE_URL` | 否 | API 网关，默认 `https://api.sellersprite.com`，仅用于测试或私有代理 |

网页登录 fallback：

| 变量 | 必填 | 说明 |
|---|---|---|
| `SELLERSPRITE_USERNAME` | fallback 必填 | Sellersprite 网页端账号 |
| `SELLERSPRITE_PASSWORD` | fallback 必填 | Sellersprite 网页端密码 |
| `SELLERSPRITE_COOKIE_FILE` | fallback 可选 | Cookie 文件路径；未配置时使用用户级临时目录默认路径 |
| `SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT` | fallback 可选 | product research 页面 XHR/fetch 内部 API endpoint，默认 `/v3/api/product-research`；可为绝对 URL 或相对路径 |
| `SELLERSPRITE_WEB_BASE_URL` | fallback 可选 | 网页端 base URL，默认 `https://www.sellersprite.com`，仅用于测试或私有代理 |
| `SELLERSPRITE_WEB_LOGIN_URL` | fallback 可选 | 登录页 URL，默认 `/w/user/login` |
| `SELLERSPRITE_WEB_LOGIN_SUBMIT_URL` | fallback 可选 | 登录提交 URL，默认 `/w/user/signin` |

## Cookie 文件

- Cookie 文件必须位于用户本地可写目录。
- Cookie jar 使用 JSON 格式，兼容旧版纯 `Cookie` header 字符串。
- Cookie 文件不得提交到仓库。
- Cookie 内容不得输出到 stdout、stderr 或报告。
- Cookie 失效时最多重新登录一次；遇到验证码、滑块、二次验证或风控停止并返回 `login_challenge_required`。
- 脚本会尽量将 Cookie 目录权限设置为 `0700`，文件权限设置为 `0600`；非 POSIX 文件系统可能无法保证 chmod 生效。

## 网页端 endpoint 发现

网页登录 fallback 使用 Sellersprite 网页端内部 API。当前已由用户授权会话确认 product research 列表接口为 `POST /v3/api/product-research`，脚本默认使用该 endpoint。该接口不是官方公开稳定契约；若页面后续调整，可用 `SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT` 覆盖。

发现流程：

1. 使用客户自己的 Sellersprite 账号在浏览器打开 `https://www.sellersprite.com/v3/product-research`。
2. 在 DevTools Network 中筛选 XHR/fetch 请求。
3. 执行一次与 Skill 输入等价的 product research 查询。
4. 记录 endpoint、method、必要 headers 名称、请求 payload 字段名、成功响应结构、会话失效响应特征和限流响应特征。
5. 只保存脱敏样本，不保存真实账号、密码、Cookie、session token、客户商品或客户专属路径。

## 部署说明

本技能只读取运行时注入的环境变量，不需要额外的配置文件。若在容器里运行，把变量名写进 `.env.example` 并只放占位值。

## 本地运行示例

```bash
SELLERSPRITE_SECRET_KEY="..." \
node skills/sellersprite-product-selection-data/scripts/sellersprite_selection.js \
  --mode keyword-miner \
  --marketplace US \
  --month 202507 \
  --keywords "child" \
  --pretty
```

输出会脱敏错误上下文。不要把完整 secret、password 或 Cookie 粘贴进对话。

## Web fallback 运行示例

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

首次成功登录会写入 Cookie jar；后续运行会优先复用 Cookie。Cookie 被判定失效时最多重新登录一次并重试原请求。若 Sellersprite 要求验证码、滑块、二次验证或风控，脚本返回 `login_challenge_required`，不会自动绕过。

# 抓取策略

本技能用未登录路径抓取单个 1688 商品详情页，返回结构化商品快照与中文 Markdown 商品报告。

## 快速使用

```bash
node scripts/crawl_1688_product.js \
  --url "https://detail.1688.com/offer/123456789.html" \
  --pretty
```

输出只写 stdout JSON。调用方按 `crawl.status` 判断后续动作：

| 状态 | 含义 | 后续 |
|---|---|---|
| `success` | 基础字段达到可用阈值 | 可作为下游 Listing、选品分析的供数 |
| `partial_success` | 有标题/图片等核心证据，但价格、SKU 等字段缺失 | 标注缺失字段，必要时让用户提供截图或页面 HTML |
| `blocked` | 登录、验证码、滑块或风控页 | 停止，不要盲目重试；按 `nextAction` 请用户在浏览器验证 |
| `failed` | URL 非法、网络失败、没有商品证据 | 返回错误摘要和证据 |

完整字段见 `output-contract.md`。

## 输入边界

- 仅处理单个商品详情页：`https://detail.1688.com/offer/{offerId}.html`。
- 不处理搜索页、店铺页、列表页、批量 URL 或登录态后台。
- 不使用任何已登录的浏览器 profile；不依赖 Cookie、LocalStorage、账号状态或用户手动验证。
- 不编造库存、运费、证书、交易保障、工厂认证等未登录页面没有稳定暴露的字段。

## 抓取策略

1. 先走详情页 HTTP：脚本用浏览器请求头抓取 HTML，解析嵌入脚本、`window.context`、
   `__INIT_DATA`、`__GLOBAL_DATA`、图片 URL 和页面文本证据。
2. 详情页被风控或无商品证据时，自动尝试一次干净移动端 URL：
   `https://m.1688.com/offer/{offerId}.html`。不携带原始 query，避免触发移动端 punish。
3. HTTP/移动端结果不足且调用方显式传 `--browser-base-url` 时，才启用匿名
   browserless/CDP 兜底。
4. 匿名浏览器兜底必须使用临时 `trackingId` 和临时 `userDataDir`，不复用任何登录 profile。
5. 遇到验证码、登录、滑块、`_____tmd_____/punish`、`baxia` 风控时，返回 `blocked`，
   并设置 `retryable=false`、`recommendedFallback=browser_handoff`、
   `nextAction=ask_user_to_verify_1688_in_browser`。

示例匿名兜底：

```bash
node scripts/crawl_1688_product.js \
  --url "https://detail.1688.com/offer/123456789.html" \
  --browser-base-url "http://localhost:3000" \
  --pretty
```

## 输出使用

- 优先把 `report.markdown` 作为最终用户可见回答。
- `product.title`、`attributes`、`pricing`、`skus`、`media.mainImages`、
  `media.detailImages` 可直接用于选品或 Listing 撰写。
- `crawl.missingFields` 必须透传给用户或下游，避免把 `partial_success` 当完整商品。
- `crawl.status=blocked` 时必须停止未登录抓取，向用户说明需要在浏览器中完成
  1688 验证；不要继续循环请求同一 URL。
- `media.*` 返回 1688/阿里 CDN URL，脚本不下载图片。

## 验证

```bash
node --test scripts/crawl_1688_product.test.js
```

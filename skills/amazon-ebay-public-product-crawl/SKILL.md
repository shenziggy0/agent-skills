---
name: amazon-ebay-public-product-crawl
description: "未登录抓取单个公开的 Amazon 或 eBay 商品详情页，输出结构化 JSON 商品快照（标题、价格、品牌、属性、卖点、评分、卖家、图片链接）和中文 Markdown 报告。Use when the user gives one Amazon ASIN / product URL or one eBay item URL and wants its details, or another workflow needs product-page enrichment. Not for category/search pages or batch crawling."
---

# Amazon/eBay 未登录商品抓取

用未登录方式抓取单个 Amazon 商品页或 eBay 商品页，返回结构化商品快照，并附带可直接给用户看的中文 Markdown 报告（含图片链接）。结果只输出到 stdout 或 `--output` 指定的本地 JSON 文件。不抓类目页/搜索页，不做批量爬虫。

适合给选品、竞品分析、Listing 撰写等流程补全单个商品的详情。返回 `blocked` 时应停止对该商品的未登录抓取，标注缺失后继续处理其他商品。

## 快速使用

以下命令在本技能目录下执行。

```bash
node scripts/crawl_marketplace_product.js \
  --url "https://www.amazon.com/dp/B0XXXXXXXX" \
  --final-answer \
  --output /tmp/amazon-ebay-product-snapshot.json
```

```bash
node scripts/crawl_marketplace_product.js \
  --url "https://www.ebay.com/itm/123456789012" \
  --pretty
```

默认不加展示参数时仍输出 stdout JSON。调用方按 `crawl.status` 判断后续动作：

| 状态 | 含义 | 后续 |
|---|---|---|
| `success` | 标题、图片、价格和页面卖点/属性等核心证据达到可用阈值 | 可交给下游 Listing、竞品分析等流程 |
| `partial_success` | 有商品证据，但价格、图片、属性/卖点等字段缺失 | 标注缺失字段，必要时人工核对或补充来源 |
| `blocked` | 验证码、机器人验证、登录墙、访问限制或 HTTP 403/429/503 等 | 停止未登录抓取，不要循环重试 |
| `failed` | URL 非法、网络失败或没有商品证据 | 返回错误摘要和证据 |

完整字段见 `references/output-contract.md`。

## 标准展示输出

成功或部分成功时，最终回复用 Markdown 摘要：

一条命令生成最终对话输出并保存结构化快照：

```bash
node scripts/crawl_marketplace_product.js \
  --url "<Amazon or eBay product URL>" \
  --final-answer \
  --output /tmp/amazon-ebay-product-snapshot.json
```

脚本会按顺序输出：

1. Markdown 摘要：标题、来源、字段表、卖点、属性、缺失字段。
2. 商品图片链接（前 6 张）。
3. 快照保存路径、下一步操作和风险提示。

如用户要求 JSON，再附结构化 JSON；不要为了展示而删减 JSON 字段。

只输出 Markdown 报告：

```bash
node scripts/crawl_marketplace_product.js \
  --input /tmp/marketplace-product-snapshot.json \
  --report-markdown
```

## 输入边界

- 仅处理单个商品详情页：
  - Amazon：`/dp/{ASIN}`、`/gp/product/{ASIN}`、`/gp/aw/d/{ASIN}`。
  - eBay：`/itm/{itemId}` 或 `/itm/{slug}/{itemId}`。
- 不处理搜索页、店铺页、类目页、Seller Central、广告后台、订单页、登录态后台或批量 URL。
- 不依赖账号、Cookie、LocalStorage、共享浏览器 profile 或用户手动登录态。
- 不绕过验证码、机器人验证、登录墙、地区限制或平台风控；检测到拦截时必须返回 `blocked`。
- 不编造库存、配送、变体、类目、认证、销量、评论等未登录页面没有稳定暴露的字段。

## 抓取策略

1. 校验 URL 并识别平台、站点和商品 ID；清理跟踪 query，保留必要变体参数。
2. 通过 HTTP 获取公开 HTML，使用普通浏览器请求头和对应站点语言，不使用登录态。
3. 优先解析 JSON-LD Product，再补充 OpenGraph、页面标题、价格 DOM、卖点列表、属性表和图片标签。
4. 图片提取阶段会优先规范化为大图 URL：Amazon 去掉 `._AC_UL165_SR165,165_` 等缩略后缀，eBay 将 `/s-l225` 等提升到 `/s-l1600`。外链可能过期，需要长期保存时请自行下载图片。
5. 遇到 Amazon Robot Check、`/errors/validateCaptcha`、eBay Pardon Our Interruption、登录墙、访问限制或 403/429/503 时，返回 `blocked` 并设置：
   - `retryable=false`
   - `recommendedFallback=browser_handoff`
   - `nextAction=ask_user_to_verify_or_provide_alternate_source`

## 输出使用

- 优先把 `report.markdown` 作为最终用户可见回答；它会整理商品名称、ID、品牌、价格、评分、卖家、图片数量、卖点、属性和下一步操作。
- 商品图片以链接形式列出；`media.mainImages` / `media.allImages` 里有完整列表。
- 下游技能读取 JSON 时只信任结构化字段：`product`、`pricing`、`media`、`attributes`、`bullets`、`seller`、`ratings`。
- `crawl.missingFields` 必须透传给用户或下游，避免把 `partial_success` 当完整商品。
- `crawl.status=blocked` 时必须停止未登录抓取，说明需要用户浏览器验证、官方 API、页面 HTML/截图或其他合规来源。
- `rawExtract` 仅用于排查，不要直接当成用户可见事实。

## 验证

```bash
node --test scripts/*.test.js
```

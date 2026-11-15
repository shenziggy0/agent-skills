---
name: 1688-product-extract
description: "未登录抓取单个 1688.com 商品详情页（detail.1688.com/offer/<id>.html），提取标题、价格阶梯、属性、SKU、主图与详情图链接，输出结构化 JSON 快照和中文 Markdown 报告。当用户提到抓取 1688 商品、提取 1688 信息、1688 商品图、1688 详情页、阿里巴巴中国站 offer 详情页，或需要给选品、Listing 等流程提供 1688 商品数据时使用。不处理搜索页、店铺页或批量抓取。"
---

# 1688 商品提取

用未登录方式抓取单个 1688 商品详情页，结果以 JSON 输出到 stdout（需要存文件就重定向，如 `> product.json`）。不需要账号、Cookie 或任何后台服务。

## 快速使用

在本技能目录下执行（需要 Node.js 18+，浏览器兜底需要 22+）：

```bash
node scripts/crawl_1688_product.js \
  --url "https://detail.1688.com/offer/123456789.html" \
  --pretty
```

按 `crawl.status` 决定下一步：

| 状态 | 含义 | 下一步 |
|---|---|---|
| `success` | 基础字段齐全 | 直接使用 |
| `partial_success` | 有标题、图片等核心信息，但价格或 SKU 缺失 | 告诉用户缺了什么，必要时让用户提供页面截图或 HTML |
| `blocked` | 撞上登录、验证码、滑块或风控页 | 停下，不要反复重试；请用户在自己浏览器里打开验证 |
| `failed` | URL 不对、网络失败或页面上没有商品信息 | 返回错误摘要 |

## 可选：用本机浏览器兜底

HTTP 抓取被拦或信息不全时，可以接一个 browserless 兼容的无头浏览器服务作为匿名兜底（需要 Node.js 22+）：

```bash
# 例如先启动：docker run -p 3000:3000 ghcr.io/browserless/chromium
node scripts/crawl_1688_product.js \
  --url "https://detail.1688.com/offer/123456789.html" \
  --browser-base-url "http://localhost:3000" \
  --pretty
```

脚本每次都用临时 profile，不会复用你的登录状态。

## 规则

- 只处理单个商品详情页，不处理搜索页、店铺页、列表页或批量 URL。
- 不绕过验证码、登录墙或风控；遇到就返回 `blocked`。
- 不编造库存、运费、证书、工厂认证等页面没有给出的信息。
- `crawl.missingFields` 要如实告诉用户或下游流程。
- 图片是 1688/阿里 CDN 外链，可能过期；需要长期保存就自己下载。

## 参考

- 抓取策略和降级顺序：`references/crawl-strategy.md`
- 输出字段：`references/output-contract.md`

## 验证

```bash
node --test scripts/crawl_1688_product.test.js
```

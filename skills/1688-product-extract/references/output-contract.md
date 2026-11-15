# 1688 Public Product Crawl Output Contract

The script prints one JSON object to stdout. Do not treat missing optional fields as facts.

## Status

```json
{
  "platform": "1688",
  "crawl": {
    "status": "success | partial_success | blocked | failed",
    "sourceUrl": "https://detail.1688.com/offer/123.html",
    "crawledAt": "2026-06-29T10:00:00.000Z",
    "method": "http | browser | none",
    "missingFields": [],
    "retryable": false,
    "recommendedFallback": "browser_handoff",
    "nextAction": "ask_user_to_verify_1688_in_browser",
    "userMessage": "请用户在浏览器中完成 1688 验证后再重新抓取。",
    "evidence": {}
  }
}
```

- `success`: title, at least one image, and at least one commerce signal such as price, SKU, or attributes were extracted.
- `partial_success`: the page appears to be a product, but required downstream fields are missing.
- `blocked`: the page is a login, captcha, slider, punish, or other anti-bot page.
- `failed`: the request or input failed before enough product evidence was found.

For `blocked`, agents must stop anonymous crawling and ask the user to complete verification in a browser. Do not loop retries against the same blocked URL.

## Product Snapshot

```json
{
  "platform": "1688",
  "crawl": {},
  "product": {
    "offerId": "123456789",
    "title": "商品标题",
    "subtitle": ""
  },
  "attributes": [
    { "name": "品牌", "value": "示例品牌" }
  ],
  "skus": [
    {
      "skuId": "sku-id",
      "specs": { "颜色": "黑色" },
      "price": 9.9,
      "stock": 100,
      "image": "https://cbu01.alicdn.com/img/ibank/..."
    }
  ],
  "pricing": {
    "currency": "CNY",
    "moq": 2,
    "unit": "个",
    "ladder": [
      { "minQty": 2, "maxQty": 99, "price": 9.9 }
    ]
  },
  "media": {
    "mainImages": [],
    "detailImages": []
  },
  "supplier": {},
  "trade": {
    "sold": "126件",
    "wantBuy": "1.3万",
    "promotion": "满50减1 | 满100减2",
    "services": "晚发必赔、48小时发货",
    "keywords": "钓鱼竿套装、钓箱"
  },
  "report": {
    "format": "markdown",
    "markdown": "已从 1688 移动端抓取到该商品信息..."
  },
  "rawExtract": {}
}
```

## Safety Rules

- Never promote `rawExtract` values to user-facing facts unless the parser maps them into structured fields.
- Prefer `report.markdown` for the final user-facing answer when `crawl.status` is `success` or `partial_success`.
- Preserve `crawl.missingFields` when handing the result to another skill.
- Respect `crawl.retryable=false` and `crawl.nextAction=ask_user_to_verify_1688_in_browser` for blocked pages.
- Do not write `blocked` or `failed` snapshots into the product development library.
- CDN image URLs may expire or be thumbnails. Uploading or MIME verification belongs to a higher-level skill.

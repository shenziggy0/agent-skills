# Amazon/eBay Public Product Crawl Output Contract

By default, the script prints one product snapshot JSON object to stdout. With `--final-answer`, it prints a user-facing Markdown report with product image links. Treat missing optional fields as unknown, not false.

## Status

```json
{
  "platform": "amazon | ebay | unknown",
  "crawl": {
    "status": "success | partial_success | blocked | failed",
    "sourceUrl": "https://www.amazon.com/dp/B0XXXXXXXX",
    "requestUrl": "https://www.amazon.com/dp/B0XXXXXXXX",
    "canonicalUrl": "https://www.amazon.com/dp/B0XXXXXXXX",
    "crawledAt": "2026-06-30T10:00:00.000Z",
    "method": "http | none",
    "httpStatus": 200,
    "missingFields": [],
    "retryable": false,
    "recommendedFallback": "browser_handoff",
    "nextAction": "ask_user_to_verify_or_provide_alternate_source",
    "userMessage": "页面返回了验证码、登录墙、机器人验证或访问限制。",
    "evidence": {}
  }
}
```

- `success`: title, at least one product image, current price, and at least one product attribute/bullet signal were extracted.
- `partial_success`: the page appears to be a product but one or more downstream fields are missing.
- `blocked`: the page is a captcha, robot check, login wall, access restriction, or rate-limit/protection response.
- `failed`: URL validation, network, or parsing failed before enough product evidence was found.

For `blocked`, agents must stop anonymous crawling and ask the user for browser verification, official API data, page HTML, screenshot, or another compliant source. Do not loop retries against the same blocked URL.

## Product Snapshot

```json
{
  "platform": "amazon",
  "crawl": {},
  "product": {
    "marketplaceHost": "www.amazon.com",
    "marketplaceCountry": "US",
    "productId": "B0XXXXXXXX",
    "asin": "B0XXXXXXXX",
    "itemId": "",
    "title": "Product title",
    "brand": "Brand",
    "condition": "New Condition",
    "category": "Category",
    "description": "Short public description"
  },
  "attributes": [
    { "name": "Material", "value": "Stainless Steel" }
  ],
  "bullets": [
    "Made from food-grade stainless steel"
  ],
  "pricing": {
    "currency": "USD",
    "currentPrice": 19.99,
    "priceText": "US $19.99",
    "availability": "In Stock",
    "condition": "New Condition"
  },
  "media": {
    "mainImages": [
      "https://m.media-amazon.com/images/I/example.jpg"
    ],
    "allImages": []
  },
  "seller": {
    "name": "Seller name",
    "url": "https://..."
  },
  "ratings": {
    "ratingValue": 4.6,
    "reviewCount": 128
  },
  "report": {
    "format": "markdown",
    "markdown": "# 📦 Amazon 商品抓取结果..."
  },
  "rawExtract": {}
}
```

For eBay, `product.itemId` is populated and `product.asin` is empty.

## User-Facing Result

For `success` and `partial_success`, agents SHOULD prefer the one-shot final answer command:

```bash
node scripts/crawl_marketplace_product.js \
  --url "<Amazon or eBay product URL>" \
  --final-answer \
  --output /tmp/amazon-ebay-product-snapshot.json
```

The final answer prints content in this order:

1. A Markdown summary with product title, source URL, a two-column field table, bullets, attributes, and missing fields.
2. A list of up to 6 product image links.
3. A footer with the saved snapshot path, next-step options, and public-page freshness warning.

Raw JSON should be shown only when the user asks for JSON or a downstream skill needs it.

## Image URL Normalization

The crawler normalizes marketplace thumbnails when building the snapshot:

- Amazon image URLs remove resize suffixes such as `._AC_UL165_SR165,165_` before the extension, for example `.../81S+ycgWXoL._AC_UL165_SR165,165_.jpg` becomes `.../81S+ycgWXoL.jpg`.
- eBay image URLs upgrade size path segments such as `/s-l225.jpg` to `/s-l1600.jpg`.
- Query strings and hash fragments are removed during normalization and deduplication.

This gives downstream steps (for example image generation) the largest available source image. CDN links can still expire, so download images you need to keep.

## Missing Fields

Known missing field names:

- `product.title`
- `media.mainImages`
- `pricing.currentPrice`
- `attributes_or_bullets`

Pass these through to downstream skills. Do not silently fill them with `0`, empty strings, `null`, or guessed values.

## Safety Rules

- Never promote `rawExtract` values to user-facing facts unless the parser maps them into structured fields.
- Prefer `report.markdown` for user-facing output when `crawl.status` is `success` or `partial_success`.
- Preserve `crawl.missingFields` when handing the result to another skill.
- Respect `crawl.retryable=false` and `crawl.nextAction=ask_user_to_verify_or_provide_alternate_source` for blocked pages.
- Do not save `blocked` or `failed` snapshots as if they were valid product data.
- Public image CDN URLs may expire, be resized, or vary by region. Download and verify images yourself before relying on them long-term.

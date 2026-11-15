#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildFinalAnswer,
  buildSnapshotFromHtml,
  crawlProduct,
  detectBlocked,
  extractImageTags,
  extractImageUrlsFromText,
  imageItemsForSnapshot,
  normalizeMarketplaceImageUrl,
  parseCurrencyAndAmount,
  validateProductUrl,
} = require("./crawl_marketplace_product");

function amazonHtml(extra = "") {
  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Acme Stainless Steel Cat Bowls, 2 Pack Non Slip Pet Food Dishes",
    image: [
      "https://m.media-amazon.com/images/I/71-main-a.jpg",
      "https://m.media-amazon.com/images/I/71-main-b.jpg",
    ],
    brand: { "@type": "Brand", name: "Acme" },
    description: "Stainless steel cat bowls with non slip base.",
    sku: "B0TESTCAT1",
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: "4.6",
      reviewCount: "128",
    },
    offers: {
      "@type": "Offer",
      price: "19.99",
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      seller: { "@type": "Organization", name: "Acme Direct" },
    },
    additionalProperty: [
      { "@type": "PropertyValue", name: "Material", value: "Stainless Steel" },
      { "@type": "PropertyValue", name: "Count", value: "2" },
    ],
  };

  return `<!doctype html>
<html>
<head>
  <title>Amazon.com: Acme Stainless Steel Cat Bowls : Pet Supplies</title>
  <meta property="og:image" content="https://m.media-amazon.com/images/I/71-main-og.jpg">
  <script type="application/ld+json">${JSON.stringify(product)}</script>
</head>
<body>
  <span id="productTitle">Acme Stainless Steel Cat Bowls, 2 Pack Non Slip Pet Food Dishes</span>
  <div id="feature-bullets">
    <ul>
      <li>Made from food-grade stainless steel</li>
      <li>Non slip silicone base helps reduce spills</li>
    </ul>
  </div>
  <table id="productDetails_techSpec_section_1">
    <tr><th>Item Weight</th><td>1.2 pounds</td></tr>
  </table>
  <img src="https://m.media-amazon.com/images/I/71-main-a.jpg" data-a-dynamic-image='{"https://m.media-amazon.com/images/I/71-main-a.jpg":[1500,1500],"https://m.media-amazon.com/images/I/71-main-c.jpg":[1500,1500]}'>
  <img src="https://m.media-amazon.com/images/I/logo.png" alt="logo">
  ${extra}
</body>
</html>`;
}

function ebayHtml(extra = "") {
  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Vintage Brass Desk Lamp Adjustable Reading Light",
    image: [
      "https://i.ebayimg.com/images/g/lamp-a/s-l1600.jpg",
      "https://i.ebayimg.com/images/g/lamp-b/s-l1600.jpg",
    ],
    brand: { "@type": "Brand", name: "Unbranded" },
    aggregateRating: { "@type": "AggregateRating", ratingValue: "4.9", reviewCount: "32" },
    offers: {
      "@type": "Offer",
      price: "42.50",
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      itemCondition: "https://schema.org/UsedCondition",
      seller: { "@type": "Organization", name: "lamp-store" },
    },
    additionalProperty: [
      { "@type": "PropertyValue", name: "Type", value: "Desk Lamp" },
      { "@type": "PropertyValue", name: "Material", value: "Brass" },
    ],
  };

  return `<!doctype html>
<html>
<head>
  <title>Vintage Brass Desk Lamp Adjustable Reading Light | eBay</title>
  <meta property="og:title" content="Vintage Brass Desk Lamp Adjustable Reading Light">
  <meta property="og:image" content="https://i.ebayimg.com/images/g/lamp-og/s-l1600.jpg">
  <meta property="product:price:amount" content="42.50">
  <meta property="product:price:currency" content="USD">
  <script type="application/ld+json">${JSON.stringify(product)}</script>
</head>
<body>
  <h1 class="x-item-title__mainTitle">Vintage Brass Desk Lamp Adjustable Reading Light</h1>
  <div class="x-price-primary"><span>US $42.50</span></div>
  <span class="ux-labels-values__labels">Condition</span><span class="ux-labels-values__values">Used</span>
  <span class="ux-labels-values__labels">Color</span><span class="ux-labels-values__values">Gold</span>
  <img src="https://i.ebayimg.com/images/g/lamp-a/s-l1600.jpg">
  ${extra}
</body>
</html>`;
}

test("validateProductUrl supports canonical Amazon and eBay product URLs", () => {
  const amazon = validateProductUrl("https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1?ref_=abc&th=1");
  assert.equal(amazon.ok, true);
  assert.equal(amazon.platform, "amazon");
  assert.equal(amazon.productId, "B0TESTCAT1");
  assert.equal(amazon.requestUrl, "https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1?th=1");
  assert.equal(amazon.canonicalUrl, "https://www.amazon.com/dp/B0TESTCAT1");

  const ebay = validateProductUrl("https://www.ebay.com/itm/Vintage-Brass-Lamp/123456789012?hash=item123&var=222");
  assert.equal(ebay.ok, true);
  assert.equal(ebay.platform, "ebay");
  assert.equal(ebay.productId, "123456789012");
  assert.equal(ebay.requestUrl, "https://www.ebay.com/itm/Vintage-Brass-Lamp/123456789012?var=222");
});

test("validateProductUrl rejects unsupported pages", () => {
  assert.equal(validateProductUrl("https://www.amazon.com/s?k=cat+bowl").ok, false);
  assert.equal(validateProductUrl("https://sellercentral.amazon.com/").ok, false);
  assert.equal(validateProductUrl("https://www.ebay.com/sch/i.html?_nkw=lamp").ok, false);
  assert.equal(validateProductUrl("https://example.com/itm/123456789012").ok, false);
});

test("unsupported URL returns neutral failed report", async () => {
  const snapshot = await crawlProduct({ url: "https://example.com/itm/123456789012" });

  assert.equal(snapshot.platform, "unknown");
  assert.equal(snapshot.crawl.status, "failed");
  assert.equal(snapshot.crawl.nextAction, "ask_user_for_supported_product_url");
  assert.match(snapshot.report.markdown, /Amazon\/eBay 页面/);
});

test("buildSnapshotFromHtml extracts Amazon JSON-LD, bullets, attributes, price, and images", () => {
  const validation = validateProductUrl("https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1");
  const snapshot = buildSnapshotFromHtml({
    validation,
    html: amazonHtml(),
    fetchedUrl: validation.requestUrl,
    httpStatus: 200,
  });

  assert.equal(snapshot.platform, "amazon");
  assert.equal(snapshot.crawl.status, "success");
  assert.equal(snapshot.product.asin, "B0TESTCAT1");
  assert.equal(snapshot.product.title, "Acme Stainless Steel Cat Bowls, 2 Pack Non Slip Pet Food Dishes");
  assert.equal(snapshot.product.brand, "Acme");
  assert.equal(snapshot.pricing.currency, "USD");
  assert.equal(snapshot.pricing.currentPrice, 19.99);
  assert.equal(snapshot.pricing.availability, "In Stock");
  assert.equal(snapshot.seller.name, "Acme Direct");
  assert.equal(snapshot.ratings.ratingValue, 4.6);
  assert.equal(snapshot.ratings.reviewCount, 128);
  assert(snapshot.bullets.includes("Made from food-grade stainless steel"));
  assert(snapshot.attributes.some((attr) => attr.name === "Material" && attr.value === "Stainless Steel"));
  assert(snapshot.attributes.some((attr) => attr.name === "Item Weight" && attr.value === "1.2 pounds"));
  assert(snapshot.media.mainImages.includes("https://m.media-amazon.com/images/I/71-main-a.jpg"));
  assert(snapshot.media.mainImages.includes("https://m.media-amazon.com/images/I/71-main-c.jpg"));
  assert(!snapshot.media.mainImages.some((url) => url.includes("logo")));
  assert.match(snapshot.report.markdown, /# 📦 Amazon 商品抓取结果/);
  assert.match(snapshot.report.markdown, /\| 字段 \| 值 \|/);
  assert.match(snapshot.report.markdown, /Amazon 商品图片预览/);
});

test("buildSnapshotFromHtml extracts eBay JSON-LD, seller, condition, attributes, and images", () => {
  const validation = validateProductUrl("https://www.ebay.com/itm/Vintage-Brass-Lamp/123456789012");
  const snapshot = buildSnapshotFromHtml({
    validation,
    html: ebayHtml(),
    fetchedUrl: validation.requestUrl,
    httpStatus: 200,
  });

  assert.equal(snapshot.platform, "ebay");
  assert.equal(snapshot.crawl.status, "success");
  assert.equal(snapshot.product.itemId, "123456789012");
  assert.equal(snapshot.product.title, "Vintage Brass Desk Lamp Adjustable Reading Light");
  assert.equal(snapshot.product.condition, "Used Condition");
  assert.equal(snapshot.pricing.currentPrice, 42.5);
  assert.equal(snapshot.seller.name, "lamp-store");
  assert(snapshot.attributes.some((attr) => attr.name === "Type" && attr.value === "Desk Lamp"));
  assert(snapshot.attributes.some((attr) => attr.name === "Condition" && attr.value === "Used"));
  assert(snapshot.media.mainImages.includes("https://i.ebayimg.com/images/g/lamp-a/s-l1600.jpg"));
  assert.match(snapshot.report.markdown, /# 📦 eBay 商品抓取结果/);
});

test("marketplace images are normalized to larger source URLs", () => {
  assert.equal(
    normalizeMarketplaceImageUrl("https://images-na.ssl-images-amazon.com/images/I/81S+ycgWXoL._AC_UL165_SR165,165_.jpg"),
    "https://images-na.ssl-images-amazon.com/images/I/81S+ycgWXoL.jpg",
  );
  assert.equal(
    normalizeMarketplaceImageUrl("https://i.ebayimg.com/images/g/lamp-a/s-l225.jpg"),
    "https://i.ebayimg.com/images/g/lamp-a/s-l1600.jpg",
  );
});

test("buildFinalAnswer renders report, image links, and snapshot path", () => {
  const validation = validateProductUrl("https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1");
  const snapshot = buildSnapshotFromHtml({
    validation,
    html: amazonHtml(),
    fetchedUrl: validation.requestUrl,
    httpStatus: 200,
  });

  const answer = buildFinalAnswer(snapshot, {
    snapshotPath: "/tmp/amazon-ebay-product-snapshot.json",
    pretty: true,
  });

  assert.match(answer, /# 📦 Amazon 商品抓取结果/);
  assert.match(answer, /商品图片/);
  assert.ok(answer.includes("https://m.media-amazon.com/images/I/71-main-a.jpg"));
  assert.match(answer, /结构化 JSON 快照 已保存至 `\/tmp\/amazon-ebay-product-snapshot\.json`/);
});

test("blocked Amazon captcha page is not promoted as product", () => {
  const validation = validateProductUrl("https://www.amazon.com/dp/B0TESTCAT1");
  const html = `<!doctype html>
<title>Robot Check</title>
<body>Sorry, we just need to make sure you're not a robot. Type the characters you see in this image.</body>`;
  const snapshot = buildSnapshotFromHtml({
    validation,
    html,
    fetchedUrl: "https://www.amazon.com/errors/validateCaptcha",
    httpStatus: 503,
  });

  assert.equal(snapshot.crawl.status, "blocked");
  assert.equal(snapshot.product.title, "");
  assert.equal(snapshot.crawl.retryable, false);
  assert.equal(snapshot.crawl.recommendedFallback, "browser_handoff");
  assert.equal(snapshot.crawl.nextAction, "ask_user_to_verify_or_provide_alternate_source");
  assert.match(snapshot.report.markdown, /返回了验证、登录或访问限制页面/);
});

test("blocked eBay interruption page is not promoted as product", () => {
  const blocked = detectBlocked({
    platform: "ebay",
    url: "https://www.ebay.com/itm/123456789012",
    title: "Pardon Our Interruption",
    html: "<body>Please verify yourself to continue.</body>",
    httpStatus: 200,
  });

  assert(blocked);
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.evidence.bodyTextSample, /please verify yourself/);
});

test("blocked eBay page gets high-risk guidance", () => {
  const validation = validateProductUrl("https://www.ebay.com/itm/123456789012");
  const snapshot = buildSnapshotFromHtml({
    validation,
    html: `<!doctype html><title>Pardon Our Interruption</title><body>Please verify yourself to continue.</body>`,
    fetchedUrl: "https://www.ebay.com/itm/123456789012",
    httpStatus: 403,
  });

  assert.equal(snapshot.crawl.status, "blocked");
  assert.equal(snapshot.crawl.riskLevel, "high");
  assert.match(snapshot.crawl.userMessage, /风控很高/);
  assert.match(snapshot.report.markdown, /风控很高/);
});

test("partial_success preserves useful title and image when price is missing", () => {
  const validation = validateProductUrl("https://www.amazon.com/dp/B0TESTCAT1");
  const html = amazonHtml().replace('"price":"19.99","priceCurrency":"USD",', "");
  const snapshot = buildSnapshotFromHtml({
    validation,
    html,
    fetchedUrl: validation.requestUrl,
    httpStatus: 200,
  });

  assert.equal(snapshot.crawl.status, "partial_success");
  assert.equal(snapshot.product.title, "Acme Stainless Steel Cat Bowls, 2 Pack Non Slip Pet Food Dishes");
  assert(snapshot.crawl.missingFields.includes("pricing.currentPrice"));
  assert(snapshot.media.mainImages.length > 0);
});

test("crawlProduct uses injected fetch and returns stdout-safe JSON object", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    return {
      status: 200,
      url: String(url),
      text: async () => amazonHtml(),
    };
  };

  const snapshot = await crawlProduct({
    url: "https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1?ref_=noise",
    fetch: fakeFetch,
  });

  assert.equal(calls[0], "https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1");
  assert.equal(snapshot.crawl.status, "success");
  assert.doesNotThrow(() => JSON.stringify(snapshot));
});

test("image extraction deduplicates Amazon and eBay media URLs", () => {
  const images = extractImageTags(`
    <img src="https://m.media-amazon.com/images/I/71-main-a.jpg">
    <img src="https://m.media-amazon.com/images/I/71-main-a.jpg?x=1">
    <img src="https://m.media-amazon.com/images/I/71-main-a._AC_UL165_SR165,165_.jpg">
    <img src="data:image/png;base64,aaa">
    <img src="https://m.media-amazon.com/images/I/sprite.png">
  `);
  assert.deepEqual(images, ["https://m.media-amazon.com/images/I/71-main-a.jpg"]);

  const textImages = extractImageUrlsFromText(
    '"https:\\/\\/i.ebayimg.com\\/images\\/g\\/lamp-a\\/s-l1600.jpg","https:\\/\\/i.ebayimg.com\\/images\\/g\\/lamp-a\\/s-l225.jpg?x=1"',
    "ebay",
  );
  assert.deepEqual(textImages, ["https://i.ebayimg.com/images/g/lamp-a/s-l1600.jpg"]);
});

test("parseCurrencyAndAmount reads symbols and explicit codes", () => {
  assert.deepEqual(parseCurrencyAndAmount("US $42.50", ""), {
    amount: 42.5,
    currency: "USD",
    text: "US $42.50",
  });
  assert.deepEqual(parseCurrencyAndAmount("EUR 12,34", ""), {
    amount: 12.34,
    currency: "EUR",
    text: "EUR 12,34",
  });
});

test("imageItemsForSnapshot lists product images with alt text", () => {
  const validation = validateProductUrl("https://www.amazon.com/Acme-Cat-Bowls/dp/B0TESTCAT1");
  const snapshot = buildSnapshotFromHtml({ validation, html: amazonHtml(), fetchedUrl: validation.requestUrl, httpStatus: 200 });
  assert.deepEqual(imageItemsForSnapshot(snapshot).slice(0, 2), [
    { url: "https://m.media-amazon.com/images/I/71-main-a.jpg", alt: "Amazon 商品图 1" },
    { url: "https://m.media-amazon.com/images/I/71-main-b.jpg", alt: "Amazon 商品图 2" },
  ]);
});

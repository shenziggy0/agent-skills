#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildAnonymousLaunchEndpoint,
  buildSnapshotFromHtml,
  buildSnapshotFromRaw,
  collectDetailContentUrl,
  crawlProduct,
  detectBlocked,
  extractImageUrlsFromText,
  resolveDetailContentUrl,
  validate1688ProductUrl,
} = require("./crawl_1688_product");

function pageWithContext(context, extra = "") {
  return `<!doctype html>
<html>
<head>
  <title>${context.subject || "1688 product"} - 阿里巴巴</title>
  <meta property="og:image" content="https://cbu01.alicdn.com/img/ibank/main-a.jpg">
</head>
<body>
  <img src="https://cbu01.alicdn.com/img/ibank/main-a.jpg" width="800" height="800" alt="main">
  <img src="data:image/png;base64,aaa" alt="inline">
  <img src="https://cbu01.alicdn.com/img/ibank/icon-55-tps.png" alt="icon">
  <img src="https://cbu01.alicdn.com/img/ibank/detail-a.jpg" class="detail-image" width="750" height="1000">
  <script>
    window.context = ${JSON.stringify(context)};
  </script>
  ${extra}
</body>
</html>`;
}

test("buildSnapshotFromHtml parses embedded product data", () => {
  const html = pageWithContext({
    subject: "户外折叠收纳箱",
    featureAttributes: [
      { name: "品牌", value: "SWBOX" },
      { name: "材质", value: "PP" },
    ],
    priceRange: [
      { beginAmount: "2", endAmount: "99", price: "9.90" },
    ],
    minOrderQty: "2",
    unit: "个",
    mainImageList: [
      { fullPathImageURI: "https://cbu01.alicdn.com/img/ibank/main-a.jpg" },
      { fullPathImageURI: "https://cbu01.alicdn.com/img/ibank/main-b.jpg_.webp" },
    ],
    offer: {
      skuMap: {
        "sku-1": {
          specAttrs: [{ name: "颜色", value: "黑色" }],
          discountPrice: "9.90",
          canBookCount: "88",
          skuImageUrl: "https://cbu01.alicdn.com/img/ibank/sku-black.jpg",
        },
      },
    },
    supplier: {
      companyName: "义乌市示例工厂",
    },
  });

  const snapshot = buildSnapshotFromHtml({
    url: "https://detail.1688.com/offer/123456789.html",
    html,
  });

  assert.equal(snapshot.platform, "1688");
  assert.equal(snapshot.crawl.status, "success");
  assert.equal(snapshot.product.offerId, "123456789");
  assert.equal(snapshot.product.title, "户外折叠收纳箱");
  assert.equal(snapshot.attributes[0].name, "品牌");
  assert.equal(snapshot.pricing.currency, "CNY");
  assert.equal(snapshot.pricing.moq, 2);
  assert.equal(snapshot.pricing.ladder[0].price, 9.9);
  assert.equal(snapshot.skus[0].skuId, "sku-1");
  assert.equal(snapshot.skus[0].specs["颜色"], "黑色");
  assert(snapshot.media.mainImages.includes("https://cbu01.alicdn.com/img/ibank/main-a.jpg"));
  assert(snapshot.media.mainImages.includes("https://cbu01.alicdn.com/img/ibank/main-b.jpg"));
  assert.deepEqual(snapshot.media.detailImages, ["https://cbu01.alicdn.com/img/ibank/detail-a.jpg"]);
  assert.equal(snapshot.supplier.name, "义乌市示例工厂");
  assert.match(snapshot.report.markdown, /已从 1688 详情页抓取到该商品信息/);
  assert.match(snapshot.report.markdown, /\*\*商品名称：\*\* 户外折叠收纳箱/);
  assert.match(snapshot.report.markdown, /\| 颜色: 黑色 \| ¥9.90，库存 88 \|/);
});

test("crawlProduct falls back to clean mobile URL and emits markdown report", async () => {
  const desktopBlockedHtml = `<script>var url = "https://detail.1688.com//offer/1010650868016.html/_____tmd_____/punish?x5step=1"; location.href = url;</script>`;
  const mobileHtml = pageWithContext({
    subject: "年新款钓鱼竿套装组合钓箱钓具钓椅钓具手竿鱼护鱼钩折叠钓椅无",
    featureAttributes: [
      { name: "货号", value: "WS878565262654" },
      { name: "品牌", value: "其他" },
      { name: "材质", value: "其他" },
      { name: "产地", value: "中国" },
      { name: "单件重量", value: "约0.1kg" },
    ],
    priceRange: [
      { beginAmount: "1", price: "7.36" },
      { beginAmount: "10", price: "13.36" },
    ],
    minOrderQty: "1",
    unit: "件",
    soldCount: "126件",
    wantBuyCount: "1.3万",
    detailUrl: "https://air.1688.com/pages/od/app-desc/d7p56fw2w/index.html?url=https://itemcdn.tmall.com/1688offer/icoss329786897dcc349ad292269a7&offerId=1010650868016&sellerLoginId=%E6%9E%9C%E8%80%80%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8",
    promotionText: "满50减1 | 满100减2 | 满200减5 | 满500减10",
    serviceGuarantee: ["晚发必赔", "48小时发货", "支持一件代发"],
    keywords: ["钓鱼竿套装", "钓箱", "钓椅", "手竿", "鱼护", "折叠钓椅"],
    supplier: {
      companyName: "常州玮果耀贸易有限公司",
      province: "浙江金华",
      deliveryPromise: "48小时发货，支持晚发必赔",
      shippingPromise: "全店包邮",
    },
    offer: {
      skuMap: {
        "sku-a": {
          specAttrs: [{ name: "款式", value: "盲盒【钓箱/钓椅/手竿/低温小药/鱼护】" }],
          canBookCount: "1",
        },
        "sku-b": {
          specAttrs: [{ name: "款式", value: "盲盒【饵料/小药】" }],
          canBookCount: "1",
        },
      },
    },
  }).replace('<img src="https://cbu01.alicdn.com/img/ibank/detail-a.jpg" class="detail-image" width="750" height="1000">', "");
  const detailHtml = `var offer_details={"content":"<div id=\\"offer-template-0\\"></div><p><img src=\\"https://cbu01.alicdn.com/img/ibank/detail-1.jpg\\"/></p><p><img src=\\"https://cbu01.alicdn.com/img/ibank/detail-2.jpg\\"/></p>"};`;
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith("https://itemcdn.tmall.com/1688offer/")) {
      return {
        status: 200,
        url: String(url),
        text: async () => detailHtml,
      };
    }
    return {
      status: 200,
      url: String(url),
      text: async () => String(url).startsWith("https://m.1688.com/")
        ? mobileHtml
        : desktopBlockedHtml,
    };
  };

  const snapshot = await crawlProduct({
    url: "https://detail.1688.com/offer/1010650868016.html?offerId=1010650868016&hotSaleSkuId=6010412673389",
    timeoutMs: 1000,
    fetch: fakeFetch,
  });

  assert.equal(snapshot.crawl.status, "success");
  assert.equal(snapshot.crawl.method, "mobile_http");
  assert.equal(calls[1], "https://m.1688.com/offer/1010650868016.html");
  assert.deepEqual(snapshot.media.detailImages, [
    "https://cbu01.alicdn.com/img/ibank/detail-1.jpg",
    "https://cbu01.alicdn.com/img/ibank/detail-2.jpg",
  ]);
  assert.match(snapshot.report.markdown, /已从 1688 移动端抓取到该商品信息/);
  assert.match(snapshot.report.markdown, /\*\*商品名称：\*\* 年新款钓鱼竿套装/);
  assert.match(snapshot.report.markdown, /\*\*价格：\*\* ¥7.36 ~ ¥13.36（批发价）/);
  assert.match(snapshot.report.markdown, /\*\*销量：\*\* 已售 126件 \| 1.3万人想买/);
  assert.match(snapshot.report.markdown, /商品详情页顶部图片（主图\/轮播图）/);
  assert.match(snapshot.report.markdown, /!\[商品主图1\]\(https:\/\/cbu01\.alicdn\.com\/img\/ibank\/main-a\.jpg\)/);
  assert.match(snapshot.report.markdown, /\| 款式: 盲盒【钓箱\/钓椅\/手竿\/低温小药\/鱼护】 \| 库存 1 \|/);
  assert.match(snapshot.report.markdown, /\| 货号 \| WS878565262654 \|/);
  assert.match(snapshot.report.markdown, /图文详情图片（下方详情内容）/);
  assert.match(snapshot.report.markdown, /\*\*服务保障：\*\* 晚发必赔、48小时发货、支持一件代发/);
  assert.match(snapshot.report.markdown, /\*\*关键词：\*\* 钓鱼竿套装、钓箱、钓椅、手竿、鱼护、折叠钓椅/);
});

test("detail content url resolves and image urls can be extracted", () => {
  const detailUrl = "https://air.1688.com/pages/od/app-desc/d7p56fw2w/index.html?url=https://itemcdn.tmall.com/1688offer/icoss329786897dcc349ad292269a7&offerId=1010650868016&sellerLoginId=%E6%9E%9C%E8%80%80%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8";
  assert.equal(
    resolveDetailContentUrl(detailUrl),
    "https://itemcdn.tmall.com/1688offer/icoss329786897dcc349ad292269a7",
  );
  assert.equal(
    collectDetailContentUrl({ detailUrl }),
    "https://itemcdn.tmall.com/1688offer/icoss329786897dcc349ad292269a7",
  );
  const urls = extractImageUrlsFromText('var offer_details={"content":"<p><img src=\\"https://cbu01.alicdn.com/img/ibank/a.jpg?x-oss-process=image/format,png\\"/></p>"};');
  assert.deepEqual(urls, ["https://cbu01.alicdn.com/img/ibank/a.jpg?x-oss-process=image/format,png"]);
});

test("partial_success lists missing price and sku fields", () => {
  const html = pageWithContext({
    subject: "只含标题和图片的商品",
    mainImageList: [
      { fullPathImageURI: "https://cbu01.alicdn.com/img/ibank/main-only.jpg" },
    ],
  });

  const snapshot = buildSnapshotFromHtml({
    url: "https://detail.1688.com/offer/222.html",
    html,
  });

  assert.equal(snapshot.crawl.status, "partial_success");
  assert.equal(snapshot.product.title, "只含标题和图片的商品");
  assert(snapshot.crawl.missingFields.includes("attributes"));
  assert(snapshot.crawl.missingFields.includes("skus"));
  assert(snapshot.crawl.missingFields.includes("pricing"));
  assert(!snapshot.crawl.missingFields.includes("media.mainImages"));
});

test("blocked pages do not promote captcha title as product title", () => {
  const snapshot = buildSnapshotFromHtml({
    url: "https://detail.1688.com/offer/333.html/_____tmd_____/punish?x5step=1",
    html: `<!doctype html><title>Captcha Interception</title><body>请拖动滑块完成安全验证</body>`,
  });

  assert.equal(snapshot.crawl.status, "blocked");
  assert.match(snapshot.crawl.blockReason, /Captcha/);
  assert.equal(snapshot.crawl.retryable, false);
  assert.equal(snapshot.crawl.recommendedFallback, "browser_handoff");
  assert.equal(snapshot.crawl.nextAction, "ask_user_to_verify_1688_in_browser");
  assert.match(snapshot.crawl.userMessage, /完成验证/);
  assert.equal(snapshot.product.title, "");
});

test("script-only punish redirect is blocked", () => {
  const snapshot = buildSnapshotFromHtml({
    url: "https://detail.1688.com/offer/333.html",
    html: `<script>var url = "https://detail.1688.com//offer/333.html/_____tmd_____/punish?x5step=1"; location.href = url;</script><!--rgv587_flag:sm-->`,
  });

  assert.equal(snapshot.crawl.status, "blocked");
  assert.match(snapshot.crawl.evidence.bodyTextSample, /punish/);
  assert.equal(snapshot.crawl.retryable, false);
  assert.equal(snapshot.crawl.recommendedFallback, "browser_handoff");
  assert.equal(snapshot.product.title, "");
});

test("detectBlocked catches login and slider evidence", () => {
  const blocked = detectBlocked({
    url: "https://login.1688.com/member/signin.htm",
    title: "登录 - 1688",
    bodyText: "登录后查看商品信息",
  });

  assert(blocked);
  assert.equal(blocked.status, "blocked");
});

test("image extraction deduplicates and filters inline or icon images", () => {
  const snapshot = buildSnapshotFromHtml({
    url: "https://detail.1688.com/offer/444.html",
    html: pageWithContext({
      subject: "图片过滤商品",
      mainImageList: [
        { fullPathImageURI: "https://cbu01.alicdn.com/img/ibank/main-a.jpg" },
        { fullPathImageURI: "https://cbu01.alicdn.com/img/ibank/main-a.jpg?x=1" },
      ],
    }),
  });

  assert.equal(snapshot.media.mainImages.filter((url) => url.includes("main-a.jpg")).length, 1);
  assert(!snapshot.media.mainImages.some((url) => url.startsWith("data:")));
  assert(!snapshot.media.mainImages.some((url) => url.includes("55-tps")));
});

test("validate1688ProductUrl rejects non-offer URLs", () => {
  const result = validate1688ProductUrl("https://www.example.com/product/123");
  assert.equal(result.ok, false);
  assert.equal(result.code, "unsupported_url");
});

test("buildSnapshotFromRaw supports direct raw fixtures", () => {
  const snapshot = buildSnapshotFromRaw({
    url: "https://detail.1688.com/offer/555.html",
    title: "RAW 商品",
    images: ["https://cbu01.alicdn.com/img/ibank/raw-main.jpg"],
    embeddedDataCandidates: [{
      key: "window.__INIT_DATA",
      value: {
        featureAttributes: [{ name: "货号", value: "RAW-555" }],
        price: "12.30",
      },
    }],
  });

  assert.equal(snapshot.crawl.status, "partial_success");
  assert.equal(snapshot.product.title, "RAW 商品");
  assert.equal(snapshot.attributes[0].value, "RAW-555");
  assert.equal(snapshot.pricing.ladder[0].price, 12.3);
});

test("anonymous browser endpoint uses temporary profile not /data", () => {
  const endpoint = buildAnonymousLaunchEndpoint(
    "http://localhost:9222",
    "anon1688-test",
    "/tmp/1688-public-anon1688-test",
  );
  const launch = JSON.parse(Buffer.from(new URL(endpoint).searchParams.get("launch"), "base64").toString("utf8"));

  assert.equal(new URL(endpoint).searchParams.get("trackingId"), "anon1688-test");
  assert.equal(launch.userDataDir, "/tmp/1688-public-anon1688-test");
  assert.notEqual(launch.userDataDir, "/data");
  assert(launch.args.includes("--user-data-dir=/tmp/1688-public-anon1688-test"));
});

#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const path = require("node:path");

const PLATFORM = "1688";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_REQUIRED_FIELDS = [
  "product.title",
  "attributes",
  "skus",
  "pricing",
  "media.mainImages",
];
const BLOCKED_NEXT_ACTION = {
  retryable: false,
  recommendedFallback: "browser_handoff",
  nextAction: "ask_user_to_verify_1688_in_browser",
  userMessage: "1688 返回了登录/验证码/滑块/风控拦截页。请用户在浏览器中打开该商品页并完成验证后，再走 1688-product-extract 的登录态共享浏览器路径重新抓取。",
};
const METHOD_LABELS = {
  http: "详情页",
  mobile_http: "移动端",
  browser: "匿名浏览器",
  none: "未执行",
};

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function text(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "boolean") return value ? "true" : "false";
  }
  return "";
}

function number(...values) {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "string") continue;
    const normalized = value.replace(/[,，]/g, "").match(/\d+(?:\.\d+)?/);
    if (normalized) return Number(normalized[0]);
  }
  return null;
}

function array(...values) {
  for (const value of values) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function normalizeName(value) {
  return text(value)
    .toLowerCase()
    .replace(/[\s_\-:：/\\（）()【】\[\]「」"'“”‘’]+/g, "");
}

function decodeHtmlEntities(value) {
  return text(value)
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#x22;/gi, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function normalizeBrowserUrl(value) {
  const raw = text(value);
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  return raw;
}

function normalizeImageUrl(value) {
  const raw = decodeHtmlEntities(normalizeBrowserUrl(value)).trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) return "";
  if (!/^https?:\/\//i.test(raw)) return "";
  return raw.replace(/\.jpg_\.webp(?=([?#]|$))/i, ".jpg");
}

function imageDedupKey(url) {
  return normalizeImageUrl(url)
    .replace(/[?#].*$/, "")
    .replace(/_\.webp$/i, "");
}

function looksLikeImageUrl(value) {
  const url = normalizeImageUrl(value);
  if (!url) return false;
  if (!/\.(?:jpe?g|png|webp)(?:[_.?/#]|$)/i.test(url)) return false;
  const lower = url.toLowerCase();
  if (/(?:-|_)55-tps|(?:-|_)2-tps|_sum\.jpg|_gg_dtc|sprite|icon|logo|loading|placeholder|transparent/.test(lower)) {
    return false;
  }
  return true;
}

function uniqueImages(...values) {
  const seen = new Set();
  const result = [];
  for (const item of values.flatMap((value) => array(value))) {
    const normalized = normalizeImage(item);
    if (!normalized) continue;
    const key = imageDedupKey(normalized.url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

function extractImageUrlsFromText(value) {
  const raw = text(value);
  if (!raw) return [];
  const matches = raw.match(/https?:\/\/[^"'`\s<>\\]+?\.(?:jpe?g|png|webp)(?:\?[^"'`\s<>\\]*)?/gi) || [];
  return uniqueImages(matches).map((item) => item.url);
}

function resolveDetailContentUrl(value) {
  const raw = text(value);
  if (!raw) return "";
  if (/^https?:\/\/itemcdn\.tmall\.com\/1688offer\//i.test(raw)) return raw;
  if (!/^https?:\/\/air\.1688\.com\/pages\/od\/app-desc\//i.test(raw)) return "";
  try {
    const parsed = new URL(raw);
    const embedded = text(parsed.searchParams.get("url"), parsed.searchParams.get("contentUrl"));
    if (!embedded) return "";
    return normalizeBrowserUrl(decodeURIComponent(embedded));
  } catch {
    return "";
  }
}

function collectDetailContentUrl(...sources) {
  let result = "";
  const seen = new WeakSet();
  for (const source of sources) {
    walk(source, (value) => {
      if (result) return;
      const record = asRecord(value);
      for (const child of Object.values(record)) {
        if (typeof child !== "string") continue;
        const resolved = resolveDetailContentUrl(child);
        if (resolved) {
          result = resolved;
          break;
        }
      }
    }, [], seen);
    if (result) break;
  }
  return result;
}

function normalizeImage(item) {
  if (typeof item === "string") {
    const url = normalizeImageUrl(item);
    return looksLikeImageUrl(url) ? { url } : null;
  }
  const record = asRecord(item);
  const url = normalizeImageUrl(
    record.url ||
      record.src ||
      record.currentSrc ||
      record.href ||
      record.image ||
      record.imgUrl ||
      record.picUrl ||
      record.fullPathImageURI ||
      record.imageUrl ||
      record.originalUrl,
  );
  if (!looksLikeImageUrl(url)) return null;
  return {
    url,
    alt: text(record.alt, record.title),
    width: number(record.width, record.w),
    height: number(record.height, record.h),
    type: text(record.type),
  };
}

function extractOfferIdFromUrl(url) {
  const value = text(url);
  const match = value.match(/\/offer\/(\d+)\.html/i) || value.match(/[?&]offerId=(\d+)/i);
  return match ? match[1] : "";
}

function validate1688ProductUrl(url) {
  const raw = text(url);
  if (!raw) {
    return { ok: false, code: "missing_url", error: "Missing --url" };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, code: "invalid_url", error: "Invalid URL" };
  }
  const host = parsed.hostname.toLowerCase();
  const offerId = extractOfferIdFromUrl(parsed.toString());
  if (!/(^|\.)1688\.com$/.test(host) || !offerId) {
    return {
      ok: false,
      code: "unsupported_url",
      error: "Only single 1688 offer detail URLs are supported",
      sourceUrl: parsed.toString(),
    };
  }
  return { ok: true, url: parsed.toString(), offerId };
}

function buildMobileOfferUrl(url) {
  const offerId = extractOfferIdFromUrl(url);
  return offerId ? `https://m.1688.com/offer/${offerId}.html` : "";
}

function stripScriptsForText(html) {
  return text(html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ");
}

function htmlToText(html) {
  return decodeHtmlEntities(
    stripScriptsForText(html)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function extractTitleFromHtml(html) {
  const titleMatch = text(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return decodeHtmlEntities(titleMatch?.[1] || "")
    .replace(/\s*[-_]\s*阿里巴巴.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseHtmlAttributes(tag) {
  const attrs = {};
  const source = text(tag);
  for (const match of source.matchAll(/([:@\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    attrs[match[1].toLowerCase()] = decodeHtmlEntities(match[3] ?? match[4] ?? match[5] ?? "");
  }
  return attrs;
}

function extractHtmlImages(html) {
  const result = [];
  for (const match of text(html).matchAll(/<img\b[^>]*>/gi)) {
    const attrs = parseHtmlAttributes(match[0]);
    const url = attrs["current-src"] || attrs.currentsrc || attrs.src || attrs["data-src"] || attrs["data-original"] || attrs["data-lazy-src"];
    const classText = `${attrs.class || ""} ${attrs.alt || ""} ${attrs["data-mod"] || ""}`;
    result.push({
      url,
      alt: attrs.alt,
      width: number(attrs.width),
      height: number(attrs.height),
      type: /detail|desc|content|module|offerdesc|description/i.test(classText) ? "detail" : "",
    });
  }
  for (const match of text(html).matchAll(/<meta\b[^>]*(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*>/gi)) {
    const attrs = parseHtmlAttributes(match[0]);
    result.push({ url: attrs.content });
  }
  return result;
}

function extractScriptContents(html) {
  const scripts = [];
  for (const match of text(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = parseHtmlAttributes(match[1] || "");
    scripts.push({
      type: attrs.type || "",
      content: decodeHtmlEntities(match[2] || "").trim(),
    });
  }
  return scripts;
}

function findBalancedLiteral(source, startIndex) {
  const opener = source[startIndex];
  const closer = opener === "{" ? "}" : opener === "[" ? "]" : "";
  if (!closer) return "";
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = startIndex; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = "";
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === opener) depth += 1;
    if (char === closer) {
      depth -= 1;
      if (depth === 0) return source.slice(startIndex, index + 1);
    }
  }
  return "";
}

function parseJsonLiteral(value) {
  const raw = text(value);
  if (!raw) return null;
  const candidates = [
    raw,
    raw.replace(/,\s*([}\]])/g, "$1"),
    raw.replace(/\bundefined\b/g, "null").replace(/,\s*([}\]])/g, "$1"),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next candidate
    }
  }
  return null;
}

function extractEmbeddedData(html) {
  const scripts = extractScriptContents(html);
  const data = [];
  const names = [
    "window.context",
    "context",
    "window.__INIT_DATA",
    "__INIT_DATA",
    "window.__INITIAL_STATE__",
    "__INITIAL_STATE__",
    "window.__GLOBAL_DATA",
    "__GLOBAL_DATA",
    "window.__PAGE_DATA__",
    "__PAGE_DATA__",
    "window.__offerDetailData",
    "__offerDetailData",
    "offerDetailData",
    "pageData",
  ];

  for (const script of scripts) {
    if (/json/i.test(script.type)) {
      const parsed = parseJsonLiteral(script.content);
      if (parsed) data.push({ key: script.type || "json-script", value: parsed });
    }

    for (const name of names) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:var\\s+|let\\s+|const\\s+)?${escaped}\\s*=`, "g");
      let match;
      while ((match = re.exec(script.content))) {
        const literalStart = script.content.slice(re.lastIndex).search(/[{[]/);
        if (literalStart < 0) continue;
        const start = re.lastIndex + literalStart;
        const literal = findBalancedLiteral(script.content, start);
        if (!literal) continue;
        const parsed = parseJsonLiteral(literal);
        if (parsed) data.push({ key: name, value: parsed });
        re.lastIndex = start + Math.max(literal.length, 1);
      }
    }
  }

  return dedupeEmbeddedData(data);
}

function dedupeEmbeddedData(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const signature = `${item.key}:${JSON.stringify(item.value).slice(0, 500)}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    result.push(item);
  }
  return result;
}

function walk(value, visit, pathParts = [], seen = new WeakSet()) {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  visit(value, pathParts);
  if (Array.isArray(value)) {
    value.forEach((child, index) => walk(child, visit, pathParts.concat(String(index)), seen));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    walk(child, visit, pathParts.concat(key), seen);
  }
}

function readField(record, names) {
  for (const name of names) {
    const value = text(record[name]);
    if (value) return value;
  }
  return "";
}

function normalizeAttribute(item) {
  if (typeof item === "string") {
    const parts = item.split(/[:：]/);
    if (parts.length >= 2) return { name: parts.shift().trim(), value: parts.join(":").trim() };
    return null;
  }
  const record = asRecord(item);
  const name = readField(record, ["name", "label", "key", "attrName", "attributeName", "title", "propName"]);
  const value = readField(record, ["value", "text", "attrValue", "attributeValue", "content", "valueName", "propValue"]);
  return name || value ? { name, value } : null;
}

function collectAttributes(...sources) {
  const byKey = new Map();
  const add = (item) => {
    const attr = normalizeAttribute(item);
    if (!attr) return;
    const key = normalizeName(attr.name || attr.value);
    if (!key || byKey.has(key)) return;
    byKey.set(key, attr);
  };

  for (const source of sources) {
    walk(source, (value, pathParts) => {
      const pathName = normalizeName(pathParts.join("."));
      if (!Array.isArray(value)) return;
      const likelyAttrPath = /(attribute|attributes|featureattribute|property|properties|props|prop)/i.test(pathName);
      if (!likelyAttrPath) return;
      value.forEach(add);
    });
  }

  return [...byKey.values()];
}

function normalizeSpecs(value) {
  if (!Array.isArray(value)) return asRecord(value);
  const specs = {};
  for (const item of value) {
    const attr = normalizeAttribute(item);
    if (attr?.name && attr.value) specs[attr.name] = attr.value;
  }
  return specs;
}

function normalizeSkuRecord(item, fallbackSkuId = "") {
  const record = asRecord(item);
  const price = number(record.price, record.salePrice, record.discountPrice, record.skuPrice, record.priceText);
  const priceCent = number(record.priceCent, record.priceInCent, record.discountPriceCent);
  return {
    skuId: text(record.skuId, record.id, record.sku_id, record.specId, record.skuIdStr, fallbackSkuId),
    specs: normalizeSpecs(record.specs || record.attributes || record.properties || record.specAttrs || record.skuAttrs),
    price: price ?? (priceCent !== null ? priceCent / 100 : null),
    stock: number(record.stock, record.canBookCount, record.amountOnSale, record.inventory, record.quantity, record.count),
    image: text(record.image, record.imgUrl, record.skuImageUrl, record.picUrl, record.pictureUrl),
  };
}

function collectSkus(...sources) {
  const byKey = new Map();
  const add = (item, fallbackSkuId = "") => {
    const sku = normalizeSkuRecord(item, fallbackSkuId);
    if (!sku.skuId && Object.keys(sku.specs).length === 0 && !sku.image && sku.price === null && sku.stock === null) return;
    const key = sku.skuId || `${JSON.stringify(sku.specs)}|${sku.image}|${sku.price}|${sku.stock}`;
    if (!byKey.has(key)) byKey.set(key, sku);
  };

  for (const source of sources) {
    walk(source, (value, pathParts) => {
      const pathName = normalizeName(pathParts.join("."));
      if (Array.isArray(value) && /sku|spec/.test(pathName)) {
        value.forEach((item) => add(item));
      }
      const record = asRecord(value);
      if (record.skuId || record.sku_id || record.skuIdStr || record.specId || record.specAttrs || record.skuAttrs) {
        add(record);
      }
      if (!Array.isArray(value) && /sku/.test(pathName)) {
        for (const [skuId, child] of Object.entries(record)) {
          if (child && typeof child === "object" && !Array.isArray(child)) add(child, skuId);
        }
      }
    });
  }

  return [...byKey.values()];
}

function normalizePriceLadderItem(item) {
  const record = asRecord(item);
  return {
    minQty: number(record.minQty, record.beginAmount, record.startQuantity, record.amount, record.startAmount),
    maxQty: number(record.maxQty, record.endAmount, record.endQuantity),
    price: number(record.price, record.value, record.discountPrice, record.salePrice, record.priceText),
  };
}

function collectPricing(...sources) {
  const ladder = [];
  let moq = null;
  let unit = "";
  let singlePrice = null;

  const readRecord = (record) => {
    if (moq === null) moq = number(record.moq, record.minOrderQty, record.minOrderQuantity, record.minQuantity, record.beginAmount);
    if (!unit) unit = text(record.unit, record.unitName, record.saleUnit, record.quantityUnit);
    if (singlePrice === null) singlePrice = number(record.price, record.salePrice, record.discountPrice, record.priceText, record.offerPrice);
  };

  for (const source of sources) {
    walk(source, (value, pathParts) => {
      const pathName = normalizeName(pathParts.join("."));
      if (Array.isArray(value) && /price|ladder|range|offerprice/.test(pathName)) {
        for (const item of value) {
          const priceItem = normalizePriceLadderItem(item);
          if (priceItem.minQty !== null || priceItem.price !== null) ladder.push(priceItem);
        }
      }
      if (value && typeof value === "object" && !Array.isArray(value)) readRecord(value);
    });
  }

  if (ladder.length === 0 && singlePrice !== null) {
    ladder.push({ minQty: moq, maxQty: null, price: singlePrice });
  }

  return {
    currency: "CNY",
    moq,
    unit,
    ladder: dedupePriceLadder(ladder),
  };
}

function dedupePriceLadder(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = `${item.minQty ?? ""}|${item.maxQty ?? ""}|${item.price ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function collectImagesFromData(...sources) {
  const result = [];
  for (const source of sources) {
    walk(source, (value, pathParts) => {
      const pathName = pathParts.join(".");
      const detail = /detail|desc|content|module|offerdesc|description/i.test(pathName);
      if (typeof value === "string" && looksLikeImageUrl(value)) {
        result.push({ url: value, type: detail ? "detail" : "" });
        return;
      }
      const record = asRecord(value);
      const maybeImage = normalizeImage(record);
      if (maybeImage) {
        result.push({ ...maybeImage, type: maybeImage.type || (detail ? "detail" : "") });
      }
    });
  }
  return result;
}

function collectSupplier(...sources) {
  const supplier = {};
  const fields = {
    name: ["companyName", "supplierName", "sellerCompanyName", "shopName", "memberName", "loginId"],
    location: ["location", "province", "city", "deliveryAddress", "shippingFrom"],
    shopUrl: ["shopUrl", "supplierUrl", "url"],
    deliveryPromise: ["deliveryPromise", "sendGoodsTime", "deliveryTime", "leadTime"],
    shippingPromise: ["shippingPromise", "shipping", "freight", "postage"],
  };
  for (const source of sources) {
    walk(source, (value) => {
      const record = asRecord(value);
      for (const [target, names] of Object.entries(fields)) {
        if (!supplier[target]) supplier[target] = readField(record, names);
      }
    });
  }
  return Object.fromEntries(Object.entries(supplier).filter(([, value]) => Boolean(value)));
}

function collectTrade(...sources) {
  const trade = {};
  const fields = {
    sold: ["sold", "soldCount", "saleQuantity", "saleCount", "bookedCount", "monthSold"],
    wantBuy: ["wantBuy", "wantBuyCount", "wantCount", "favoriteCount"],
    promotion: ["promotion", "promotionText", "activity", "activityText", "couponText"],
    services: ["services", "serviceGuarantee", "serviceGuarantees", "guarantees", "promiseList"],
    keywords: ["keywords", "keyword", "tags", "tagList"],
  };
  for (const source of sources) {
    walk(source, (value) => {
      const record = asRecord(value);
      for (const [target, names] of Object.entries(fields)) {
        if (trade[target]) continue;
        for (const name of names) {
          const item = record[name];
          if (Array.isArray(item)) {
            const joined = item.map((entry) => text(entry?.name, entry?.title, entry?.text, entry?.value, entry)).filter(Boolean).join("、");
            if (joined) trade[target] = joined;
            continue;
          }
          const valueText = text(item);
          if (valueText) trade[target] = valueText;
        }
      }
    });
  }
  return Object.fromEntries(Object.entries(trade).filter(([, value]) => Boolean(value)));
}

function collectFirstTextField(sources, names) {
  const normalizedNames = new Set(names.map(normalizeName));
  for (const source of sources) {
    let found = "";
    walk(source, (value) => {
      if (found || !value || typeof value !== "object" || Array.isArray(value)) return;
      for (const [key, child] of Object.entries(value)) {
        if (normalizedNames.has(normalizeName(key))) {
          found = text(child);
          if (found) return;
        }
      }
    });
    if (found) return found;
  }
  return "";
}

function detectBlocked(raw) {
  const url = text(raw.url, raw.sourceUrl).toLowerCase();
  const title = text(raw.title, raw.pageTitle).toLowerCase();
  const body = [
    text(raw.bodyText),
    text(raw.bodyTextSample),
    text(raw.htmlSample),
    text(raw.scriptText),
  ].join("\n").toLowerCase();
  const urlBlocked =
    /_____tmd_____\/punish|\/punish\b|x5sec|login\.taobao\.com|passport\.1688\.com|login\.1688\.com/.test(url);
  const titleBlocked = /captcha|interception|login|登录|验证码|安全验证|滑块|访问验证/.test(title);
  const bodyBlocked =
    /_____tmd_____|\/punish\b|x5sec|baxia|请拖动滑块|拖动滑块|验证码|安全验证|访问验证|captcha|slider|verify|verification|请登录|登录后查看|环境异常/.test(body);
  if (!urlBlocked && !titleBlocked && !bodyBlocked) return null;
  return {
    status: "blocked",
    blockReason: text(raw.title, raw.pageTitle) || "1688 verification or login page detected",
    evidence: {
      url: text(raw.url, raw.sourceUrl),
      title: text(raw.title, raw.pageTitle),
      bodyTextSample: [
        text(raw.bodyText),
        text(raw.bodyTextSample),
        text(raw.htmlSample),
        text(raw.scriptText),
      ].filter(Boolean).join("\n").slice(0, 500),
    },
  };
}

function missingFieldsFor(snapshot) {
  const missing = [];
  if (!snapshot.product.title) missing.push("product.title");
  if (snapshot.attributes.length === 0) missing.push("attributes");
  if (snapshot.skus.length === 0) missing.push("skus");
  if (snapshot.pricing.ladder.length === 0) missing.push("pricing");
  if (snapshot.media.mainImages.length === 0) missing.push("media.mainImages");
  return missing;
}

function statusFor(snapshot, blocked) {
  if (blocked) return "blocked";
  const hasProductEvidence = Boolean(
    snapshot.product.title ||
      snapshot.media.mainImages.length > 0 ||
      snapshot.attributes.length > 0 ||
      snapshot.pricing.ladder.length > 0 ||
      snapshot.skus.length > 0,
  );
  if (!hasProductEvidence) return "failed";
  const missing = missingFieldsFor(snapshot);
  return missing.length > 0 ? "partial_success" : "success";
}

function formatCurrency(value) {
  return value === null || value === undefined ? "" : `¥${Number(value).toFixed(2).replace(/\.00$/, "")}`;
}

function formatPriceSummary(pricing) {
  const ladder = array(pricing?.ladder).filter((item) => item.price !== null && item.price !== undefined);
  if (ladder.length === 0) return "";
  const prices = ladder.map((item) => item.price).filter((value) => typeof value === "number");
  if (prices.length === 0) return "";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = min === max ? formatCurrency(min) : `${formatCurrency(min)} ~ ${formatCurrency(max)}`;
  const suffix = ladder.length > 1 ? "（批发价）" : "";
  return `${range}${suffix}`;
}

function formatSkuRows(skus) {
  const seen = new Set();
  const rows = [];
  for (const sku of array(skus)) {
    const specs = asRecord(sku.specs);
    const specText = Object.entries(specs).map(([name, value]) => `${name}: ${value}`).join(" / ");
    const title = specText || sku.skuId || "未命名款式";
    const descParts = [];
    if (sku.price !== null && sku.price !== undefined) descParts.push(formatCurrency(sku.price));
    if (sku.stock !== null && sku.stock !== undefined) descParts.push(`库存 ${sku.stock}`);
    const row = { title, desc: descParts.join("，") || "必得1件" };
    const key = `${row.title}|${row.desc}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
    if (rows.length >= 20) break;
  }
  return rows;
}

function findAttribute(attributes, names) {
  const wanted = new Set(names.map(normalizeName));
  for (const attr of array(attributes)) {
    if (wanted.has(normalizeName(attr.name))) return text(attr.value);
  }
  return "";
}

function keywordsFromSnapshot(snapshot) {
  const explicit = text(snapshot.trade?.keywords);
  if (explicit) return explicit;
  const title = text(snapshot.product?.title);
  if (!title) return "";
  return title
    .replace(/[，。、“”【】\[\]（）()]/g, " ")
    .split(/\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2)
    .slice(0, 8)
    .join("、");
}

function appendImageList(lines, title, images, altPrefix, limit = 12) {
  const urls = array(images).filter(Boolean).slice(0, limit);
  if (urls.length === 0) return;
  lines.push("");
  lines.push(`**${title}：**`);
  lines.push("");
  for (const [index, url] of urls.entries()) {
    lines.push(`${index + 1}. ![${altPrefix}${index + 1}](${url})`);
  }
}

function buildMarkdownReport(snapshot) {
  const lines = [];
  const methodLabel = METHOD_LABELS[snapshot.crawl.method] || snapshot.crawl.method || "页面";
  if (snapshot.crawl.status === "blocked") {
    return [
      `未能直接抓取该商品信息：1688 ${methodLabel}返回了验证/风控页面。`,
      "",
      `- 商品 ID：${snapshot.product.offerId || "未知"}`,
      `- 建议动作：${snapshot.crawl.userMessage || "请用户完成浏览器验证后重新抓取。"}`,
    ].join("\n");
  }
  if (snapshot.crawl.status === "failed") {
    return [
      "未能抓取到有效商品信息。",
      "",
      `- 商品 ID：${snapshot.product.offerId || "未知"}`,
      `- 原因：${snapshot.crawl.error || "没有商品证据"}`,
    ].join("\n");
  }

  lines.push(`已从 1688 ${methodLabel}抓取到该商品信息，整理如下：`);
  lines.push("");
  if (snapshot.product.title) lines.push(`**商品名称：** ${snapshot.product.title}`);
  const priceSummary = formatPriceSummary(snapshot.pricing);
  if (priceSummary) {
    lines.push("");
    lines.push(`**价格：** ${priceSummary}`);
    const moq = snapshot.pricing.moq ? `${snapshot.pricing.moq}${snapshot.pricing.unit || "件"}起批` : "";
    if (moq) lines.push(`- 起批量：${moq}`);
  }
  if (snapshot.trade.sold || snapshot.trade.wantBuy) {
    lines.push("");
    lines.push(`**销量：** ${[snapshot.trade.sold && `已售 ${snapshot.trade.sold}`, snapshot.trade.wantBuy && `${snapshot.trade.wantBuy}人想买`].filter(Boolean).join(" | ")}`);
  }
  if (snapshot.supplier.name || snapshot.supplier.location || snapshot.supplier.deliveryPromise || snapshot.supplier.shippingPromise) {
    lines.push("");
    lines.push("**店铺信息：**");
    if (snapshot.supplier.name) lines.push(`- 卖家：${snapshot.supplier.name}`);
    if (snapshot.supplier.location) lines.push(`- 所在地：${snapshot.supplier.location}`);
    if (snapshot.supplier.deliveryPromise) lines.push(`- 发货承诺：${snapshot.supplier.deliveryPromise}`);
    if (snapshot.supplier.shippingPromise) lines.push(`- 包邮：${snapshot.supplier.shippingPromise}`);
  }
  if (snapshot.trade.promotion) {
    lines.push("");
    lines.push("**优惠活动：**");
    lines.push(`- ${snapshot.trade.promotion}`);
  }
  appendImageList(lines, "商品详情页顶部图片（主图/轮播图）", snapshot.media.mainImages, "商品主图");
  const skuRows = formatSkuRows(snapshot.skus);
  if (skuRows.length > 0) {
    lines.push("");
    lines.push("**规格款式（SKU）：**");
    lines.push("");
    lines.push("| 款式 | 说明 |");
    lines.push("|---|---|");
    for (const row of skuRows) lines.push(`| ${row.title} | ${row.desc} |`);
  }
  if (snapshot.attributes.length > 0) {
    lines.push("");
    lines.push("**商品属性：**");
    lines.push("");
    lines.push("| 属性 | 值 |");
    lines.push("|---|---|");
    for (const attr of snapshot.attributes.slice(0, 30)) {
      lines.push(`| ${attr.name || "-"} | ${attr.value || "-"} |`);
    }
  }
  appendImageList(lines, "图文详情图片（下方详情内容）", snapshot.media.detailImages, "图文详情图");
  if (snapshot.trade.services) {
    lines.push("");
    lines.push(`**服务保障：** ${snapshot.trade.services}`);
  }
  const keywords = keywordsFromSnapshot(snapshot);
  if (keywords) {
    lines.push("");
    lines.push(`**关键词：** ${keywords}`);
  }
  const weight = findAttribute(snapshot.attributes, ["单件重量", "重量", "毛重"]);
  if (weight || priceSummary) {
    lines.push("");
    const comments = [];
    if (priceSummary) comments.push(`价格区间为 ${priceSummary.replace("（批发价）", "")}`);
    if (weight) comments.push(`单件重量 ${weight}`);
    comments.push("后续选品或上架前仍需确认供货、物流与跨境合规要求");
    lines.push(`${comments.join("，")}。`);
  }
  return lines.join("\n");
}

function attachReport(snapshot) {
  snapshot.report = {
    format: "markdown",
    markdown: buildMarkdownReport(snapshot),
  };
  return snapshot;
}

async function supplementDetailImages(snapshot, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (!snapshot || snapshot.crawl.status === "blocked" || snapshot.crawl.status === "failed") return snapshot;
  if (!snapshot.media || !Array.isArray(snapshot.media.detailImages)) return attachReport(snapshot);
  if (snapshot.media.detailImages.length > 0) return attachReport(snapshot);

  const detailContentUrl = collectDetailContentUrl(
    snapshot.rawExtract,
    snapshot.crawl.evidence,
    snapshot.product,
    snapshot.media,
    snapshot.supplier,
    snapshot.trade,
  );
  if (!detailContentUrl) return attachReport(snapshot);

  try {
    const fetched = await fetchHtml(detailContentUrl, timeoutMs, fetchImpl);
    const extracted = uniqueImages(
      extractImageUrlsFromText(fetched.html),
      extractHtmlImages(fetched.html),
    ).map((item) => item.url);
    const mainKeys = new Set((snapshot.media.mainImages || []).map((url) => imageDedupKey(url)));
    const detailImages = extracted.filter((url) => url && !mainKeys.has(imageDedupKey(url)));
    snapshot.media.detailImages = detailImages.slice(0, 20);
    snapshot.crawl.evidence = {
      ...snapshot.crawl.evidence,
      detailContentUrl,
      detailImageCount: snapshot.media.detailImages.length,
    };
  } catch (error) {
    snapshot.crawl.evidence = {
      ...snapshot.crawl.evidence,
      detailContentUrl,
      detailImageError: error.message,
    };
  }

  return attachReport(snapshot);
}

function buildSnapshotFromRaw(raw, options = {}) {
  const sourceUrl = text(raw.url, raw.sourceUrl, options.sourceUrl);
  const offerId = text(raw.offerId) || extractOfferIdFromUrl(sourceUrl);
  const embeddedValues = array(raw.embeddedDataCandidates).map((item) => item?.value ?? item);
  const sources = [raw, ...embeddedValues];
  const attributes = collectAttributes(...sources);
  const skus = collectSkus(...sources);
  const pricing = collectPricing(...sources);
  const dataImages = collectImagesFromData(...sources);
  const htmlImages = uniqueImages(raw.images);
  const allImages = uniqueImages(dataImages, htmlImages);
  const detailImages = uniqueImages(allImages.filter((item) => normalizeName(item.type).includes("detail"))).map((item) => item.url);
  const mainImages = uniqueImages(allImages.filter((item) => !normalizeName(item.type).includes("detail"))).map((item) => item.url).slice(0, 20);
  const blocked = detectBlocked(raw);

  const snapshot = {
    platform: PLATFORM,
    crawl: {
      status: "failed",
      sourceUrl,
      crawledAt: text(raw.crawledAt) || new Date().toISOString(),
      method: text(raw.method, options.method) || "http",
      missingFields: [],
      retryable: true,
      recommendedFallback: "",
      nextAction: "",
      userMessage: "",
      evidence: {
        title: text(raw.title),
        bodyTextSample: text(raw.bodyText, raw.bodyTextSample).slice(0, 500),
        embeddedDataKeys: array(raw.embeddedDataCandidates).map((item) => text(item?.key)).filter(Boolean).slice(0, 20),
      },
    },
    product: {
      offerId,
      title: blocked ? "" : text(
        collectFirstTextField(sources, ["subject", "title", "productTitle", "offerTitle", "name", "productName"]),
        raw.title,
      ),
      subtitle: text(collectFirstTextField(sources, ["subtitle", "subTitle", "sellingPoint", "shortTitle"])),
    },
    attributes,
    skus,
    pricing,
    media: {
      mainImages,
      detailImages,
    },
    supplier: collectSupplier(...sources),
    trade: collectTrade(...sources),
    rawExtract: raw,
  };

  snapshot.crawl.missingFields = missingFieldsFor(snapshot);
  snapshot.crawl.status = statusFor(snapshot, blocked);
  if (blocked) {
    snapshot.crawl.blockReason = blocked.blockReason;
    snapshot.crawl.evidence = { ...snapshot.crawl.evidence, ...blocked.evidence };
    Object.assign(snapshot.crawl, BLOCKED_NEXT_ACTION);
  }
  if (snapshot.crawl.status === "failed" && !blocked) {
    snapshot.crawl.error = text(raw.error) || "No product evidence found";
  }
  return JSON.parse(JSON.stringify(attachReport(snapshot)));
}

function buildSnapshotFromHtml({ url, html, method = "http", responseStatus = 200 }) {
  const embeddedDataCandidates = extractEmbeddedData(html);
  const raw = {
    url,
    method,
    responseStatus,
    title: extractTitleFromHtml(html),
    bodyText: htmlToText(html).slice(0, 4000),
    htmlSample: text(html).slice(0, 4000),
    images: extractHtmlImages(html),
    embeddedDataCandidates,
  };
  return buildSnapshotFromRaw(raw, { sourceUrl: url, method });
}

function failedSnapshot(url, code, message, options = {}) {
  const sourceUrl = text(url);
  const snapshot = {
    platform: PLATFORM,
    crawl: {
      status: "failed",
      sourceUrl,
      crawledAt: new Date().toISOString(),
      method: text(options.method) || "none",
      missingFields: DEFAULT_REQUIRED_FIELDS.slice(),
      retryable: true,
      recommendedFallback: "",
      nextAction: "",
      userMessage: "",
      errorCode: code,
      error: message,
      evidence: asRecord(options.evidence),
    },
    product: {
      offerId: extractOfferIdFromUrl(sourceUrl),
      title: "",
      subtitle: "",
    },
    attributes: [],
    skus: [],
    pricing: { currency: "CNY", moq: null, unit: "", ladder: [] },
    media: { mainImages: [], detailImages: [] },
    supplier: {},
    trade: {},
    report: {
      format: "markdown",
      markdown: "",
    },
    rawExtract: {},
  };
  return attachReport(snapshot);
}

async function fetchHtml(url, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, options = {}) {
  const mobile = Boolean(options.mobile);
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "User-Agent": mobile
        ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
      "Cache-Control": "no-cache",
      "Pragma": "no-cache",
      "Referer": mobile ? "https://m.1688.com/" : "https://www.1688.com/",
      "Sec-Fetch-Dest": "document",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "same-origin",
      "Upgrade-Insecure-Requests": "1",
    },
  });
  const html = await response.text();
  return { html, status: response.status, url: response.url || url };
}

function shouldTryBrowserFallback(snapshot) {
  if (!snapshot || snapshot.crawl.status === "success" || snapshot.crawl.status === "blocked") return false;
  return snapshot.crawl.missingFields.includes("product.title") || snapshot.crawl.missingFields.includes("media.mainImages");
}

function buildAnonymousLaunchEndpoint(baseUrl, trackingId, userDataDir) {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/";
  url.search = "";
  const launch = {
    headless: "new",
    stealth: true,
    userDataDir,
    args: [
      `--user-data-dir=${userDataDir}`,
      "--lang=zh-CN",
      "--window-size=1365,900",
      "--disable-blink-features=AutomationControlled",
      "--no-first-run",
    ],
  };
  url.searchParams.set("trackingId", trackingId);
  url.searchParams.set("launch", Buffer.from(JSON.stringify(launch), "utf8").toString("base64"));
  return url.toString();
}

function browserExtractionExpression() {
  return `(() => {
  const txt = (el) => (el && el.innerText ? el.innerText.trim() : "");
  const imgs = Array.from(document.querySelectorAll("img")).map((img) => {
    const parentClass = [img.className, img.parentElement && img.parentElement.className, img.closest("[class*=detail], [class*=desc], [class*=content]") && img.closest("[class*=detail], [class*=desc], [class*=content]").className].filter(Boolean).join(" ");
    return {
      url: img.currentSrc || img.src || img.getAttribute("data-src") || img.getAttribute("data-original") || "",
      alt: img.alt || "",
      width: img.naturalWidth || img.width || 0,
      height: img.naturalHeight || img.height || 0,
      type: /detail|desc|content/i.test(parentClass) ? "detail" : ""
    };
  });
  return JSON.stringify({
    url: location.href,
    title: document.title || "",
    bodyText: document.body ? document.body.innerText.slice(0, 4000) : "",
    images: imgs,
    html: document.documentElement ? document.documentElement.outerHTML : ""
  });
})()`;
}

async function crawlWithAnonymousBrowser(url, browserBaseUrl, timeoutMs) {
  const { CdpWebSocket } = require(path.join(__dirname, "lib/cdp-websocket.js"));
  const suffix = crypto.randomBytes(4).toString("hex");
  const trackingId = `anon1688-${Date.now().toString(36)}-${suffix}`.slice(0, 32);
  const userDataDir = `/tmp/1688-public-${trackingId}`;
  const ws = new CdpWebSocket(buildAnonymousLaunchEndpoint(browserBaseUrl, trackingId, userDataDir));
  try {
    await ws.waitOpen();
    await ws.send("Browser.getVersion", {}, null, timeoutMs);
    const created = await ws.send("Target.createTarget", { url }, null, timeoutMs);
    const targetId = created.targetId;
    const attached = await ws.send("Target.attachToTarget", { targetId, flatten: true }, null, timeoutMs);
    const sessionId = attached.sessionId;
    await ws.send("Page.enable", {}, sessionId, timeoutMs);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await ws.send("Runtime.evaluate", {
      expression: "window.scrollTo(0, Math.min(document.body.scrollHeight, 3500)); 'ok'",
      returnByValue: true,
    }, sessionId, timeoutMs).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const evaluated = await ws.send("Runtime.evaluate", {
      expression: browserExtractionExpression(),
      returnByValue: true,
      awaitPromise: true,
    }, sessionId, timeoutMs);
    const raw = JSON.parse(evaluated?.result?.value || "{}");
    await ws.send("Target.closeTarget", { targetId }, null, timeoutMs).catch(() => {});
    const htmlSnapshot = buildSnapshotFromHtml({ url: raw.url || url, html: raw.html || "", method: "browser" });
    const browserRaw = {
      ...htmlSnapshot.rawExtract,
      title: raw.title || htmlSnapshot.rawExtract.title,
      bodyText: raw.bodyText || htmlSnapshot.rawExtract.bodyText,
      images: uniqueImages(raw.images, htmlSnapshot.rawExtract.images),
      method: "browser",
    };
    return buildSnapshotFromRaw(browserRaw, { sourceUrl: raw.url || url, method: "browser" });
  } finally {
    ws.close();
  }
}

async function crawlProduct(options) {
  const validation = validate1688ProductUrl(options.url);
  if (!validation.ok) {
    return failedSnapshot(validation.sourceUrl || options.url, validation.code, validation.error);
  }

  let httpSnapshot;
  try {
    const fetched = await fetchHtml(validation.url, options.timeoutMs, options.fetch);
    httpSnapshot = buildSnapshotFromHtml({
      url: fetched.url || validation.url,
      html: fetched.html,
      method: "http",
      responseStatus: fetched.status,
    });
  } catch (error) {
    httpSnapshot = failedSnapshot(validation.url, "http_error", error.message, {
      method: "http",
      evidence: { name: error.name },
    });
  }

  const mobileUrl = buildMobileOfferUrl(validation.url);
  let finalSnapshot = httpSnapshot;
  if (mobileUrl && httpSnapshot.crawl.status !== "success" && httpSnapshot.crawl.status !== "partial_success") {
    try {
      const fetched = await fetchHtml(mobileUrl, options.timeoutMs, options.fetch, { mobile: true });
      const mobileSnapshot = buildSnapshotFromHtml({
        url: fetched.url || mobileUrl,
        html: fetched.html,
        method: "mobile_http",
        responseStatus: fetched.status,
      });
      if (mobileSnapshot.crawl.status === "success" || mobileSnapshot.crawl.status === "partial_success") {
        mobileSnapshot.crawl.evidence.desktopStatus = httpSnapshot.crawl.status;
        mobileSnapshot.crawl.evidence.desktopBlockReason = httpSnapshot.crawl.blockReason || "";
        finalSnapshot = mobileSnapshot;
      } else {
        httpSnapshot.crawl.evidence.mobileFallbackStatus = mobileSnapshot.crawl.status;
        httpSnapshot.crawl.evidence.mobileFallbackBlockReason = mobileSnapshot.crawl.blockReason || "";
      }
    } catch (error) {
      httpSnapshot.crawl.evidence.mobileFallbackError = error.message;
    }
  }

  if (finalSnapshot === httpSnapshot && options.browserBaseUrl && shouldTryBrowserFallback(httpSnapshot)) {
    try {
      const browserSnapshot = await crawlWithAnonymousBrowser(validation.url, options.browserBaseUrl, options.timeoutMs);
      if (browserSnapshot.crawl.status !== "failed") finalSnapshot = browserSnapshot;
      else httpSnapshot.crawl.evidence.browserFallbackError = browserSnapshot.crawl.error;
    } catch (error) {
      httpSnapshot.crawl.evidence.browserFallbackError = error.message;
    }
  }

  return supplementDetailImages(finalSnapshot, options.fetch, options.timeoutMs);
}

function parseArgs(argv) {
  const options = {
    url: "",
    pretty: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    browserBaseUrl: "",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[index];
    };
    if (arg === "--url" || arg === "-u") options.url = next();
    else if (arg === "--pretty") options.pretty = true;
    else if (arg === "--timeout-ms") options.timeoutMs = Number.parseInt(next(), 10);
    else if (arg === "--browser-base-url") options.browserBaseUrl = next();
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error("--timeout-ms must be a positive number");
  }
  return options;
}

function printHelp() {
  process.stdout.write(`Usage:
  node crawl_1688_product.js --url <https://detail.1688.com/offer/id.html> [--pretty]

Options:
  --url <url>               Single 1688 offer detail URL.
  --pretty                  Pretty-print JSON output.
  --timeout-ms <ms>         Request/CDP timeout. Default: ${DEFAULT_TIMEOUT_MS}.
  --browser-base-url <url>  Optional anonymous browserless HTTP base URL for fallback.
`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const snapshot = await crawlProduct(options);
  process.stdout.write(JSON.stringify(snapshot, null, options.pretty ? 2 : 0));
  process.stdout.write("\n");
}

if (require.main === module) {
  main().catch((error) => {
    const snapshot = failedSnapshot("", "runtime_error", error.message);
    process.stdout.write(JSON.stringify(snapshot));
    process.stdout.write("\n");
    process.exitCode = 1;
  });
}

module.exports = {
  buildAnonymousLaunchEndpoint,
  buildSnapshotFromHtml,
  buildSnapshotFromRaw,
  crawlProduct,
  collectDetailContentUrl,
  detectBlocked,
  extractEmbeddedData,
  extractImageUrlsFromText,
  extractHtmlImages,
  extractOfferIdFromUrl,
  failedSnapshot,
  missingFieldsFor,
  parseArgs,
  resolveDetailContentUrl,
  validate1688ProductUrl,
};

#!/usr/bin/env node
"use strict";

const fs = require("node:fs");

const DEFAULT_TIMEOUT_MS = 15_000;
const SUPPORTED_PLATFORMS = new Set(["amazon", "ebay"]);
const DEFAULT_SNAPSHOT_PATH = "/tmp/amazon-ebay-product-snapshot.json";
const DEFAULT_BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

const BLOCKED_ACTION = {
  retryable: false,
  recommendedFallback: "browser_handoff",
  nextAction: "ask_user_to_verify_or_provide_alternate_source",
  userMessage:
    "页面返回了验证码、登录墙、机器人验证或访问限制。请停止未登录抓取，不要循环重试；让用户在浏览器验证，或改用平台官方 API、用户提供页面快照/截图等合规来源。",
};

const METHOD_LABELS = {
  http: "HTTP 页面",
  none: "未执行",
};

const AMAZON_MARKETPLACES = {
  "amazon.com": { country: "US", currency: "USD", locale: "en-US" },
  "amazon.ca": { country: "CA", currency: "CAD", locale: "en-CA" },
  "amazon.com.mx": { country: "MX", currency: "MXN", locale: "es-MX" },
  "amazon.co.uk": { country: "UK", currency: "GBP", locale: "en-GB" },
  "amazon.de": { country: "DE", currency: "EUR", locale: "de-DE" },
  "amazon.fr": { country: "FR", currency: "EUR", locale: "fr-FR" },
  "amazon.it": { country: "IT", currency: "EUR", locale: "it-IT" },
  "amazon.es": { country: "ES", currency: "EUR", locale: "es-ES" },
  "amazon.nl": { country: "NL", currency: "EUR", locale: "nl-NL" },
  "amazon.se": { country: "SE", currency: "SEK", locale: "sv-SE" },
  "amazon.pl": { country: "PL", currency: "PLN", locale: "pl-PL" },
  "amazon.com.au": { country: "AU", currency: "AUD", locale: "en-AU" },
  "amazon.co.jp": { country: "JP", currency: "JPY", locale: "ja-JP" },
  "amazon.in": { country: "IN", currency: "INR", locale: "en-IN" },
  "amazon.sg": { country: "SG", currency: "SGD", locale: "en-SG" },
  "amazon.ae": { country: "AE", currency: "AED", locale: "en-AE" },
  "amazon.sa": { country: "SA", currency: "SAR", locale: "en-SA" },
  "amazon.com.br": { country: "BR", currency: "BRL", locale: "pt-BR" },
  "amazon.com.tr": { country: "TR", currency: "TRY", locale: "tr-TR" },
  "amazon.eg": { country: "EG", currency: "EGP", locale: "en-EG" },
};

const EBAY_MARKETPLACES = {
  "ebay.com": { country: "US", currency: "USD", locale: "en-US" },
  "ebay.ca": { country: "CA", currency: "CAD", locale: "en-CA" },
  "ebay.co.uk": { country: "UK", currency: "GBP", locale: "en-GB" },
  "ebay.de": { country: "DE", currency: "EUR", locale: "de-DE" },
  "ebay.fr": { country: "FR", currency: "EUR", locale: "fr-FR" },
  "ebay.it": { country: "IT", currency: "EUR", locale: "it-IT" },
  "ebay.es": { country: "ES", currency: "EUR", locale: "es-ES" },
  "ebay.com.au": { country: "AU", currency: "AUD", locale: "en-AU" },
};

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function array(...values) {
  for (const value of values) {
    if (Array.isArray(value)) return value;
    if (value !== undefined && value !== null && value !== "") return [value];
  }
  return [];
}

function text(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "boolean") return value ? "true" : "false";
  }
  return "";
}

function normalizeSpace(value) {
  return decodeHtmlEntities(text(value))
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeKey(value) {
  return normalizeSpace(value)
    .toLowerCase()
    .replace(/[\s_\-:：/\\（）()【】\[\]「」"'“”‘’.,]+/g, "");
}

function decodeHtmlEntities(value) {
  return text(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, " ");
}

function number(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[,，]/g, "")
    .replace(/[^\d.]/g, " ")
    .match(/\d+(?:\.\d+)?/);
  return normalized ? Number(normalized[0]) : null;
}

function firstDeep(value, names) {
  const wanted = new Set(names.map(normalizeKey));
  let found = "";
  walk(value, (node) => {
    if (found || !node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (wanted.has(normalizeKey(key))) {
        found = text(child?.name, child?.value, child?.text, child);
        if (found) return;
      }
    }
  });
  return found;
}

function walk(value, visit, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  visit(value);
  if (Array.isArray(value)) {
    for (const child of value) walk(child, visit, seen);
    return;
  }
  for (const child of Object.values(value)) walk(child, visit, seen);
}

function parseHtmlAttributes(tag) {
  const attrs = {};
  const source = text(tag);
  for (const match of source.matchAll(/([:@\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    attrs[match[1].toLowerCase()] = decodeHtmlEntities(match[3] ?? match[4] ?? match[5] ?? "");
  }
  return attrs;
}

function stripScriptsForText(html) {
  return text(html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ");
}

function htmlToText(html) {
  return normalizeSpace(stripScriptsForText(html).replace(/<[^>]+>/g, " "));
}

function extractTitleTag(html) {
  const match = text(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return normalizeSpace(match?.[1] || "");
}

function extractMetaTags(html) {
  const result = {};
  for (const match of text(html).matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseHtmlAttributes(match[0]);
    const key = normalizeSpace(attrs.property || attrs.name || attrs.itemprop).toLowerCase();
    const content = normalizeSpace(attrs.content);
    if (key && content && !result[key]) result[key] = content;
  }
  return result;
}

function extractScriptContents(html) {
  const result = [];
  for (const match of text(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    result.push({
      attrs: parseHtmlAttributes(match[1] || ""),
      content: decodeHtmlEntities(match[2] || "").trim(),
    });
  }
  return result;
}

function parseJsonLiteral(raw) {
  const source = text(raw);
  if (!source) return null;
  const candidates = [
    source,
    source.replace(/,\s*([}\]])/g, "$1"),
    source.replace(/\bundefined\b/g, "null").replace(/,\s*([}\]])/g, "$1"),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next
    }
  }
  return null;
}

function extractJsonLd(html) {
  const result = [];
  for (const script of extractScriptContents(html)) {
    if (!/ld\+json/i.test(script.attrs.type || "")) continue;
    const parsed = parseJsonLiteral(script.content);
    if (parsed) result.push(parsed);
  }
  return result;
}

function typeMatches(record, typeName) {
  const value = record?.["@type"] ?? record?.type;
  const types = Array.isArray(value) ? value : [value];
  return types.some((item) => normalizeKey(item) === normalizeKey(typeName));
}

function collectJsonLdProducts(jsonLdItems) {
  const products = [];
  for (const item of jsonLdItems) {
    walk(item, (node) => {
      const record = asRecord(node);
      if (typeMatches(record, "Product")) products.push(record);
    });
  }
  return products;
}

function pickProduct(products) {
  let best = {};
  let bestScore = -1;
  for (const product of products) {
    const score = [
      product.name,
      product.image,
      product.offers,
      product.brand,
      product.aggregateRating,
      product.additionalProperty,
    ].filter(Boolean).length;
    if (score > bestScore) {
      best = product;
      bestScore = score;
    }
  }
  return best;
}

function normalizeBrowserUrl(value) {
  const raw = decodeHtmlEntities(text(value)).trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  if (!/^https?:\/\//i.test(raw)) return "";
  return raw;
}

function looksLikeImageUrl(value) {
  const url = normalizeBrowserUrl(value);
  if (!url) return false;
  const lower = url.toLowerCase();
  if (/sprite|icon|logo|loading|placeholder|transparent|grey-pixel|spacer|favicon|\.svg(?:[?#]|$)/.test(lower)) {
    return false;
  }
  if (/\.(?:jpe?g|png|webp|avif)(?:[?#]|$)/i.test(url)) return true;
  if (/m\.media-amazon\.[^/]+\/images\/i\//i.test(url)) return true;
  if (/i\.ebayimg\.[^/]+\//i.test(url)) return true;
  return false;
}

function imageDedupKey(value) {
  return normalizeMarketplaceImageUrl(value)
    .replace(/[?#].*$/, "")
    .toLowerCase();
}

function normalizeAmazonImageUrl(value) {
  const url = normalizeBrowserUrl(value);
  if (!url || !/(?:m\.media-amazon|images-[a-z0-9-]+\.ssl-images-amazon)\.[^/]+\/images\//i.test(url)) return url;
  try {
    const parsed = new URL(url);
    parsed.pathname = parsed.pathname.replace(/\._[^/]+_\.(jpe?g|png|webp|avif)$/i, ".$1");
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url.replace(/\._[^/?#]+_\.(jpe?g|png|webp|avif)(?=([?#]|$))/i, ".$1");
  }
}

function normalizeEbayImageUrl(value) {
  const url = normalizeBrowserUrl(value);
  if (!url || !/i\.ebayimg\.[^/]+\//i.test(url)) return url;
  try {
    const parsed = new URL(url);
    parsed.pathname = parsed.pathname.replace(/\/s-l\d+(?=\.(?:jpe?g|png|webp|avif)$)/i, "/s-l1600");
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url.replace(/\/s-l\d+(?=\.(?:jpe?g|png|webp|avif)(?:[?#]|$))/i, "/s-l1600");
  }
}

function normalizeMarketplaceImageUrl(value) {
  return normalizeEbayImageUrl(normalizeAmazonImageUrl(value));
}

function uniqueImages(...sources) {
  const seen = new Set();
  const result = [];
  for (const item of sources.flatMap((source) => array(source))) {
    const url = normalizeMarketplaceImageUrl(typeof item === "string" ? item : item?.url || item?.src || item?.content);
    if (!looksLikeImageUrl(url)) continue;
    const key = imageDedupKey(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(url);
  }
  return result;
}

function platformDisplayName(platform) {
  if (platform === "amazon") return "Amazon";
  if (platform === "ebay") return "eBay";
  return "Amazon/eBay";
}

function imageItemsForSnapshot(snapshot) {
  const record = asRecord(snapshot);
  const media = asRecord(record.media);
  const platformName = platformDisplayName(text(record.platform));
  const urls = uniqueImages(media.mainImages, media.allImages).slice(0, 40);
  return urls.map((url, index) => ({
    url,
    alt: `${platformName} 商品图 ${index + 1}`,
  }));
}

function collectImageValues(value) {
  if (!value) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectImageValues);
  const record = asRecord(value);
  return [record.url, record.src, record.content, record.image, record.thumbnailUrl].filter(Boolean);
}

function extractImageTags(html) {
  const result = [];
  for (const match of text(html).matchAll(/<img\b[^>]*>/gi)) {
    const attrs = parseHtmlAttributes(match[0]);
    result.push(
      attrs.src,
      attrs["data-src"],
      attrs["data-old-hires"],
      attrs["data-zoom-src"],
      attrs["data-original"],
      attrs["data-lazy-src"],
      attrs["srcset"]?.split(",").map((part) => part.trim().split(/\s+/)[0]),
    );
    const dynamicImage = text(attrs["data-a-dynamic-image"]);
    if (dynamicImage) {
      const parsed = parseJsonLiteral(dynamicImage);
      if (parsed) result.push(Object.keys(parsed));
    }
  }
  return uniqueImages(result.flat(Infinity));
}

function extractImageUrlsFromText(html, platform = "") {
  const source = text(html).replace(/\\\//g, "/");
  const urls = [];
  for (const match of source.matchAll(/https?:\/\/[^"'\s<>\\]+/gi)) {
    urls.push(match[0]);
  }
  const platformFiltered = urls.filter((url) => {
    if (platform === "amazon") return /m\.media-amazon\.[^/]+\/images\/i\//i.test(url) || looksLikeImageUrl(url);
    if (platform === "ebay") return /i\.ebayimg\.[^/]+\//i.test(url) || looksLikeImageUrl(url);
    return looksLikeImageUrl(url);
  });
  return uniqueImages(platformFiltered);
}

function extractElementTextById(html, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<([a-z0-9]+)\\b[^>]*id=["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/\\1>`, "i");
  const match = text(html).match(re);
  return match ? htmlToText(match[2]) : "";
}

function extractFirstByClass(html, classPattern) {
  for (const match of text(html).matchAll(/<([a-z0-9]+)\b[^>]*class=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (classPattern.test(match[2])) return htmlToText(match[3]);
  }
  return "";
}

function extractSectionById(html, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = text(html).search(new RegExp(`<[^>]+id=["']${escaped}["'][^>]*>`, "i"));
  if (start < 0) return "";
  return text(html).slice(start, start + 50_000);
}

function extractListItems(html) {
  const result = [];
  for (const match of text(html).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const item = htmlToText(match[1]);
    if (item && !/^\s*$/.test(item)) result.push(item);
  }
  return result;
}

function extractTableAttributes(html) {
  const result = [];
  const seen = new Set();
  const add = (name, value) => {
    const key = normalizeKey(name);
    const val = normalizeSpace(value);
    if (!key || !val || seen.has(key)) return;
    seen.add(key);
    result.push({ name: normalizeSpace(name).replace(/:$/, ""), value: val });
  };

  for (const match of text(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = match[1];
    const th = row.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i);
    const td = row.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
    if (th && td) add(htmlToText(th[1]), htmlToText(td[1]));
  }

  for (const match of text(html).matchAll(/<span\b[^>]*class=["'][^"']*ux-labels-values__labels[^"']*["'][^>]*>([\s\S]*?)<\/span>[\s\S]*?<span\b[^>]*class=["'][^"']*ux-labels-values__values[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)) {
    add(htmlToText(match[1]), htmlToText(match[2]));
  }

  const detailBullets = extractSectionById(html, "detailBullets_feature_div");
  for (const item of extractListItems(detailBullets)) {
    const parts = item.split(/[:：]/);
    if (parts.length >= 2) add(parts.shift(), parts.join(":"));
  }

  return result.slice(0, 80);
}

function normalizeAdditionalProperties(value) {
  const result = [];
  const seen = new Set();
  for (const item of array(value)) {
    const record = asRecord(item);
    const name = text(record.name, record.propertyID, record.identifier);
    const propValue = text(record.value, record.valueReference?.name, record.description);
    const key = normalizeKey(name || propValue);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({ name, value: propValue });
  }
  return result;
}

function dedupeAttributes(...sources) {
  const result = [];
  const seen = new Set();
  for (const attr of sources.flatMap((source) => array(source))) {
    const name = normalizeSpace(attr?.name);
    const value = normalizeSpace(attr?.value);
    const key = normalizeKey(name || value);
    if (!key || (!name && !value) || seen.has(key)) continue;
    seen.add(key);
    result.push({ name, value });
  }
  return result;
}

function normalizeOffers(offers) {
  const list = array(offers);
  return asRecord(list.find((item) => asRecord(item).price || asRecord(item).priceSpecification) || list[0]);
}

function parseCurrencyAndAmount(value, fallbackCurrency = "") {
  const raw = normalizeSpace(value);
  if (!raw) return { amount: null, currency: fallbackCurrency, text: "" };
  const currencyBySymbol = [
    ["US$", "USD"],
    ["C$", "CAD"],
    ["A$", "AUD"],
    ["$", "USD"],
    ["£", "GBP"],
    ["€", "EUR"],
    ["¥", "JPY"],
    ["₹", "INR"],
  ];
  let currency = fallbackCurrency;
  for (const [symbol, code] of currencyBySymbol) {
    if (raw.includes(symbol) && !currency) currency = code;
  }
  const explicitCode = raw.match(/\b(USD|CAD|GBP|EUR|JPY|CNY|AUD|MXN|SEK|PLN|INR|SGD|AED|SAR|BRL|TRY|EGP)\b/i);
  if (explicitCode) currency = explicitCode[1].toUpperCase();
  const decimalComma = raw.match(/\d{1,3}(?:\.\d{3})*,\d{2}/);
  const amount = decimalComma
    ? Number(decimalComma[0].replace(/\./g, "").replace(",", "."))
    : number(raw);
  return { amount, currency, text: raw };
}

function extractAmazonPrice(html, fallbackCurrency) {
  const offscreen = [];
  for (const match of text(html).matchAll(/<span\b[^>]*class=["'][^"']*a-offscreen[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)) {
    const value = normalizeSpace(match[1]);
    if (/\d/.test(value)) offscreen.push(value);
  }
  const priceBlock = text(html).match(/id=["']priceblock_[^"']+["'][^>]*>([\s\S]*?)<\/[^>]+>/i);
  const whole = text(html).match(/class=["'][^"']*a-price-whole[^"']*["'][^>]*>([\s\S]*?)<\/span>[\s\S]{0,500}?class=["'][^"']*a-price-fraction[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
  const wholeText = whole ? `${htmlToText(whole[1])}.${htmlToText(whole[2])}` : "";
  return parseCurrencyAndAmount(text(priceBlock && htmlToText(priceBlock[1]), offscreen[0], wholeText), fallbackCurrency);
}

function extractEbayPrice(html, meta, fallbackCurrency) {
  const itemprop = text(html).match(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i);
  const primary = extractFirstByClass(html, /x-price-primary|notranslate/);
  const raw = text(
    meta["product:price:amount"],
    itemprop?.[1],
    primary,
    meta["og:price:amount"],
  );
  return parseCurrencyAndAmount(raw, text(meta["product:price:currency"], meta["og:price:currency"], fallbackCurrency));
}

function extractAmazonBullets(html) {
  const section = extractSectionById(html, "feature-bullets");
  return extractListItems(section)
    .map((item) => item.replace(/^[-•]\s*/, ""))
    .filter((item) => item && !/make sure this fits|enter your model number/i.test(item))
    .slice(0, 12);
}

function extractEbayBullets(html) {
  const result = [];
  const description = text(html).match(/<div\b[^>]*id=["']viTabs_0_is["'][^>]*>([\s\S]*?)<\/div>/i);
  if (description) result.push(htmlToText(description[1]));
  return result.filter(Boolean).slice(0, 6);
}

function normalizeAmazonTitle(value) {
  return normalizeSpace(value)
    .replace(/^amazon\.[^:]+:\s*/i, "")
    .replace(/\s*:\s*amazon\.[^:]+$/i, "")
    .replace(/\s*-\s*amazon\.[^-]+$/i, "");
}

function normalizeEbayTitle(value) {
  return normalizeSpace(value)
    .replace(/\s*\|\s*eBay\s*$/i, "")
    .replace(/\s+for sale online\s*\|\s*eBay\s*$/i, "");
}

function marketplaceFromHost(platform, host) {
  const clean = host.replace(/^www\./, "").toLowerCase();
  const map = platform === "amazon" ? AMAZON_MARKETPLACES : EBAY_MARKETPLACES;
  return map[clean] || { country: "", currency: "", locale: "en-US" };
}

function isAmazonHost(host) {
  const clean = host.replace(/^www\./, "").toLowerCase();
  return /(^|\.)amazon\./.test(clean) && !/(sellercentral|advertising|aws|music|primevideo|developer)\./.test(clean);
}

function isEbayHost(host) {
  const clean = host.replace(/^www\./, "").toLowerCase();
  return /(^|\.)ebay\./.test(clean) && !/(signin|developer|community)\./.test(clean);
}

function extractAmazonAsin(url) {
  const raw = url.toString();
  const path = url.pathname;
  const asinFromPath =
    path.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?]|$)?/i) ||
    path.match(/\/([A-Z0-9]{10})(?:[/?]|$)/i);
  const fromParam = text(url.searchParams.get("asin"), url.searchParams.get("ASIN"));
  const candidate = text(asinFromPath?.[1], fromParam).toUpperCase();
  return /^[A-Z0-9]{10}$/.test(candidate) ? candidate : "";
}

function extractEbayItemId(url) {
  const path = url.pathname;
  const fromPath =
    path.match(/\/itm\/(?:[^/]+\/)?(\d{9,18})(?:[/?]|$)?/i) ||
    path.match(/\/(\d{9,18})(?:[/?]|$)/i);
  const fromParam = text(url.searchParams.get("item"), url.searchParams.get("itm"));
  const candidate = text(fromPath?.[1], fromParam);
  return /^\d{9,18}$/.test(candidate) ? candidate : "";
}

function sanitizeProductUrl(url, platform) {
  const keepParams = platform === "amazon" ? new Set(["th", "psc", "smid", "language"]) : new Set(["var"]);
  const clean = new URL(url.toString());
  for (const key of [...clean.searchParams.keys()]) {
    if (!keepParams.has(key)) clean.searchParams.delete(key);
  }
  clean.hash = "";
  return clean.toString();
}

function buildCanonicalUrl(url, platform, productId) {
  const origin = `${url.protocol}//${url.host}`;
  if (platform === "amazon") return `${origin}/dp/${productId}`;
  if (platform === "ebay") return `${origin}/itm/${productId}`;
  return url.toString();
}

function validateProductUrl(input) {
  const raw = text(input);
  if (!raw) return { ok: false, code: "missing_url", error: "Missing --url" };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, code: "invalid_url", error: "Invalid URL" };
  }
  const host = parsed.hostname.toLowerCase();
  let platform = "";
  let productId = "";
  if (isAmazonHost(host)) {
    platform = "amazon";
    productId = extractAmazonAsin(parsed);
  } else if (isEbayHost(host)) {
    platform = "ebay";
    productId = extractEbayItemId(parsed);
  }
  if (!SUPPORTED_PLATFORMS.has(platform) || !productId) {
    return {
      ok: false,
      code: "unsupported_url",
      error: "Only single public Amazon product URLs and eBay item URLs are supported",
      sourceUrl: parsed.toString(),
    };
  }
  return {
    ok: true,
    platform,
    productId,
    marketplace: marketplaceFromHost(platform, host),
    sourceUrl: parsed.toString(),
    requestUrl: sanitizeProductUrl(parsed, platform),
    canonicalUrl: buildCanonicalUrl(parsed, platform, productId),
    host: host.replace(/^www\./, ""),
  };
}

function requestHeaders(validation) {
  const locale = validation.marketplace.locale || "en-US";
  const home = `https://${validation.host}/`;
  return {
    "User-Agent": DEFAULT_BROWSER_UA,
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "Accept-Language": `${locale},en;q=0.8`,
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
    Referer: home,
  };
}

async function fetchHtml(url, validation, timeoutMs, fetchImpl = fetch) {
  if (typeof fetchImpl !== "function") throw new Error("fetch is not available in this Node runtime");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: requestHeaders(validation),
      signal: controller.signal,
    });
    const html = await response.text();
    return {
      status: response.status,
      url: response.url || url,
      html,
    };
  } finally {
    clearTimeout(timer);
  }
}

function detectBlocked({ platform, url, title, html, httpStatus }) {
  const lowerUrl = text(url).toLowerCase();
  const lowerTitle = text(title).toLowerCase();
  const body = htmlToText(html).toLowerCase().slice(0, 5_000);
  const statusBlocked = [401, 403, 407, 429, 503].includes(Number(httpStatus));
  const common =
    /captcha|robot|not a robot|verify you(?:'|’)re human|verify yourself|access denied|unusual traffic|security check|checking your browser|blocked|login required|sign in to your account/.test(
      `${lowerTitle}\n${body}`,
    );
  const amazon =
    platform === "amazon" &&
    (/\/errors\/validatecaptcha|\/ap\/signin/.test(lowerUrl) ||
      /robot check|type the characters you see|enter the characters you see|sorry, we just need to make sure you're not a robot|automated access to amazon data|api-services-support@amazon\.com/.test(
        `${lowerTitle}\n${body}`,
      ));
  const ebay =
    platform === "ebay" &&
    (/\/signin\//.test(lowerUrl) ||
      /pardon our interruption|security measure|please verify yourself|access to this page has been denied|we ran into a problem|verify that you are not a robot/.test(
        `${lowerTitle}\n${body}`,
      ));
  if (!common && !amazon && !ebay && !statusBlocked) return null;
  if (statusBlocked && !common && !amazon && !ebay) {
    return {
      status: "blocked",
      blockReason: `HTTP ${httpStatus}`,
      evidence: { url, title, httpStatus, bodyTextSample: body.slice(0, 500) },
    };
  }
  return {
    status: "blocked",
    blockReason: text(title) || `${platform} verification or access restriction detected`,
    evidence: {
      url,
      title,
      httpStatus,
      bodyTextSample: body.slice(0, 500),
    },
  };
}

function blockedUserMessage(platform) {
  if (platform === "ebay") {
    return "eBay 风控很高，当前环境已触发访问限制。不要继续重试或切换抓取路径，请改用用户浏览器验证、官方 API、页面 HTML/截图或人工录入。";
  }
  return BLOCKED_ACTION.userMessage;
}

function availabilityFromValue(value) {
  const raw = text(value);
  if (!raw) return "";
  const tail = raw.split(/[\/#]/).pop() || raw;
  return normalizeSpace(tail.replace(/([a-z])([A-Z])/g, "$1 $2"));
}

function buildPricing({ platform, html, meta, product, fallbackCurrency }) {
  const offers = normalizeOffers(product.offers);
  const offerPrice = text(
    offers.price,
    offers.lowPrice,
    offers.highPrice,
    offers.priceSpecification?.price,
    offers.priceSpecification?.minPrice,
  );
  const offerCurrency = text(
    offers.priceCurrency,
    offers.priceSpecification?.priceCurrency,
    meta["product:price:currency"],
    fallbackCurrency,
  );
  let parsed = parseCurrencyAndAmount(offerPrice, offerCurrency);
  if (parsed.amount === null) {
    parsed = platform === "amazon"
      ? extractAmazonPrice(html, offerCurrency || fallbackCurrency)
      : extractEbayPrice(html, meta, offerCurrency || fallbackCurrency);
  }
  return {
    currency: text(parsed.currency, offerCurrency, fallbackCurrency),
    currentPrice: parsed.amount,
    priceText: parsed.text,
    availability: availabilityFromValue(text(offers.availability, meta["product:availability"])),
    condition: availabilityFromValue(text(offers.itemCondition)),
  };
}

function extractRatings(product, html, platform) {
  const rating = asRecord(product.aggregateRating);
  const result = {
    ratingValue: number(text(rating.ratingValue, rating.rating)),
    reviewCount: number(text(rating.reviewCount, rating.ratingCount)),
  };
  if (platform === "amazon") {
    const title = text(html).match(/id=["']acrPopover["'][^>]*title=["']([^"']+)["']/i);
    if (result.ratingValue === null && title) result.ratingValue = number(title[1]);
    const reviewText = extractElementTextById(html, "acrCustomerReviewText");
    if (result.reviewCount === null && reviewText) result.reviewCount = number(reviewText);
  }
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== null && value !== ""));
}

function extractSeller(product, html, platform) {
  const offers = normalizeOffers(product.offers);
  const seller = asRecord(offers.seller);
  const result = {
    name: text(seller.name, seller.legalName),
    url: text(seller.url),
  };
  if (platform === "amazon" && !result.name) {
    result.name = normalizeSpace(extractElementTextById(html, "sellerProfileTriggerId"));
  }
  if (platform === "ebay" && !result.name) {
    result.name = normalizeSpace(
      extractFirstByClass(html, /x-sellercard-atf__info__about-seller|mbg-nw|ux-seller-section__item--seller/),
    );
  }
  return Object.fromEntries(Object.entries(result).filter(([, value]) => Boolean(value)));
}

function buildSnapshotFromHtml({ validation, html, fetchedUrl, httpStatus }) {
  const meta = extractMetaTags(html);
  const jsonLd = extractJsonLd(html);
  const productRecords = collectJsonLdProducts(jsonLd);
  const product = pickProduct(productRecords);
  const platform = validation.platform;
  const titleTag = extractTitleTag(html);
  const platformTitle = platform === "amazon"
    ? normalizeAmazonTitle(text(extractElementTextById(html, "productTitle"), product.name, meta["og:title"], titleTag))
    : normalizeEbayTitle(text(product.name, meta["og:title"], extractFirstByClass(html, /x-item-title__mainTitle|it-ttl/), titleTag));
  const blocked = detectBlocked({ platform, url: fetchedUrl, title: titleTag || platformTitle, html, httpStatus });
  const fallbackCurrency = validation.marketplace.currency;
  const pricing = buildPricing({ platform, html, meta, product, fallbackCurrency });
  const attributes = dedupeAttributes(
    normalizeAdditionalProperties(product.additionalProperty),
    extractTableAttributes(html),
  );
  const bullets = platform === "amazon" ? extractAmazonBullets(html) : extractEbayBullets(html);
  const brand = text(product.brand?.name, product.brand, meta["product:brand"], firstDeep(product, ["brand"]));
  const condition = text(pricing.condition, firstDeep(product, ["itemCondition", "condition"]));
  const images = uniqueImages(
    collectImageValues(product.image),
    collectImageValues(product.thumbnailUrl),
    meta["og:image"],
    meta["twitter:image"],
    extractImageTags(html),
    extractImageUrlsFromText(html, platform),
  ).slice(0, 40);

  const snapshot = {
    platform,
    crawl: {
      status: "failed",
      sourceUrl: validation.sourceUrl,
      requestUrl: validation.requestUrl,
      canonicalUrl: validation.canonicalUrl,
      crawledAt: new Date().toISOString(),
      method: "http",
      httpStatus,
      missingFields: [],
      retryable: true,
      recommendedFallback: "",
      nextAction: "",
      userMessage: "",
      evidence: {
        fetchedUrl,
        title: titleTag,
        jsonLdProductCount: productRecords.length,
        metaKeys: Object.keys(meta).slice(0, 30),
      },
    },
    product: {
      marketplaceHost: validation.host,
      marketplaceCountry: validation.marketplace.country,
      productId: validation.productId,
      asin: platform === "amazon" ? validation.productId : "",
      itemId: platform === "ebay" ? validation.productId : "",
      title: blocked ? "" : platformTitle,
      brand,
      condition,
      category: text(product.category, meta["product:category"]),
      description: normalizeSpace(text(product.description)).slice(0, 1_000),
    },
    attributes,
    bullets,
    pricing,
    media: {
      mainImages: images.slice(0, 12),
      allImages: images,
    },
    seller: extractSeller(product, html, platform),
    ratings: extractRatings(product, html, platform),
    rawExtract: {
      jsonLdProductCount: productRecords.length,
      meta,
      titleTag,
    },
  };

  snapshot.crawl.missingFields = missingFieldsFor(snapshot);
  snapshot.crawl.status = statusFor(snapshot, blocked);
  if (blocked) {
    snapshot.crawl.blockReason = blocked.blockReason;
    snapshot.crawl.evidence = { ...snapshot.crawl.evidence, ...blocked.evidence };
    Object.assign(snapshot.crawl, BLOCKED_ACTION);
    snapshot.crawl.userMessage = blockedUserMessage(platform);
    snapshot.crawl.riskLevel = platform === "ebay" ? "high" : "medium";
  }
  if (snapshot.crawl.status === "failed" && !blocked) {
    snapshot.crawl.error = httpStatus >= 400 ? `HTTP ${httpStatus}` : "No stable product evidence found";
    snapshot.crawl.userMessage = "未从页面中识别到稳定商品证据。请确认 URL 是单个商品详情页，或提供页面 HTML/截图让上层 Agent 人工提取。";
  }
  return attachReport(snapshot);
}

function missingFieldsFor(snapshot) {
  const missing = [];
  if (!snapshot.product.title) missing.push("product.title");
  if (snapshot.media.mainImages.length === 0) missing.push("media.mainImages");
  if (snapshot.pricing.currentPrice === null || snapshot.pricing.currentPrice === undefined) {
    missing.push("pricing.currentPrice");
  }
  if (snapshot.attributes.length === 0 && snapshot.bullets.length === 0) missing.push("attributes_or_bullets");
  return missing;
}

function statusFor(snapshot, blocked) {
  if (blocked) return "blocked";
  const hasCoreEvidence = Boolean(snapshot.product.title || snapshot.media.mainImages.length > 0);
  const hasCommerceEvidence = Boolean(
    (snapshot.pricing.currentPrice !== null && snapshot.pricing.currentPrice !== undefined) ||
      snapshot.pricing.availability ||
      snapshot.attributes.length > 0 ||
      snapshot.bullets.length > 0 ||
      snapshot.ratings.ratingValue,
  );
  if (!hasCoreEvidence && !hasCommerceEvidence) return "failed";
  const hasMinimum = Boolean(snapshot.product.title && snapshot.media.mainImages.length > 0 && hasCommerceEvidence);
  return hasMinimum && missingFieldsFor(snapshot).length === 0 ? "success" : "partial_success";
}

function formatPrice(pricing) {
  if (!pricing || pricing.currentPrice === null || pricing.currentPrice === undefined) return "";
  const amount = Number(pricing.currentPrice);
  const formatted = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.00$/, "");
  return `${pricing.currency || ""} ${formatted}`.trim();
}

function tableValue(value, fallback = "未识别") {
  const raw = normalizeSpace(value);
  return (raw || fallback).replace(/\|/g, "\\|");
}

function formatRating(ratings) {
  const record = asRecord(ratings);
  const value = record.ratingValue;
  if (value === undefined || value === null || value === "") return "";
  const reviewCount = record.reviewCount === undefined || record.reviewCount === null || record.reviewCount === ""
    ? ""
    : `，评论数 ${record.reviewCount}`;
  return `${value}${reviewCount}`;
}

function appendTable(lines, rows) {
  lines.push("| 字段 | 值 |");
  lines.push("|---|---|");
  for (const [name, value] of rows) {
    const textValue = tableValue(value);
    if (textValue) lines.push(`| ${tableValue(name, "-")} | ${textValue} |`);
  }
}

function buildSuccessSummaryMarkdown(snapshot) {
  const platformName = snapshot.platform === "amazon"
    ? "Amazon"
    : snapshot.platform === "ebay"
      ? "eBay"
      : "Amazon/eBay";
  const lines = [];
  lines.push(`# 📦 ${platformName} 商品抓取结果`);
  lines.push("");
  lines.push(`**标题：** ${snapshot.product.title || "未识别"}`);
  if (snapshot.crawl.sourceUrl) lines.push(`**来源：** ${snapshot.crawl.sourceUrl}`);
  const price = formatPrice(snapshot.pricing);
  const rating = formatRating(snapshot.ratings);
  lines.push("");
  appendTable(lines, [
    ["抓取状态", snapshot.crawl.status],
    ["商品 ID", snapshot.product.productId],
    ["站点", `${snapshot.product.marketplaceHost || ""}${snapshot.product.marketplaceCountry ? ` / ${snapshot.product.marketplaceCountry}` : ""}`],
    ["品牌", snapshot.product.brand],
    ["价格", price],
    ["可售状态", snapshot.pricing.availability],
    ["成色/状态", snapshot.product.condition || snapshot.pricing.condition],
    ["评分", rating],
    ["卖家", snapshot.seller.name],
    ["主图数量", String(snapshot.media.mainImages.length)],
    ["属性数量", String(snapshot.attributes.length)],
    ["卖点数量", String(snapshot.bullets.length)],
  ]);

  if (snapshot.bullets.length > 0) {
    lines.push("");
    lines.push("**页面卖点：**");
    for (const bullet of snapshot.bullets.slice(0, 8)) lines.push(`- ${bullet}`);
  }
  if (snapshot.attributes.length > 0) {
    lines.push("");
    lines.push("**商品属性：**");
    for (const attr of snapshot.attributes.slice(0, 30)) lines.push(`- ${attr.name || "-"}：${attr.value || "-"}`);
  }
  if (snapshot.media.mainImages.length > 0) {
    lines.push("");
    lines.push(`**${platformName} 商品图片预览：** 已提取 ${snapshot.media.mainImages.length} 张主图，图片卡片见下方。`);
  }
  if (snapshot.crawl.missingFields.length > 0 && snapshot.crawl.status === "partial_success") {
    lines.push("");
    lines.push(`**缺失字段：** ${snapshot.crawl.missingFields.join(", ")}`);
  }
  return lines.join("\n");
}

function buildResultFooterMarkdown(options = {}) {
  const lines = [];
  const snapshotPath = text(options.snapshotPath);
  if (snapshotPath) {
    lines.push(`结构化 JSON 快照 已保存至 \`${snapshotPath}\`，可直接用于后续 Listing 生成或产品资料沉淀。`);
  } else {
    lines.push("结构化 JSON 快照已生成，可直接用于后续 Listing 生成或产品资料沉淀。");
  }
  lines.push("");
  lines.push("**下一步可选操作：**");
  lines.push("");
  lines.push("1. 说“生成 Listing” -> 基于此商品生成 Amazon / eBay 刊登文案");
  lines.push("2. 说“竞品分析” -> 提取价格、卖点、评分与属性做对比");
  lines.push("");
  lines.push("注意：这是未登录公开页面快照，价格、库存、配送、变体和图片链接可能随地区、时间和平台风控变化；上架或选品前需再次核对。");
  return lines.join("\n");
}

function buildMarkdownReport(snapshot, options = {}) {
  const platformName = platformDisplayName(snapshot.platform);
  const method = METHOD_LABELS[snapshot.crawl.method] || snapshot.crawl.method || "页面";
  if (snapshot.crawl.status === "blocked") {
    return [
      `未能直接抓取 ${platformName} 商品信息：${method} 返回了验证、登录或访问限制页面。`,
      "",
      `- 商品 ID：${snapshot.product.productId || "未知"}`,
      `- 站点：${snapshot.product.marketplaceHost || "未知"}`,
      `- 建议动作：${snapshot.crawl.userMessage}`,
      snapshot.platform === "ebay" ? "提示：eBay 风控很高，已停止进一步尝试。" : "",
    ].join("\n");
  }
  if (snapshot.crawl.status === "failed") {
    return [
      `未能从 ${platformName} 页面抓取到有效商品信息。`,
      "",
      `- 商品 ID：${snapshot.product.productId || "未知"}`,
      `- 原因：${snapshot.crawl.error || "没有稳定商品证据"}`,
    ].join("\n");
  }
  return [
    buildSuccessSummaryMarkdown(snapshot),
    "",
    buildResultFooterMarkdown(options),
  ].join("\n");
}

function buildFinalAnswer(snapshot, options = {}) {
  if (snapshot.crawl.status === "blocked" || snapshot.crawl.status === "failed") {
    return buildMarkdownReport(snapshot, options);
  }
  const chunks = [buildSuccessSummaryMarkdown(snapshot)];
  const images = imageItemsForSnapshot(snapshot).slice(0, 6);
  if (images.length) {
    chunks.push(["**商品图片（前 6 张，外链可能随时失效）：**", "", ...images.map((item) => `- [${item.alt}](${item.url})`)].join("\n"));
  }
  chunks.push(buildResultFooterMarkdown(options));
  return chunks.join("\n\n");
}

function attachReport(snapshot, options = {}) {
  snapshot.report = {
    format: "markdown",
    markdown: buildMarkdownReport(snapshot, options),
  };
  return snapshot;
}

function failedSnapshotFromValidation(validation) {
  const sourceUrl = text(validation.sourceUrl);
  const platform = text(validation.platform) || "unknown";
  return attachReport({
    platform,
    crawl: {
      status: "failed",
      sourceUrl,
      requestUrl: "",
      canonicalUrl: "",
      crawledAt: new Date().toISOString(),
      method: "none",
      missingFields: ["product.title", "media.mainImages", "pricing.currentPrice"],
      retryable: false,
      recommendedFallback: "",
      nextAction: "ask_user_for_supported_product_url",
      userMessage: validation.error || "URL 不受支持。",
      error: validation.error || "Unsupported URL",
      evidence: { code: validation.code },
    },
    product: { marketplaceHost: "", marketplaceCountry: "", productId: "", title: "" },
    attributes: [],
    bullets: [],
    pricing: { currency: "", currentPrice: null, priceText: "", availability: "", condition: "" },
    media: { mainImages: [], allImages: [] },
    seller: {},
    ratings: {},
    rawExtract: {},
  });
}

async function crawlProduct(options) {
  const validation = validateProductUrl(options.url);
  if (!validation.ok) return failedSnapshotFromValidation(validation);
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  try {
    const fetched = await fetchHtml(validation.requestUrl, validation, timeoutMs, options.fetch);
    return buildSnapshotFromHtml({
      validation,
      html: fetched.html,
      fetchedUrl: fetched.url,
      httpStatus: fetched.status,
    });
  } catch (error) {
    return attachReport({
      platform: validation.platform,
      crawl: {
        status: "failed",
        sourceUrl: validation.sourceUrl,
        requestUrl: validation.requestUrl,
        canonicalUrl: validation.canonicalUrl,
        crawledAt: new Date().toISOString(),
        method: "http",
        httpStatus: 0,
        missingFields: ["product.title", "media.mainImages", "pricing.currentPrice"],
        retryable: true,
        recommendedFallback: "",
        nextAction: "retry_later_or_provide_page_snapshot",
        userMessage: "网络请求失败。请稍后重试，或提供页面 HTML/截图给上层 Agent 处理。",
        error: error.message,
        evidence: {},
      },
      product: {
        marketplaceHost: validation.host,
        marketplaceCountry: validation.marketplace.country,
        productId: validation.productId,
        asin: validation.platform === "amazon" ? validation.productId : "",
        itemId: validation.platform === "ebay" ? validation.productId : "",
        title: "",
      },
      attributes: [],
      bullets: [],
      pricing: { currency: validation.marketplace.currency, currentPrice: null, priceText: "", availability: "", condition: "" },
      media: { mainImages: [], allImages: [] },
      seller: {},
      ratings: {},
      rawExtract: {},
    });
  }
}

function parseArgs(argv) {
  const args = {
    pretty: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    input: "",
    json: "",
    finalAnswer: false,
    reportMarkdown: false,
    output: "",
  };
  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--url") {
      args.url = argv[++index];
    } else if (arg === "--input" || arg === "-i") {
      args.input = argv[++index];
    } else if (arg === "--json") {
      args.json = argv[++index];
    } else if (arg === "--timeout-ms") {
      args.timeoutMs = Number(argv[++index]);
    } else if (arg === "--pretty") {
      args.pretty = true;
    } else if (arg === "--final-answer") {
      args.finalAnswer = true;
    } else if (arg === "--report-markdown") {
      args.reportMarkdown = true;
    } else if (arg === "--output" || arg === "-o") {
      args.output = argv[++index];
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (!args.url && /^https?:\/\//i.test(arg)) {
      args.url = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function readInput(options) {
  if (options.json) return options.json;
  if (options.input) return fs.readFileSync(options.input, "utf8");
  if (!options.url && !process.stdin.isTTY) return fs.readFileSync(0, "utf8");
  return "";
}

function printHelp() {
  console.log(`Usage:
  node scripts/crawl_marketplace_product.js --url "https://www.amazon.com/dp/B0XXXXXXXX" --pretty
  node scripts/crawl_marketplace_product.js --url "https://www.ebay.com/itm/123456789012" --pretty
  node scripts/crawl_marketplace_product.js --url "https://www.amazon.com/dp/B0XXXXXXXX" --final-answer --output /tmp/amazon-ebay-product-snapshot.json
  node scripts/crawl_marketplace_product.js --input /tmp/marketplace-product-snapshot.json --report-markdown

Options:
  --url <url>              Single Amazon product or eBay item URL
  --input, -i <file>       Read an existing product snapshot JSON
  --json <json>            Read an existing product snapshot JSON string
  --output, -o <file>      Save the structured product snapshot JSON
  --timeout-ms <ms>        HTTP timeout, default ${DEFAULT_TIMEOUT_MS}
  --final-answer          Print Markdown report + image links for chat output
  --report-markdown       Print the user-facing Markdown report only
  --pretty                Pretty-print JSON output
`);
}

async function main() {
  try {
    const args = parseArgs(process.argv);
    if (args.help) {
      printHelp();
      return;
    }
    const input = readInput(args);
    const parsedInput = input ? JSON.parse(input.replace(/^\uFEFF/, "")) : null;
    const outputNeedsReport = args.finalAnswer || args.reportMarkdown || true;
    const snapshot = parsedInput
      ? (outputNeedsReport ? attachReport(parsedInput) : parsedInput)
      : await crawlProduct(args);
    const snapshotPath = text(args.output) || (args.finalAnswer ? DEFAULT_SNAPSHOT_PATH : "");
    if (snapshotPath) {
      attachReport(snapshot, { snapshotPath });
      fs.writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);
    }
    let output = snapshot;
    if (args.finalAnswer) output = buildFinalAnswer(snapshot, { ...args, snapshotPath, pretty: args.pretty });
    else if (args.reportMarkdown) output = snapshot.report?.markdown || buildMarkdownReport(snapshot, { snapshotPath });

    if (typeof output === "string") process.stdout.write(output);
    else process.stdout.write(JSON.stringify(output, null, args.pretty ? 2 : 0));
    process.stdout.write("\n");
    if (snapshot.crawl.status === "failed" && snapshot.crawl.evidence?.code === "missing_url") process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  buildFinalAnswer,
  buildSnapshotFromHtml,
  crawlProduct,
  detectBlocked,
  extractImageTags,
  extractImageUrlsFromText,
  extractJsonLd,
  imageItemsForSnapshot,
  normalizeMarketplaceImageUrl,
  parseCurrencyAndAmount,
  validateProductUrl,
};

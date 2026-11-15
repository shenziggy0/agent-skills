#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_API_BASE_URL = "https://api.sellersprite.com";
const DEFAULT_WEB_BASE_URL = "https://www.sellersprite.com";
const DEFAULT_WEB_LOGIN_PATH = "/w/user/login";
const DEFAULT_WEB_LOGIN_SUBMIT_PATH = "/w/user/signin";
const DEFAULT_WEB_PRODUCT_RESEARCH_ENDPOINT = "/v3/api/product-research";
const SOURCE = "sellersprite";
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_USER_AGENT = "sellersprite-selection-cli/1.0";
const MODE_ENDPOINTS = {
  "keyword-research": "/v1/keyword-research",
  "keyword-miner": "/v1/keyword/miner",
};
const MODE_SIZE_LIMITS = {
  "keyword-research": 15,
  "keyword-miner": 100,
};
const SECRET_ERROR_CODES = new Set([
  "ERROR_SECRET_KEY",
  "ERROR_SECRET_KEY_OVERDUE",
  "ERROR_SECRET_KEY_INVALID",
]);
const SENSITIVE_ENV_KEYS = [
  "SELLERSPRITE_SECRET_KEY",
  "SELLERSPRITE_USERNAME",
  "SELLERSPRITE_PASSWORD",
  "SELLERSPRITE_COOKIE",
  "SELLERSPRITE_WEB_COOKIE",
  "SELLERSPRITE_SESSION",
  "SELLERSPRITE_WEB_SESSION",
];
const WEB_CHALLENGE_PATTERNS = [
  /captcha/i,
  /challenge/i,
  /risk.?control/i,
  /verification/i,
  /two.?factor/i,
  /2fa/i,
  /验证码/,
  /滑块/,
  /人机验证/,
  /二次验证/,
  /风险/,
  /安全验证/,
];
const WEB_LOGIN_REQUIRED_PATTERNS = [
  /\/w\/user\/login/i,
  /login required/i,
  /session expired/i,
  /unauthorized/i,
  /请先登录/,
  /请登录/,
  /未登录/,
  /登录已过期/,
  /会话已过期/,
];
const WEB_RATE_LIMIT_PATTERNS = [
  /rate.?limit/i,
  /too many requests/i,
  /visit max/i,
  /quota/i,
  /访问次数/,
  /请求过于频繁/,
  /操作频繁/,
  /额度不足/,
  /达到上限/,
  /套餐/,
];

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function text(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function pickText(record, keys) {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function pickNumber(record, keys) {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "string") continue;
    const trimmed = value.trim().replace(/[,，]/g, "");
    if (!trimmed) continue;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizeMode(value) {
  const raw = text(value).toLowerCase().replace(/_/g, "-").replace(/^official-/, "");
  if (raw === "keyword-research" || raw === "research") return "keyword-research";
  if (raw === "keyword-miner" || raw === "keyword/miner" || raw === "miner") return "keyword-miner";
  return raw || "keyword-miner";
}

function splitKeywords(value) {
  if (Array.isArray(value)) {
    return value.map((item) => text(item)).filter(Boolean);
  }
  return text(value)
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePositiveInteger(value, fallback, options = {}) {
  const raw = text(value);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    const error = new Error(`${options.name || "value"} must be a positive integer`);
    error.code = "invalid_cli_argument";
    throw error;
  }
  return parsed;
}

function parseJsonObject(value, label) {
  const raw = text(value);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const error = new Error(`${label} must be a JSON object`);
      error.code = "invalid_cli_argument";
      throw error;
    }
    return parsed;
  } catch (error) {
    if (error && error.code === "invalid_cli_argument") throw error;
    const wrapped = new Error(`${label} must be valid JSON`);
    wrapped.code = "invalid_cli_argument";
    throw wrapped;
  }
}

function parseArgs(argv) {
  const args = {
    mode: "keyword-miner",
    marketplace: "",
    month: "",
    keywords: [],
    seedKeywords: [],
    page: 1,
    size: undefined,
    filters: {},
    output: "",
    pretty: false,
    fallback: "official-api",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--pretty") {
      args.pretty = true;
      continue;
    }
    if (!token.startsWith("--")) {
      const error = new Error(`Unexpected argument: ${token}`);
      error.code = "invalid_cli_argument";
      throw error;
    }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      const error = new Error(`Missing value for --${key}`);
      error.code = "invalid_cli_argument";
      throw error;
    }
    index += 1;
    switch (key) {
      case "mode":
        args.mode = normalizeMode(next);
        break;
      case "marketplace":
        args.marketplace = text(next).toUpperCase();
        break;
      case "month":
      case "history-date":
      case "historyDate":
        args.month = text(next);
        break;
      case "keywords":
      case "keyword":
        args.keywords = splitKeywords(next);
        break;
      case "seed-keywords":
      case "seedKeywords":
      case "keyword-list":
      case "keywordList":
        args.seedKeywords = splitKeywords(next);
        break;
      case "page":
        args.page = parsePositiveInteger(next, 1, { name: "page" });
        break;
      case "size":
        args.size = parsePositiveInteger(next, undefined, { name: "size" });
        break;
      case "filters":
        args.filters = parseJsonObject(next, "filters");
        break;
      case "output":
        args.output = text(next);
        break;
      case "fallback":
        args.fallback = text(next).toLowerCase();
        break;
      case "timeout-ms":
      case "timeoutMs":
        args.timeoutMs = parsePositiveInteger(next, DEFAULT_TIMEOUT_MS, { name: "timeoutMs" });
        break;
      default: {
        const error = new Error(`Unknown option: --${key}`);
        error.code = "invalid_cli_argument";
        throw error;
      }
    }
  }

  return args;
}

function buildRequestId(now = new Date()) {
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `ss-${datePart}-${crypto.randomBytes(8).toString("hex")}`;
}

function md5Hex(value) {
  return crypto.createHash("md5").update(String(value)).digest("hex");
}

function normalizeBaseUrl(value) {
  const raw = text(value) || DEFAULT_API_BASE_URL;
  return raw.replace(/\/+$/, "");
}

function buildEndpoint(baseUrl, mode) {
  return `${normalizeBaseUrl(baseUrl)}${MODE_ENDPOINTS[mode]}`;
}

function validateOfficialArgs(args) {
  if (!MODE_ENDPOINTS[args.mode]) {
    return makeErrorReport({
      status: "invalid_request",
      api: args.mode,
      query: buildQuerySummary(args),
      errorCode: "invalid_mode",
      message: `Unsupported mode: ${args.mode}`,
      nextAction: "Use --mode keyword-miner or --mode keyword-research",
      retryable: false,
    });
  }
  if (!args.marketplace) {
    return makeErrorReport({
      status: "invalid_request",
      api: args.mode,
      query: buildQuerySummary(args),
      errorCode: "missing_marketplace",
      message: "Missing --marketplace",
      nextAction: "Provide a Sellersprite marketplace such as US",
      retryable: false,
    });
  }
  if (args.mode === "keyword-miner" && args.keywords.length === 0 && args.seedKeywords.length === 0) {
    return makeErrorReport({
      status: "invalid_request",
      api: args.mode,
      query: buildQuerySummary(args),
      errorCode: "missing_keyword",
      message: "Missing --keywords for keyword-miner",
      nextAction: "Provide --keywords or --seed-keywords",
      retryable: false,
    });
  }
  return null;
}

function buildOfficialPayload(args) {
  const maxSize = MODE_SIZE_LIMITS[args.mode];
  const requestedSize = args.size === undefined ? (args.mode === "keyword-miner" ? 50 : 15) : args.size;
  const size = Math.min(requestedSize, maxSize);
  const payload = {
    marketplace: args.marketplace,
    page: args.page,
    size,
    ...args.filters,
  };

  if (args.mode === "keyword-research") {
    if (args.month) payload.month = args.month;
    if (args.keywords.length > 0) payload.keywords = args.keywords.join(",");
  } else {
    if (args.month) payload.historyDate = args.month;
    const primaryKeyword = args.keywords[0] || args.seedKeywords[0];
    if (primaryKeyword) payload.keyword = primaryKeyword;
    const keywordList = args.seedKeywords.length > 0 ? args.seedKeywords : args.keywords.slice(1);
    if (keywordList.length > 0) payload.keywordList = keywordList;
  }

  return payload;
}

function buildWebProductResearchPayload(args) {
  const requestedSize = args.size === undefined ? 60 : args.size;
  return {
    market: args.marketplace,
    page: args.page,
    size: Math.min(requestedSize, 200),
    symbolFlag: false,
    monthName: args.month || "bsr_sales_nearly",
    selectType: "2",
    filterSub: false,
    order: {
      field: "total_units",
      desc: true,
    },
    eligibility: [],
    nodeIdPaths: [],
    pkgDimensionTypeList: [],
    productTags: [],
    sellerNationList: [],
    sellerTypes: [],
    weightUnit: "g",
    ...args.filters,
  };
}

function buildQuerySummary(args) {
  const maxSize = MODE_SIZE_LIMITS[args.mode] || 100;
  const requestedSize = args.size === undefined ? (args.mode === "keyword-research" ? 15 : 50) : args.size;
  const summary = {
    marketplace: args.marketplace,
    keywords: args.keywords,
    page: args.page,
    size: Math.min(requestedSize, maxSize),
  };
  if (args.month) summary.month = args.month;
  if (args.seedKeywords.length > 0) summary.seedKeywords = args.seedKeywords;
  if (Object.keys(args.filters).length > 0) summary.filters = args.filters;
  return summary;
}

function collectItems(data) {
  if (Array.isArray(data)) return data;
  const record = asRecord(data);
  if (Array.isArray(record.items)) return record.items;
  if (Array.isArray(record.list)) return record.list;
  if (Array.isArray(record.records)) return record.records;
  if (record.item && typeof record.item === "object") return [record.item];
  return [];
}

function copyIfPresent(target, targetKey, record, sourceKeys) {
  const value = pickNumber(record, sourceKeys);
  if (value !== undefined) target[targetKey] = value;
}

function buildCompetition(record) {
  const competition = {};
  copyIfPresent(competition, "products", record, ["products", "productCount", "totalProducts", "competitionProducts"]);
  copyIfPresent(competition, "supplyDemandRatio", record, ["supplyDemandRatio", "supply_demand_ratio"]);
  copyIfPresent(competition, "titleDensity", record, ["titleDensity", "title_density"]);
  copyIfPresent(competition, "titleDensityExact", record, ["titleDensityExact", "title_density_exact"]);
  copyIfPresent(competition, "adProducts", record, ["adProducts", "adProductCount"]);
  copyIfPresent(competition, "sellers", record, ["sellers"]);
  copyIfPresent(competition, "bsrRank", record, ["bsrRank"]);
  copyIfPresent(competition, "reviews", record, ["reviews"]);
  copyIfPresent(competition, "rating", record, ["rating"]);
  copyIfPresent(competition, "monopolyClickRate", record, ["monopolyClickRate", "araClickRate"]);
  copyIfPresent(competition, "avgRatings", record, ["avgRatings"]);
  copyIfPresent(competition, "avgRating", record, ["avgRating"]);
  const scalarCompetition = pickNumber(record, ["competition", "competitionScore", "competeScore"]);
  if (scalarCompetition !== undefined) competition.score = scalarCompetition;
  return competition;
}

function normalizeItem(rawItem) {
  const raw = asRecord(rawItem);
  const normalized = {
    missingFields: [],
    warnings: [],
    raw,
  };

  const keyword = pickText(raw, ["keywords", "keyword", "word", "name", "phrase", "title", "asin"]);
  if (keyword !== undefined) {
    normalized.keyword = keyword;
  } else {
    normalized.missingFields.push("keyword");
  }

  const monthlySearchVolume = pickNumber(raw, ["searches", "searchVolume", "monthlySearchVolume", "monthly_search_volume", "totalUnits", "estimatedSales"]);
  if (monthlySearchVolume !== undefined) {
    normalized.monthlySearchVolume = monthlySearchVolume;
  } else {
    normalized.missingFields.push("monthlySearchVolume");
  }

  const competition = buildCompetition(raw);
  if (Object.keys(competition).length > 0) {
    normalized.competition = competition;
  } else {
    normalized.missingFields.push("competition");
    normalized.warnings.push("competition: 官方响应未返回 products、supplyDemandRatio、titleDensity 或等价竞争字段");
  }

  const recommendationScore = pickNumber(raw, ["spr", "relevancy", "recommendationScore", "opportunityScore", "recommendScore", "score", "lqs", "profit"]);
  if (recommendationScore !== undefined) {
    normalized.recommendationScore = recommendationScore;
  } else {
    normalized.missingFields.push("recommendationScore");
    normalized.warnings.push("recommendationScore: 官方响应未返回 spr、relevancy 或等价推荐分字段");
  }

  return normalized;
}

function normalizeItems(items) {
  const normalizedItems = items.map((item) => normalizeItem(item));
  const hasMissingFields = normalizedItems.some((item) => item.missingFields.length > 0);
  return {
    items: normalizedItems,
    status: hasMissingFields || normalizedItems.length === 0 ? "partial_success" : "success",
  };
}

function makeErrorReport({
  status,
  api,
  query,
  request,
  errorCode,
  message,
  nextAction,
  retryable,
  warnings = [],
  mode = "official_api",
  raw,
}) {
  const report = {
    status,
    source: SOURCE,
    mode,
    api,
    query,
    items: [],
    warnings,
    error: {
      code: errorCode,
      message,
      nextAction,
      retryable: Boolean(retryable),
    },
  };
  if (request) report.request = request;
  if (raw !== undefined) report.raw = raw;
  return report;
}

function mapApiError(response, context) {
  const code = text(response.code) || "UNKNOWN";
  const message = text(response.message) || "Sellersprite API returned an error";

  if (code === "ERROR_VISIT_MAX") {
    return makeErrorReport({
      ...context,
      status: "rate_limited",
      errorCode: code,
      message,
      nextAction: "等待额度恢复，或按排名、搜索量、类目拆分查询",
      retryable: true,
      raw: response,
    });
  }
  if (SECRET_ERROR_CODES.has(code)) {
    return makeErrorReport({
      ...context,
      status: "auth_failed",
      errorCode: code,
      message: `${message}; 请轮换或重新配置 SELLERSPRITE_SECRET_KEY`,
      nextAction: "检查客户自己的 Sellersprite secret key 是否有效、过期或套餐不可用",
      retryable: false,
      raw: response,
    });
  }
  if (code === "ERROR_PARAM") {
    return makeErrorReport({
      ...context,
      status: "invalid_request",
      errorCode: code,
      message,
      nextAction: "检查 marketplace、month、keyword、filters、page、size 和排序字段",
      retryable: false,
      raw: response,
    });
  }
  if (code === "ERROR_SERVER_INTERNAL") {
    return makeErrorReport({
      ...context,
      status: "failed",
      errorCode: code,
      message,
      nextAction: "稍后重试；若持续失败，携带 request id 联系 Sellersprite 支持",
      retryable: true,
      raw: response,
    });
  }
  return makeErrorReport({
    ...context,
    status: "failed",
    errorCode: code,
    message,
    nextAction: "查看 raw.code/message 并按 Sellersprite 文档处理",
    retryable: false,
    raw: response,
  });
}

async function fetchJson(fetchImpl, endpoint, options, timeoutMs) {
  if (typeof fetchImpl !== "function") {
    const error = new Error("fetch is not available in this Node.js runtime");
    error.code = "fetch_unavailable";
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, { ...options, signal: controller.signal });
    const textBody = await response.text();
    let json;
    try {
      json = JSON.parse(textBody);
    } catch (error) {
      const wrapped = new Error(`Invalid JSON response from Sellersprite API: ${error.message}`);
      wrapped.code = "invalid_json_response";
      wrapped.bodySample = textBody.slice(0, 200);
      throw wrapped;
    }
    return { httpStatus: response.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function networkFailedReport(error, context) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && error.name === "AbortError"
    ? "request_timeout"
    : (error && typeof error === "object" && text(error.code)) || "network_error";
  return makeErrorReport({
    ...context,
    status: "network_failed",
    errorCode: code,
    message: `请求 Sellersprite API 失败: ${message}`,
    nextAction: "检查网络、DNS、TLS、代理或稍后重试；保留 request id 排查",
    retryable: true,
  });
}

function authMissingReport(args, endpoint, requestId) {
  return makeErrorReport({
    status: "auth_missing",
    api: args.mode,
    query: buildQuerySummary(args),
    request: { endpoint, requestId },
    errorCode: "SELLERSPRITE_SECRET_KEY_MISSING",
    message: "Missing SELLERSPRITE_SECRET_KEY",
    nextAction: "为当前客户实例注入 SELLERSPRITE_SECRET_KEY 后重试",
    retryable: false,
  });
}

async function runOfficialApi(args, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetch || globalThis.fetch;
  const requestId = options.requestId || buildRequestId();
  const baseUrl = normalizeBaseUrl(env.SELLERSPRITE_API_BASE_URL || DEFAULT_API_BASE_URL);
  const endpoint = buildEndpoint(baseUrl, args.mode);
  const request = { endpoint, requestId };
  const query = buildQuerySummary(args);
  const invalid = validateOfficialArgs(args);
  if (invalid) return invalid;

  const secretKey = text(env.SELLERSPRITE_SECRET_KEY);
  if (!secretKey) {
    return authMissingReport(args, endpoint, requestId);
  }

  const payload = buildOfficialPayload(args);
  const context = { api: args.mode, query, request };

  try {
    const { httpStatus, json } = await fetchJson(
      fetchImpl,
      endpoint,
      {
        method: "POST",
        headers: {
          "secret-key": secretKey,
          "Content-Type": "application/json;charset=utf-8",
          "x-request-id": requestId,
        },
        body: JSON.stringify(payload),
      },
      args.timeoutMs,
    );
    const apiResponse = asRecord(json);
    if (apiResponse.code !== "OK") {
      return mapApiError(apiResponse, context);
    }
    const sourceItems = collectItems(apiResponse.data);
    const normalized = normalizeItems(sourceItems);
    const warnings = [];
    if (sourceItems.length === 0) {
      warnings.push("官方 API 返回成功但没有 data.items[]；请检查查询条件或接口结构是否变化");
    }
    if (normalized.status === "partial_success" && sourceItems.length > 0) {
      warnings.push("部分记录缺少标准字段；请查看 items[].missingFields");
    }
    if (payload.size === MODE_SIZE_LIMITS[args.mode]) {
      warnings.push("当前接口存在 TOP2K 限制；需要更多数据时按排名、搜索量、类目等分段查询");
    }
    return {
      status: normalized.status,
      source: SOURCE,
      mode: "official_api",
      api: args.mode,
      query,
      request: { ...request, httpStatus },
      items: normalized.items,
      warnings,
      raw: {
        code: apiResponse.code,
        message: apiResponse.message,
        page: asRecord(apiResponse.data).page,
        size: asRecord(apiResponse.data).size,
        total: asRecord(apiResponse.data).total,
        pages: asRecord(apiResponse.data).pages,
      },
    };
  } catch (error) {
    return networkFailedReport(error, context);
  }
}

function getDefaultCookieFile(env = process.env) {
  if (text(env.SELLERSPRITE_COOKIE_FILE)) return text(env.SELLERSPRITE_COOKIE_FILE);
  return path.join(os.tmpdir(), `sellersprite-cli-${typeof process.getuid === "function" ? process.getuid() : "nouid"}`, "cookies.json");
}

function defaultPathForCookie(urlObject) {
  const directory = urlObject.pathname.replace(/\/[^/]*$/, "") || "/";
  return directory.endsWith("/") ? directory : `${directory}/`;
}

function parseSetCookieHeader(headerValue, urlValue) {
  const raw = text(headerValue);
  if (!raw) return null;
  const urlObject = new URL(urlValue);
  const parts = raw.split(";").map((part) => part.trim()).filter(Boolean);
  const [nameValue, ...attributes] = parts;
  const separatorIndex = nameValue.indexOf("=");
  if (separatorIndex <= 0) return null;
  const cookie = {
    name: nameValue.slice(0, separatorIndex).trim(),
    value: nameValue.slice(separatorIndex + 1),
    domain: urlObject.hostname,
    path: defaultPathForCookie(urlObject),
    secure: false,
    httpOnly: false,
  };
  for (const attribute of attributes) {
    const [rawKey, ...rawValueParts] = attribute.split("=");
    const key = rawKey.trim().toLowerCase();
    const attributeValue = rawValueParts.join("=").trim();
    if (key === "domain" && attributeValue) {
      cookie.domain = attributeValue.replace(/^\./, "").toLowerCase();
    } else if (key === "path" && attributeValue) {
      cookie.path = attributeValue;
    } else if (key === "expires" && attributeValue) {
      const expires = Date.parse(attributeValue);
      if (Number.isFinite(expires)) cookie.expires = new Date(expires).toISOString();
    } else if (key === "max-age" && attributeValue) {
      const seconds = Number(attributeValue);
      if (Number.isFinite(seconds)) cookie.expires = new Date(Date.now() + seconds * 1000).toISOString();
    } else if (key === "secure") {
      cookie.secure = true;
    } else if (key === "httponly") {
      cookie.httpOnly = true;
    }
  }
  if (!cookie.name) return null;
  return cookie;
}

function splitSetCookieHeader(value) {
  const raw = text(value);
  if (!raw) return [];
  return raw.split(/,(?=\s*[^;,=\s]+=[^;,]*)/g).map((item) => item.trim()).filter(Boolean);
}

function getSetCookieValues(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") {
    const values = headers.getSetCookie();
    if (Array.isArray(values)) return values;
  }
  const raw = typeof headers.get === "function" ? headers.get("set-cookie") : "";
  return splitSetCookieHeader(raw);
}

function normalizeCookieJar(value, urlValue = DEFAULT_WEB_BASE_URL) {
  if (Array.isArray(value)) {
    return value.map((cookie) => asRecord(cookie)).filter((cookie) => text(cookie.name) && text(cookie.value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return normalizeCookieJar(parsed, urlValue);
    } catch {
      const urlObject = new URL(urlValue);
      return trimmed.split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const separatorIndex = part.indexOf("=");
          if (separatorIndex <= 0) return null;
          return {
            name: part.slice(0, separatorIndex).trim(),
            value: part.slice(separatorIndex + 1),
            domain: urlObject.hostname,
            path: "/",
          };
        })
        .filter(Boolean);
    }
  }
  const record = asRecord(value);
  if (Array.isArray(record.cookies)) return normalizeCookieJar(record.cookies, urlValue);
  return [];
}

function readCookieFile(cookieFile) {
  try {
    return fs.readFileSync(cookieFile, "utf8");
  } catch {
    return "";
  }
}

function writeCookieFile(cookieFile, value) {
  fs.mkdirSync(path.dirname(cookieFile), { recursive: true, mode: 0o700 });
  const serialized = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  fs.writeFileSync(cookieFile, serialized, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(cookieFile, 0o600);
  } catch {
    // chmod may fail on non-POSIX filesystems; cookie value is still not printed.
  }
}

function isCookieExpired(cookie) {
  const expires = text(cookie.expires);
  return Boolean(expires && Date.parse(expires) <= Date.now());
}

function domainMatchesCookie(hostname, domain) {
  const normalizedHost = text(hostname).toLowerCase();
  const normalizedDomain = text(domain).replace(/^\./, "").toLowerCase();
  return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

function cookieMatchesUrl(cookie, urlValue) {
  const urlObject = new URL(urlValue);
  if (isCookieExpired(cookie)) return false;
  if (cookie.secure && urlObject.protocol !== "https:") return false;
  if (!domainMatchesCookie(urlObject.hostname, cookie.domain || urlObject.hostname)) return false;
  const cookiePath = text(cookie.path) || "/";
  return urlObject.pathname.startsWith(cookiePath);
}

function buildCookieHeader(cookies, urlValue) {
  return normalizeCookieJar(cookies, urlValue)
    .filter((cookie) => cookieMatchesUrl(cookie, urlValue))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

function mergeCookieJars(existing, updates) {
  const merged = new Map();
  for (const cookie of [...normalizeCookieJar(existing), ...normalizeCookieJar(updates)]) {
    if (!text(cookie.name) || !text(cookie.value)) continue;
    const key = `${text(cookie.domain).toLowerCase()}|${text(cookie.path) || "/"}|${text(cookie.name)}`;
    if (isCookieExpired(cookie)) {
      merged.delete(key);
    } else {
      merged.set(key, cookie);
    }
  }
  return [...merged.values()];
}

function urlFromBase(baseUrl, pathOrUrl) {
  const raw = text(pathOrUrl);
  if (/^https?:\/\//i.test(raw)) return raw;
  const base = normalizeBaseUrl(baseUrl || DEFAULT_WEB_BASE_URL);
  return `${base}${raw.startsWith("/") ? raw : `/${raw}`}`;
}

function hasPattern(value, patterns) {
  const raw = typeof value === "string" ? value : JSON.stringify(value || "");
  return patterns.some((pattern) => pattern.test(raw));
}

function decodeHtmlEntities(value) {
  return String(value)
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractHiddenInputs(html) {
  const inputs = {};
  const rawHtml = String(html || "");
  const inputPattern = /<input\b[^>]*>/gi;
  const attributePattern = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const inputMatch of rawHtml.matchAll(inputPattern)) {
    const tag = inputMatch[0];
    const attributes = {};
    for (const attributeMatch of tag.matchAll(attributePattern)) {
      attributes[attributeMatch[1].toLowerCase()] = decodeHtmlEntities(attributeMatch[2] ?? attributeMatch[3] ?? attributeMatch[4] ?? "");
    }
    const name = attributes.name || attributes.id;
    if (!name) continue;
    const type = text(attributes.type).toLowerCase();
    if (type && type !== "hidden") continue;
    inputs[name] = attributes.value || "";
  }
  return inputs;
}

function pickCsrfToken(html, hiddenInputs = {}) {
  const csrfKeys = [
    "_csrf",
    "csrf",
    "csrfToken",
    "_token",
    "token",
    "authenticity_token",
  ];
  for (const key of csrfKeys) {
    if (hiddenInputs[key]) return { name: key, value: hiddenInputs[key] };
  }
  const metaMatch = String(html || "").match(/<meta\b[^>]*(?:name|property)=["'](?:csrf-token|_csrf|csrf)["'][^>]*content=["']([^"']+)["'][^>]*>/i);
  if (metaMatch) return { name: "csrfToken", value: decodeHtmlEntities(metaMatch[1]) };
  return null;
}

function parseJsonMaybe(body) {
  const raw = String(body || "").trim();
  if (!raw) return undefined;
  if (!raw.startsWith("{") && !raw.startsWith("[")) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function responseLooksLikeLoginPage(body, urlValue) {
  const raw = String(body || "");
  return hasPattern(raw, WEB_LOGIN_REQUIRED_PATTERNS) || /<form\b[^>]*(login|password|passwd)/i.test(raw) || /type=["']password["']/i.test(raw) || /\/w\/user\/login/i.test(urlValue);
}

function webStatusFromPayload(payload, body = "") {
  const record = asRecord(payload);
  const code = text(record.code || record.errorCode || record.statusCode);
  const status = text(record.status).toLowerCase();
  const message = text(record.message || record.msg || record.error || record.errorMessage);
  const combined = `${code} ${status} ${message} ${body}`;
  if (hasPattern(combined, WEB_CHALLENGE_PATTERNS)) return "login_challenge_required";
  if (hasPattern(combined, WEB_RATE_LIMIT_PATTERNS) || code === "429" || status === "rate_limited") return "rate_limited";
  if (record.loginRequired === true || record.needLogin === true || record.authenticated === false || hasPattern(combined, WEB_LOGIN_REQUIRED_PATTERNS)) return "cookie_expired";
  if (status === "success" || status === "ok" || code === "OK" || code === "0" || record.success === true) return "success";
  if (status === "fail" || status === "failed" || record.success === false) return "login_failed";
  return "";
}

function collectItemsDeep(value, depth = 0) {
  if (depth > 4) return [];
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  for (const key of ["items", "list", "records", "rows", "dataList", "resultList"]) {
    if (Array.isArray(record[key])) return record[key];
  }
  for (const key of ["data", "result", "payload"]) {
    const nested = collectItemsDeep(record[key], depth + 1);
    if (nested.length > 0) return nested;
  }
  if (record.item && typeof record.item === "object") return [record.item];
  return [];
}

async function fetchTextWithCookies(fetchImpl, urlValue, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS, jar = []) {
  if (typeof fetchImpl !== "function") {
    const error = new Error("fetch is not available in this Node.js runtime");
    error.code = "fetch_unavailable";
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cookieHeader = buildCookieHeader(jar, urlValue);
  const headers = {
    "User-Agent": DEFAULT_USER_AGENT,
    Accept: "application/json,text/html;q=0.9,*/*;q=0.8",
    ...(options.headers || {}),
  };
  if (cookieHeader) headers.Cookie = cookieHeader;
  try {
    const response = await fetchImpl(urlValue, {
      redirect: "manual",
      ...options,
      headers,
      signal: controller.signal,
    });
    const body = await response.text();
    const cookies = getSetCookieValues(response.headers)
      .map((header) => parseSetCookieHeader(header, urlValue))
      .filter(Boolean);
    return {
      url: response.url || urlValue,
      httpStatus: response.status,
      headers: response.headers,
      body,
      json: parseJsonMaybe(body),
      cookies,
      location: typeof response.headers.get === "function" ? response.headers.get("location") : "",
    };
  } finally {
    clearTimeout(timer);
  }
}

function webNetworkFailed(error, args, query, endpoint) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && error.name === "AbortError"
    ? "request_timeout"
    : (error && typeof error === "object" && text(error.code)) || "network_error";
  return makeErrorReport({
    status: "network_failed",
    mode: "web_login",
    api: args.mode,
    query,
    request: { endpoint },
    errorCode: code,
    message: `请求 Sellersprite 网页端失败: ${message}`,
    nextAction: "检查网络、代理、登录页或内部 API endpoint 后重试",
    retryable: true,
  });
}

function invalidWebEndpointReport(args, query) {
  return makeErrorReport({
    status: "invalid_request",
    mode: "web_login",
    api: args.mode,
    query,
    errorCode: "SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT_MISSING",
    message: "Missing SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT",
    nextAction: "先用用户授权会话确认 Sellersprite product research 内部 API endpoint，并配置 SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT",
    retryable: false,
  });
}

function buildLoginPayload(username, password, hiddenInputs = {}) {
  const rawPassword = text(password);
  const passwordDigest = md5Hex(rawPassword);
  const payload = {
    ...hiddenInputs,
    email: username,
    password: passwordDigest,
    password_otn: "x".repeat(rawPassword.length),
    salt: md5Hex(`${username}${passwordDigest}`),
  };
  for (const field of ["username", "account", "mobile"]) {
    if (Object.prototype.hasOwnProperty.call(hiddenInputs, field)) {
      payload[field] = username;
    }
  }
  return payload;
}

function makeDefaultWebClient({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const baseUrl = normalizeBaseUrl(env.SELLERSPRITE_WEB_BASE_URL || DEFAULT_WEB_BASE_URL);
  const loginUrl = urlFromBase(baseUrl, env.SELLERSPRITE_WEB_LOGIN_URL || DEFAULT_WEB_LOGIN_PATH);
  const loginSubmitUrl = urlFromBase(baseUrl, env.SELLERSPRITE_WEB_LOGIN_SUBMIT_URL || DEFAULT_WEB_LOGIN_SUBMIT_PATH);
  const productResearchEndpoint = text(env.SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT) || DEFAULT_WEB_PRODUCT_RESEARCH_ENDPOINT;
  const loginFormat = text(env.SELLERSPRITE_WEB_LOGIN_FORMAT).toLowerCase() === "json" ? "json" : "form";

  return {
    requiresSessionCookie: true,

    async login({ username, password }) {
      let jar = [];
      let loginPage;
      try {
        loginPage = await fetchTextWithCookies(fetchImpl, loginUrl, {
          method: "GET",
          headers: { Referer: baseUrl },
        }, timeoutMs, jar);
      } catch (error) {
        return { status: "network_failed", code: text(error && error.code) || "network_error", message: error instanceof Error ? error.message : String(error) };
      }
      jar = mergeCookieJars(jar, loginPage.cookies);
      if (hasPattern(loginPage.body, WEB_CHALLENGE_PATTERNS)) {
        return { status: "login_challenge_required", message: "Sellersprite login page requires a challenge" };
      }

      const hiddenInputs = extractHiddenInputs(loginPage.body);
      const csrfToken = pickCsrfToken(loginPage.body, hiddenInputs);
      const loginPayload = buildLoginPayload(username, password, hiddenInputs);
      if (csrfToken) loginPayload[csrfToken.name] = csrfToken.value;
      const body = loginFormat === "json" ? JSON.stringify(loginPayload) : new URLSearchParams(loginPayload).toString();

      let loginResponse;
      try {
        loginResponse = await fetchTextWithCookies(fetchImpl, loginSubmitUrl, {
          method: "POST",
          headers: {
            "Content-Type": loginFormat === "json" ? "application/json;charset=UTF-8" : "application/x-www-form-urlencoded;charset=UTF-8",
            Accept: "application/json,text/html;q=0.9,*/*;q=0.8",
            Referer: loginUrl,
          },
          body,
        }, timeoutMs, jar);
      } catch (error) {
        return { status: "network_failed", code: text(error && error.code) || "network_error", message: error instanceof Error ? error.message : String(error) };
      }
      jar = mergeCookieJars(jar, loginResponse.cookies);
      const payloadStatus = webStatusFromPayload(loginResponse.json, loginResponse.body);
      if (payloadStatus === "login_challenge_required") {
        return { status: "login_challenge_required", message: "Sellersprite login requires captcha, challenge, or risk control" };
      }
      if (loginResponse.httpStatus >= 400) {
        return { status: "login_failed", code: `http_${loginResponse.httpStatus}`, message: "Sellersprite login request failed" };
      }
      if (payloadStatus === "login_failed") {
        return { status: "login_failed", code: text(asRecord(loginResponse.json).code) || "login_failed", message: text(asRecord(loginResponse.json).message) || "Sellersprite login failed" };
      }
      if (payloadStatus !== "success" && (payloadStatus === "cookie_expired" || responseLooksLikeLoginPage(loginResponse.body, loginResponse.location || ""))) {
        return { status: "login_failed", code: "login_not_confirmed", message: "Sellersprite login did not produce an authenticated session" };
      }
      if (jar.length === 0) {
        return { status: "login_failed", code: "cookie_missing", message: "Sellersprite login did not return Cookie" };
      }
      return { status: "success", cookie: jar };
    },

    async requestSelectionData({ cookie, payload, query, mode }) {
      if (!productResearchEndpoint) {
        return invalidWebEndpointReport({ mode }, query || {},);
      }
      const endpoint = urlFromBase(baseUrl, productResearchEndpoint);
      const requestId = buildRequestId();
      const jar = normalizeCookieJar(cookie, endpoint);
      try {
        const response = await fetchTextWithCookies(fetchImpl, endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json;charset=UTF-8",
            Accept: "application/json,text/plain,*/*",
            Origin: baseUrl,
            Referer: urlFromBase(baseUrl, "/v3/product-research"),
            "x-request-id": requestId,
          },
          body: JSON.stringify(payload || {}),
        }, timeoutMs, jar);
        const responseStatus = webStatusFromPayload(response.json, response.body);
        if (response.httpStatus === 401 || response.httpStatus === 403 || responseStatus === "cookie_expired" || responseLooksLikeLoginPage(response.body, response.url)) {
          return { status: "cookie_expired", httpStatus: response.httpStatus };
        }
        if (response.httpStatus === 429 || responseStatus === "rate_limited") {
          return { status: "rate_limited", httpStatus: response.httpStatus, message: text(asRecord(response.json).message) || "Sellersprite web API rate limited" };
        }
        if (response.httpStatus >= 500) {
          return { status: "network_failed", httpStatus: response.httpStatus, message: "Sellersprite web API server error" };
        }
        if (response.httpStatus >= 400) {
          return { status: "failed", httpStatus: response.httpStatus, message: "Sellersprite web API request failed" };
        }
        if (responseStatus === "login_challenge_required") {
          return { status: "login_challenge_required", httpStatus: response.httpStatus, message: "Sellersprite web API requires challenge" };
        }
        const items = collectItemsDeep(response.json);
        return {
          status: "success",
          httpStatus: response.httpStatus,
          request: { endpoint, requestId, httpStatus: response.httpStatus },
          data: response.json,
          items,
          raw: {
            code: text(asRecord(response.json).code),
            message: text(asRecord(response.json).message),
          },
        };
      } catch (error) {
        const networkReport = webNetworkFailed(error, { mode }, query || {}, endpoint);
        return {
          status: "network_failed",
          code: networkReport.error.code,
          message: networkReport.error.message,
        };
      }
    },
  };
}

function isCookieExpiredResult(result) {
  return Boolean(result && (
    result.status === "cookie_expired" ||
    result.status === "login_required" ||
    result.httpStatus === 401 ||
    result.httpStatus === 403 ||
    result.loginRequired === true
  ));
}

function hasUsableCookie(value) {
  if (typeof value === "string") return Boolean(value.trim());
  return normalizeCookieJar(value).length > 0;
}

function hasLikelySellerspriteSessionCookie(value) {
  return normalizeCookieJar(value, DEFAULT_WEB_BASE_URL).some((cookie) => {
    const name = text(cookie.name).toLowerCase();
    return name === "jsessionid" || name.includes("session");
  });
}

function fallbackMissingCredentialReport(args, missing) {
  return makeErrorReport({
    status: "login_failed",
    mode: "web_login",
    api: args.mode,
    query: buildQuerySummary(args),
    errorCode: "fallback_credentials_missing",
    message: `缺少网页登录 fallback 凭证: ${missing.join(", ")}`,
    nextAction: "配置 SELLERSPRITE_USERNAME 和 SELLERSPRITE_PASSWORD，或改用官方 API",
    retryable: false,
    warnings: ["网页登录 fallback 只在用户显式启用时使用，不绕过验证码、风控或套餐限制"],
  });
}

function fallbackUnavailableReport(args) {
  return makeErrorReport({
    status: "login_failed",
    mode: "web_login",
    api: args.mode,
    query: buildQuerySummary(args),
    errorCode: "fallback_client_unavailable",
    message: "当前运行环境未提供受控 webClient，不能执行网页登录 fallback",
    nextAction: "改用官方 API，或接入受控的 Sellersprite webClient 实现",
    retryable: false,
    warnings: ["本脚本不会内置网页接口逆向或验证码绕过逻辑"],
  });
}

function mapWebFallbackResult(args, query, result, warnings) {
  const status = text(result && result.status);
  if (status === "login_challenge_required" || status === "captcha_required" || status === "risk_control") {
    return makeErrorReport({
      status: "login_challenge_required",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: status || "login_challenge_required",
      message: text(result && result.message) || "Sellersprite login requires captcha, challenge, or risk control",
      nextAction: "不要绕过验证码或风控；请用户人工授权 Cookie 或改用官方 API",
      retryable: false,
      warnings,
      raw: result ? { status: result.status, httpStatus: result.httpStatus } : undefined,
    });
  }
  if (status === "login_failed") {
    return makeErrorReport({
      status: "login_failed",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: text(result && (result.code || result.errorCode)) || "login_failed",
      message: text(result && result.message) || "Sellersprite fallback login failed",
      nextAction: "检查网页登录凭证、验证码或风控状态；建议改用官方 API",
      retryable: false,
      warnings,
      raw: result ? { status: result.status, httpStatus: result.httpStatus } : undefined,
    });
  }
  if (status === "rate_limited") {
    return makeErrorReport({
      status: "rate_limited",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: text(result && (result.code || result.errorCode)) || "web_rate_limited",
      message: text(result && result.message) || "Sellersprite web API rate limited",
      nextAction: "等待额度恢复，或减少查询频率/拆分查询条件",
      retryable: true,
      warnings,
      raw: result ? { status: result.status, httpStatus: result.httpStatus } : undefined,
    });
  }
  if (status === "network_failed") {
    return makeErrorReport({
      status: "network_failed",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: text(result && (result.code || result.errorCode)) || "network_error",
      message: text(result && result.message) || "Sellersprite web request failed",
      nextAction: "检查网络、代理、登录页或内部 API endpoint 后重试",
      retryable: true,
      warnings,
    });
  }
  if (status === "invalid_request") {
    return makeErrorReport({
      status: "invalid_request",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: text(result && (result.code || result.errorCode || (result.error && result.error.code))) || "invalid_web_request",
      message: text(result && (result.message || (result.error && result.error.message))) || "Invalid Sellersprite web fallback request",
      nextAction: text(result && (result.nextAction || (result.error && result.error.nextAction))) || "检查网页登录 fallback 配置后重试",
      retryable: false,
      warnings,
    });
  }
  if (status === "failed") {
    return makeErrorReport({
      status: "failed",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: text(result && (result.code || result.errorCode)) || "web_request_failed",
      message: text(result && result.message) || "Sellersprite web fallback failed",
      nextAction: "查看脱敏错误上下文并检查 Sellersprite 页面或内部 API 是否变化",
      retryable: false,
      warnings,
      raw: result ? { status: result.status, httpStatus: result.httpStatus } : undefined,
    });
  }
  return null;
}

async function runWebLoginFallback(args, options = {}) {
  const env = options.env || process.env;
  const webClient = options.webClient || makeDefaultWebClient({
    env,
    fetchImpl: options.fetch || globalThis.fetch,
    timeoutMs: args.timeoutMs,
  });
  const username = text(env.SELLERSPRITE_USERNAME);
  const password = text(env.SELLERSPRITE_PASSWORD);
  const missing = [];
  if (!username) missing.push("SELLERSPRITE_USERNAME");
  if (!password) missing.push("SELLERSPRITE_PASSWORD");
  if (missing.length > 0) return fallbackMissingCredentialReport(args, missing);
  if (!webClient || typeof webClient.requestSelectionData !== "function" || typeof webClient.login !== "function") {
    return fallbackUnavailableReport(args);
  }

  const cookieFile = getDefaultCookieFile(env);
  const query = buildQuerySummary(args);
  const warnings = ["网页登录 fallback 已显式启用；不绕过验证码、风控、套餐或频控"];
  let cookie = readCookieFile(cookieFile);
  let loginAttempts = 0;

  async function loginOnce(reason) {
    loginAttempts += 1;
    const loginResult = await webClient.login({ username, password, reason });
    if (!loginResult || loginResult.status !== "success" || !hasUsableCookie(loginResult.cookie)) {
      return loginResult || { status: "login_failed", reason: "empty_login_result" };
    }
    cookie = loginResult.cookie;
    writeCookieFile(cookieFile, cookie);
    return loginResult;
  }

  if (
    webClient.requiresSessionCookie &&
    (!hasUsableCookie(cookie) || !hasLikelySellerspriteSessionCookie(cookie))
  ) {
    const loginResult = await loginOnce("cookie_missing");
    if (!loginResult || loginResult.status !== "success") {
      return mapWebFallbackResult(args, query, loginResult, warnings) || makeErrorReport({
        status: "login_failed",
        mode: "web_login",
        api: args.mode,
        query,
        errorCode: text(loginResult && loginResult.code) || text(loginResult && loginResult.status) || "login_failed",
        message: text(loginResult && loginResult.message) || "Sellersprite fallback login failed",
        nextAction: "检查网页登录凭证、验证码或风控状态；建议改用官方 API",
        retryable: false,
        warnings,
      });
    }
  }

  let result = await webClient.requestSelectionData({
    cookie,
    query,
    mode: args.mode,
    payload: buildWebProductResearchPayload(args),
  });

  if (isCookieExpiredResult(result)) {
    const loginResult = await loginOnce("cookie_expired");
    if (!loginResult || loginResult.status !== "success") {
      return mapWebFallbackResult(args, query, loginResult, warnings) || makeErrorReport({
        status: "login_failed",
        mode: "web_login",
        api: args.mode,
        query,
        errorCode: text(loginResult && loginResult.code) || text(loginResult && loginResult.status) || "login_failed",
        message: text(loginResult && loginResult.message) || "Sellersprite fallback login failed",
        nextAction: "检查网页登录凭证、验证码或风控状态；建议改用官方 API",
        retryable: false,
        warnings,
      });
    }
    result = await webClient.requestSelectionData({
      cookie,
      query,
      mode: args.mode,
      payload: buildWebProductResearchPayload(args),
    });
  }

  if (isCookieExpiredResult(result)) {
    return makeErrorReport({
      status: "cookie_expired",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: "cookie_expired",
      message: "Sellersprite fallback Cookie expired after one refresh attempt",
      nextAction: "让用户重新授权网页登录态，或改用官方 API",
      retryable: false,
      warnings,
      raw: { loginAttempts },
    });
  }
  const mappedFailure = mapWebFallbackResult(args, query, result, warnings);
  if (mappedFailure) return mappedFailure;
  if (!result) {
    return makeErrorReport({
      status: "login_failed",
      mode: "web_login",
      api: args.mode,
      query,
      errorCode: "empty_web_result",
      message: "Sellersprite fallback returned empty result",
      nextAction: "不要绕过验证码或风控；请用户检查凭证或改用官方 API",
      retryable: false,
      warnings,
    });
  }

  const rawItems = Array.isArray(result.items) ? result.items : collectItems(result.data);
  const normalized = normalizeItems(rawItems);
  return {
    status: normalized.status,
    source: SOURCE,
    mode: "web_login",
    api: args.mode,
    query,
    items: normalized.items,
    warnings: normalized.status === "partial_success"
      ? [...warnings, "fallback 返回记录缺少标准字段；请查看 items[].missingFields"]
      : warnings,
    raw: { loginAttempts, itemCount: rawItems.length },
  };
}

function redactString(value, secrets) {
  let output = String(value);
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    output = output.split(secret).join(`[REDACTED:${secret.length}]`);
  }
  return output;
}

function collectSecrets(env = process.env, extra = []) {
  const secrets = [];
  for (const key of SENSITIVE_ENV_KEYS) {
    const value = text(env[key]);
    if (value) secrets.push(value);
  }
  for (const value of extra) {
    const secret = text(value);
    if (secret) secrets.push(secret);
  }
  return secrets;
}

function redactValue(value, secrets, seen = new WeakSet()) {
  if (typeof value === "string") return redactString(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets, seen));
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (/secret|password|cookie|token|session/i.test(key) && typeof child === "string") {
      result[key] = child ? `[REDACTED:${child.length}]` : "";
      continue;
    }
    result[key] = redactValue(child, secrets, seen);
  }
  return result;
}

function redactReport(report, env = process.env, extraSecrets = []) {
  return redactValue(report, collectSecrets(env, extraSecrets));
}

async function runSelection(args, options = {}) {
  if (args.fallback === "web-login" || args.fallback === "web_login") {
    return runWebLoginFallback(args, options);
  }
  if (args.fallback && args.fallback !== "official-api" && args.fallback !== "official_api") {
    return makeErrorReport({
      status: "invalid_request",
      api: args.mode,
      query: buildQuerySummary(args),
      errorCode: "invalid_fallback",
      message: `Unsupported fallback mode: ${args.fallback}`,
      nextAction: "Use --fallback official-api or --fallback web-login",
      retryable: false,
    });
  }
  return runOfficialApi(args, options);
}

async function main(argv = process.argv.slice(2), options = {}) {
  let args;
  let report;
  try {
    args = parseArgs(argv);
    report = await runSelection(args, options);
  } catch (error) {
    report = makeErrorReport({
      status: error && error.code === "invalid_cli_argument" ? "invalid_request" : "failed",
      api: args ? args.mode : "keyword-miner",
      query: args ? buildQuerySummary(args) : {},
      errorCode: text(error && error.code) || "unexpected_error",
      message: error instanceof Error ? error.message : String(error),
      nextAction: "修正 CLI 参数后重试",
      retryable: false,
    });
  }

  const env = options.env || process.env;
  const safeReport = redactReport(report, env);
  const json = JSON.stringify(safeReport, null, args && args.pretty ? 2 : 0);
  if (args && args.output) {
    fs.writeFileSync(args.output, `${json}\n`, "utf8");
  }
  const stdout = options.stdout || process.stdout;
  stdout.write(`${json}\n`);
  return safeReport;
}

if (require.main === module) {
  main().catch((error) => {
    const report = redactReport(makeErrorReport({
      status: "failed",
      api: "keyword-miner",
      query: {},
      errorCode: "unexpected_error",
      message: error instanceof Error ? error.message : String(error),
      nextAction: "查看脚本参数和运行环境后重试",
      retryable: false,
    }));
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_API_BASE_URL,
  buildEndpoint,
  buildOfficialPayload,
  buildWebProductResearchPayload,
  buildQuerySummary,
  buildRequestId,
  collectItems,
  getDefaultCookieFile,
  main,
  makeDefaultWebClient,
  mapApiError,
  normalizeItem,
  normalizeItems,
  parseArgs,
  redactReport,
  runOfficialApi,
  runSelection,
  runWebLoginFallback,
};

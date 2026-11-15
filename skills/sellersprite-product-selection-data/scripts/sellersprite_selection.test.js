#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  buildOfficialPayload,
  main,
  normalizeItem,
  parseArgs,
  redactReport,
  runOfficialApi,
  runWebLoginFallback,
} = require("./sellersprite_selection");

function jsonResponse(body, status = 200) {
  return {
    status,
    text: async () => JSON.stringify(body),
  };
}

function makeEnv(overrides = {}) {
  return {
    SELLERSPRITE_SECRET_KEY: "ss_test_secret_1234567890",
    ...overrides,
  };
}

function parseRequestBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => resolve(body));
  });
}

async function withMockServer(handler, callback) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await callback(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendJson(res, body, status = 200, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function sendHtml(res, body, status = 200, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/html;charset=utf-8", ...headers });
  res.end(body);
}

test("parseArgs and buildOfficialPayload map keyword-miner inputs", () => {
  const args = parseArgs([
    "--mode", "keyword-miner",
    "--marketplace", "us",
    "--month", "202507",
    "--keywords", "child,baby toy",
    "--seed-keywords", "phone stand",
    "--filters", "{\"minSearch\":1000}",
    "--page", "2",
    "--size", "200",
  ]);

  assert.equal(args.mode, "keyword-miner");
  assert.equal(args.marketplace, "US");
  assert.deepEqual(args.keywords, ["child", "baby toy"]);
  assert.deepEqual(args.seedKeywords, ["phone stand"]);

  const payload = buildOfficialPayload(args);
  assert.equal(payload.marketplace, "US");
  assert.equal(payload.historyDate, "202507");
  assert.equal(payload.keyword, "child");
  assert.deepEqual(payload.keywordList, ["phone stand"]);
  assert.equal(payload.minSearch, 1000);
  assert.equal(payload.page, 2);
  assert.equal(payload.size, 100);
});

test("main without secret returns auth_missing and does not leak configured sensitive values", async () => {
  let stdout = "";
  const env = {
    SELLERSPRITE_PASSWORD: "plain_password_should_not_escape",
    SELLERSPRITE_COOKIE: "cookie_value_should_not_escape",
  };

  const report = await main(
    ["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--pretty"],
    {
      env,
      stdout: { write: (chunk) => { stdout += chunk; } },
    },
  );

  assert.equal(report.status, "auth_missing");
  assert.equal(report.error.code, "SELLERSPRITE_SECRET_KEY_MISSING");
  assert(!stdout.includes("plain_password_should_not_escape"));
  assert(!stdout.includes("cookie_value_should_not_escape"));
});

test("runOfficialApi calls keyword-miner and normalizes successful response", async () => {
  const calls = [];
  const fetch = async (endpoint, options) => {
    calls.push({ endpoint, options });
    return jsonResponse({
      code: "OK",
      message: "成功",
      data: {
        page: 1,
        size: 1,
        total: 1,
        pages: 1,
        items: [{
          marketplace: "US",
          keyword: "child",
          searches: 17702,
          products: 364623,
          adProducts: 36,
          supplyDemandRatio: 0.05,
          titleDensity: 3,
          monopolyClickRate: 0.6205,
          spr: 56,
          relevancy: 100,
        }],
      },
    });
  };

  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--month", "202507", "--keywords", "child", "--size", "1"]);
  const report = await runOfficialApi(args, {
    env: makeEnv(),
    fetch,
    requestId: "ss-test-request",
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, "https://api.sellersprite.com/v1/keyword/miner");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["secret-key"], "ss_test_secret_1234567890");
  assert.equal(calls[0].options.headers["x-request-id"], "ss-test-request");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    marketplace: "US",
    page: 1,
    size: 1,
    historyDate: "202507",
    keyword: "child",
  });

  assert.equal(report.status, "success");
  assert.equal(report.source, "sellersprite");
  assert.equal(report.mode, "official_api");
  assert.equal(report.items[0].keyword, "child");
  assert.equal(report.items[0].monthlySearchVolume, 17702);
  assert.deepEqual(report.items[0].competition, {
    products: 364623,
    supplyDemandRatio: 0.05,
    titleDensity: 3,
    adProducts: 36,
    monopolyClickRate: 0.6205,
  });
  assert.equal(report.items[0].recommendationScore, 56);
  assert.deepEqual(report.items[0].missingFields, []);
  assert.equal(report.items[0].raw.keyword, "child");
});

test("keyword-research missing recommendationScore becomes partial_success", async () => {
  const fetch = async () => jsonResponse({
    code: "OK",
    message: "成功",
    data: {
      items: [{
        marketplace: "US",
        keywords: "child",
        searches: 17702,
        products: 364623,
        supplyDemandRatio: 0.05,
        titleDensityExact: 3,
      }],
    },
  });
  const args = parseArgs(["--mode", "keyword-research", "--marketplace", "US", "--month", "202507", "--keywords", "child"]);
  const report = await runOfficialApi(args, { env: makeEnv(), fetch });

  assert.equal(report.status, "partial_success");
  assert.equal(report.items[0].keyword, "child");
  assert.equal(report.items[0].monthlySearchVolume, 17702);
  assert.deepEqual(report.items[0].competition, {
    products: 364623,
    supplyDemandRatio: 0.05,
    titleDensityExact: 3,
  });
  assert(!Object.prototype.hasOwnProperty.call(report.items[0], "recommendationScore"));
  assert.deepEqual(report.items[0].missingFields, ["recommendationScore"]);
  assert.equal(report.items[0].raw.keywords, "child");
});

test("normalizeItem lists all missing standard fields without default values", () => {
  const item = normalizeItem({ keywordCn: "孩子" });

  assert.deepEqual(item.missingFields, [
    "keyword",
    "monthlySearchVolume",
    "competition",
    "recommendationScore",
  ]);
  assert(!Object.prototype.hasOwnProperty.call(item, "keyword"));
  assert(!Object.prototype.hasOwnProperty.call(item, "monthlySearchVolume"));
  assert(!Object.prototype.hasOwnProperty.call(item, "competition"));
  assert(!Object.prototype.hasOwnProperty.call(item, "recommendationScore"));
  assert.deepEqual(item.raw, { keywordCn: "孩子" });
});

test("official API maps ERROR_VISIT_MAX to rate_limited", async () => {
  const fetch = async () => jsonResponse({ code: "ERROR_VISIT_MAX", message: "接口访问次数已达上限" });
  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child"]);
  const report = await runOfficialApi(args, { env: makeEnv(), fetch });

  assert.equal(report.status, "rate_limited");
  assert.equal(report.error.code, "ERROR_VISIT_MAX");
  assert.equal(report.error.retryable, true);
});

test("official API maps secret errors to auth_failed", async () => {
  for (const code of ["ERROR_SECRET_KEY", "ERROR_SECRET_KEY_OVERDUE", "ERROR_SECRET_KEY_INVALID"]) {
    const fetch = async () => jsonResponse({ code, message: "secret failed" });
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child"]);
    const report = await runOfficialApi(args, { env: makeEnv(), fetch });

    assert.equal(report.status, "auth_failed");
    assert.equal(report.error.code, code);
    assert.match(report.error.message, /SELLERSPRITE_SECRET_KEY/);
  }
});

test("official API maps ERROR_PARAM to invalid_request", async () => {
  const fetch = async () => jsonResponse({ code: "ERROR_PARAM", message: "参数错误" });
  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child"]);
  const report = await runOfficialApi(args, { env: makeEnv(), fetch });

  assert.equal(report.status, "invalid_request");
  assert.equal(report.error.code, "ERROR_PARAM");
  assert.equal(report.error.retryable, false);
});

test("official API maps network failures to network_failed", async () => {
  const fetch = async () => {
    const error = new Error("getaddrinfo ENOTFOUND api.sellersprite.com");
    error.code = "ENOTFOUND";
    throw error;
  };
  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child"]);
  const report = await runOfficialApi(args, { env: makeEnv(), fetch, requestId: "ss-network-test" });

  assert.equal(report.status, "network_failed");
  assert.equal(report.error.code, "ENOTFOUND");
  assert.equal(report.request.requestId, "ss-network-test");
});

test("web fallback refreshes expired Cookie at most once and normalizes response", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-cookie-"));
  const cookieFile = path.join(tmpDir, "cookie.json");
  fs.writeFileSync(cookieFile, "stale-cookie", "utf8");
  const calls = [];
  const webClient = {
    requestSelectionData: async ({ cookie }) => {
      calls.push({ type: "request", cookie });
      if (calls.filter((call) => call.type === "request").length === 1) {
        return { status: "cookie_expired", httpStatus: 401 };
      }
      return {
        status: "success",
        items: [{
          keyword: "child",
          searches: 17702,
          products: 364623,
          supplyDemandRatio: 0.05,
          titleDensity: 3,
          spr: 56,
        }],
      };
    },
    login: async () => {
      calls.push({ type: "login" });
      return { status: "success", cookie: "fresh-cookie" };
    },
  };

  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
  const report = await runWebLoginFallback(args, {
    env: {
      SELLERSPRITE_USERNAME: "seller@example.test",
      SELLERSPRITE_PASSWORD: "password_should_not_print",
      SELLERSPRITE_COOKIE_FILE: cookieFile,
    },
    webClient,
  });

  assert.equal(report.status, "success");
  assert.equal(report.mode, "web_login");
  assert.equal(report.items[0].recommendationScore, 56);
  assert.deepEqual(calls.map((call) => call.type), ["request", "login", "request"]);
  assert.equal(fs.readFileSync(cookieFile, "utf8"), "fresh-cookie");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("web fallback login failure stops without retry loop", async () => {
  let requestCount = 0;
  let loginCount = 0;
  const webClient = {
    requestSelectionData: async () => {
      requestCount += 1;
      return { status: "cookie_expired", httpStatus: 401 };
    },
    login: async () => {
      loginCount += 1;
      return { status: "captcha_required", message: "captcha required" };
    },
  };
  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
  const report = await runWebLoginFallback(args, {
    env: {
      SELLERSPRITE_USERNAME: "seller@example.test",
      SELLERSPRITE_PASSWORD: "password_should_not_print",
    },
    webClient,
  });

  assert.equal(report.status, "login_challenge_required");
  assert.equal(report.error.code, "captcha_required");
  assert.equal(requestCount, 1);
  assert.equal(loginCount, 1);
});

test("web fallback returns cookie_expired after one refresh attempt", async () => {
  let requestCount = 0;
  let loginCount = 0;
  const webClient = {
    requestSelectionData: async () => {
      requestCount += 1;
      return { status: "cookie_expired", httpStatus: 401 };
    },
    login: async () => {
      loginCount += 1;
      return { status: "success", cookie: "fresh-cookie" };
    },
  };
  const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
  const report = await runWebLoginFallback(args, {
    env: {
      SELLERSPRITE_USERNAME: "seller@example.test",
      SELLERSPRITE_PASSWORD: "password_should_not_print",
    },
    webClient,
  });

  assert.equal(report.status, "cookie_expired");
  assert.equal(report.error.code, "cookie_expired");
  assert.equal(requestCount, 2);
  assert.equal(loginCount, 1);
});

test("default web client logs in, saves Cookie jar, and requests product research data", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-real-client-"));
  const cookieFile = path.join(tmpDir, "cookies.json");
  const calls = [];
  const passwordMd5 = "2aa80556bc0634e49ab841e0ed8eacbf";
  const saltMd5 = "6afd41dc03350168c91ef94a05f4a5a5";

  await withMockServer(async (req, res) => {
    calls.push({ method: req.method, url: req.url, cookie: req.headers.cookie || "" });
    if (req.method === "GET" && req.url === "/w/user/login") {
      sendHtml(res, "<form><input type=\"hidden\" name=\"_csrf\" value=\"csrf-token\"></form>", 200, {
        "Set-Cookie": "prelogin=1; Path=/; HttpOnly",
      });
      return;
    }
    if (req.method === "POST" && req.url === "/w/user/signin") {
      const body = await parseRequestBody(req);
      assert(body.includes("email=seller%40example.test"));
      assert(body.includes(`password=${passwordMd5}`));
      assert(body.includes(`salt=${saltMd5}`));
      assert(body.includes("password_otn=xxxxxxxxxxxxxxxxxxxxxxxxx"));
      assert.equal(body.includes("password_should_not_print"), false);
      assert(body.includes("_csrf=csrf-token"));
      sendJson(res, { success: true }, 200, {
        "Set-Cookie": "sid=fresh-session; Path=/; HttpOnly",
      });
      return;
    }
    if (req.method === "POST" && req.url === "/api/product-research") {
      if (!/sid=fresh-session/.test(req.headers.cookie || "")) {
        sendJson(res, { loginRequired: true }, 401);
        return;
      }
      assert.match(req.headers.cookie || "", /sid=fresh-session/);
      assert.equal((req.headers.cookie || "").includes("password_should_not_print"), false);
      sendJson(res, {
        code: "OK",
        data: {
          items: [{
            word: "child",
            searchVolume: 17702,
            productCount: 364623,
            supplyDemandRatio: 0.05,
            titleDensity: 3,
            opportunityScore: 56,
          }],
        },
      });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "success");
    assert.equal(report.mode, "web_login");
    assert.equal(report.items[0].keyword, "child");
    assert.equal(report.items[0].monthlySearchVolume, 17702);
    assert.equal(report.items[0].competition.products, 364623);
    assert.equal(report.items[0].recommendationScore, 56);
    const savedCookie = fs.readFileSync(cookieFile, "utf8");
    assert(savedCookie.includes("fresh-session"));
    assert.equal(JSON.stringify(report).includes("password_should_not_print"), false);
  });

  assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [
    "GET /w/user/login",
    "POST /w/user/signin",
    "POST /api/product-research",
  ]);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("default web client uses Sellersprite product research endpoint and normalizes product rows", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-product-shape-"));
  const cookieFile = path.join(tmpDir, "cookies.json");
  fs.writeFileSync(cookieFile, JSON.stringify([{
    name: "JSESSIONID",
    value: "valid-session",
    domain: "127.0.0.1",
    path: "/",
  }]), "utf8");
  let requestedUrl = "";

  await withMockServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/v3/api/product-research") {
      requestedUrl = req.url;
      assert.match(req.headers.cookie || "", /JSESSIONID=valid-session/);
      sendJson(res, {
        code: "OK",
        message: "成功",
        data: {
          items: [{
            asin: "B000000001",
            title: "Brain Games - Large Print Dot-To-Dot 2",
            totalUnits: 289,
            sellers: 1,
            bsrRank: 28625,
            reviews: 732,
            rating: 4.6,
            lqs: 45,
            totalAmount: 2537.42,
          }],
        },
      });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
      },
    });

    assert.equal(requestedUrl, "/v3/api/product-research");
    assert.equal(report.status, "success");
    assert.equal(report.items[0].keyword, "Brain Games - Large Print Dot-To-Dot 2");
    assert.equal(report.items[0].monthlySearchVolume, 289);
    assert.deepEqual(report.items[0].competition, {
      sellers: 1,
      bsrRank: 28625,
      reviews: 732,
      rating: 4.6,
    });
    assert.equal(report.items[0].recommendationScore, 45);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("default web client reuses existing Cookie without logging in", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-cookie-reuse-"));
  const cookieFile = path.join(tmpDir, "cookies.json");
  fs.writeFileSync(cookieFile, JSON.stringify([{
    name: "JSESSIONID",
    value: "valid-session",
    domain: "127.0.0.1",
    path: "/",
  }]), "utf8");
  let loginCount = 0;
  let researchCount = 0;

  await withMockServer(async (req, res) => {
    if (req.url === "/w/user/login") {
      loginCount += 1;
      sendHtml(res, "login");
      return;
    }
    if (req.method === "POST" && req.url === "/api/product-research") {
      researchCount += 1;
      assert.match(req.headers.cookie || "", /JSESSIONID=valid-session/);
      sendJson(res, {
        code: "OK",
        data: {
          items: [{
            keyword: "child",
            monthlySearchVolume: 17702,
            products: 10,
            recommendationScore: 80,
          }],
        },
      });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "success");
    assert.equal(loginCount, 0);
    assert.equal(researchCount, 1);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("default web client refreshes expired Cookie once and retries product research", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-refresh-"));
  const cookieFile = path.join(tmpDir, "cookies.json");
  fs.writeFileSync(cookieFile, "JSESSIONID=stale-session", "utf8");
  let loginCount = 0;
  let researchCount = 0;

  await withMockServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/w/user/login") {
      sendHtml(res, "<form></form>");
      return;
    }
    if (req.method === "POST" && req.url === "/w/user/signin") {
      loginCount += 1;
      sendJson(res, { success: true }, 200, {
        "Set-Cookie": "JSESSIONID=refreshed-session; Path=/; HttpOnly",
      });
      return;
    }
    if (req.method === "POST" && req.url === "/api/product-research") {
      researchCount += 1;
      if (!/JSESSIONID=refreshed-session/.test(req.headers.cookie || "")) {
        sendJson(res, { loginRequired: true }, 401);
        return;
      }
      sendJson(res, {
        code: "OK",
        data: { items: [{ keyword: "child", searches: 10, products: 2, spr: 70 }] },
      });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "success");
    assert.equal(loginCount, 1);
    assert.equal(researchCount, 2);
    assert(fs.readFileSync(cookieFile, "utf8").includes("refreshed-session"));
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("default web client treats non Sellersprite Cookie header as missing session", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-invalid-cookie-name-"));
  const cookieFile = path.join(tmpDir, "cookies.json");
  fs.writeFileSync(cookieFile, "sid=invalid-cookie", "utf8");
  let loginCount = 0;
  let researchCount = 0;

  await withMockServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/w/user/login") {
      sendHtml(res, "<form></form>");
      return;
    }
    if (req.method === "POST" && req.url === "/w/user/signin") {
      loginCount += 1;
      sendJson(res, { success: true }, 200, {
        "Set-Cookie": "JSESSIONID=fresh-session; Path=/; HttpOnly",
      });
      return;
    }
    if (req.method === "POST" && req.url === "/v3/api/product-research") {
      researchCount += 1;
      assert.match(req.headers.cookie || "", /JSESSIONID=fresh-session/);
      sendJson(res, {
        code: "OK",
        data: { items: [{ title: "Fresh product", totalUnits: 12, sellers: 1, lqs: 70 }] },
      });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
      },
    });

    assert.equal(report.status, "success");
    assert.equal(report.raw.loginAttempts, 1);
    assert.equal(loginCount, 1);
    assert.equal(researchCount, 1);
    assert(fs.readFileSync(cookieFile, "utf8").includes("fresh-session"));
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("default web client returns cookie_expired after one refresh attempt", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-refresh-fail-"));
  const cookieFile = path.join(tmpDir, "cookies.json");
  fs.writeFileSync(cookieFile, "JSESSIONID=stale-session", "utf8");
  let loginCount = 0;
  let researchCount = 0;

  await withMockServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/w/user/login") {
      sendHtml(res, "<form></form>");
      return;
    }
    if (req.method === "POST" && req.url === "/w/user/signin") {
      loginCount += 1;
      sendJson(res, { success: true }, 200, {
        "Set-Cookie": "JSESSIONID=still-invalid; Path=/; HttpOnly",
      });
      return;
    }
    if (req.method === "POST" && req.url === "/api/product-research") {
      researchCount += 1;
      sendJson(res, { loginRequired: true }, 401);
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "cookie_expired");
    assert.equal(loginCount, 1);
    assert.equal(researchCount, 2);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("default web client maps challenge, rate limit, network, missing endpoint, and missing fields", async () => {
  await withMockServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api/product-research") {
      sendJson(res, { loginRequired: true }, 401);
      return;
    }
    if (req.method === "GET" && req.url === "/w/user/login") {
      sendHtml(res, "<form><input type=\"hidden\" name=\"_csrf\" value=\"csrf-token\"></form>");
      return;
    }
    if (req.method === "POST" && req.url === "/w/user/signin") {
      sendHtml(res, "captcha required");
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "login_challenge_required");
  });

  await withMockServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api/product-research") {
      sendJson(res, { message: "请求过于频繁" }, 429);
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-rate-limit-"));
    const cookieFile = path.join(tmpDir, "cookies.json");
    fs.writeFileSync(cookieFile, JSON.stringify([{ name: "JSESSIONID", value: "valid", domain: "127.0.0.1", path: "/" }]));
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "rate_limited");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await withMockServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api/product-research") {
      sendJson(res, { code: "OK", data: { items: [{ keywordCn: "孩子" }] } });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-missing-fields-"));
    const cookieFile = path.join(tmpDir, "cookies.json");
    fs.writeFileSync(cookieFile, JSON.stringify([{ name: "JSESSIONID", value: "valid", domain: "127.0.0.1", path: "/" }]));
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
    });

    assert.equal(report.status, "partial_success");
    assert.deepEqual(report.items[0].missingFields, ["keyword", "monthlySearchVolume", "competition", "recommendationScore"]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  {
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/api/product-research",
      },
      fetch: async () => {
        throw Object.assign(new Error("network down"), { code: "ENOTFOUND" });
      },
    });
    assert.equal(report.status, "network_failed");
  }

  await withMockServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/custom-product-research") {
      sendJson(res, { code: "OK", data: { items: [{ keyword: "child", searches: 10, products: 2, spr: 70 }] } });
      return;
    }
    sendJson(res, { error: "not found" }, 404);
  }, async (baseUrl) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sellersprite-custom-endpoint-"));
    const cookieFile = path.join(tmpDir, "cookies.json");
    fs.writeFileSync(cookieFile, JSON.stringify([{ name: "JSESSIONID", value: "valid", domain: "127.0.0.1", path: "/" }]));
    const args = parseArgs(["--mode", "keyword-miner", "--marketplace", "US", "--keywords", "child", "--fallback", "web-login"]);
    const report = await runWebLoginFallback(args, {
      env: {
        SELLERSPRITE_USERNAME: "seller@example.test",
        SELLERSPRITE_PASSWORD: "password_should_not_print",
        SELLERSPRITE_COOKIE_FILE: cookieFile,
        SELLERSPRITE_WEB_BASE_URL: baseUrl,
        SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT: "/custom-product-research",
      },
    });
    assert.equal(report.status, "success");
    assert.equal(report.items[0].keyword, "child");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

test("redactReport removes full secret, password and Cookie values", () => {
  const env = {
    SELLERSPRITE_SECRET_KEY: "secret_should_not_escape",
    SELLERSPRITE_PASSWORD: "password_should_not_escape",
    SELLERSPRITE_COOKIE: "cookie_should_not_escape",
  };
  const report = {
    status: "failed",
    error: {
      message: "secret_should_not_escape password_should_not_escape cookie_should_not_escape",
      password: "password_should_not_escape",
      cookie: "cookie_should_not_escape",
    },
  };

  const redacted = redactReport(report, env);
  const serialized = JSON.stringify(redacted);
  assert(!serialized.includes("secret_should_not_escape"));
  assert(!serialized.includes("password_should_not_escape"));
  assert(!serialized.includes("cookie_should_not_escape"));
  assert(serialized.includes("[REDACTED:"));
});

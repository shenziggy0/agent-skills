# Sellersprite Product Selection Output Contract

脚本默认向 stdout 输出一个 JSON 对象。缺失字段表示未知或接口未返回，不代表 0、空字符串或 false。

## Success Shape

```json
{
  "status": "success",
  "source": "sellersprite",
  "mode": "official_api",
  "api": "keyword-miner",
  "query": {
    "marketplace": "US",
    "month": "202507",
    "keywords": ["child"],
    "page": 1,
    "size": 1
  },
  "request": {
    "endpoint": "https://api.sellersprite.com/v1/keyword/miner",
    "requestId": "ss-20260709-..."
  },
  "items": [
    {
      "keyword": "child",
      "monthlySearchVolume": 17702,
      "competition": {
        "products": 364623,
        "supplyDemandRatio": 0.05,
        "titleDensity": 3,
        "adProducts": 36,
        "monopolyClickRate": 0.6205
      },
      "recommendationScore": 56,
      "missingFields": [],
      "warnings": [],
      "raw": {
        "keyword": "child",
        "searches": 17702,
        "products": 364623,
        "supplyDemandRatio": 0.05,
        "titleDensity": 3,
        "spr": 56
      }
    }
  ],
  "warnings": []
}
```

## Partial Success

`keyword-research` 可能没有可解释的推荐分字段：

```json
{
  "status": "partial_success",
  "source": "sellersprite",
  "mode": "official_api",
  "api": "keyword-research",
  "query": {
    "marketplace": "US",
    "month": "202507",
    "keywords": ["child"],
    "page": 1,
    "size": 1
  },
  "items": [
    {
      "keyword": "child",
      "monthlySearchVolume": 17702,
      "competition": {
        "products": 364623,
        "supplyDemandRatio": 0.05,
        "titleDensityExact": 3
      },
      "missingFields": ["recommendationScore"],
      "warnings": ["recommendationScore: 官方响应未返回 spr、relevancy 或等价推荐分字段"],
      "raw": {
        "keywords": "child",
        "searches": 17702,
        "products": 364623,
        "supplyDemandRatio": 0.05,
        "titleDensityExact": 3
      }
    }
  ],
  "warnings": ["部分记录缺少标准字段；请查看 items[].missingFields"]
}
```

缺失字段不应出现在 item 顶层并被设为 `0`、空字符串或 `null`。

## Error Shape

```json
{
  "status": "rate_limited",
  "source": "sellersprite",
  "mode": "official_api",
  "api": "keyword-miner",
  "query": {
    "marketplace": "US",
    "month": "202507",
    "keywords": ["child"],
    "page": 1,
    "size": 1
  },
  "request": {
    "endpoint": "https://api.sellersprite.com/v1/keyword/miner",
    "requestId": "ss-20260709-..."
  },
  "items": [],
  "warnings": [],
  "error": {
    "code": "ERROR_VISIT_MAX",
    "message": "接口访问次数已达上限",
    "nextAction": "等待额度恢复，或按排名、搜索量、类目拆分查询",
    "retryable": true
  }
}
```

## Status Values

- `success`: API 成功且所有返回记录都具备标准字段。
- `partial_success`: API 成功但至少一条记录缺少标准字段，或没有返回 `items[]`。
- `auth_missing`: 未配置 `SELLERSPRITE_SECRET_KEY`。
- `auth_failed`: `ERROR_SECRET_KEY`、`ERROR_SECRET_KEY_OVERDUE`、`ERROR_SECRET_KEY_INVALID`。
- `rate_limited`: `ERROR_VISIT_MAX`。
- `invalid_request`: `ERROR_PARAM` 或 CLI 参数非法。
- `network_failed`: 网络、DNS、TLS、连接、超时或响应解析失败。
- `login_challenge_required`: fallback 登录遇到验证码、滑块、二次验证或风控。
- `login_failed`: fallback 登录失败、账号密码错误或无法确认登录成功。
- `cookie_expired`: fallback Cookie 失效且一次刷新后仍失败。
- `failed`: 其他已分类之外的失败。

## Field Mapping

- `keyword`: `keywords`, `keyword`, `word`, `name`, or `phrase`
- `monthlySearchVolume`: `searches`, `searchVolume`, `monthlySearchVolume`, or `monthly_search_volume`
- `competition.products`: `products`, `productCount`, `totalProducts`, or `competitionProducts`
- `competition.supplyDemandRatio`: `supplyDemandRatio`
- `competition.titleDensity`: `titleDensity`
- `competition.titleDensityExact`: `titleDensityExact`
- `competition.adProducts`: `adProducts`
- `competition.monopolyClickRate`: `monopolyClickRate`
- `competition.score`: `competition`, `competitionScore`, or `competeScore`
- `recommendationScore`: `spr`, then `relevancy`, `recommendationScore`, `opportunityScore`, `recommendScore`, or `score`
- `raw`: original row

## Web Login Mode

网页登录 fallback 成功时，顶层 `mode` 为 `web_login`：

```json
{
  "status": "success",
  "source": "sellersprite",
  "mode": "web_login",
  "api": "keyword-miner",
  "query": {
    "marketplace": "US",
    "keywords": ["child"],
    "page": 1,
    "size": 50
  },
  "items": [
    {
      "keyword": "child",
      "monthlySearchVolume": 17702,
      "competition": {
        "products": 364623,
        "supplyDemandRatio": 0.05,
        "titleDensity": 3
      },
      "recommendationScore": 56,
      "missingFields": [],
      "warnings": [],
      "raw": {
        "word": "child",
        "searchVolume": 17702,
        "productCount": 364623,
        "supplyDemandRatio": 0.05,
        "titleDensity": 3,
        "opportunityScore": 56
      }
    }
  ],
  "warnings": ["网页登录 fallback 已显式启用；不绕过验证码、风控、套餐或频控"]
}
```

Cookie 失效时脚本最多重新登录一次并重试原请求。遇到验证码、滑块、二次验证或风控时返回 `login_challenge_required`，不会自动绕过。

## Safety Rules

- Do not print full `SELLERSPRITE_SECRET_KEY`, password, Cookie, session token, or customer-specific absolute paths.
- Preserve `raw` for diagnostics, but do not promote unverified raw fields to user-facing conclusions.
- Preserve `missingFields` when handing data to `ecommerce-product-selection`.

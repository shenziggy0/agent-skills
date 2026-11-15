# Sellersprite API Research

复核日期：2026-07-09。

## 官方开放 API

- 文档入口：`https://open.sellersprite.com/api`
- 请求网关：`https://api.sellersprite.com`
- 请求头：
  - `secret-key`: Sellersprite secret key
  - `Content-Type`: `application/json;charset=utf-8`
  - `x-request-id`: 每次请求唯一标识
- 公共响应：`code`、`message`、`data`
- 公共错误码：
  - `OK`: 成功
  - `ERROR_URL_NOT_FOUND`: URL 未找到
  - `ERROR_SERVER_INTERNAL`: 服务端内部错误
  - `ERROR_PARAM`: 参数错误
  - `ERROR_SECRET_KEY`: 密钥错误
  - `ERROR_SECRET_KEY_OVERDUE`: 密钥过期
  - `ERROR_VISIT_MAX`: 接口访问次数已达上限
  - `ERROR_SECRET_KEY_INVALID`: 密钥无效

## 限制

- 同一查询条件只支持 TOP2K 数据。需要更多覆盖时，按排名、BSR、搜索量、销量、类目等分段查询。
- 并发限制为每分钟 40 次；不要无限重试。各模块查询前可能需要一次初始化请求。

## `POST /v1/keyword-research`

用途：关键词选品，按市场、月份、关键词、类目、搜索量、商品数、购买率、供需比等筛选。

关键请求参数：

- `marketplace` 必填，例如 `US`
- `month` 可选，`yyyyMM`
- `departments` 可选，类目 code 列表
- `keywords` 可选，关键词
- `excludeKeywords` 可选
- `minSearches` / `maxSearches`
- `minProducts` / `maxProducts`
- `minPurchases` / `maxPurchases`
- `minPurchaseRate` / `maxPurchaseRate`
- `minSupplyDemandRatio` / `maxSupplyDemandRatio`
- `page` 从 1 开始
- `size` 默认 15，最大 15
- `order.field` / `order.desc`

关键返回字段：

- `keywords`: 关键词
- `searches`: 搜索量
- `purchases`: 月购买量
- `growth`: 增长率
- `purchaseRate`: 月购买率
- `products`: 产品数
- `supplyDemandRatio`: 供需比
- `titleDensityExact`: 标题密度：首页商品包含该关键词的数量，不含广告位
- `searchDepartments`: 类目分布
- `avgPrice`、`avgRatings`、`avgRating`
- `bidMin`、`bidMax`、`bid`
- `araClickRate`、`araShareRate`
- `goodsValue`
- `brand`、`hasBrandWord`、`keywordCn`

注意：该接口样例中没有 `spr` 或 `relevancy`，因此 `recommendationScore` 可能缺失，应进入 `missingFields`，不能填 `0`。

## `POST /v1/keyword/miner`

用途：关键词挖掘，从种子词扩展机会词。

关键请求参数：

- `marketplace` 必填，例如 `US`
- `historyDate` 可选，`yyyyMM`；最近 30 天不传或传空字符串
- `keyword` 必填
- `keywordList` 可选，批量关键词
- `minSearch` / `maxSearch`
- `minPurchases` / `maxPurchases`
- `minPurchasesRate` / `maxPurchasesRate`
- `minSPR` / `maxSPR`
- `minTitleDensity` / `maxTitleDensity`
- `minRelevancy` / `maxRelevancy`
- `minProducts` / `maxProducts`
- `minSupplyDemandRatio` / `maxSupplyDemandRatio`
- `amazonChoice`
- `includeKeywords` / `excludeKeywords`
- `page` 从 1 开始
- `size` 默认 50，最大 100
- `order.field` / `order.desc`

关键返回字段：

- `keyword`: 关键词
- `keywordCn`、`keywordJp`
- `searches`: 搜索量
- `purchases`: 月购买量
- `purchaseRate`: 月购买率
- `monopolyClickRate`: 点击集中度
- `products`: 商品数
- `adProducts`: 广告竞品数
- `supplyDemandRatio`: 供需比
- `avgPrice`、`avgRatings`、`avgRating`
- `bidMin`、`bidMax`、`bid`
- `titleDensity`: 标题密度
- `spr`: SPR，可作为 `recommendationScore`
- `relevancy`: 相关度，可作为 `recommendationScore` 的次优来源
- `amazonChoice`: 亚马逊推荐词布尔标记
- `searchRank`

## 标准字段映射

- `keyword`: `keywords`、`keyword`、`word`、`name` 或 `phrase`
- `monthlySearchVolume`: `searches`、`searchVolume`、`monthlySearchVolume` 或 `monthly_search_volume`
- `competition`: 至少包含返回中存在的 `products`、`productCount`、`supplyDemandRatio`、`titleDensity` / `titleDensityExact`、`adProducts`、`monopolyClickRate`、`competitionScore`
- `recommendationScore`: 优先 `spr`，其次 `relevancy`、`recommendationScore`、`opportunityScore`；无可解释数值时标记缺失
- `raw`: 原始单条返回记录

## 网页端内部 API

网页登录 fallback 使用 `https://www.sellersprite.com/v3/product-research` 页面背后的 XHR/fetch 接口。该接口不是 Sellersprite 官方开放 API。2026-07-09 用户授权会话确认当前 product research 列表接口为：

- `POST https://www.sellersprite.com/v3/api/product-research`

脚本默认使用 `/v3/api/product-research`；如 Sellersprite 页面后续调整，可用 `SELLERSPRITE_WEB_PRODUCT_RESEARCH_ENDPOINT` 覆盖。

公开登录页可确认的信息：

- `GET /w/user/login` 返回 HTML 登录表单，并下发初始 Cookie。
- 表单提交 action 为 `POST /w/user/signin`。
- 表单账号字段为 `email`。
- 页面脚本会将明文密码转为 `password = md5(rawPassword)`，并生成 `salt = md5(email + md5(rawPassword))`；`password_otn` 只保留遮蔽占位。
- 登录页可能包含隐藏字段 `callback`、`password`、`salt`，实现会保留隐藏字段并覆盖账号、密码摘要和 salt。

endpoint 可以是绝对 URL，也可以是相对 `SELLERSPRITE_WEB_BASE_URL` 的路径。当前脱敏请求结构：

```json
{
  "method": "POST",
  "endpoint": "/v3/api/product-research",
  "headers": {
    "Cookie": "<redacted>",
    "Content-Type": "application/json;charset=UTF-8",
    "Referer": "https://www.sellersprite.com/v3/product-research"
  },
  "payloadShape": {
    "market": "US",
    "page": 1,
    "size": 60,
    "symbolFlag": false,
    "monthName": "bsr_sales_nearly",
    "selectType": "2",
    "nodeIdPaths": ["<category-node-id>"],
    "order": { "field": "total_units", "desc": true },
    "filterSub": false,
    "weightUnit": "g"
  }
}
```

成功响应样本只保留字段名和示例占位。该接口返回商品选品列表，不是关键词列表；标准化时 `keyword` 会优先使用 `title`，`monthlySearchVolume` 会使用 `totalUnits`，`competition` 会使用 `sellers`、`bsrRank`、`reviews`、`rating` 等可解释字段，`recommendationScore` 会优先使用 `lqs`：

```json
{
  "code": "OK",
  "data": {
    "page": 1,
    "size": 20,
    "total": 16,
    "items": [
      {
        "asin": "<asin>",
        "title": "<product-title>",
        "totalUnits": 289,
        "averagePrice": 8.83,
        "totalAmount": 2537.42,
        "categoryName": "Books",
        "imageUrl": "<redacted-image-url>",
        "price": 9.98,
        "rating": 4.6,
        "reviews": 732,
        "bsrRank": 28625,
        "brand": "<brand>",
        "sellers": 1,
        "lqs": 45,
        "profit": 35.23
      }
    ]
  }
}
```

会话失效特征：

- HTTP `401` 或 `403`
- JSON 中 `loginRequired: true`、`needLogin: true`、`authenticated: false`
- 响应正文或跳转目标包含 `/w/user/login`、`请先登录`、`登录已过期`、`session expired`

限流或权益不足特征：

- HTTP `429`
- 响应正文或业务错误中包含 `rate limit`、`too many requests`、`访问次数`、`请求过于频繁`、`达到上限`、`额度不足`、`套餐`

登录挑战特征：

- 登录页、登录接口或登录后探测中包含 `captcha`、`challenge`、`risk control`、`验证码`、`滑块`、`二次验证`、`风险`、`安全验证`

出现登录挑战时，脚本返回 `login_challenge_required`，不绕过验证码或风控。

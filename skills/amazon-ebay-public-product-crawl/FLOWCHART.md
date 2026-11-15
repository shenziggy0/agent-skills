# amazon-ebay-public-product-crawl 工作流程图

```mermaid
flowchart TD
    Start([用户传入 Amazon/eBay 商品 URL]) --> Validate{validateProductUrl}
    Validate -->|非单商品页| Failed["输出 failed\nnextAction=ask_user_for_supported_product_url"]
    Validate -->|Amazon ASIN / eBay itemId| Clean["清理跟踪 query\n生成 requestUrl/canonicalUrl"]

    Clean --> Fetch["HTTP 获取公开 HTML\n普通浏览器 UA + 站点语言"]
    Fetch --> BlockCheck{detectBlocked}

    BlockCheck -->|Captcha / Robot Check / Login / 403/429/503| Blocked["输出 blocked\nretryable=false\nrecommendedFallback=browser_handoff"]
    BlockCheck -->|未阻塞| Parse["解析 JSON-LD Product\nOpenGraph\nDOM 标题/价格/属性/卖点/图片"]

    Parse --> Normalize["归一化结构\nproduct/pricing/media/attributes/bullets/seller/ratings\n图片 URL 提升到大图"]
    Normalize --> Complete{字段完整度}

    Complete -->|标题+图片+价格+属性/卖点| Success["输出 success\nJSON + report.markdown"]
    Complete -->|有商品证据但字段缺失| Partial["输出 partial_success\ncrawl.missingFields[]"]
    Complete -->|无商品证据| Failed

    Success --> Display["展示结果\nMarkdown 字段表 + 图片链接\n可选保存 JSON 到本地"]
    Partial --> Display
    Display --> End([结束])
    Blocked --> End
    Failed --> End

    classDef entry fill:#e1f5fe,stroke:#1565c0
    classDef success fill:#c8e6c9,stroke:#388e3c
    classDef partial fill:#fff9c4,stroke:#f9a825
    classDef error fill:#ffcdd2,stroke:#c62828
    classDef work fill:#f3e5f5,stroke:#7b1fa2

    class Start,Validate,Clean entry
    class Fetch,BlockCheck,Parse,Normalize,Complete,Display work
    class Success success
    class Partial partial
    class Blocked,Failed error
```

## 状态判定

| 状态 | 判定条件 | 后续动作 |
|---|---|---|
| `success` | 商品标题、至少 1 张图片、价格、属性或卖点齐全 | 输出 `report.markdown` 和图片链接；可交给下游 Listing、竞品分析等流程 |
| `partial_success` | 有商品标题/图片/商业证据，但价格、图片、属性或卖点缺失 | 透传 `crawl.missingFields[]`，仍按 Markdown 字段表 + 图片链接展示可用证据 |
| `blocked` | 验证码、机器人验证、登录墙、访问限制、403/429/503 | 停止未登录抓取，改用用户验证或合规来源 |
| `failed` | URL 非法、网络失败或没有商品证据 | 检查 URL 或让用户提供 HTML/截图 |

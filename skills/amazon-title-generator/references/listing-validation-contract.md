# 普通完整 Listing 硬校验契约

本契约用于没有可追溯月搜索量数据的普通 `full_listing` 请求。它不生成 Top-20、不声明 SEO 通过，也不要求关键词计划。

## 草稿与校验文件

在当前 workspace 创建稳定任务目录：

```text
listing-tasks/{shortHash}/
├── listing-draft.json
└── validation.json
```

`listing-draft.json` 至少包含：

```json
{
  "recommendedTitle": "...",
  "itemHighlight": "...",
  "bullets": ["...", "...", "...", "...", "..."],
  "searchTerms": "...",
  "description": "...",
  "notes": {
    "marketplace": "Amazon.com",
    "category": "...",
    "isMediaCategory": false
  }
}
```

不得把 API key、密码、Cookie、session 或 token 写入草稿、校验文件或最终输出。

## 硬约束

非媒体类目必须同时满足：

- 推荐标题非空且不超过 75 Unicode code point。
- Item Highlight 非空且不超过 125 Unicode code point。
- 五点必须恰好 5 条非空字符串，每条不超过 500 Unicode code point。
- Search Terms 非空且不超过 250 UTF-8 字节。
- 商品描述非空且不超过 2000 Unicode code point。
- 如草稿带 `productInfoCardData`，必须与五类文案计算出的展示数据完全一致。

媒体类目不套用统一 75/125 上限；先核对目标站点与具体媒体类目规则。五点、Search Terms、描述及展示一致性仍执行上述确定性校验。

## 执行与修订

```bash
python3 skills/amazon-title-generator/scripts/listing_seo_contract.py validate \
  --listing listing-tasks/{shortHash}/listing-draft.json \
  --output listing-tasks/{shortHash}/validation.json \
  --revision-count 0
```

首次失败后逐项读取 `failedChecks`，修订同一草稿并重新运行，`--revision-count` 依次传 `1`、`2`。最多修订两次：

- 尚可修订时返回 `listing_constraints_invalid`。
- `--revision-count 2` 仍失败时返回 `listing_constraints_failed`，停止并请求人工复核。
- 失败时不得输出成功结果。
- 通过后只从 `validation.displayData` 生成最终输出，不从旧结果或对话记忆重新拼文案。

普通模式不得传 `--plan` 或 `--commit`，不得写入或伪造 `seo.validation.status`。

# Amazon Listing SEO 数据与校验契约

本契约只在输入包含可追溯月搜索量、（例如卖家精灵导出的关键词数据）时启用。普通独立 Listing/标题请求继续走 `SKILL.md` 的非 SEO 模式，不得伪造搜索量、Top-20 或已通过的 SEO 状态。

## 权威边界

- 商品事实、标题、Item Highlight、五点、描述和政策规则由 `amazon-title-generator` 负责。
- `sellersprite-product-selection-data` 只提供来源数据；本 Skill 不接管其认证、重试和 Cookie 生命周期。
- Helium 10、Jungle Scout 导出或已爬取库只通过显式 JSON/CSV 列映射导入，不猜字段，不连接未确认的私有 API。
- `listing_seo_contract.py` 负责数据规范化、排序、Search Terms、硬约束校验和原子提交，不生成自然语言。

## 任务文件

```text
dev-tasks/{task_slug}/
├── context.json
├── stage-b/
│   ├── keyword-source.json
│   ├── keyword-dataset.json
│   ├── keyword-eligibility.json
│   ├── keyword-plan.json
│   ├── listing-draft.json
│   └── validation.json
└── listing.json
```

只有 `validation.status = "passed"` 时才能写根目录 `listing.json`。失败不得覆盖已有有效文件。

## 1. 关键词数据集

`amazon-keyword-dataset/v1`：

```json
{
  "schemaVersion": "amazon-keyword-dataset/v1",
  "source": {
    "provider": "sellersprite",
    "marketplace": "US",
    "dataMonth": "202607",
    "fetchedAt": "2026-07-27T00:00:00Z",
    "query": {
      "seedKeywords": ["gaming chair"]
    }
  },
  "items": [
    {
      "keyword": "gaming chair",
      "monthlySearchVolume": 42000,
      "sourceRank": 1,
      "missingFields": []
    }
  ],
  "warnings": []
}
```

必需证据：

- `provider` 必须是真实来源。
- `marketplace` 必须与 Listing 目标市场一致。
- `dataMonth` 使用 `YYYYMM`。
- 可排序记录必须有非空 `keyword` 和非负数值 `monthlySearchVolume`。
- 搜索量缺失/非法时只记录 `missingFields` 与 issue，不得填 `0`、空字符串、`null` 或模型估值。

规范化 Sellersprite：

```bash
python3 skills/amazon-title-generator/scripts/listing_seo_contract.py normalize \
  --input dev-tasks/{task_slug}/stage-b/keyword-source.json \
  --format sellersprite-json \
  --output dev-tasks/{task_slug}/stage-b/keyword-dataset.json
```

显式 CSV 导入：

```bash
python3 skills/amazon-title-generator/scripts/listing_seo_contract.py normalize \
  --input dev-tasks/{task_slug}/stage-b/keyword-source.csv \
  --format csv \
  --provider helium10-export \
  --marketplace US \
  --data-month 202607 \
  --keyword-column "Keyword" \
  --volume-column "Monthly Volume" \
  --output dev-tasks/{task_slug}/stage-b/keyword-dataset.json
```

JSON 导入使用 `--format json`，同样显式提供来源、市场、月份和列映射。所有路径必须是当前 workspace 内的任务相对路径。

## 2. 合格性决策

模型结合 `context.json`、目标市场、语言、类目、品牌归属和政策，为每个带有效搜索量的规范化关键词写一个 decision：

```json
{
  "schemaVersion": "amazon-keyword-eligibility/v1",
  "decisions": [
    {
      "keyword": "gaming chair",
      "disposition": "eligible"
    },
    {
      "keyword": "best office chair",
      "disposition": "excluded",
      "reason": "prohibited_unverified_claim"
    }
  ]
}
```

允许的排除原因：

- `irrelevant_to_product`
- `market_or_language_mismatch`
- `trademark_or_brand_risk`
- `prohibited_unverified_claim`
- `policy_restricted`
- `duplicate`

不得用搜索量覆盖事实与合规。决策缺项、来源外关键词、冲突 decision 或未知 reason 都必须停止。

## 3. 关键词计划

```bash
python3 skills/amazon-title-generator/scripts/listing_seo_contract.py plan \
  --dataset dev-tasks/{task_slug}/stage-b/keyword-dataset.json \
  --eligibility dev-tasks/{task_slug}/stage-b/keyword-eligibility.json \
  --output dev-tasks/{task_slug}/stage-b/keyword-plan.json
```

固定算法：

1. 对关键词执行 Unicode NFKC、大小写折叠、非字母数字分隔和空白折叠。
2. 规范化重复词合并；搜索量冲突时保留最高的已验证值，并记录 `duplicate_volume_conflict`。
3. 合格词按 `monthlySearchVolume` 降序、`sourceRank` 升序、规范化关键词字典序排列。
4. 前 20 个为 Top-20；不足 20 个时使用全部合格词并记录 `insufficient_eligible_keywords`。
5. Search Terms 由脚本按同一顺序做短语级去重和 250 UTF-8 字节选择；模型不得改写或改序。

## 4. 标题、五点和 Search Terms

标题：

- 非媒体类目按 Unicode code point 统计，含空格不超过 75。
- 商品类型、事实和政策满足后，优先放更高月搜索量词。
- 若低搜索量词取代同等相关的高搜索量词，必须在草稿 `titleKeywordDecisions[]` 中使用 `char_budget`、`policy_conflict`、`required_fact_conflict` 或 `readability_conflict` 说明原因。
- 媒体类目继续走目标站点/类目政策，不宣称通过统一 75 字符规则。

五点：

- 必须恰好 5 条非空字符串，每条不超过 500 Unicode code point。
- 每个 Top 关键词的完整规范化 token 序列必须在某一条 bullet 内出现。
- 子字符串不算覆盖：`chair` 不得命中 `wheelchair`。
- 跨 bullet 不得拼接短语。
- 如果生成时发现关键词有事实、品牌或政策风险，先回到 eligibility/plan 重算，不得硬塞。

Search Terms：

- 直接复制 `keyword-plan.json.searchTerms`。
- `searchTermKeywords[]` 是排序证据。
- `omittedSearchTermKeywords[]` 记录因 `search_terms_byte_limit` 被跳过的词。

## 5. 校验与原子提交

先把模型结果写入 `stage-b/listing-draft.json`，不要直接覆盖根 Listing：

```bash
python3 skills/amazon-title-generator/scripts/listing_seo_contract.py validate \
  --plan dev-tasks/{task_slug}/stage-b/keyword-plan.json \
  --listing dev-tasks/{task_slug}/stage-b/listing-draft.json \
  --output dev-tasks/{task_slug}/stage-b/validation.json \
  --commit dev-tasks/{task_slug}/listing.json \
  --revision-count 0
```

失败时把 `failedChecks` 原样用于修订。最多修订两次，`--revision-count 2` 仍失败时返回 `seo_constraints_failed` 并停止。通过时脚本以同目录临时文件 + rename 写入根 Listing，并加入：

```json
{
  "seo": {
    "schemaVersion": "amazon-listing-seo/v1",
    "source": {},
    "topKeywords": [],
    "titleKeywords": [],
    "bulletCoverage": [],
    "searchTermKeywords": [],
    "omittedSearchTermKeywords": [],
    "excludedKeywords": [],
    "warnings": [],
    "validation": {
      "schemaVersion": "amazon-listing-seo-validation/v1",
      "status": "passed",
      "checks": {},
      "displayData": {}
    }
  }
}
```

`seo.validation.displayData` 是最终输出五类文案的唯一数据源。不得从草稿或旧文件重新拼一份。

## 稳定错误

| code | 含义 | 行为 |
|---|---|---|
| `keyword_source_unavailable` | 来源没有可用结果 | 修复来源后重试，不生成成功卡 |
| `keyword_dataset_invalid` | JSON/CSV、列映射或 schema 无效 | 修复文件，不猜字段 |
| `keyword_period_missing` | 缺市场数据月份 | 补充真实月份，不猜当前月 |
| `sensitive_keyword_source_data` | 输入含敏感字段 | 移除后重试，不落盘 |
| `keyword_eligibility_incomplete` | decision 缺失或冲突 | 结合事实与政策补齐 |
| `no_eligible_keywords` | 过滤后没有合格词 | 复核商品与来源 |
| `seo_constraints_invalid` | 尚可修订的校验失败 | 按 `failedChecks` 修订 |
| `seo_constraints_failed` | 两次修订后仍失败 | 停止并人工复核 |
| `listing_commit_failed` | 原子提交失败 | 保留旧 Listing，检查磁盘/权限 |

## 安全

- 不把 API key、账号、密码、Cookie、session 或 token 写入来源快照、计划、Listing、日志或最终输出。
- Sellersprite 只使用客户自己的实例侧配置，不自动启用网页登录 fallback。
- 数据集是店铺商业数据，只保存在当前店铺独立 workspace，不上传共享数据库。

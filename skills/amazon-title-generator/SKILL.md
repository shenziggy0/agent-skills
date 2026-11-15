---
name: amazon-title-generator
description: 亚马逊 Listing 文案生成与标题优化。根据商品属性、关键词、竞品示例或 Listing 草稿生成完整 Listing（推荐标题、Item Highlight、五点描述、Search Terms、商品描述），或生成、改写、审核、缩短、本地化亚马逊标题。用于用户提到亚马 Listing、商品标题、Item Highlights、五点描述、商品描述、ASIN 文案、关键词布局、字符限制、Seller Central 文案优化或平台合规时触发。
---

# Amazon Listing Generator

## 工作边界

生成可读、可复制、便于录入 Seller Central 的 Listing 文案。默认执行“完整 Listing”；用户明确要求标题生成、审核、缩短或本地化时，只执行标题专项。

完整 Listing 始终执行确定性硬校验。独立调用且没有月搜索量数据时先读 [`references/listing-validation-contract.md`](references/listing-validation-contract.md)，执行普通模式校验，但不得伪造搜索量、Top-20 覆盖或 `seo.validation.status = "passed"`。当输入含可追溯的月搜索量数据（例如卖家精灵导出的关键词数据）时，进入 SEO 硬约束模式并改读 [`references/listing-seo-contract.md`](references/listing-seo-contract.md)。

亚马逊政策会变化。每次执行前先读取 [`references/amazon-title-policy.md`](references/amazon-title-policy.md)：

- 用户询问“当前规则/现在是否生效”时，如果可联网，先重新核对文档中的亚马逊官方来源。
- 无法联网时，使用 reference 中最后核对版本，并在结果中显示 `last_verified`，不宣称为刚刚实时确认。
- 媒体类目不应用统一 75 字符限制；必须使用目标站点和媒体类目规则。

## 执行流程

1. 收集目标站点、类目、品牌、产品类型、型号、材质、尺寸/数量/颜色、兼容对象、使用场景、核心卖点、主关键词和已知禁止声称。
2. 目标站点和类目用于确认政策范围。若缺失但不会造成虚假信息，明示默认为 Amazon.com 非媒体类目；若可能误导品牌、产品类型或包装数量，先询问。
3. 区分已验证事实、用户提供信息和推断；不编造认证、材质、功效、保修或性能数据。
4. 普通非 SEO 模式先生成标题与 Item Highlight，再生成五点描述、Search Terms 和商品描述，写入 `listing-draft.json`，然后运行不带 `--plan` 的 `validate` 硬校验。
5. SEO 模式先按 reference 执行 `normalize → plan`：每个有效关键词必须有合格性 decision，Top-20 必须来自相关、合规且带月搜索量的词。
6. SEO 模式中，非媒体标题硬限 75 Unicode code point；同等相关和合规时优先更高搜索量词。五点合计必须覆盖全部 Top 关键词，Search Terms 必须原样使用 planner 结果。
7. 所有完整 Listing 首次校验失败后都按 `failedChecks` 最多修订两次。普通模式仍失败返回 `listing_constraints_failed`；SEO 模式先写草稿并运行 `validate --commit`，仍失败返回 `seo_constraints_failed`。两种失败都不得输出成功卡。
8. 标题、Item Highlight、五点和描述按 Unicode code point 验收；Search Terms 按 UTF-8 字节验收。只有校验通过后才按下方模式输出。

## 内容分配

| 字段 | 放入内容 | 默认限制（非媒体类目） |
| --- | --- | ---: |
| 推荐标题 | 品牌、产品类型、尺寸、材质、关键设计/属性 | 75 字符（含空格） |
| Item Highlight | 兼容对象、推荐用途、比较所需的次要信息 | 125 字符（含空格） |
| 五点描述 | 5 条不重复的利益点、事实与场景 | 每条 ≤500 字符 |
| Search Terms | 去重后的搜索词，不重复品牌和明显无关词 | ≤250 UTF-8 字节 |
| 商品描述 | 完整场景、功能和使用信息 | ≤2000 字符 |

### 标题语序

```text
Brand + Product Type + Primary Differentiator + Material/Key Attribute + Size/Count/Compatibility + Variant
```

非 SEO 核心词优先级：产品类型 > 定义属性 > 规格 > 兼容/使用场景 > 次要词。SEO 模式在事实、政策和同等相关性满足后，以 `monthlySearchVolume` 作为取舍顺序；若低量词替代高量词，必须记录 `char_budget`、`policy_conflict`、`required_fact_conflict` 或 `readability_conflict`。

## 合规规则

- 使用自然大小写；只保留已知品牌/型号缩写的全大写。
- 未知品牌时省略品牌；只有真实无品牌且用户要求时才使用 `Generic`。
- 不堆砌关键词；排除功能词后，同一词形不得超过两次。
- 禁止主观、促销或未证实语言，包括 Best、No. 1、Top Rated、Sale、Free Shipping、Guarantee、Warranty、Premium、Perfect、High Quality。
- 禁止装饰性标点、表情、HTML 标题和符号 `~ ! * $ ? _ { } # < > | ; ^ ¬ ¦`；`© ®` 只在类目规则明确允许时使用。
- 数字使用阿拉伯数字和标准单位缩写，如 mAh、W、oz、ft、mL、L、kg、in。
- 配件、替换件或适配特定品牌/型号时，必须使用 `for`、`Compatible with` 或 `Fits` 等限定词，不得暗示是该品牌原产品。

## 输出模式

### 完整 Listing（默认）

1. 用一段简短 Markdown 说明合规结果、事实假设和政策核对日期。
2. 普通模式必须先确认 `validation.status = "passed"`；SEO 模式必须先确认 `seo.validation.status = "passed"`。任一数据源或校验失败时停止，不得输出成功结果。
3. 五类文案只从校验结果读取：普通模式读 `validation.displayData`，SEO 模式读 `seo.validation.displayData`，避免草稿与最终结果不一致。
4. 按下面的格式输出，每个字段放进代码块方便复制，并标注字符数（Search Terms 标字节数）：

~~~markdown
**推荐标题**（xx / 75 字符）
```text
...
```

**Item Highlight**（xx / 125 字符）
```text
...
```

**五点描述**
```text
1. ...
2. ...
```

**Search Terms**（xx / 250 字节）
```text
...
```

**商品描述**（xx / 2000 字符）
```text
...
```

政策核对日期：YYYY-MM-DD｜当前提示：...
~~~

不要伪造已提交或已保存到 Seller Central 的结果。

### 标题专项

默认返回 3–5 个变体：`Balanced`、`Keyword Dense`、`Conversion Focused`；用户给出严格限制时可增加 `Exact Limit`。

```markdown
| Type | Title | Characters | Notes |
| --- | --- | ---: | --- |
| Balanced | ... | 0 | ... |
```

随后只列出 `Recommended`、`Assumptions` 和 `Removed/Risky Terms`。审核/改写模式先输出 `Issue / Why It Matters / Fix` 表，再给修订结果。

## 本地化

- 保留事实属性；按目标站点调整语序、语言和计量单位。
- 不翻译品牌名、型号、SKU 或认证名，除非用户明确要求。
- 必须重新按目标站点/类目的当前规则计数和校验。

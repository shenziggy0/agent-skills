# Amazon 商品标题与 Item Highlights 政策

```yaml
last_verified: 2026-07-13
effective_date: 2026-07-27
scope: Amazon 非媒体类目
title_max_characters: 75
item_highlight_max_characters: 125
```

## 官方来源

- [Updates to improve your product titles begin on July 27](https://sellercentral.amazon.com/seller-forums/discussions/t/145b6d0f-999c-4555-896c-c694bda2e470)
- [Product Title Update Questions Answered](https://sellercentral-europe.amazon.com/seller-forums/discussions/t/b8428e75-6914-4680-85f7-8c68dd7c2899?postId=461355bc-b4fe-4adc-9a93-eaad0f0f7556)
- [Amazon 回复：Item Highlights 逐步开放现状](https://sellercentral.amazon.com/seller-forums/discussions/t/03248ae4-c13b-4c63-aa37-03b42b285d70)

## 已核对规则

- 从 2026-07-27 开始，除媒体类目外，标题不得超过 75 字符，含空格。
- Item Highlight 最多 125 字符，可放入材质、推荐用途、兼容对象或帮助比较的信息，内容参与搜索索引。
- 标题与 Item Highlight 合计保留传统 200 字符的信息容量，但两个字段必须分别满足 75/125 限制。
- 标题优先保留产品类型、尺寸、材质、关键设计或属性；兼容对象、推荐用途等次要信息放入 Item Highlight。
- 只有当当前标题不超过 75 字符时，Item Highlights 才能正常使用。
- 2026-07-27 之后，超过 75 字符的标题将被逐步更新为 AI 建议；Listing 在处理期间保持活跃。
- 品牌所有者可在生效前 14 天通过 Review Listings Changes 查看、修改或批准 AI 建议；所有卖家可之后在 Manage All Inventory 查看变更历史。

## 截至 2026-07-13 的现状

- 当前仍是政策过渡期，新生成的非媒体标题应立即按 75 字符生成，避免生效后被自动改写。
- Seller Central 正通过 Manage All Inventory → Edit → View enhancements 逐步提供标题和 Item Highlights 建议。
- Amazon 官方回复已承认，部分卖家可能遇到 Item Highlights 报错或保存失败。先确认当前标题 ≤75 且 Highlight ≤125；仍失败时应稍后重试，并回到商品编辑页确认是否真正保存。
- 不要把“界面接受”或 AI 建议出现当作“已发布成功”。

## 更新协议

1. 用户询问当前政策、当前状态，或当前日期晚于 `last_verified` 时，如果可联网，重新打开上述官方来源。
2. 优先更新这一 reference 的核对日期、生效日期、字段上限、类目例外和 rollout 提示；不把时间敏感结论写死在输出模板里。
3. 本次无法实时核对时，在输出中明示 `last_verified`，并建议在 Seller Central 再核对目标站点和类目。
4. 细分类目或站点规则严于本文档时，始终执行更严格的规则。

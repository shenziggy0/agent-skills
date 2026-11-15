---
name: mermaid-flowchart-guard
description: >
  把某个 Skill 的 SKILL.md 工作流整理成可直接渲染的彩色 Mermaid 流程图，写入该 Skill 的 FLOWCHART.md；也用于修复渲染报错、结构混乱或没有配色的现有 FLOWCHART.md，或把大流程拆成多张子图。用户说“画出这个 Skill 的流程”“整理成流程图”“修一下 FLOWCHART”时使用，即使没提到 Mermaid。不负责与 Skill 无关的业务流程图或通用绘图。
---

# Mermaid 流程图守卫

目标是稳定产出**一次就能渲染成功**的 FLOWCHART.md，而不是解释 Mermaid。具体规则都在 `references/`，动手前必须先读，不要凭记忆拼。

参考文件路径相对于本技能目录（`references/`）。

| 情况 | 先读 | 同时读 |
|---|---|---|
| 生成或修复流程图 | `references/flowchart-generation-guide.md`（配色、输出格式、单图/多图模板、归一化规则、自检清单） | 目标 Skill 的 `SKILL.md`，以及已有的 `FLOWCHART.md` |
| 语法拿不准或渲染报错 | 再读 `references/mermaid-normalization-checklist.md`（危险写法与修正对照） | — |

## 每次都按这个顺序

1. 读上表对应的 references；没读完不输出。
2. 读目标 Skill 的 `SKILL.md`（和现有 `FLOWCHART.md`）。
3. 按规程生成。
4. 逐条对照规程里的自检清单，有一条不过就改完再查。
5. 只输出产物，加一句中文状态说明，不夹带草稿或分析过程。

## 速记（细节以 references 为准）

- 第一个 Mermaid 块必须是 `flowchart TD` 总览图。
- 每个块都带完整的 6 个 `classDef` 配色，不要纯灰白。
- 子图各自独立，不跨块引用节点 ID；子图最多 6 张。

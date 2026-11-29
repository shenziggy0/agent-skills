# Agent Skills

一套面向 AI 编码代理的可复用技能合集，覆盖软件研发、设计与前端、跨境电商，以及日常工具集成。

每个技能都是一个独立目录，核心入口为 `SKILL.md`。将技能链接到代理工具的 Skills 目录后，即可按需调用，不需要把整套工作流写进每次对话。

**兼容工具**：Claude Code、Codex、Cursor，以及其他支持 Agent Skills 规范的工具。

## 技能一览

目前包含 **33 个可用技能**（另附一个新技能模板）。

| 分类 | 代表技能 | 适用场景 |
| --- | --- | --- |
| 研发工作流 | `design-plan-only`、`rfc-design-doc`、`sdd-design-review`、`git-conflict-resolution` | 方案设计、RFC、规格评审、Git 冲突处理 |
| OpenSpec | `openspec-propose`、`openspec-apply-change`、`openspec-verify-change` 等 | 按 OpenSpec 流程探索、实现、验证和归档变更 |
| UI / UX | `ui-ux-pro-max`、`hallmark`、`annotated-screenshots` | 界面设计、网页视觉规范、教程截图 |
| 跨境电商 | `1688-product-extract`、`amazon-title-generator`、`sellersprite-product-selection-data` | 商品信息提取、选品数据、Listing 优化 |
| 工具与其他 | `agent-reach`、`reverse-engineer-anything`、`alipay-payment-integration` | 扩展代理访问能力、逆向分析、支付接入等 |

完整技能目录见 [`skills/`](skills/)；每个技能的 `SKILL.md` 都包含适用场景和使用说明。

## 安装

推荐克隆仓库并通过软链接安装。这样所有工具共用同一份技能文件，更新时只需执行 `git pull`。

```bash
git clone https://github.com/shenziggy0/agent-skills.git ~/agent-skills
mkdir -p ~/.agents/skills

# 安装全部技能（跳过模板目录）
for d in ~/agent-skills/skills/*/; do
  name=$(basename "$d")
  [ "$name" = "_template" ] && continue
  ln -sfn "$d" ~/.agents/skills/"$name"
done
```

如果某个工具使用独立的技能目录，可将它指向统一目录中的技能：

```bash
for tool in ~/.claude/skills ~/.codex/skills ~/.cursor/skills; do
  mkdir -p "$tool"
  for d in ~/.agents/skills/*; do
    [ -e "$d" ] && ln -sfn "$d" "$tool/$(basename "$d")"
  done
done
```

只安装单个技能时，直接将对应技能目录软链接到目标工具的 Skills 目录即可。不同工具的技能目录约定可能不同，请以对应工具文档为准。

## 更新

```bash
cd ~/agent-skills
git pull
```

软链接指向仓库中的原始目录，拉取更新后无需重复安装。

## 创建自己的技能

1. 复制 `skills/_template` 并使用简短、可读的目录名。
2. 在新目录中编写 `SKILL.md`，说明技能用途、触发条件和执行步骤。
3. 如需脚本或参考资料，将它们放在技能自己的目录中，并在 `SKILL.md` 中说明调用方式。

部分技能需要 Node.js 18+ 或 Python 3；需要密钥的脚本应从环境变量读取。**不要将 API Key、Token 或其他凭据提交到仓库。**

## 许可

- 本项目原创技能按 [MIT License](LICENSE) 提供。
- 第三方技能遵循各自原始许可，详见 [THIRD_PARTY.md](THIRD_PARTY.md) 和对应技能目录中的 `LICENSE` 文件。

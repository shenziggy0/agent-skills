# agent-skills

我日常用的 AI 编码代理技能（Agent Skills）合集。仓库地址：https://github.com/shenziggy0/agent-skills

每个技能是一个带 `SKILL.md` 的文件夹，Claude Code、Codex、Cursor 等支持 Skills 的工具都能直接用。

## 安装

推荐把仓库克隆到本地，再用软链接装进各个工具的技能目录。以后 `git pull` 就能更新。

```bash
git clone https://github.com/shenziggy0/agent-skills.git ~/agent-skills
# 或 SSH：git clone git@github.com:shenziggy0/agent-skills.git ~/agent-skills
mkdir -p ~/.agents/skills

# 装全部技能
for d in ~/agent-skills/skills/*/; do
  n=$(basename "$d"); [ "$n" = "_template" ] && continue
  ln -sfn "$d" ~/.agents/skills/"$n"
done

# 让各工具指向同一份（按需选择）
for tool in ~/.claude/skills ~/.codex/skills ~/.cursor/skills; do
  mkdir -p "$tool"
  for d in ~/.agents/skills/*; do ln -sfn "$d" "$tool/$(basename "$d")"; done
done
```

只想要某一个技能，就只链接那一个文件夹。

部分技能带脚本，需要 Node.js 18+ 或 Python 3；需要密钥的地方一律读环境变量，仓库里不放任何密钥。

## 技能列表

共 33 个技能。

### 开发流程

| 技能 | 用途 |
|---|---|
| design-plan-only | 只出设计方案，不改代码 |
| rfc-design-doc | 写 RFC / 设计文档 |
| sdd-design-review | 在动手前评审规格驱动开发（SDD）的提案和设计 |
| openspec-codex-flow | 用 OpenSpec 跑完整闭环，Codex/Claude CLI 并发审核和实现 |
| git-conflict-resolution | 处理 merge / rebase / cherry-pick 冲突 |
| polish-a-skill | 把 SKILL.md 压缩、整理成路由表加 references 的形式 |
| mermaid-flowchart-guard | 给技能生成或修复可渲染的 Mermaid 流程图 |
| eli5 | 用大图少字的方式解释一个概念 |

### OpenSpec（上游：Fission-AI/OpenSpec）

openspec-propose、openspec-explore、openspec-new-change、openspec-continue-change、openspec-ff-change、openspec-apply-change、openspec-verify-change、openspec-sync-specs、openspec-archive-change、openspec-bulk-archive-change、openspec-onboard

### 设计与前端

| 技能 | 用途 |
|---|---|
| ui-ux-pro-max | UI/UX 设计知识库和检索脚本 |
| hallmark | 网页视觉设计规范与版式参考 |
| annotated-screenshots | 做带红框、编号、箭头的教程截图 |

### 跨境电商

| 技能 | 用途 |
|---|---|
| 1688-product-extract | 未登录抓取 1688 商品详情 |
| amazon-ebay-public-product-crawl | 未登录抓取单个 Amazon / eBay 商品详情 |
| sellersprite-product-selection-data | 通过卖家精灵开放 API 拉关键词选品数据 |
| amazon-title-generator | 生成并校验亚马逊 Listing（标题、五点、Search Terms 等） |
| viral-video-replication | 爆款短视频拆解与复刻（阿里云 DashScope / IMS） |

### 其他

| 技能 | 用途 |
|---|---|
| agent-reach | 让代理能访问各类网站和平台 |
| reverse-engineer-anything | 用 REA 逆向分析各类程序 |
| alipay-payment-integration | 支付宝支付产品选型与接入指引 |
| founder-vc-communication-translator | 创始人与投资人沟通话术转换 |
| totorosir-workbuddy-score | WorkBuddy 积分播报与签到 |
| wb-gas-station-wbipc-checkin | WorkBuddy「Buddy 加油站」每日签到 |

## 新增技能

复制 `skills/_template` 改名，写好 `SKILL.md` 即可。

## 授权

我自己写的技能按 MIT 协议提供。第三方技能保留原作者的协议，见 [THIRD_PARTY.md](THIRD_PARTY.md) 和各技能目录下的 `LICENSE`。

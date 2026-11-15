---
name: openspec-codex-flow
description: 用 OpenSpec 跑完一个需求的完整闭环（提案 → 规格 → 设计 → 任务 → 审核 → 实现 → 测试 → 归档），由主 agent 编排、Codex CLI / Claude CLI 作为子 agent 并发审核和实现，子 agent 只通过 JSON 文件汇报结果。用户说“用 OpenSpec 从头做完这个需求”“一条龙做完这个 change”“规格驱动开发并自动实现”时使用；只想写提案或只想改一行代码时不要用。
license: MIT
compatibility: 需要 OpenSpec CLI；Codex CLI 或 Claude CLI 至少一个。两者都没有时由主 agent 串行完成。
metadata:
  author: shenziggy0
  version: "1.0"
---

# OpenSpec + Codex 闭环

一条主线做完一个 change：

```
确定 change → 写 proposal/specs/design/tasks → 快照提交 → 并发审核 → 统一修订 → 快照提交
→ 拆批次并发实现 → 集成复核 → 测试 → 归档提交
```

主 agent 负责判断和推进；子 agent 负责具体的审核和编码。主 agent 不读子 agent 的长篇输出，只读它们写下的 `result.json`。

## 什么时候用 / 不用

- 用：需求清楚到能写出 change，且希望从文档一路做到代码合入。
- 不用：只是探讨想法（用 `openspec-explore`）、只想写文档（用 `openspec-propose`）、一两行的小修复。

## 准备

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$(openssl rand -hex 3)"
# change 目录建好后再建运行目录
RUN_DIR="$REPO_ROOT/openspec/changes/<name>/.runs/$RUN_ID"
mkdir -p "$RUN_DIR"/{reviews,tasks,tests,questions,logs}
```

- 把 `.runs/` 加进 `.gitignore`，运行记录不提交。
- 先试写一个临时文件到 `$RUN_DIR`，确认子 agent 能写；写不了就改用“补丁模式”（见下）。

## 子 agent 怎么调用

一律显式给出工作目录和权限，别裸调：

```bash
# 只读审核
codex exec -C "$REPO_ROOT" --sandbox read-only "<提示词>"
claude -p "<提示词>" --permission-mode plan --add-dir "$REPO_ROOT" --allowedTools "Read,Bash"

# 写代码
codex exec -C "$REPO_ROOT" --sandbox workspace-write "<提示词>"
claude -p "<提示词>" --permission-mode acceptEdits --add-dir "$REPO_ROOT" --allowedTools "Read,Edit,Write,Bash"
```

分工：

- 审核一律用 Codex（只读）。
- 实现默认用 Codex；待办任务多（比如 10 个以上）时，分一部分给 Claude。
- 不要默认开 `--sandbox danger-full-access` 或 `--dangerously-skip-permissions`。真到不得不用时，在阶段汇报里单独写一行 `[SECURITY] 提升了权限：<原因>`。

每条提示词结尾都要交代三件事：

1. 结果写到哪个 `result.json`（绝对路径）。
2. stdout 只打印一行 `RESULT_JSON=<路径>`；有需要用户拍板的问题时，另写 `question.json` 并打印 `QUESTION_JSON=<路径>`。
3. 写不进文件时，打印 `BLOCKED=<原因>` 后停止；如果是写代码被拒，改为输出补丁 `<task-id>.patch` 并打印 `PATCH=<路径>`。

并发时每个子 agent 放进后台，日志落到 `$RUN_DIR/logs/`，全部 `wait` 完再做下一步。

## 结果文件格式

```json
{
  "run_id": "...",
  "change": "<name>",
  "kind": "review | task | integration | test",
  "subject": "<artifact 名或 task-id>",
  "engine": "codex | claude | main",
  "status": "pass | needs_revision | blocked | failed",
  "blocking": false,
  "summary": "一两句话",
  "details": {},
  "questions": []
}
```

- 审核的 `details`：`severe` / `minor` / `suggestions` 三个数组。
- 实现的 `details`：改了哪些文件、跑了什么验证、还有什么风险。
- 测试的 `details`：执行的命令、通过/失败、没覆盖到的地方。
- `question.json`：`question`、`options`、`default`（不回答时采用的选择）、`impact`。

JSON 缺失或解析失败时重跑一次；还失败就记为 `failed`，继续往下走。

## 流程

1. **确定 change**：用户给了名字就用；只给了目标就起一个 kebab-case 名字，执行 `openspec new change "<name>"`。已有同名 change 就接着做，别重复建。
2. **写文档**：按 `openspec status` 给出的顺序依次写 proposal → specs → design → tasks，每份先读它依赖的前一份。
3. **快照提交 1**：提交未审核的文档。
4. **并发审核**：每份文档起一个只读 Codex 审核。主 agent 汇总所有 `severe`，一次性修订；最多两轮。最后再起一个只读实例做整体一致性复核。
5. **快照提交 2**：提交审核后的文档。
6. **拆批次**：读 `tasks.md`，按依赖和改动文件拆成批次。同一批里的任务不能改同一个文件；有先后依赖的放到不同批次。
7. **并发实现**：每批里每个任务一个子 agent。批次结束后主 agent 看一遍 diff，补丁模式下先 `git apply --check` 再应用；每批提交一次，并勾掉 `tasks.md` 里完成的项。
8. **集成复核**：全部批次完成后，起一个只读实例检查整体实现与 specs 是否一致。
9. **测试**：跑项目已有的测试。失败时最多修两次；仍失败则记录原因，标 `blocking: true` 时不归档。没有自动化测试就写清手动验收点。
10. **归档**：`openspec archive "<name>"`，提交归档结果和同步后的 `openspec/specs/`。

## 问题怎么问用户

- 子 agent 不直接问用户，只写 `question.json`。
- 主 agent 在每个阶段结束时把问题合并成一次提问；不影响后续的问题先按 `default` 继续。
- 只有 OpenSpec CLI 跑不起来、或连基本的文件读写都做不了时才中止。

## 提交信息

```
<type>(<scope>): <change-name> 第 N 步：<这一步做了什么>

- 要点 1
- 要点 2
```

## 阶段汇报模板

```
阶段：<名称>    模式：正常 / 补丁模式 / 主 agent 串行
结果：pass x，needs_revision y，failed z
待决问题：<数量，没有写 0>
下一步：<要做什么>
```

---
name: annotated-screenshots
description: 为使用文档、教程、帮助中心批量制作“真实界面截图 + 红框 + 编号 + 箭头”的操作步骤配图，支持网页（Playwright 驱动本机 Chrome）和 Windows 桌面程序（按窗口截屏后加标注），并检查 Markdown 文档中的图片引用。用户说“给文档配图”“做带箭头的截图”“截图并标注操作步骤”“更新教程截图”“用真实界面截图”时使用。不用于设计稿、原型图或示意图绘制。
---

# 带标注的真实界面截图

把真实界面截下来，在要操作的元素上画红框、编号圆圈和箭头，再插入文档。所有标注坐标来自页面元素的真实位置，界面改版后重跑清单即可更新。

技能目录记为 `$SKILL`（本文件所在目录）。首次使用先装依赖：`cd $SKILL && npm install`（只装 playwright-core，复用本机 Chrome，不下载浏览器）。

## 硬规则

1. **密码永远由用户本人输入**。网页用 `login.mjs` 弹出窗口让用户登录；桌面程序请用户自己登录。不要读取、填写或打印任何密码、验证码、令牌。
2. **改数据、扣费、退出登录、提交、删除、支付的操作，每一步先问用户**，说明影响后等明确同意。只读的打开页面/弹窗、切换页签可以直接做。
3. **只用真实界面**。确需示意图时必须先征得用户同意，并在图和图注里标“示意图”。
4. 截图里的账号 ID、手机号、真实客户信息要打码（`blur` 选择器或 `annotate-img.mjs` 的 `blur` 区域）。优先在测试环境截图。
5. **每张图生成后都要打开看一遍**：箭头是否指对、标签是否压字、目标是否被浮层挡住。不合格就调整后重拍。
6. 结束后删除登录状态：`node $SKILL/scripts/login.mjs <站点> --forget`。

## 网页截图流程

1. **登录**（需要登录的站点）：
   `node $SKILL/scripts/login.mjs https://站点 "/(cast|studio)/"`
   第二个参数是“登录成功后地址”的正则。登录状态保存在系统临时目录，不进项目。
2. **探查控件**：在写标注前先看清按钮的真实文字和 aria-label：
   `node $SKILL/scripts/explore.mjs https://站点 cast/slots --click 充值说明`
   输出每个控件的位置、可见文字、aria-label，并保存一张原图。路径参数不要以 `/` 开头（Git Bash 会改写）。
3. **写截图清单**（格式见 [references/spec-format.md](references/spec-format.md)），每张图 2～8 个标注，编号按操作顺序。
4. **批量截图**：`node $SKILL/scripts/shoot.mjs 清单.json`，可在后面加名字只重拍某几张。
5. **逐张检查**并调整 `dir`、`anchor`、`nth`、`clip` 后重拍。常见问题见 [references/pitfalls.md](references/pitfalls.md)。

## Windows 桌面程序截图流程

1. 让程序处于需要的状态（必要时请用户操作或经同意后由你操作）。
2. 列窗口：`pwsh $SKILL/scripts/wincap.ps1 -List -Process 进程名`；
   截图：`pwsh $SKILL/scripts/wincap.ps1 -Title "窗口标题" -Out 原图.png`，子窗口/对话框用 `-Handle 句柄`，不想最大化加 `-NoResize`。
3. 打开原图，按原图像素量出要标注的区域，写 `annotate-img.mjs` 清单（含 `scale` 缩放到 1440 宽、`blur` 打码、可选 `cropH` 裁顶部），运行：
   `node $SKILL/scripts/annotate-img.mjs 标注清单.json`
4. 需要点击桌面按钮时，优先用 Windows UI Automation 按控件名称调用（InvokePattern）；对话框里的按钮若不支持调用，用控件矩形中心点击（进程需 DPI aware）。

## 插入文档与检查

- Markdown 写法：`![说明](images/名称.png)`，下一行写图注 `*图：说明*`。
- 检查：`node $SKILL/scripts/verify-images.mjs 文档目录 图片目录`，报告缺失、无法显示、未被引用的图片；有缺失或损坏时退出码非 0。
- 截图过程中发现界面和文档不一致（按钮改名、流程变化），要同步改文档文字，并告诉用户。

# 截图清单格式（shoot.mjs）

```json
{
  "base": "https://live-test.example.com",
  "out": "../docs/使用文档/images",
  "viewport": { "width": 1440, "height": 900 },
  "blur": [".account-id"],
  "shots": [
    {
      "name": "cast-console",
      "goto": "/cast/slots",
      "marks": [
        { "text": "声音口播控制台", "n": 1, "label": "管理直播位", "dir": "right" },
        { "btn": "下载弹幕助手", "n": 2, "label": "下载助手", "dir": "bottom" },
        { "role": "link", "text": "LiveStudio", "exact": true, "n": 3, "label": "创作台", "dir": "bottom" }
      ]
    },
    {
      "name": "cast-recharge",
      "goto": "/cast/slots",
      "steps": [{ "click": "充值说明", "wait": 1200 }],
      "marks": [
        { "btn": "¥ 100", "n": 1, "label": "选择金额", "dir": "left" },
        { "lab": "自定义充值金额", "n": 2, "label": "或自定义", "dir": "left" },
        { "btn": "继续确认", "n": 3, "label": "继续确认", "dir": "bottom" }
      ]
    },
    {
      "name": "room-bind",
      "goto": "/cast/sessions/xxx/room",
      "clip": { "x": 0, "y": 80, "width": 1440, "height": 400 },
      "marks": [{ "sel": "input[placeholder='请输入房间号']", "n": 1, "label": "填写房间号", "dir": "bottom" }]
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `base` | 站点根地址；登录状态按它的域名查找 |
| `out` | 输出目录，相对清单文件所在目录 |
| `auth` | 设为 `false` 时不带登录状态（截登录页等） |
| `blur` | 全局打码选择器；单张图也可写自己的 `blur` |
| `shots[].goto` | 相对 `base` 的路径 |
| `shots[].steps` | 截图前的操作：`click`（按钮文字或目标对象）、`fill`（`{target, value}`）、`press`（按键）、`wait`（毫秒） |
| `shots[].clip` | 只截页面的一部分 |
| `shots[].marks` | 标注列表 |

## 标注目标写法（任选一种）

| 写法 | 适用 |
| --- | --- |
| `btn: "文字"` | 按钮，按看得到的文字包含匹配，只找可见按钮 |
| `text: "文字"` | 任意文字，默认精确匹配；`exact: false` 改包含 |
| `lab: "标签"` | 表单字段（输入框、下拉框），按标签文字 |
| `role + text` | 链接、开关等，如 `{ "role": "link", "text": "LiveStudio" }` |
| `sel: "选择器"` | 以上都不行时，如 `button[aria-label='提交生成']`、`[role=switch] >> nth=1` |

附加字段：

- `n`：编号；`label`：说明文字；`dir`：箭头从哪边指过来（`left` / `right` / `top` / `bottom`）。
- `nth`：同名多个时选第几个（从 0 开始）。
- `anchor: true`：只用来滚动定位、不画标注，放在列表第一个。
- `noScroll: true`：第一个目标也不滚动；`scroll: true`：额外按这个目标滚动。

## 桌面截图标注清单（annotate-img.mjs）

```json
[{
  "src": "raw/assistant-main.png", "out": "../images", "name": "assistant-main",
  "width": 2560, "height": 1600, "scale": 0.5625,
  "blur": [[305, 175, 785, 45]],
  "marks": [
    { "box": [3, 218, 168, 100], "n": 1, "label": "平台", "dir": "right" },
    { "box": [2372, 61, 163, 67], "n": 2, "label": "检查更新", "dir": "left" }
  ]
}]
```

`box`、`blur` 都用原图像素 `[x, y, 宽, 高]`；`scale` 把成品缩放到文档宽度（2560 → 1440 即 0.5625）；`cropH` 只保留顶部这么高（原图像素）。从缩小显示的图上量坐标时，要乘回原图比例。

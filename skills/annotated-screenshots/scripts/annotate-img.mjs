// 给已有截图（常见于桌面程序截图）加标注、打码、裁剪。
// 用法：node annotate-img.mjs <清单.json>
// 清单是数组，每项：
// { "src": "原图.png", "out": "输出目录", "name": "成品名", "width": 原图宽, "height": 原图高,
//   "scale": 0.5625,            // 缩放到文档宽度，如 2560 → 1440
//   "cropH": 420,               // 可选：只保留顶部这么高（原图像素）
//   "blur": [[x,y,w,h]],        // 可选：打码区域（原图像素）
//   "marks": [{ "box": [x,y,w,h], "n": 1, "label": "说明", "dir": "left" }] }  // box 用原图像素
import fs from "node:fs";
import path from "node:path";
import { open, shot } from "./lib.mjs";

const specFile = process.argv[2];
const specs = JSON.parse(fs.readFileSync(specFile, "utf8"));
const dir = path.dirname(path.resolve(specFile));
const { browser, page } = await open();
for (const s of specs) {
  const src = path.resolve(dir, s.src);
  const img = "data:image/png;base64," + fs.readFileSync(src).toString("base64");
  const k = s.scale ?? 1;
  const w = s.width * k, h = (s.cropH || s.height) * k;
  const px = (v) => `${v * k}px`;
  const boxes = s.marks.map((m, i) => `<div id="m${i}" style="position:absolute;left:${px(m.box[0])};top:${px(m.box[1])};width:${px(m.box[2])};height:${px(m.box[3])}"></div>`).join("");
  const blurs = (s.blur || []).map((b) => `<div style="position:absolute;left:${px(b[0])};top:${px(b[1])};width:${px(b[2])};height:${px(b[3])};backdrop-filter:blur(7px);background:#0005"></div>`).join("");
  await page.setViewportSize({ width: Math.round(w), height: Math.round(h) });
  await page.setContent(`<body style="margin:0;background:#000"><div style="position:relative;width:${w}px;height:${h}px;overflow:hidden"><img src="${img}" style="width:${w}px;height:${s.height * k}px;display:block">${blurs}${boxes}</div></body>`);
  await page.waitForTimeout(300);
  await shot(page, path.resolve(dir, s.out), s.name, s.marks.map((m, i) => ({ sel: `#m${i}`, n: m.n, label: m.label, dir: m.dir, noScroll: true })));
}
await browser.close();

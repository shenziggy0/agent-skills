// 检查 Markdown 文档的图片：引用的文件是否存在、能否被浏览器正常解码，以及图片目录里有哪些没被引用。
// 用法：node verify-images.mjs <文档目录> [图片目录]
// 例：node verify-images.mjs D:\work_live\docs\使用文档 D:\work_live\docs\使用文档\images
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { open } from "./lib.mjs";

const docDir = path.resolve(process.argv[2] || ".");
const imgDir = process.argv[3] ? path.resolve(process.argv[3]) : null;
const mds = [];
const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory() && f.name !== "node_modules") walk(p); else if (f.name.endsWith(".md")) mds.push(p); } };
walk(docDir);

// Markdown 图片路径既可能相对 .md 文件，也可能相对文档根目录（预览页生成器常用后者）
const refs = new Map();
for (const md of mds) {
  for (const m of fs.readFileSync(md, "utf8").matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const rel = decodeURI(m[1]);
    if (/^https?:/.test(rel)) continue;
    const cands = [path.resolve(path.dirname(md), rel), path.resolve(docDir, rel)];
    const hit = cands.find((c) => fs.existsSync(c));
    refs.set(hit || cands[0], [...(refs.get(hit || cands[0]) || []), path.relative(docDir, md)]);
  }
}
const missing = [...refs.keys()].filter((f) => !fs.existsSync(f));
const { browser, page } = await open();
const broken = [];
for (const f of [...refs.keys()].filter((f) => fs.existsSync(f))) {
  await page.goto(pathToFileURL(f).href);
  const ok = await page.evaluate(() => { const i = document.querySelector("img"); return !!i && i.naturalWidth > 0; });
  if (!ok) broken.push(f);
}
await browser.close();
const unused = imgDir ? fs.readdirSync(imgDir).filter((n) => /\.(png|jpe?g|gif|webp|svg)$/i.test(n)).map((n) => path.join(imgDir, n)).filter((f) => !refs.has(f)) : [];
console.log(`文档 ${mds.length} 篇，引用图片 ${refs.size} 张`);
console.log("缺失：", missing.length ? missing.map((f) => `${f}（被 ${refs.get(f).join(", ")} 引用）`).join("\n  ") : "无");
console.log("无法显示：", broken.length ? broken.join("\n  ") : "无");
if (imgDir) console.log("未被引用：", unused.length ? unused.map((f) => path.basename(f)).join(", ") : "无");
process.exit(missing.length || broken.length ? 1 : 0);

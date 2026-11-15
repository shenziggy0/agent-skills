// 按 JSON 截图清单批量生成带标注的截图。格式见 references/spec-format.md。
// 用法：node shoot.mjs <清单.json> [只拍这些名字...]
// 单张失败不影响其他；全部结束后列出失败项，退出码非 0。
import fs from "node:fs";
import path from "node:path";
import { open, go, shot, blur, locate } from "./lib.mjs";

const [specFile, ...only] = process.argv.slice(2);
if (!specFile) { console.error("用法：node shoot.mjs 清单.json [名字...]"); process.exit(2); }
const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
const out = path.resolve(path.dirname(specFile), spec.out || ".");
const { browser, page } = await open({ base: spec.base, auth: spec.auth !== false, viewport: spec.viewport });
page.on("dialog", (d) => { console.log("浏览器原生对话框（已取消）:", d.message()); d.dismiss(); });
const failed = [];
for (const s of spec.shots) {
  if (only.length && !only.includes(s.name)) continue;
  try {
    if (s.goto) await go(page, new URL(s.goto, spec.base).href);
    for (const step of s.steps || []) {
      if (step.click) await (await locate(page, typeof step.click === "string" ? { btn: step.click } : step.click)).click();
      if (step.fill) await (await locate(page, step.fill.target)).fill(step.fill.value);
      if (step.press) await page.keyboard.press(step.press);
      await page.waitForTimeout(step.wait ?? 1000);
    }
    await blur(page, s.blur || spec.blur || []);
    await shot(page, out, s.name, s.marks || [], { clip: s.clip });
  } catch (e) {
    console.log(`!! ${s.name} 失败：${e.message.split("\n")[0]}`);
    failed.push(s.name);
  }
}
await browser.close();
if (failed.length) { console.log("失败：", failed.join(", ")); process.exit(1); }
console.log("全部完成");

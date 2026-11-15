// 只读探查：打开页面（可先点击若干按钮打开弹窗），保存原图并列出可见控件的真实文字与 aria-label。
// 用法：node explore.mjs <站点> <路径> [--click 按钮文字]... [--out 目录]
// 例：node explore.mjs https://site cast/slots --click 充值说明
// 注意：只点击打开类按钮；不要用它点保存、提交、删除、支付类按钮。
import fs from "node:fs";
import path from "node:path";
import { open, go, fixArgPath } from "./lib.mjs";

const args = process.argv.slice(2);
const base = args[0], route = fixArgPath(args[1] || "/");
const clicks = []; let out = path.join(process.cwd(), "shots-raw");
for (let i = 2; i < args.length; i++) {
  if (args[i] === "--click") clicks.push(args[++i]);
  else if (args[i] === "--out") out = args[++i];
}
fs.mkdirSync(out, { recursive: true });
const { browser, page } = await open({ base });
await go(page, new URL(route.replace(/^\/?/, "/"), base).href);
for (const c of clicks) {
  await page.locator("button:visible", { hasText: c }).first().click();
  await page.waitForTimeout(1200);
}
const name = (route + (clicks.length ? "_" + clicks.join("_") : "")).replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "") || "root";
const file = path.join(out, `${name}.png`);
await page.screenshot({ path: file });
const items = await page.evaluate(() => {
  const root = [...document.querySelectorAll("dialog[open]")].pop() || document.body;
  return [...root.querySelectorAll("button,a,select,input,textarea,label,[role=switch],[role=tab],h1,h2,h3,h4")]
    .filter((e) => e.offsetParent !== null)
    .map((e) => {
      const r = e.getBoundingClientRect();
      const text = (e.innerText || e.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 40);
      const aria = e.getAttribute("aria-label") || "";
      return `${e.tagName.toLowerCase()}${e.disabled ? "(禁用)" : ""} @${Math.round(r.x)},${Math.round(r.y)} 文字="${text}"${aria && aria !== text ? ` aria="${aria}"` : ""}`;
    });
});
console.log(`页面 ${page.url()}\n原图 ${file}\n` + [...new Set(items)].join("\n"));
await browser.close();

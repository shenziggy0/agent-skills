// 弹出一个有界面的 Chrome，由用户本人登录；检测到登录成功后保存登录状态，供后续截图复用。
// 用法：node login.mjs <站点根地址> [登录成功后的地址正则，默认 /(cast|studio|app|dashboard)/]
// 程序不读取、不输入任何密码。用完请运行：node login.mjs <站点> --forget 删除登录状态。
import fs from "node:fs";
import { open, authPath } from "./lib.mjs";

const [base, pattern] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!base) { console.error("用法：node login.mjs https://站点 [成功地址正则]"); process.exit(2); }
const state = authPath(base);
if (process.argv.includes("--forget")) {
  fs.rmSync(state, { force: true });
  console.log("已删除登录状态", state);
  process.exit(0);
}
const okUrl = new RegExp(pattern || "/(cast|studio|app|dashboard|home)(/|$)");
const { browser, context, page } = await open({ base, auth: false, headless: false });
await page.goto(base);
console.log(`请在弹出的浏览器窗口中登录（最多等 10 分钟）。地址匹配 ${okUrl} 即视为登录成功。`);
await page.waitForURL(okUrl, { timeout: 600000 });
await page.waitForLoadState("networkidle");
await context.storageState({ path: state });
console.log("已保存登录状态", state, "当前页面", page.url());
await browser.close();

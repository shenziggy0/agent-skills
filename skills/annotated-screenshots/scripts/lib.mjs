// 公共工具：打开浏览器、带重试导航、定位元素、在页面上叠加“红框 + 编号 + 箭头”后截图。
// 只在截图前临时往页面里插入一层 SVG，截完立即移除，不修改被截站点的源码。
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const VIEWPORT = { width: 1440, height: 900 };

// 登录状态文件：按域名存放在系统临时目录，不放进项目仓库
export function authPath(base) {
  const host = new URL(base).host.replace(/[^a-z0-9.-]/gi, "_");
  const dir = path.join(os.tmpdir(), "annotated-screenshots");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `auth-${host}.json`);
}

// channel 默认用本机 Chrome；找不到时可设环境变量 SHOT_BROWSER=msedge
export async function open({ base, auth = true, headless = true, viewport = VIEWPORT } = {}) {
  const browser = await chromium.launch({ channel: process.env.SHOT_BROWSER || "chrome", headless });
  const state = base && auth ? authPath(base) : null;
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1, locale: "zh-CN",
    ...(state && fs.existsSync(state) ? { storageState: state } : {}),
  });
  const page = await context.newPage();
  return { browser, context, page };
}

// 测试服务器偶尔拒绝连接：失败自动重试
export async function go(page, url, { tries = 6, wait = 12000 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
      await page.waitForTimeout(1500);
      return;
    } catch (e) {
      console.log("重试导航", url, e.message.split("\n")[0]);
      await page.waitForTimeout(wait);
    }
  }
  throw new Error("导航失败 " + url);
}

// 原生 <dialog> 显示在浏览器“顶层”，会盖住普通 z-index；有打开的弹窗时，定位和标注都限定在弹窗内
async function rootOf(page) {
  const d = page.locator("dialog[open]");
  return (await d.count()) ? d.last() : page;
}

// 目标写法（任选其一）：
//   btn:   按钮上看得到的文字（包含匹配，只找可见按钮）
//   text:  任意可见文字（默认精确匹配，exact:false 改为包含）
//   lab:   表单字段的标签文字
//   role + text: 按无障碍角色和名称，如 { role: "link", text: "LiveStudio" }
//   sel:   CSS / Playwright 选择器，如 "button[aria-label='提交生成']"
// 可加 nth 选第几个（从 0 开始）
export async function locate(page, t) {
  const root = await rootOf(page);
  let loc;
  if (t.btn) loc = root.locator("button:visible", { hasText: t.btn });
  else if (t.sel) loc = root.locator(t.sel);
  else if (t.lab) loc = root.getByLabel(t.lab, { exact: t.exact ?? false });
  else if (t.role) loc = root.getByRole(t.role, { name: t.text, exact: t.exact ?? false });
  else if (t.text) loc = root.getByText(t.text, { exact: t.exact ?? true });
  else throw new Error(`标注目标缺少 btn/text/lab/role/sel：${JSON.stringify(t)}`);
  return loc.nth(t.nth ?? 0);
}

async function boxOf(page, t, scroll) {
  const loc = await locate(page, t);
  if (scroll) await loc.evaluate((e) => e.scrollIntoView({ block: "center" }), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(250);
  const box = await loc.boundingBox({ timeout: 5000 }).catch(() => null);
  if (!box) throw new Error(`找不到标注目标：${JSON.stringify(t)}`);
  return box;
}

// marks: [{ 目标写法..., n: 1, label: "说明文字", dir: "left|right|top|bottom", noScroll, scroll, anchor }]
// 滚动规则：只按第一个目标（或 scroll:true 的目标）滚动，然后统一测量，避免后面的滚动让前面的箭头错位。
// anchor:true 的目标只用于滚动定位，不画标注。
export async function annotate(page, marks) {
  for (const [i, m] of marks.entries()) {
    if ((i === 0 && !m.noScroll) || m.scroll) await boxOf(page, m, true);
  }
  const vp = page.viewportSize();
  const items = [];
  for (const m of marks.filter((x) => !x.anchor)) {
    const box = await boxOf(page, m, false);
    if (box.y < 0 || box.y + box.height > vp.height || box.x < 0 || box.x + box.width > vp.width) {
      throw new Error(`标注目标不在画面内（请调整滚动或换 anchor）：${JSON.stringify(m)}`);
    }
    items.push({ n: m.n, label: m.label, dir: m.dir, box });
  }
  await page.evaluate((items) => {
    document.getElementById("__shot_marks__")?.remove();
    const NS = "http://www.w3.org/2000/svg";
    const W = document.documentElement.clientWidth, H = window.innerHeight;
    const svg = document.createElementNS(NS, "svg");
    svg.id = "__shot_marks__";
    svg.setAttribute("width", W); svg.setAttribute("height", H);
    svg.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none";
    svg.innerHTML = `<defs><marker id="__ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#ff3b30"/></marker></defs>`;
    for (const it of items) {
      const b = it.box, pad = 4;
      const x = b.x - pad, y = b.y - pad, w = b.width + pad * 2, h = b.height + pad * 2;
      const cx = x + w / 2, cy = y + h / 2;
      const dir = it.dir || (x > 260 ? "left" : y > 120 ? "top" : "right");
      const L = 70;
      const pos = { left: [x - L - 20, cy], right: [x + w + L + 20, cy], top: [cx, y - L - 10], bottom: [cx, y + h + L + 10] }[dir];
      const end = { left: [x - 2, cy], right: [x + w + 2, cy], top: [cx, y - 2], bottom: [cx, y + h + 2] }[dir];
      const bx = Math.min(Math.max(pos[0], 18), W - 18), by = Math.min(Math.max(pos[1], 18), H - 18);
      const g = document.createElementNS(NS, "g");
      g.innerHTML = `
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="none" stroke="#ff3b30" stroke-width="3"/>
        <line x1="${bx}" y1="${by}" x2="${end[0]}" y2="${end[1]}" stroke="#ff3b30" stroke-width="3" marker-end="url(#__ah)"/>
        <circle cx="${bx}" cy="${by}" r="15" fill="#ff3b30" stroke="#fff" stroke-width="2"/>
        <text x="${bx}" y="${by + 6}" text-anchor="middle" font-size="17" font-weight="700" fill="#fff" font-family="Arial">${it.n}</text>`;
      if (it.label) {
        const t = document.createElementNS(NS, "text");
        const lx = dir === "right" ? bx + 22 : dir === "left" ? bx - 22 : bx;
        const ly = dir === "top" ? by - 24 : dir === "bottom" ? by + 34 : by + 6;
        t.setAttribute("x", lx); t.setAttribute("y", ly);
        t.setAttribute("text-anchor", dir === "right" ? "start" : dir === "left" ? "end" : "middle");
        t.setAttribute("font-size", "15"); t.setAttribute("font-weight", "700");
        t.setAttribute("fill", "#ff3b30"); t.setAttribute("stroke", "#fff"); t.setAttribute("stroke-width", "4");
        t.setAttribute("paint-order", "stroke"); t.setAttribute("font-family", "Microsoft YaHei, sans-serif");
        t.textContent = it.label;
        g.appendChild(t);
      }
      svg.appendChild(g);
    }
    ([...document.querySelectorAll("dialog[open]")].pop() || document.body).appendChild(svg);
  }, items);
}

// 截图前把敏感内容模糊（选择器列表）
export async function blur(page, selectors = []) {
  if (!selectors.length) return;
  await page.evaluate((sels) => {
    for (const s of sels) document.querySelectorAll(s).forEach((el) => { el.style.filter = "blur(7px)"; });
  }, selectors);
}

export async function shot(page, out, name, marks = [], { clip } = {}) {
  fs.mkdirSync(out, { recursive: true });
  if (marks.length) await annotate(page, marks);
  const file = path.join(out, `${name}.png`);
  await page.screenshot({ path: file, clip });
  await page.evaluate(() => document.getElementById("__shot_marks__")?.remove());
  console.log("已保存", file);
  return file;
}

// Git Bash 会把以 / 开头的参数改写成 C:/Program Files/Git/...，这里还原
export function fixArgPath(p) {
  return p.replace(/^[A-Za-z]:[\\/]Program Files[\\/]Git(?=[\\/])/i, "").replace(/\\/g, "/");
}

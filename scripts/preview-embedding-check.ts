import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const appUrl = process.env.PREVIEW_EMBED_APP_URL || "http://127.0.0.1:4320";
const previewUrl =
  process.env.PREVIEW_EMBED_URL ||
  "http://127.0.0.1:4312/shell";
const screenshot = process.env.PREVIEW_EMBED_SCREENSHOT
  ? path.resolve(process.env.PREVIEW_EMBED_SCREENSHOT)
  : path.resolve("preview-embedding-check.png");
const executablePath = [
  process.env.PREVIEW_EMBED_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
]
  .filter(Boolean)
  .find((candidate) => existsSync(candidate!));

if (!executablePath)
  throw Error(
    "找不到 Chrome/Edge；请通过 PREVIEW_EMBED_BROWSER 指定浏览器可执行文件",
  );

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const messages: string[] = [];
page.on("console", (message) =>
  messages.push(`${message.type()}: ${message.text()}`),
);
page.on("pageerror", (error) => messages.push(`pageerror: ${error.message}`));

try {
  await page.goto(appUrl, { waitUntil: "domcontentloaded" });
  await page.evaluate((url) => {
    document.body.replaceChildren();
    document.body.style.cssText =
      "margin:0;background:#111827;display:grid;place-items:center;height:100vh";
    const iframe = document.createElement("iframe");
    iframe.id = "generated-preview";
    iframe.src = url;
    iframe.sandbox.add("allow-scripts", "allow-forms");
    iframe.style.cssText =
      "width:min(1200px,96vw);height:94vh;border:0;border-radius:18px;background:white";
    document.body.append(iframe);
  }, previewUrl);

  const previewFrame =
    page
      .frames()
      .find((frame) => frame.url().startsWith(previewUrl)) ||
    (await page
      .frameLocator("#generated-preview")
      .locator("body")
      .waitFor({ state: "attached", timeout: 10_000 })
      .then(() =>
        page.frames().find((frame) => frame.url().startsWith(previewUrl)),
      ));
  if (!previewFrame) throw Error("浏览器没有创建目标 iframe");

  await previewFrame.waitForLoadState("domcontentloaded");
  const body = await previewFrame.locator("body").innerText();
  if (!body.trim())
    throw Error("iframe 已创建但页面正文为空；请检查 CSP、资源路径或脚本错误");

  const refused = messages.find((message) =>
    /refused to frame|frame-ancestors|ancestor violates/i.test(message),
  );
  if (refused) throw Error(refused);
  let interaction = "loaded";
  if (await previewFrame.locator("#board").count()) {
    await previewFrame.locator("#playBtn").click();
    await previewFrame.waitForFunction(
      () => document.querySelector("#statusPill")?.getAttribute("data-state") === "running",
    );
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(700);
    interaction = await previewFrame.evaluate(() => {
      const state =
        document.querySelector("#statusPill")?.getAttribute("data-state") || "";
      if (state !== "running")
        throw Error(`expected running game, received ${state}`);
      return `started; keyboard=ArrowUp; state=${state}`;
    });
  }
  await page.screenshot({ path: screenshot, fullPage: true });

  console.log(
    JSON.stringify(
      {
        ok: true,
        appUrl,
        previewUrl,
        frameUrl: previewFrame.url(),
        body: body.slice(0, 160),
        interaction,
        screenshot,
        browserConsole: messages,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}

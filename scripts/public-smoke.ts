import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const appUrl = process.env.PUBLIC_APP_URL;
if (!appUrl) throw Error("PUBLIC_APP_URL is required");
const screenshot = path.resolve(
  process.env.PUBLIC_SMOKE_SCREENSHOT || ".data/public-smoke.png",
);
const executablePath = [
  process.env.PUBLIC_SMOKE_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
]
  .filter(Boolean)
  .find((candidate) => existsSync(candidate!));
if (!executablePath) throw Error("Chrome or Edge is required");

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 1000 },
  extraHTTPHeaders: { "bypass-tunnel-reminder": "1" },
});
const messages: string[] = [];
page.on("console", (message) =>
  messages.push(`${message.type()}: ${message.text()}`),
);
page.on("pageerror", (error) => messages.push(`pageerror: ${error.message}`));
try {
  await page.goto(appUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  if ((await page.getByText("Tunnel website ahead!").count()) > 0) {
    const body = await page.locator("body").innerText();
    const ip = body.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)?.[0];
    if (!ip) throw Error("tunnel warning did not expose its host IP");
    await page.locator("input").first().fill(ip);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForLoadState("networkidle");
  }
  const enter = page
    .locator("button")
    .filter({ hasText: /Enter site/i })
    .first();
  if (await enter.count()) {
    await enter.click();
    await page.waitForLoadState("networkidle");
  }
  try {
    await page.waitForSelector("text=描述你的想法，开始构建。", {
      timeout: 30000,
    });
  } catch (error) {
    await page.screenshot({ path: screenshot, fullPage: true });
    console.error(
      JSON.stringify(
        {
          url: page.url(),
          title: await page.title(),
          body: (await page.locator("body").innerText()).slice(0, 2000),
          buttons: await page.locator("button").allInnerTexts(),
          browserConsole: messages,
        },
        null,
        2,
      ),
    );
    throw error;
  }
  const title = await page.title();
  const body = (await page.locator("body").innerText()).slice(0, 600);
  const api = await page.evaluate(async () => {
    const config = await fetch("/api/config");
    const projects = await fetch("/api/projects");
    const projectBody = await projects.json();
    return {
      configStatus: config.status,
      config: await config.json(),
      projectsStatus: projects.status,
      projectCount: (Array.isArray(projectBody)
        ? projectBody
        : projectBody.projects || []
      ).length,
    };
  });
  if (api.configStatus !== 200 || api.projectsStatus !== 200)
    throw Error(`public API smoke failed: ${JSON.stringify(api)}`);
  let generation: any = null;
  if (process.env.PUBLIC_SMOKE_GENERATE === "1") {
    const prompt =
      "创建一个简洁的网页，页面必须显著显示“上线测试成功”，并提供一个点击后改变提示文字的按钮。";
    await page.getByLabel("需求描述").fill(prompt);
    await page.getByLabel("发送需求").click();
    const deadline = Date.now() + 5 * 60 * 1000;
    let projectId: string | null = null;
    while (Date.now() < deadline) {
      const projects = await page.evaluate(async () => {
        const response = await fetch("/api/projects");
        return response.json();
      });
      const project = (
        Array.isArray(projects) ? projects : projects.projects || []
      )[0];
      if (project?.current_version) {
        projectId = project.id;
        break;
      }
      await page.waitForTimeout(1500);
    }
    if (!projectId) throw Error("public generation did not commit a version");
    await page.goto(`${appUrl}/?project=${projectId}`, {
      waitUntil: "networkidle",
    });
    let detail: any;
    for (let attempt = 0; attempt < 12; attempt++) {
      const result = await page.evaluate(async (id) => {
        const response = await fetch(`/api/projects/${id}`);
        return { status: response.status, text: await response.text() };
      }, projectId);
      try {
        detail = JSON.parse(result.text);
      } catch {
        detail = null;
      }
      if (result.status === 200 && detail) break;
      await page.waitForTimeout(1000);
    }
    if (!detail)
      throw Error("public project detail remained unavailable after retries");
    if (detail.run?.status !== "succeeded")
      throw Error(`public generation failed: ${JSON.stringify(detail.run)}`);
    const iframe = page.frameLocator('iframe[title="生成应用隔离预览"]');
    const generatedBody = await iframe.locator("body").innerText();
    if (!generatedBody.includes("上线测试成功"))
      throw Error(
        `generated preview output mismatch: ${generatedBody.slice(0, 500)}`,
      );
    generation = {
      projectId,
      version: detail.current_version,
      title: detail.title,
      runStatus: detail.run.status,
      previewText: generatedBody.slice(0, 300),
    };
    await page.screenshot({
      path: screenshot.replace(/\.png$/, "-generated.png"),
      fullPage: true,
    });
  }
  let publicPreview: any = null;
  if (process.env.PUBLIC_PREVIEW_URL) {
    await page.goto(process.env.PUBLIC_PREVIEW_URL, {
      waitUntil: "networkidle",
      timeout: 60000,
    });
    const previewText = await page.locator("body").innerText();
    if (!previewText.includes("上线测试成功"))
      throw Error(
        `public preview missing expected content: ${previewText.slice(0, 500)}`,
      );
    const button = page.locator("button").first();
    const before = await page.locator("body").innerText();
    if (await button.count()) await button.click();
    await page.waitForTimeout(300);
    const after = await page.locator("body").innerText();
    let afterReload = after;
    if (await button.count()) {
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForTimeout(300);
      afterReload = await page.locator("body").innerText();
    }
    publicPreview = {
      url: process.env.PUBLIC_PREVIEW_URL,
      text: previewText.slice(0, 500),
      interactionChanged: before !== after,
      persistedAfterReload: after === afterReload,
      afterReload: afterReload.slice(0, 500),
    };
    await page.screenshot({
      path: screenshot.replace(/\.png$/, "-preview.png"),
      fullPage: true,
    });
  }
  await page.screenshot({ path: screenshot, fullPage: true });
  console.log(
    JSON.stringify(
      {
        ok: true,
        appUrl,
        title,
        body,
        api,
        generation,
        publicPreview,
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

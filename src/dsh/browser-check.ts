import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

// This script is passed as text, not a TypeScript closure. tsx/esbuild may add
// helper bindings such as __name to serialized functions; those helpers do not
// exist in the browser and previously made every host browser check fail.
const projectDataInitScript = `(() => {
  const request = (method, key, value) =>
    window.__formaQaProjectData({ method, key, value });
  const bridge = Object.freeze({
    get: (key) => request("get", key),
    set: (key, value) => request("set", key, value),
    remove: (key) => request("remove", key)
  });
  Object.defineProperty(window, "projectData", {
    get: () => bridge,
    set: () => undefined,
    configurable: false
  });
})();`;

export type BrowserCheckResult = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  screenshot: Buffer;
  mobileScreenshot?: Buffer;
  text: string;
  interactions: {
    primaryInputFound: boolean;
    submitFound: boolean;
    observableResult: boolean | null;
    persistedAfterReload: boolean | null;
    mobileHorizontalOverflowPx: number | null;
  };
};

function browserExecutable() {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : [
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/google-chrome",
        ];
  return candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

function addError(errors: string[], message: string) {
  const clean = message.trim().slice(0, 1200);
  if (clean && !errors.includes(clean)) errors.push(clean);
}

function browserFailureMessage(error: unknown) {
  const detail =
    error instanceof Error ? error.message : String(error || "unknown error");
  if (
    /locator\('body'\)|waiting for navigation|navigated to|navigating to|page\.goto.*Timeout/i.test(
      detail,
    )
  ) {
    return `页面在加载时反复跳转或刷新，DOM 始终没有稳定下来。请移除 meta refresh、location.reload、location.replace 或其他无条件重定向，并确保入口页只加载一次。Playwright 原始诊断：${detail.slice(0, 800)}`;
  }
  return `浏览器验收执行异常：${detail.slice(0, 1000)}`;
}

async function installProjectData(page: Page) {
  await page.addInitScript(projectDataInitScript);
}

async function waitForRenderedPage(page: Page) {
  await page.locator("body").waitFor({ state: "visible", timeout: 10000 });
  // Generated apps may keep polling, stream responses, or hold a request open.
  // "networkidle" would then time out even though the page is usable, so wait
  // for DOM readiness and actual rendered content instead of network silence.
  await page
    .waitForFunction(
      () => (document.body?.innerText || "").trim().length >= 5,
      undefined,
      { timeout: 5000 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(350);
}

async function navigateForCheck(page: Page, url: string) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await waitForRenderedPage(page);
}

async function reloadForCheck(page: Page) {
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await waitForRenderedPage(page);
}

function collectPageErrors(page: Page, errors: string[]) {
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const location = message.location();
    if (location.url && new URL(location.url).pathname === "/favicon.ico")
      return;
    addError(
      errors,
      `${message.text()}${location.url ? ` (${location.url})` : ""}`,
    );
  });
  page.on("pageerror", (error) =>
    addError(errors, error.message || String(error)),
  );
  page.on("response", (response) => {
    const request = response.request();
    const url = new URL(response.url());
    if (
      response.status() >= 400 &&
      url.pathname !== "/favicon.ico" &&
      request.resourceType() !== "document"
    )
      addError(errors, `资源加载失败 ${response.status()}: ${url.pathname}`);
  });
}

async function testPrimaryJourney(
  page: Page,
  prompt: string,
  result: BrowserCheckResult,
) {
  const input = page
    .locator(
      'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"], textarea',
    )
    .first();
  result.interactions.primaryInputFound =
    (await input.count()) > 0 && (await input.isVisible());
  if (!result.interactions.primaryInputFound) {
    const start = page
      .locator(
        'button:not([disabled]):has-text("开始"), button:not([disabled]):has-text("开始游戏"), button:not([disabled]):has-text("Play"), button:not([disabled]):has-text("Start"), button:not([disabled]):has-text("暂停")',
      )
      .first();
    if ((await start.count()) && (await start.isVisible())) {
      const before = await page.screenshot();
      await start.click();
      await page.waitForTimeout(900);
      const after = await page.screenshot();
      result.interactions.observableResult = !before.equals(after);
      if (!result.interactions.observableResult)
        result.warnings.push(
          "开始/暂停控件点击后截图没有可观察变化，请人工确认动画或状态反馈。",
        );
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowDown");
    }
    return;
  }

  const token = `自动验收-${Date.now().toString(36)}`;
  await input.fill(token);
  const submit = page
    .locator(
      'button:not([disabled])[type="submit"], input:not([disabled])[type="submit"], button:not([disabled]):has-text("添加"), button:not([disabled]):has-text("新增"), button:not([disabled]):has-text("创建"), button:not([disabled]):has-text("发送"), button:not([disabled]):has-text("开始"), button:not([disabled]):has-text("Add"), button:not([disabled]):has-text("Create"), button:not([disabled]):has-text("Start")',
    )
    .first();
  result.interactions.submitFound =
    (await submit.count()) > 0 && (await submit.isVisible());

  const before = await page.locator("body").innerText();
  if (result.interactions.submitFound) await submit.click();
  else await input.press("Enter");
  await page.waitForTimeout(700);

  const afterSubmit = await page.locator("body").innerText();
  result.interactions.observableResult =
    afterSubmit.includes(token) || afterSubmit !== before;

  // A form that accepts input but produces no visible result is not a working
  // primary journey. Do not infer success from the absence of an exception.
  if (!result.interactions.observableResult) {
    addError(
      result.errors,
      "主输入流程没有产生可观察结果：已填写输入框并提交，但页面内容没有变化。",
    );
    return;
  }

  if (!afterSubmit.includes(token)) return;

  const task = page
    .locator("li, article, [role=listitem], .task, .todo, .card, .item", {
      hasText: token,
    })
    .first();
  if ((await task.count()) && (await task.isVisible())) {
    const check = task
      .locator(
        'input[type="checkbox"], button[aria-label*="完成"], button[aria-label*="complete" i]',
      )
      .first();
    if ((await check.count()) && (await check.isVisible())) {
      const beforeToggle = await page.locator("body").innerText();
      await check.click();
      await page.waitForTimeout(400);
      const afterToggle = await page.locator("body").innerText();
      if (afterToggle === beforeToggle)
        result.warnings.push("列表项存在完成控件，但点击后没有可见变化。");
    }
  }

  await reloadForCheck(page);
  const afterReload = await page.locator("body").innerText();
  result.interactions.persistedAfterReload = afterReload.includes(token);
  if (!result.interactions.persistedAfterReload) {
    const message = `刷新恢复失败：提交的“${token}”在刷新后消失。请通过 projectData 持久化并在启动时恢复。`;
    if (
      /(持久|保存数据|刷新.{0,8}(保留|恢复)|最高分|待办|任务清单|todo|projectData)/i.test(
        prompt,
      )
    )
      addError(result.errors, message);
    else
      result.warnings.push(
        "刷新后临时输入状态未保留；本次需求未明确要求持久化，因此不作为失败。",
      );
  }

  if (
    /(待办|任务|todo|清单|新增|添加)/i.test(prompt) &&
    !/(刷新.*(保留|恢复)|持久化)/i.test(prompt)
  )
    result.warnings.push(
      "该任务的提示词未明确要求刷新恢复，但宿主仍执行了持久化回归测试。",
    );
}

async function mobileLayoutCheck(
  context: BrowserContext,
  url: string,
  result: BrowserCheckResult,
) {
  const page = await context.newPage();
  await installProjectData(page);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await navigateForCheck(page, url);
    result.interactions.mobileHorizontalOverflowPx = await page.evaluate(() =>
      Math.max(
        0,
        document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    );
    if (result.interactions.mobileHorizontalOverflowPx > 24)
      result.warnings.push(
        `移动端出现 ${result.interactions.mobileHorizontalOverflowPx}px 横向溢出，请检查响应式布局。`,
      );
    result.mobileScreenshot = await page.screenshot({ fullPage: true });
  } finally {
    await page.close();
  }
}

export async function browserCheck(
  directory: string,
  prompt = "",
): Promise<BrowserCheckResult> {
  const dist = path.join(directory, "project", "dist");
  let root = path.join(directory, "project");
  try {
    if ((await stat(path.join(dist, "index.html"))).isFile()) root = dist;
  } catch {
    // Use project root.
  }
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(
        new URL(req.url || "/", "http://local").pathname,
      );
      const relative =
        pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const target = path.resolve(root, relative);
      if (target !== root && !target.startsWith(root + path.sep))
        throw Error("unsafe path");
      const bytes = await readFile(target);
      res.writeHead(200, {
        "content-type":
          types[path.extname(target).toLowerCase()] ||
          "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/`;
  const executablePath = browserExecutable();
  if (!executablePath) {
    server.close();
    throw Error("Browser executable is unavailable");
  }

  const values = new Map<string, string>();
  const errors: string[] = [];
  const warnings: string[] = [];
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.exposeBinding(
    "__formaQaProjectData",
    async (_source, request: any) => {
      const key = String(request?.key || "");
      if (!/^[\w.:-]{1,80}$/.test(key)) throw Error("Invalid projectData key");
      if (request.method === "get") {
        const raw = values.get(key);
        return raw === undefined ? null : JSON.parse(raw);
      }
      if (request.method === "set") {
        values.set(key, JSON.stringify(request.value ?? null));
        return null;
      }
      if (request.method === "remove") {
        values.delete(key);
        return null;
      }
      throw Error("Invalid projectData operation");
    },
  );
  await context.addInitScript(projectDataInitScript);
  const result: BrowserCheckResult = {
    ok: false,
    errors,
    warnings,
    screenshot: Buffer.alloc(0),
    text: "",
    interactions: {
      primaryInputFound: false,
      submitFound: false,
      observableResult: null,
      persistedAfterReload: null,
      mobileHorizontalOverflowPx: null,
    },
  };
  let page: Page | undefined;
  try {
    page = await context.newPage();
    collectPageErrors(page, errors);
    await navigateForCheck(page, url);
    result.text = (await page.locator("body").innerText()).slice(0, 20000);
    if (result.text.trim().length < 5)
      addError(errors, "页面没有可读内容，可能未完成渲染。");

    if ((await page.locator("button:visible").count()) === 0)
      warnings.push("页面没有可见按钮。");

    await testPrimaryJourney(page, prompt, result);
    result.screenshot = await page.screenshot({ fullPage: true });
    result.text = (await page.locator("body").innerText()).slice(0, 20000);
    if (
      /(持久|保存|刷新|最高分|记录|projectData)/i.test(prompt) &&
      /(读取.{0,12}失败|保存.{0,12}失败|存储不可用|projectData.{0,12}不可用)/.test(
        result.text,
      )
    )
      addError(
        result.errors,
        "页面显示了持久化读取或保存失败；不能把可见的存储错误当作完成。",
      );
    await mobileLayoutCheck(context, url, result);
    result.ok = errors.length === 0;
    return result;
  } catch (error) {
    addError(errors, browserFailureMessage(error));
    if (page) {
      try {
        result.screenshot = await page.screenshot({
          fullPage: true,
          timeout: 5000,
        });
      } catch {
        // Navigation loops can prevent a stable screenshot. The textual
        // diagnostics still let the Agent repair the generated files.
      }
    }
    result.ok = false;
    return result;
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
}

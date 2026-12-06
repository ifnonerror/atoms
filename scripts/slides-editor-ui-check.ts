import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const projectId = process.env.SLIDES_UI_PROJECT_ID;
const sessionToken = process.env.SLIDES_UI_SESSION;
if (!projectId || !sessionToken)
  throw Error("SLIDES_UI_PROJECT_ID and SLIDES_UI_SESSION are required");

const appUrl = process.env.SLIDES_UI_APP_URL || "http://127.0.0.1:4320";
const screenshot = path.resolve(
  process.env.SLIDES_UI_SCREENSHOT || ".data/slides-editor-ui-check.png",
);
const executablePath = [
  process.env.SLIDES_UI_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
]
  .filter(Boolean)
  .find((candidate) => existsSync(candidate!));
if (!executablePath)
  throw Error(
    "找不到 Chrome/Edge；请通过 SLIDES_UI_BROWSER 指定浏览器可执行文件",
  );

const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({
  viewport: { width: 1600, height: 1100 },
});
await context.addCookies([
  {
    name: "atoms_session",
    value: sessionToken,
    domain: "127.0.0.1",
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
  },
]);
const page = await context.newPage();
const messages: string[] = [];
page.on("console", (message) =>
  messages.push(`${message.type()}: ${message.text()}`),
);
page.on("pageerror", (error) => messages.push(`pageerror: ${error.message}`));

try {
  await page.goto(`${appUrl}/?project=${projectId}`, {
    waitUntil: "networkidle",
  });
  await page.locator(".slide-editor").waitFor({ state: "visible" });
  const before = await page.evaluate(async (id) => {
    const response = await fetch(`/api/projects/${id}`);
    if (!response.ok) throw Error(`project load failed: ${response.status}`);
    return response.json();
  }, projectId);
  const versionBefore = before.current_version as string;

  await page.getByRole("button", { name: /AI 批注/ }).click();
  const thumbnails = page.locator(".thumbnails button");
  await thumbnails.nth(2).click();
  const picture = page.locator(
    '.slide-frame [data-slide-field="picture.0"]',
  );
  await picture.waitFor({ state: "visible" });
  await picture.click();

  const imagePreview = page
    .locator(".slide-frame .slide-canvas img")
    .first();
  const previewSource = await imagePreview.getAttribute("src");
  if (!previewSource?.includes("/previews/"))
    throw Error(`expected a full PPT render, received ${previewSource}`);

  const replacement = page.locator('select[name="slide-native-image"]');
  await replacement.waitFor({ state: "visible" });
  const options = await replacement.locator("option").evaluateAll((items) =>
    items
      .map((item) => (item as HTMLOptionElement).value)
      .filter(Boolean),
  );
  if (!options.length)
    throw Error(
      "selected picture has no replacement image choices: " +
        (await replacement.evaluate((element) => element.outerHTML)),
    );
  await replacement.selectOption(options[0]);

  const save = page.getByRole("button", { name: "保存新版本" });
  await save.waitFor({ state: "visible" });
  if (await save.isDisabled())
    throw Error("save button remained disabled after selecting a replacement");
  await page.screenshot({
    path: screenshot.replace(/\.png$/, "-selected.png"),
    fullPage: true,
  });

  const saveResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/projects/${projectId}/slide-edits`) &&
      response.request().method() === "POST",
  );
  await save.click();
  const response = await saveResponse;
  const result = await response.json();
  if (!response.ok())
    throw Error(`slide save failed: ${JSON.stringify(result)}`);

  const deadline = Date.now() + 30_000;
  let after: any;
  while (Date.now() < deadline) {
    after = await page.evaluate(async (id) => {
      const current = await fetch(`/api/projects/${id}`);
      return current.json();
    }, projectId);
    if (after.current_version !== versionBefore) break;
    await page.waitForTimeout(250);
  }
  if (!after || after.current_version === versionBefore)
    throw Error("saved version did not replace the current version");

  await page.waitForTimeout(750);
  await page.screenshot({ path: screenshot, fullPage: true });
  console.log(
    JSON.stringify(
      {
        ok: true,
        projectId,
        versionBefore,
        versionAfter: after.current_version,
        previewSource,
        selectedTarget: "picture.0",
        replacementChoices: options.length,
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

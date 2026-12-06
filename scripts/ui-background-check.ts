import { chromium } from "playwright-core";
import path from "node:path";

const browser = await chromium.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
});
try {
  const appUrl = new URL(process.env.FORMA_UI_URL!);
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1100 },
  });
  for (const part of process.env.FORMA_UI_COOKIE!.split(";")) {
    const separator = part.indexOf("=");
    await context.addCookies([
      {
        name: part.slice(0, separator).trim(),
        value: part.slice(separator + 1).trim(),
        url: appUrl.origin,
      },
    ]);
  }
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(process.env.FORMA_UI_URL!);
  await page.waitForLoadState("networkidle");
  const editMode = page.getByRole("button", { name: "T 直接编辑" });
  await editMode.waitFor();
  await page.waitForFunction(
    `!Array.from(document.querySelectorAll('button')).find(button => button.textContent?.includes('T 直接编辑'))?.disabled`,
  );
  const background = page.locator(".slide-frame img").first();
  await background.waitFor();
  const backgroundSrc = await background.getAttribute("src");
  if (!backgroundSrc?.includes("/backgrounds/"))
    throw Error(`text-free background not used: ${backgroundSrc}`);
  const body = page.locator('.slide-frame [data-slide-field="body"]');
  await body.waitFor();
  const target = await body.boundingBox();
  if (!target) throw Error("body target missing");
  await body.click({
    position: { x: target.width / 2, y: target.height / 2 },
  });
  const editor = page.locator(".slide-inline-editor");
  await editor.waitFor();
  if ((await page.locator(".slide-inline-input").count()) !== 0)
    throw Error("native text editing still creates a separate textarea layer");
  const style = await editor.evaluate((element) => {
    const computed = getComputedStyle(element);
    const parent = element.parentElement;
    return {
      background: computed.backgroundColor,
      backgroundImage: computed.backgroundImage,
      color: computed.color,
      border: computed.borderColor,
      inlineBackground: (element as HTMLElement).style.background,
      parentField: parent?.getAttribute("data-slide-field"),
      parentEditing: parent?.getAttribute("data-editing-native"),
      parentStyle: parent?.getAttribute("style"),
    };
  });
  if (style.background !== "rgba(0, 0, 0, 0)")
    throw Error(
      `editor still has a filled white box: ${JSON.stringify(style)}`,
    );
  const editedText = `网页端直接修改成功 ${Date.now()}`;
  await page.keyboard.press("Control+A");
  await page.keyboard.type(editedText);
  const editorValue = await editor.innerText();
  if (editorValue !== editedText)
    throw Error("in-place editing did not accept input");
  await page.keyboard.press("Control+Enter");
  const save = page.getByRole("button", { name: "保存新版本" });
  await save.waitFor();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/slide-edits$/.test(new URL(response.url()).pathname),
  );
  await save.click();
  const saveResponse = await saved;
  if (!saveResponse.ok())
    throw Error(`in-place edit save failed: HTTP ${saveResponse.status()}`);
  await page.screenshot({
    path: path.resolve(".data/ui-background-check.png"),
    fullPage: true,
  });
  await page.reload({ waitUntil: "networkidle" });
  const reloadedBody = page.locator('.slide-frame [data-slide-field="body"]');
  await reloadedBody.waitFor();
  await page.waitForFunction((expected) => {
    const target = document.querySelector(
      '.slide-frame [data-slide-field="body"]',
    );
    return target?.textContent?.includes(expected);
  }, editedText);
  console.log(
    JSON.stringify({
      backgroundSrc,
      style,
      editorValue,
      savedStatus: saveResponse.status(),
      reloadedBody: await reloadedBody.textContent(),
      editedText,
      errors,
    }),
  );
} finally {
  await browser.close();
}

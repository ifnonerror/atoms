import { chromium } from "playwright-core";
import path from "node:path";

const url = process.env.FORMA_UI_URL;
const rawCookie = process.env.FORMA_UI_COOKIE;
if (!url || !rawCookie)
  throw Error("FORMA_UI_URL and FORMA_UI_COOKIE are required");

const browser = await chromium.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
});
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const origin = new URL(url).origin;
  for (const part of rawCookie.split(";")) {
    const separator = part.indexOf("=");
    await context.addCookies([
      {
        name: part.slice(0, separator).trim(),
        value: part.slice(separator + 1).trim(),
        url: origin,
      },
    ]);
  }
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  const createMode = page.getByRole("button", {
    name: "快速创作",
    exact: true,
  });
  const researchMode = page.getByRole("button", {
    name: /深度研究/,
  });
  await createMode.waitFor();
  await researchMode.waitFor();
  if ((await createMode.getAttribute("aria-pressed")) !== "true")
    throw Error("create mode should be selected initially");
  await researchMode.click();
  if ((await researchMode.getAttribute("aria-pressed")) !== "true")
    throw Error("Deep Research mode did not become active");
  const depth = page.getByRole("button", { name: "深入", exact: true });
  await depth.waitFor();
  await depth.click();
  if ((await depth.getAttribute("aria-pressed")) !== "true")
    throw Error("Deep Research depth did not update");
  const researchTab = page.getByRole("tab", { name: /研究来源/ });
  await researchTab.waitFor();
  await researchTab.click();
  const panel = page.locator(".research-panel");
  await panel.waitFor();
  const sourceCount = await panel.locator(".research-sources article").count();
  const citationCount = await panel.locator("[href]").count();
  if (sourceCount < 1)
    throw Error("research panel did not render saved sources");
  if (citationCount < 1)
    throw Error("research panel did not render source links");
  if (errors.length)
    throw Error(`browser console errors: ${errors.join(" | ")}`);
  await page.screenshot({
    path: path.resolve(".data/ui-research-check.png"),
    fullPage: true,
  });
  console.log(
    JSON.stringify({
      sourceCount,
      citationCount,
      researchModePressed: await researchMode.getAttribute("aria-pressed"),
      researchDepthPressed: await depth.getAttribute("aria-pressed"),
      tabSelected: await researchTab.getAttribute("aria-selected"),
      errors,
    }),
  );
} finally {
  await browser.close();
}

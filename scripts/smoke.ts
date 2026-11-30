import { createRequire } from "node:module";
import { startDemo } from "./demo.js";

// npm run smoke [-- --screenshots docs]
//
// The demo in a real browser: sign in, create one issue as proposed, one as
// edited, and turn one down. It checks what only a browser does, such as the
// Origin header its forms send. Needs Playwright with Chromium.

const require = createRequire(import.meta.url);
// Playwright is not a dependency: CI runs the tests without a browser.
const { chromium } = require("playwright") as { chromium: any };

const shots = process.argv.includes("--screenshots") ? process.argv[process.argv.indexOf("--screenshots") + 1] : undefined;
const demo = await startDemo(4341);
const browser = await chromium.launch();
const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  process.stdout.write(`${ok ? "ok  " : "FAIL"} ${what}\n`);
  if (!ok) failures.push(what);
};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(`${demo.url}/`);
  check(page.url().endsWith("/login"), "the page asks to sign in");
  await page.fill('input[name="token"]', demo.token);
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
  check((await page.locator("article").count()) === 3, "three proposals wait: the bug, the report and the certificate");
  check((await page.content()).includes("newsletter or mailing list"), "the newsletter was stopped by its headers");
  if (shots) await page.screenshot({ path: `${shots}/mailroom.png`, fullPage: true });

  const certificate = page.locator("article", { hasText: "TLS certificate" });
  await Promise.all([page.waitForNavigation(), certificate.locator("button.primary").first().click()]);
  check(decodeURIComponent(page.url()).includes("Created ENG-1."), "approving creates the issue");

  const report = page.locator("article", { hasText: "purchasing report" });
  await report.locator("summary").click();
  await report.locator('input[name="title"]').fill("Monthly purchasing report by supplier (Excel)");
  await report.locator('select[name="priority"]').selectOption("2");
  if (shots) await report.screenshot({ path: `${shots}/edit.png` });
  await Promise.all([page.waitForNavigation(), report.locator('details button.primary').click()]);
  const edited = [...demo.linear.issues.values()].find((issue) => issue.title.startsWith("Monthly purchasing report"));
  check(edited?.priority === 2, "the edited issue is created as edited");

  const checkout = page.locator("article", { hasText: "checkout" });
  await Promise.all([page.waitForNavigation(), checkout.locator('form[action$="/reject"] button').click()]);
  check(decodeURIComponent(page.url()).includes("Marked as not a task."), "turning one down files nothing");
  check(demo.linear.issues.size === 2, "two issues in Linear, no more");
  if (shots) await page.screenshot({ path: `${shots}/done.png`, fullPage: true });

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
  const small = await phone.newPage();
  await small.goto(`${demo.url}/login`);
  await small.fill('input[name="token"]', demo.token);
  await Promise.all([small.waitForNavigation(), small.click('button[type="submit"]')]);
  const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, "no sideways scroll on a phone");
} finally {
  await browser.close();
  await demo.close();
}

if (failures.length > 0) process.exit(1);

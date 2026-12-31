import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { resolve } from "node:path";
const { chromium } = createRequire(
  new URL("../app/package.json", import.meta.url),
)("playwright");
const browser = await chromium.launch({ channel: "msedge" });
try {
  for (const width of [360, 390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 820 } });
    const unexpected = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== "https://localhost" ||
        !/^\/(assets\/index-[\w-]+\.(css|js))?$/.test(url.pathname)
      ) {
        unexpected.push(url.pathname);
        return route.abort();
      }
      return route.fulfill({
        path: resolve(
          "android/app/src/main/assets/public",
          url.pathname === "/" ? "index.html" : url.pathname.slice(1),
        ),
      });
    });
    await page.goto("https://localhost/");
    await page.locator("#root input[type=password]").waitFor({ timeout: 6000 });
    assert(await page.locator("#root input[type=password]").isDisabled());
    assert(await page.getByRole("status").isVisible());
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.equal(
      await page.evaluate(() =>
        fetch("/api/auth/me").then(
          () => true,
          () => false,
        ),
      ),
      false,
    );
    assert.deepEqual(unexpected, []);
    assert.deepEqual(await page.context().cookies(), []);
    await page.close();
    console.log("Edge local assets", width, "OK");
  }
} finally {
  await browser.close();
}

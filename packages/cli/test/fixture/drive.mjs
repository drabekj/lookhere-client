// A driver script, like an agent's: clicks Load in the recorded tab and adds a mark.
import { chromium } from "playwright-core";
import { mark } from "@lookhere/cli";

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.CDP_PORT}`);
const page = browser.contexts()[0].pages()[0];
await page.waitForLoadState("load");
await page.click("#load");
await page.locator("#out").filter({ hasText: "ok=true" }).waitFor();
await mark("step", "Click Load.");
console.log("drive done");
await browser.close();

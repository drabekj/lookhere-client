import { describe, expect, test } from "vitest";
import { classifyUa, referrerHost, visitorId } from "../src/ua.js";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("classifyUa", () => {
  test.each([
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0)", "ai_agent", "Claude-User"],
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)", "ai_crawler", "GPTBot"],
    ["Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)", "link_preview", "Discordbot"],
    ["Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "link_preview", "Slackbot-LinkExpanding"],
    ["Twitterbot/1.0", "link_preview", "Twitterbot"],
    ["LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", "link_preview", "LinkedInBot"],
    ["facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "link_preview", "facebookexternalhit"],
    ["TelegramBot (like TwitterBot)", "link_preview", "TelegramBot"],
    ["WhatsApp/2.23.20.0", "link_preview", "WhatsApp"],
    ["http.rb/5.1.1 (Mastodon/4.2.0; +https://mastodon.social/)", "link_preview", "Mastodon"],
    ["github-camo (876de43e)", "link_preview", "github-camo"],
    ["Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5", "link_preview", "SkypeUriPreview"],
    ["Discourse Forum Onebox v3.4.0", "link_preview", "Discourse Forum Onebox"],
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "search_bot", "Googlebot"],
    ["curl/8.7.1", "http_client", "curl"],
    [CHROME, "browser", "Chrome"],
    [CHROME.replace("Chrome/", "HeadlessChrome/"), "other_bot", "bot"],
    ["SomeNewCrawler/1.0", "other_bot", "SomeNewCrawler"],
    ["", "unknown", ""],
  ])("%s", (ua, uaClass, uaName) => {
    expect(classifyUa(ua)).toEqual({ uaClass, uaName });
  });
});

test("visitorId: daily, salted, no IP inside", async () => {
  const d1 = new Date("2026-12-10T10:00:00Z");
  const v = await visitorId("s", d1, "203.0.113.9", "curl/8");
  expect(v).toMatch(/^v_[0-9a-f]{16}$/);
  expect(await visitorId("s", new Date("2026-12-10T23:00:00Z"), "203.0.113.9", "curl/8")).toBe(v);
  expect(await visitorId("s", new Date("2026-12-11T01:00:00Z"), "203.0.113.9", "curl/8")).not.toBe(v);
  expect(await visitorId("t", d1, "203.0.113.9", "curl/8")).not.toBe(v);
});

test("referrerHost", () => {
  expect(referrerHost("https://github.com/a/b/issues/1")).toBe("github.com");
  expect(referrerHost("nonsense")).toBe("");
  expect(referrerHost(null)).toBe("");
});

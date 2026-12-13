/**
 * Who fetches a page: a user agent classifier, shared by the site (Pages Functions) and the API (share links).
 * No dependencies: it runs in Workers, Node and browsers.
 */

export type UaClass = "ai_agent" | "ai_crawler" | "link_preview" | "search_bot" | "http_client" | "browser" | "other_bot" | "unknown";

/**
 * Order matters: the first match wins. User-triggered AI fetchers before crawlers of the same company.
 * Link previews (chat and social apps that unfurl a link) before search bots and other bots.
 */
const UA_RULES: [UaClass, RegExp][] = [
  ["ai_agent", /\b(ChatGPT-User|Claude-User|Perplexity-User|MistralAI-User|DuckAssistBot|Gemini-Deep-Research|Google-NotebookLM|Devin|Cursor|claude-code|Claude-Code|codex|Codex|Windsurf|Cline|Kiro)\b/i],
  ["ai_crawler", /\b(GPTBot|OAI-SearchBot|ClaudeBot|Claude-SearchBot|anthropic-ai|Claude-Web|PerplexityBot|CCBot|Google-Extended|GoogleOther|Bytespider|Amazonbot|Applebot-Extended|meta-externalagent|meta-externalfetcher|FacebookBot|cohere-ai|cohere-training-data-crawler|YouBot|Diffbot|AI2Bot|Timpibot|PetalBot|ImagesiftBot|omgili|Kangaroo Bot|PanguBot|MistralAI)\b/i],
  ["link_preview", /\b(Slackbot-LinkExpanding|Slack-ImgProxy|Slackbot|Discordbot|Twitterbot|LinkedInBot|facebookexternalhit|Facebot|TelegramBot|WhatsApp|Mastodon|Iframely|Embedly|github-camo|SkypeUriPreview|redditbot|Pinterestbot|vkShare|Bluesky Cardyb|Cardyb|Snapchat|Discourse Forum Onebox|Zulip|Mattermost-Bot|Google-PageRenderer|Viber|KakaoTalk-scrap)\b/i],
  ["search_bot", /\b(Googlebot|bingbot|DuckDuckBot|YandexBot|Baiduspider|Applebot|Slurp|SeznamBot|Qwantbot|Ecosia)\b/i],
  ["http_client", /^(curl|Wget|python-requests|python-httpx|Python-urllib|aiohttp|node-fetch|undici|node|axios|got|Go-http-client|okhttp|Java|libwww-perl|PowerShell|HTTPie|Deno|Bun|reqwest|rest-client)\b/i],
  ["other_bot", /bot|crawl|spider|slurp|fetch|scrap|preview|monitor|headless/i],
  ["browser", /^Mozilla\/5\.0 .*?(Chrome|Firefox|Safari|Edg)\//],
];

/** The class of a user agent and a short name (the matched token, at most 40 characters). */
export function classifyUa(ua: string | null | undefined): { uaClass: UaClass; uaName: string } {
  const s = (ua ?? "").trim();
  if (!s) return { uaClass: "unknown", uaName: "" };
  for (const [uaClass, re] of UA_RULES) {
    const m = re.exec(s);
    if (!m) continue;
    const name = uaClass === "browser" ? (m[1] ?? "browser") : uaClass === "other_bot" ? (/([A-Za-z][\w.-]*(bot|crawler|spider)[\w.-]*)/i.exec(s)?.[1] ?? "bot") : m[1] ?? m[0];
    return { uaClass, uaName: name.slice(0, 40) };
  }
  return { uaClass: "unknown", uaName: s.split(/[\s/]/)[0]!.slice(0, 40) };
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The daily visitor id: `v_<16 hex>`, a salted hash of day + IP + user agent. The same client counts once a day;
 * the id cannot be turned back into the IP. Never store the IP or the user agent itself.
 */
export async function visitorId(salt: string, now: Date, ip: string, ua: string): Promise<string> {
  const day = now.toISOString().slice(0, 10);
  return `v_${(await sha256Hex(`${salt}:${day}:${ip}:${ua}`)).slice(0, 16)}`;
}

/** The host of a Referer header, or "" (no header, not a URL). */
export function referrerHost(referer: string | null | undefined): string {
  try {
    return new URL(referer ?? "").hostname;
  } catch {
    return "";
  }
}

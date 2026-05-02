import { Router, type IRouter } from "express";
import { promises as dns } from "node:dns";
import net from "node:net";
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";

const router: IRouter = Router();

const MAX_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;

function ipv4IsPrivate(ip: string): boolean {
  const parts = ip.split(".").map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function ipv6IsPrivate(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique local
  if (lower.startsWith("fe80")) return true; // link-local
  if (lower.startsWith("::ffff:")) {
    // IPv4-mapped — extract embedded IPv4 and check
    const v4 = lower.slice(7);
    if (net.isIPv4(v4)) return ipv4IsPrivate(v4);
  }
  return false;
}

function isPrivateOrInvalidHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".localhost")
  ) {
    return true;
  }
  if (net.isIPv4(lower)) return ipv4IsPrivate(lower);
  if (net.isIPv6(lower)) return ipv6IsPrivate(lower);
  return false;
}

async function resolveSafeAddress(
  hostname: string,
): Promise<{ address: string; family: 4 | 6 } | { error: string }> {
  // If the host already IS an IP literal, validate it directly without DNS.
  if (net.isIPv4(hostname)) {
    if (ipv4IsPrivate(hostname)) {
      return { error: "Refusing to fetch private/internal address" };
    }
    return { address: hostname, family: 4 };
  }
  if (net.isIPv6(hostname)) {
    if (ipv6IsPrivate(hostname)) {
      return { error: "Refusing to fetch private/internal address" };
    }
    return { address: hostname, family: 6 };
  }
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (records.length === 0) {
      return { error: "Hostname did not resolve" };
    }
    for (const r of records) {
      if (r.family === 4 && ipv4IsPrivate(r.address)) {
        return { error: "Hostname resolves to a private/internal address" };
      }
      if (r.family === 6 && ipv6IsPrivate(r.address)) {
        return { error: "Hostname resolves to a private/internal address" };
      }
    }
    // Prefer IPv4 for maximum upstream compatibility.
    const v4 = records.find((r) => r.family === 4);
    const chosen = v4 ?? records[0];
    return { address: chosen.address, family: chosen.family as 4 | 6 };
  } catch {
    return { error: "DNS lookup failed" };
  }
}

async function validateUrl(
  rawUrl: string,
): Promise<
  | { url: URL; address: string; family: 4 | 6 }
  | { error: string }
> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { error: "Invalid URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: "Only http(s) URLs are supported" };
  }
  if (isPrivateOrInvalidHost(parsed.hostname)) {
    return { error: "Refusing to fetch private/internal address" };
  }
  const resolved = await resolveSafeAddress(parsed.hostname);
  if ("error" in resolved) return resolved;
  return { url: parsed, address: resolved.address, family: resolved.family };
}

// Build an undici dispatcher whose connect step is pinned to the IP we already
// validated. This eliminates the DNS-rebinding window between validation and
// fetch — fetch can no longer re-resolve to a private address.
type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  addressOrAll: string | { address: string; family: number }[],
  family?: number,
) => void;

function pinnedDispatcher(address: string, family: 4 | 6): Dispatcher {
  // undici calls lookup with Node's dns.lookup signature; we synchronously
  // return the pre-validated address so no fresh DNS resolution can occur.
  const lookup = (
    _hostname: string,
    options: { all?: boolean } | LookupCallback,
    maybeCb?: LookupCallback,
  ): void => {
    const cb: LookupCallback =
      typeof options === "function" ? options : (maybeCb as LookupCallback);
    const all = typeof options === "object" && options.all === true;
    if (all) {
      cb(null, [{ address, family }]);
    } else {
      cb(null, address, family);
    }
  };
  // Agent's `connect.lookup` has a complex Node type that's awkward to satisfy
  // exactly; a single localized cast at the SDK boundary is appropriate.
  return new Agent({
    connect: { lookup } as unknown as Agent.Options["connect"],
  });
}

interface ExtractedArticle {
  title: string;
  text: string;
  byline: string;
  siteName: string;
}

function fallbackStrip(html: string): ExtractedArticle {
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : "";
  let body = html.replace(/<script[\s\S]*?<\/script>/gi, " ");
  body = body.replace(/<style[\s\S]*?<\/style>/gi, " ");
  body = body.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  body = body.replace(/<[^>]+>/g, " ");
  body = body
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&[a-zA-Z0-9#]+;/g, " ");
  body = body.replace(/\s+/g, " ").trim();
  return { title, text: body, byline: "", siteName: "" };
}

// Run Mozilla Readability on the HTML to extract the readable article body.
// Falls back to plain HTML stripping when the page isn't article-shaped.
function extractArticle(html: string, sourceUrl: string): ExtractedArticle {
  try {
    const dom = new JSDOM(html, { url: sourceUrl });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();
    if (article && article.textContent && article.textContent.trim()) {
      const text = article.textContent.replace(/\n{3,}/g, "\n\n").trim();
      return {
        title: (article.title || "").trim(),
        text,
        byline: (article.byline || "").trim(),
        siteName: (article.siteName || "").trim(),
      };
    }
  } catch {
    // fall through to naive stripper
  }
  return fallbackStrip(html);
}

router.get("/reader/status", (_req, res) => {
  res.json({ enabled: true });
});

router.post("/reader/fetch", async (req, res) => {
  const url: unknown = req.body?.url;
  if (typeof url !== "string" || !url.trim()) {
    return res.status(400).json({ error: "Missing 'url' string in body" });
  }

  let validated = await validateUrl(url);
  if ("error" in validated) {
    return res.status(400).json({ error: validated.error });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  // Track every per-hop pinned dispatcher so we can close them in `finally`
  // and avoid leaking sockets/keep-alive resources under load.
  const dispatchers: Dispatcher[] = [];

  try {
    let upstream: Response | null = null;
    let hops = 0;
    while (hops <= MAX_REDIRECTS) {
      const dispatcher = pinnedDispatcher(validated.address, validated.family);
      dispatchers.push(dispatcher);
      upstream = (await undiciFetch(validated.url.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "SpeakItReader/1.0 (+https://speakit.app)",
          Accept:
            "text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.5",
        },
        dispatcher,
      })) as unknown as Response;
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get("location");
        if (!loc) break;
        const next = new URL(loc, validated.url);
        const revalidated = await validateUrl(next.toString());
        if ("error" in revalidated) {
          return res.status(400).json({
            error: `Redirect blocked: ${revalidated.error}`,
          });
        }
        validated = revalidated;
        hops += 1;
        continue;
      }
      break;
    }
    if (!upstream) {
      return res.status(502).json({ error: "No response from upstream" });
    }
    if (hops > MAX_REDIRECTS) {
      return res.status(508).json({ error: "Too many redirects" });
    }

    if (!upstream.ok) {
      return res
        .status(502)
        .json({ error: `Upstream returned ${upstream.status}` });
    }

    const contentType = upstream.headers.get("content-type") || "";
    const isHtml = /html/i.test(contentType);
    const isText = /text\//i.test(contentType) || isHtml;
    if (!isText) {
      return res.status(415).json({
        error: `Unsupported content-type: ${contentType || "unknown"}. Only HTML and plain text are supported.`,
      });
    }

    const reader = upstream.body?.getReader();
    if (!reader) {
      return res.status(502).json({ error: "Empty response body" });
    }
    let total = 0;
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        return res
          .status(413)
          .json({ error: `Page too large (>${MAX_BYTES} bytes)` });
      }
      chunks.push(value);
    }
    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    const raw = buffer.toString("utf8");

    if (isHtml) {
      const article = extractArticle(raw, validated.url.toString());
      return res.json({
        ...article,
        sourceUrl: validated.url.toString(),
      });
    }
    return res.json({
      title: "",
      byline: "",
      siteName: "",
      text: raw.replace(/\s+/g, " ").trim(),
      sourceUrl: validated.url.toString(),
    });
  } catch (err: unknown) {
    const e = err as { name?: string; message?: string };
    if (e?.name === "AbortError") {
      return res.status(504).json({ error: "Upstream fetch timed out" });
    }
    return res
      .status(502)
      .json({ error: e?.message || "Failed to fetch URL" });
  } finally {
    clearTimeout(timeout);
    // Close every per-hop dispatcher so we don't retain idle sockets.
    await Promise.allSettled(dispatchers.map((d) => d.close()));
  }
});

export default router;

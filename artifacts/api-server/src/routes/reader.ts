import { Router, type IRouter } from "express";
import { promises as dns } from "node:dns";
import net from "node:net";

const router: IRouter = Router();

const MAX_BYTES = 2 * 1024 * 1024;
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

async function resolvesToPrivate(hostname: string): Promise<boolean> {
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (records.length === 0) return true;
    for (const r of records) {
      if (r.family === 4 && ipv4IsPrivate(r.address)) return true;
      if (r.family === 6 && ipv6IsPrivate(r.address)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

async function validateUrl(rawUrl: string): Promise<URL | { error: string }> {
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
  if (await resolvesToPrivate(parsed.hostname)) {
    return { error: "Hostname resolves to a private/internal address" };
  }
  return parsed;
}

function stripHtml(html: string): { title: string; text: string } {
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
  return { title, text: body };
}

router.post("/reader/fetch", async (req, res) => {
  const url: unknown = req.body?.url;
  if (typeof url !== "string" || !url.trim()) {
    return res.status(400).json({ error: "Missing 'url' string in body" });
  }

  let current = await validateUrl(url);
  if (!(current instanceof URL)) {
    return res.status(400).json({ error: current.error });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    let upstream: Response | null = null;
    let hops = 0;
    while (hops <= MAX_REDIRECTS) {
      upstream = await fetch(current.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "SpeakItReader/1.0 (+https://speakit.app)",
          Accept:
            "text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.5",
        },
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get("location");
        if (!loc) break;
        const next = new URL(loc, current);
        const validated = await validateUrl(next.toString());
        if (!(validated instanceof URL)) {
          return res.status(400).json({
            error: `Redirect blocked: ${validated.error}`,
          });
        }
        current = validated;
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
      const { title, text } = stripHtml(raw);
      return res.json({ title, text, sourceUrl: current.toString() });
    }
    return res.json({
      title: "",
      text: raw.replace(/\s+/g, " ").trim(),
      sourceUrl: current.toString(),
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
  }
});

export default router;

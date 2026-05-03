// Browser-side text extraction for txt/md/pdf/docx/epub/images; falls back to
// Tesseract.js OCR for scanned PDFs (no embedded text) and image uploads.
// Flags audio files for the AI Whisper upgrade flow.
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

export interface BookChapter {
  id: string;
  title: string;
  text: string;
}

export type ExtractProgress =
  | { phase: "pdf-text"; page: number; pageCount: number }
  | { phase: "ocr"; page: number; pageCount: number; progress: number };

export type ExtractOptions = {
  onProgress?: (p: ExtractProgress) => void;
};

export type ExtractResult =
  | { kind: "text"; title: string; text: string }
  | {
      kind: "book";
      title: string;
      bookId: string;
      chapters: BookChapter[];
    }
  | { kind: "audio"; title: string; mime: string }
  | { kind: "error"; message: string };

const TEXT_EXTS = /\.(txt|md|markdown|csv|json|xml|ya?ml|html?|log|rtf)$/i;
const MD_EXTS = /\.(md|markdown)$/i;
const HTML_EXTS = /\.html?$/i;

// Strip Markdown syntax so the speech engine doesn't read "hash hash heading"
// or "asterisk asterisk bold". Keeps paragraph structure.
function stripMarkdown(src: string): string {
  return src
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s{0,3}[-*+]\s+/gm, "")
    .replace(/^\s{0,3}\d+\.\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/^\s*[-*_]{3,}\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripHtml(src: string): string {
  return src
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&[a-zA-Z0-9#]+;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
const PDF_EXTS = /\.pdf$/i;
const DOCX_EXTS = /\.docx$/i;
const EPUB_EXTS = /\.epub$/i;
const KINDLE_EXTS = /\.(mobi|azw3?|kfx|prc)$/i;
const IMAGE_EXTS = /\.(png|jpe?g|webp|bmp|gif)$/i;
const AUDIO_EXTS = /\.(mp3|wav|m4a|webm|ogg|oga|flac|aac)$/i;

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
}

async function extractTxt(file: File): Promise<ExtractResult> {
  const raw = await file.text();
  let text = raw;
  if (MD_EXTS.test(file.name)) {
    text = stripMarkdown(raw);
  } else if (HTML_EXTS.test(file.name) || /text\/html/i.test(file.type)) {
    text = stripHtml(raw);
  } else {
    text = raw.trim();
  }
  return { kind: "text", title: baseName(file.name), text };
}

async function extractDocx(file: File): Promise<ExtractResult> {
  const mammothMod = (await import("mammoth/mammoth.browser.js")) as {
    default?: {
      extractRawText: (input: {
        arrayBuffer: ArrayBuffer;
      }) => Promise<{ value?: string }>;
    };
    extractRawText?: (input: {
      arrayBuffer: ArrayBuffer;
    }) => Promise<{ value?: string }>;
  };
  const extractRawText =
    mammothMod.extractRawText ?? mammothMod.default?.extractRawText;
  if (!extractRawText) {
    return { kind: "error", message: "Failed to load DOCX parser" };
  }
  const arrayBuffer = await file.arrayBuffer();
  const result = await extractRawText({ arrayBuffer });
  const text = (result.value || "").trim();
  if (!text) {
    return {
      kind: "error",
      message: "Could not extract any text from this .docx",
    };
  }
  return { kind: "text", title: baseName(file.name), text };
}

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

// A single shared Tesseract worker — instantiating it is expensive
// (downloads the WASM core + English traineddata), so we keep one warm
// for the lifetime of the page.
type TesseractWorker = {
  recognize: (image: HTMLCanvasElement | ImageBitmap | Blob | string) =>
    Promise<{ data: { text: string } }>;
  terminate: () => Promise<void>;
};

let tesseractWorkerPromise: Promise<TesseractWorker> | null = null;
async function loadTesseractWorker(
  onProgress?: (p: { status: string; progress: number }) => void,
): Promise<TesseractWorker> {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = (async () => {
      const tesseract = (await import("tesseract.js")) as unknown as {
        createWorker: (
          lang: string,
          oem?: number,
          opts?: { logger?: (m: { status: string; progress: number }) => void },
        ) => Promise<TesseractWorker>;
      };
      // OEM 1 = LSTM only (smaller download, modern engine).
      return tesseract.createWorker("eng", 1, {
        logger: (m) => onProgress?.(m),
      });
    })();
  } else if (onProgress) {
    // Worker already warm — emit a synthetic "ready" tick so callers
    // can show forward motion immediately.
    onProgress({ status: "ready", progress: 1 });
  }
  return tesseractWorkerPromise;
}

// Render a PDF page to a canvas at a sensible OCR resolution and return it.
async function renderPdfPageToCanvas(
  page: Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>["getDocument"]>["promise"]>["getPage"] extends (
    n: number,
  ) => Promise<infer P>
    ? P
    : never,
): Promise<HTMLCanvasElement> {
  // Roughly 200 DPI relative to PDF user units (72/inch). Higher = better
  // accuracy, slower OCR. 2.0 strikes a good balance for browser use.
  const viewport = page.getViewport({ scale: 2.0 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create 2D canvas context for OCR");
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return canvas;
}

async function ocrPdf(
  doc: Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>["getDocument"]>["promise"]>,
  onProgress?: (p: ExtractProgress) => void,
): Promise<string> {
  const worker = await loadTesseractWorker();
  const pageCount = doc.numPages;
  let combined = "";
  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    onProgress?.({ phase: "ocr", page: pageNum, pageCount, progress: 0 });
    const page = await doc.getPage(pageNum);
    const canvas = await renderPdfPageToCanvas(page);
    const { data } = await worker.recognize(canvas);
    combined += (data.text || "").trim() + "\n\n";
    onProgress?.({ phase: "ocr", page: pageNum, pageCount, progress: 1 });
    // Free the canvas memory between pages.
    canvas.width = 0;
    canvas.height = 0;
  }
  return combined.replace(/\n{3,}/g, "\n\n").trim();
}

async function extractPdf(
  file: File,
  options?: ExtractOptions,
): Promise<ExtractResult> {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;
  let combined = "";
  let title = "";
  try {
    const meta = await doc.getMetadata();
    const info = (meta.info || {}) as Record<string, unknown>;
    const t = info["Title"];
    if (typeof t === "string" && t.trim()) title = t.trim();
  } catch {
    // metadata is optional
  }
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    options?.onProgress?.({
      phase: "pdf-text",
      page: pageNum,
      pageCount: doc.numPages,
    });
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((it) => {
        const item = it as { str?: string; hasEOL?: boolean };
        const s = item.str ?? "";
        return item.hasEOL ? s + "\n" : s + " ";
      })
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n");
    combined += pageText + "\n\n";
  }
  combined = combined.trim();
  if (!combined) {
    // Scanned PDF — fall back to OCR per page.
    const ocrText = await ocrPdf(doc, options?.onProgress);
    if (!ocrText) {
      return {
        kind: "error",
        message:
          "OCR finished but no text was recognized. The pages may be blank or too low-resolution.",
      };
    }
    return {
      kind: "text",
      title: title || baseName(file.name),
      text: ocrText,
    };
  }
  return { kind: "text", title: title || baseName(file.name), text: combined };
}

function joinPath(dir: string, href: string): string {
  if (!href) return dir;
  // EPUB hrefs may include "../" — resolve them against dir.
  const parts = (dir + href).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.substring(0, i + 1);
}

function cleanXhtmlText(doc: Document): string {
  for (const el of Array.from(doc.querySelectorAll("script, style"))) {
    el.remove();
  }
  const body = doc.body || doc.documentElement;
  const raw = body?.textContent || "";
  return raw
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function extractEpub(file: File): Promise<ExtractResult> {
  let JSZipMod: typeof import("jszip");
  try {
    JSZipMod = (await import("jszip")).default;
  } catch {
    return { kind: "error", message: "Failed to load EPUB parser" };
  }

  let zip: import("jszip");
  try {
    zip = await JSZipMod.loadAsync(await file.arrayBuffer());
  } catch {
    return {
      kind: "error",
      message: "This EPUB file is corrupted or not a valid zip archive.",
    };
  }

  const readFile = (path: string) =>
    zip.file(path)?.async("string") ?? Promise.resolve(undefined);
  const parser = new DOMParser();

  const containerXml = await readFile("META-INF/container.xml");
  if (!containerXml) {
    return {
      kind: "error",
      message: "Invalid EPUB: missing META-INF/container.xml",
    };
  }
  const containerDoc = parser.parseFromString(containerXml, "application/xml");
  const rootfile = containerDoc.getElementsByTagName("rootfile")[0];
  const opfPath = rootfile?.getAttribute("full-path");
  if (!opfPath) {
    return { kind: "error", message: "Invalid EPUB: no rootfile declared" };
  }

  const opfXml = await readFile(opfPath);
  if (!opfXml) {
    return {
      kind: "error",
      message: "Invalid EPUB: cannot read package document",
    };
  }
  const opfDoc = parser.parseFromString(opfXml, "application/xml");
  const opfDir = dirOf(opfPath);

  // Title and stable identifier
  const titleEl = opfDoc.getElementsByTagNameNS("*", "title")[0];
  const title =
    titleEl?.textContent?.trim() || baseName(file.name) || "Untitled book";
  const idEl = opfDoc.getElementsByTagNameNS("*", "identifier")[0];
  const bookId = (idEl?.textContent?.trim() || `epub:${title}`).slice(0, 200);

  // Manifest: id -> { href (relative to OPF), mediaType, properties }
  const manifest = new Map<
    string,
    { href: string; mediaType: string; properties: string }
  >();
  for (const item of Array.from(opfDoc.getElementsByTagName("item"))) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    const mediaType = item.getAttribute("media-type") || "";
    const properties = item.getAttribute("properties") || "";
    if (id && href) {
      manifest.set(id, { href: joinPath(opfDir, href), mediaType, properties });
    }
  }

  // Spine: ordered itemref idrefs
  const spineRefs: string[] = [];
  for (const ir of Array.from(opfDoc.getElementsByTagName("itemref"))) {
    const idref = ir.getAttribute("idref");
    const linear = ir.getAttribute("linear");
    if (idref && linear !== "no") spineRefs.push(idref);
  }
  if (spineRefs.length === 0) {
    return { kind: "error", message: "EPUB has no readable spine items" };
  }

  // Chapter titles from EPUB3 nav, falling back to EPUB2 NCX.
  const titleByHref = new Map<string, string>();
  const navItem = Array.from(manifest.values()).find((m) =>
    m.properties.split(/\s+/).includes("nav"),
  );
  if (navItem) {
    const navXml = await readFile(navItem.href);
    if (navXml) {
      const navDoc = parser.parseFromString(navXml, "application/xhtml+xml");
      const navDir = dirOf(navItem.href);
      for (const a of Array.from(navDoc.getElementsByTagName("a"))) {
        const aHref = a.getAttribute("href");
        const aText = a.textContent?.trim();
        if (aHref && aText) {
          const cleanHref = aHref.split("#")[0];
          if (!cleanHref) continue;
          const full = joinPath(navDir, cleanHref);
          if (!titleByHref.has(full)) titleByHref.set(full, aText);
        }
      }
    }
  }
  if (titleByHref.size === 0) {
    const spine = opfDoc.getElementsByTagName("spine")[0];
    const ncxId = spine?.getAttribute("toc");
    const ncxItem =
      (ncxId && manifest.get(ncxId)) ||
      Array.from(manifest.values()).find(
        (m) => m.mediaType === "application/x-dtbncx+xml",
      );
    if (ncxItem) {
      const ncxXml = await readFile(ncxItem.href);
      if (ncxXml) {
        const ncxDoc = parser.parseFromString(ncxXml, "application/xml");
        const ncxDir = dirOf(ncxItem.href);
        for (const np of Array.from(ncxDoc.getElementsByTagName("navPoint"))) {
          const text = np.getElementsByTagName("text")[0]?.textContent?.trim();
          const content = np
            .getElementsByTagName("content")[0]
            ?.getAttribute("src");
          if (text && content) {
            const cleanHref = content.split("#")[0];
            if (!cleanHref) continue;
            const full = joinPath(ncxDir, cleanHref);
            if (!titleByHref.has(full)) titleByHref.set(full, text);
          }
        }
      }
    }
  }

  // Load each spine chapter and extract its text.
  const chapters: BookChapter[] = [];
  for (const idref of spineRefs) {
    const m = manifest.get(idref);
    if (!m) continue;
    const xhtml = await readFile(m.href);
    if (!xhtml) continue;
    let doc: Document;
    try {
      doc = parser.parseFromString(xhtml, "application/xhtml+xml");
      // Some publishers ship malformed XHTML — fall back to HTML parsing.
      if (doc.getElementsByTagName("parsererror").length > 0) {
        doc = parser.parseFromString(xhtml, "text/html");
      }
    } catch {
      doc = parser.parseFromString(xhtml, "text/html");
    }
    const text = cleanXhtmlText(doc);
    if (!text) continue;
    const chapterTitle =
      titleByHref.get(m.href) || `Chapter ${chapters.length + 1}`;
    chapters.push({ id: idref, title: chapterTitle, text });
  }

  if (chapters.length === 0) {
    return {
      kind: "error",
      message: "No readable chapter text found in this EPUB.",
    };
  }
  return { kind: "book", title, bookId, chapters };
}

async function extractImage(
  file: File,
  options?: ExtractOptions,
): Promise<ExtractResult> {
  options?.onProgress?.({ phase: "ocr", page: 1, pageCount: 1, progress: 0 });
  const worker = await loadTesseractWorker();
  const { data } = await worker.recognize(file);
  options?.onProgress?.({ phase: "ocr", page: 1, pageCount: 1, progress: 1 });
  const text = (data.text || "").trim();
  if (!text) {
    return {
      kind: "error",
      message:
        "OCR finished but no text was recognized in this image. Try a clearer or higher-resolution scan.",
    };
  }
  return { kind: "text", title: baseName(file.name), text };
}

export async function extractText(
  file: File,
  options?: ExtractOptions,
): Promise<ExtractResult> {
  const name = file.name || "file";

  if (EPUB_EXTS.test(name) || file.type === "application/epub+zip") {
    return extractEpub(file);
  }
  if (KINDLE_EXTS.test(name)) {
    return {
      kind: "error",
      message:
        "Kindle formats (.mobi, .azw, .azw3) aren't supported directly. Convert to EPUB first — Calibre is a free desktop tool that does this.",
    };
  }
  if (PDF_EXTS.test(name) || file.type === "application/pdf") {
    return extractPdf(file, options);
  }
  if (
    DOCX_EXTS.test(name) ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return extractDocx(file);
  }
  if (IMAGE_EXTS.test(name) || file.type.startsWith("image/")) {
    return extractImage(file, options);
  }
  if (
    TEXT_EXTS.test(name) ||
    file.type.startsWith("text/") ||
    file.type === "application/json" ||
    file.type === "application/xml"
  ) {
    return extractTxt(file);
  }
  if (AUDIO_EXTS.test(name) || file.type.startsWith("audio/")) {
    return { kind: "audio", title: baseName(name), mime: file.type || "audio" };
  }
  return {
    kind: "error",
    message: `Unsupported file type "${name.split(".").pop()}". Use .txt, .md, .pdf, .docx, .epub, an image (.png/.jpg), or an audio file.`,
  };
}

export const SUPPORTED_FILE_TYPES = [
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".xml",
  ".html",
  ".htm",
  ".pdf",
  ".docx",
  ".epub",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".gif",
  ".mp3",
  ".wav",
  ".m4a",
  ".webm",
  ".ogg",
];

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

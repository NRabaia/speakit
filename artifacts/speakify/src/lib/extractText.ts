// Browser-side text extraction for txt/md/pdf/docx; flags audio files
// for the AI Whisper upgrade flow.
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

export type ExtractResult =
  | { kind: "text"; title: string; text: string }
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

async function extractPdf(file: File): Promise<ExtractResult> {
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
    return {
      kind: "error",
      message:
        "No embedded text found. Scanned PDFs need OCR, which isn't supported yet.",
    };
  }
  return { kind: "text", title: title || baseName(file.name), text: combined };
}

export async function extractText(file: File): Promise<ExtractResult> {
  const name = file.name || "file";

  if (PDF_EXTS.test(name) || file.type === "application/pdf") {
    return extractPdf(file);
  }
  if (
    DOCX_EXTS.test(name) ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return extractDocx(file);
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
    message: `Unsupported file type "${name.split(".").pop()}". Use .txt, .md, .pdf, .docx, or an audio file.`,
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
  ".mp3",
  ".wav",
  ".m4a",
  ".webm",
  ".ogg",
];

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

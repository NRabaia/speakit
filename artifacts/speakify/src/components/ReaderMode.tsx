import { useEffect, useRef, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Globe,
  Upload,
  Loader2,
  FileText,
  AudioLines,
  ChevronDown,
  Sparkles,
} from "lucide-react";
import {
  extractText,
  MAX_FILE_BYTES,
  SUPPORTED_FILE_TYPES,
  type BookChapter,
} from "@/lib/extractText";

export interface LoadedBook {
  bookId: string;
  title: string;
  chapters: BookChapter[];
}

interface Props {
  // sourceUrl is the canonical URL when fetched from the web (used for
  // queue dedupe); omitted for local files.
  onLoad: (text: string, source?: string, sourceUrl?: string) => void;
  onError?: (message: string) => void;
  // Fired when an EPUB is loaded so the page can render a chapter selector.
  onLoadBook?: (book: LoadedBook) => void;
  // Allow Home.tsx to fetch a URL programmatically (for ?url= autoload).
  registerFetchUrl?: (fn: (url: string) => Promise<string | null>) => void;
  // Element ID of the AI Voice Assistant card — used by the audio-file
  // upgrade prompt to scroll the user to the upgrade flow.
  aiUpgradeAnchorId?: string;
}

const API_BASE = `${import.meta.env.BASE_URL}api`.replace(/\/+/g, "/");
const READER_ENDPOINT = `${API_BASE}/reader/fetch`;
const READER_STATUS_ENDPOINT = `${API_BASE}/reader/status`;

// Kindle formats are listed so picking one surfaces the convert-to-EPUB
// guidance instead of being silently filtered out.
const ACCEPT_ATTR =
  SUPPORTED_FILE_TYPES.join(",") +
  ",.mobi,.azw,.azw3,.kfx,.prc,text/*,audio/*";

type Status =
  | { kind: "idle" }
  | { kind: "parsing"; label: string }
  | { kind: "ocr"; label: string }
  | { kind: "fetching"; label: string };

export function ReaderMode({
  onLoad,
  onError,
  onLoadBook,
  registerFetchUrl,
  aiUpgradeAnchorId,
}: Props) {
  const [urlFetchEnabled, setUrlFetchEnabled] = useState<boolean | null>(null);
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const [lastSource, setLastSource] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dragCounter = useRef(0);

  const busy = status.kind !== "idle";

  const handleUpgradeClick = () => {
    if (!aiUpgradeAnchorId) return;
    const el = document.getElementById(aiUpgradeAnchorId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.classList.add("ring-2", "ring-primary");
      setTimeout(() => el.classList.remove("ring-2", "ring-primary"), 1800);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch(READER_STATUS_ENDPOINT)
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d: { enabled?: boolean }) => {
        if (!cancelled) setUrlFetchEnabled(!!d.enabled);
      })
      .catch(() => {
        if (!cancelled) setUrlFetchEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const reportError = useCallback(
    (msg: string) => {
      setError(msg);
      onError?.(msg);
    },
    [onError],
  );

  const fetchUrl = useCallback(
    async (rawUrl: string): Promise<string | null> => {
      const trimmed = rawUrl.trim();
      if (!trimmed) return null;
      setError(null);
      setAudioNotice(null);
      setStatus({ kind: "fetching", label: "Fetching article…" });
      try {
        const res = await fetch(READER_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: trimmed }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Request failed (${res.status})`);
        }
        const label = [data.title, data.siteName].filter(Boolean).join(" · ") ||
          data.byline || trimmed;
        const body = String(data.text || "");
        if (!body.trim()) {
          throw new Error("No readable article text found at that URL");
        }
        const title = String(data.title || "").trim();
        const text = title ? `${title}\n\n${body}` : body;
        onLoad(text, label, trimmed);
        setLastSource(label);
        return text;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Fetch failed";
        reportError(msg);
        return null;
      } finally {
        setStatus({ kind: "idle" });
      }
    },
    [onLoad, reportError],
  );

  // Expose fetchUrl to parent for ?url= autoload.
  useEffect(() => {
    registerFetchUrl?.(fetchUrl);
  }, [fetchUrl, registerFetchUrl]);

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      setAudioNotice(null);
      if (file.size > MAX_FILE_BYTES) {
        reportError(
          `File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max is 10 MB.`,
        );
        return;
      }
      setStatus({ kind: "parsing", label: `Parsing ${file.name}…` });
      try {
        const result = await extractText(file, {
          onProgress: (p) => {
            if (p.phase === "ocr") {
              const label = p.pageCount > 1
                ? `OCR running… page ${p.page} of ${p.pageCount}`
                : `OCR running…`;
              setStatus({ kind: "ocr", label });
            } else if (p.phase === "pdf-text") {
              setStatus({
                kind: "parsing",
                label: `Reading PDF page ${p.page} of ${p.pageCount}…`,
              });
            }
          },
        });
        if (result.kind === "error") {
          reportError(result.message);
          return;
        }
        if (result.kind === "audio") {
          setAudioNotice(
            "Transcribing audio to text requires the AI Voice upgrade (Whisper integration). Enable it to listen to audio files.",
          );
          setLastSource(file.name);
          return;
        }
        if (result.kind === "book") {
          if (result.chapters.length === 0) {
            reportError("This EPUB has no readable chapters.");
            return;
          }
          const label = `${result.title} · ${result.chapters.length} chapter${result.chapters.length === 1 ? "" : "s"}`;
          onLoadBook?.({
            bookId: result.bookId,
            title: result.title,
            chapters: result.chapters,
          });
          // Even if no onLoadBook handler is wired, still surface the first
          // chapter so the textarea isn't empty and audio file behaviour is
          // consistent.
          if (!onLoadBook) {
            onLoad(result.chapters[0].text, label);
          }
          setLastSource(label);
          return;
        }
        if (!result.text.trim()) {
          reportError("This file appears to be empty.");
          return;
        }
        onLoad(result.text, result.title || file.name);
        setLastSource(result.title || file.name);
      } catch (e) {
        reportError(
          e instanceof Error ? e.message : "Failed to read file",
        );
      } finally {
        setStatus({ kind: "idle" });
      }
    },
    [onLoad, onLoadBook, reportError],
  );

  // Drag-and-drop handlers — counter approach avoids flicker on child enter/leave.
  const onDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current += 1;
    if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setIsDragging(false);
    }
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current = 0;
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  return (
    <div
      className={`bg-card border rounded-2xl p-4 space-y-3 transition-colors ${
        isDragging ? "border-primary border-2 bg-primary/5" : ""
      }`}
      data-testid="reader-mode"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground hover:text-foreground transition-colors"
        data-testid="reader-mode-toggle"
        aria-expanded={!collapsed}
      >
        <FileText className="w-3.5 h-3.5" />
        Add content
        <span className="ml-auto flex items-center gap-2 font-mono normal-case tracking-normal text-[10px] text-muted-foreground/70">
          <span className="hidden sm:inline">
            drop a file · pdf · docx · epub · txt · md · image · audio · url
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${
              collapsed ? "" : "rotate-180"
            }`}
          />
        </span>
      </button>
      {collapsed ? null : (
      <>
      <div className="flex flex-col sm:flex-row gap-2">
        {urlFetchEnabled ? (
          <>
            <div className="relative flex-1">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
              <Input
                type="url"
                inputMode="url"
                placeholder="Paste an article URL — we'll extract the readable body…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void fetchUrl(url);
                  }
                }}
                className="pl-9 h-10 rounded-xl"
                disabled={busy}
                data-testid="reader-url-input"
              />
            </div>
            <Button
              onClick={() => void fetchUrl(url)}
              disabled={busy || !url.trim()}
              className="rounded-xl gap-2"
              data-testid="reader-fetch-button"
            >
              {status.kind === "fetching" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Globe className="w-4 h-4" />
              )}
              Fetch
            </Button>
          </>
        ) : (
          <p className="flex-1 text-xs text-muted-foreground self-center">
            Drop a file (.pdf, .docx, .txt, .md, image, audio) below or click Upload.
          </p>
        )}
        <Button
          variant="outline"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          className="rounded-xl gap-2"
          data-testid="reader-upload-button"
        >
          {status.kind === "parsing" || status.kind === "ocr" ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Upload className="w-4 h-4" />
          )}
          Upload
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT_ATTR}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = "";
          }}
          data-testid="reader-file-input"
        />
      </div>
      {busy && (
        <p
          className="flex items-center gap-2 text-xs text-muted-foreground font-mono"
          data-testid="reader-progress"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {status.kind === "parsing" || status.kind === "fetching" ||
              status.kind === "ocr"
            ? status.label
            : ""}
        </p>
      )}
      {error && (
        <p
          className="text-xs text-destructive font-mono"
          data-testid="reader-error"
        >
          {error}
        </p>
      )}
      {audioNotice && (
        <div
          className="text-xs text-muted-foreground flex items-start gap-2 bg-muted/50 rounded-lg px-3 py-2"
          data-testid="reader-audio-notice"
        >
          <AudioLines className="w-3.5 h-3.5 shrink-0 mt-0.5 text-primary" />
          <div className="flex-1 space-y-1.5">
            <p>{audioNotice}</p>
            {aiUpgradeAnchorId && (
              <Button
                size="sm"
                variant="secondary"
                onClick={handleUpgradeClick}
                className="h-7 rounded-full gap-1.5 text-xs"
                data-testid="reader-audio-upgrade"
              >
                <Sparkles className="w-3 h-3" />
                Open AI upgrade
              </Button>
            )}
          </div>
        </div>
      )}
      {lastSource && !error && !audioNotice && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="reader-loaded-source"
        >
          Loaded: <span className="font-semibold">{lastSource}</span>
        </p>
      )}
      </>
      )}
    </div>
  );
}

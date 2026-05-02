import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Globe, Upload, Loader2, FileText } from "lucide-react";

interface Props {
  onLoad: (text: string, source?: string) => void;
}

const API_BASE = `${import.meta.env.BASE_URL}api`.replace(/\/+/g, "/");
const READER_ENDPOINT = `${API_BASE}/reader/fetch`;
const READER_STATUS_ENDPOINT = `${API_BASE}/reader/status`;

export function ReaderMode({ onLoad }: Props) {
  const [urlFetchEnabled, setUrlFetchEnabled] = useState<boolean | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSource, setLastSource] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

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

  const handleFetchUrl = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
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
      const label = data.title || trimmed;
      onLoad(data.text || "", label);
      setLastSource(label);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Fetch failed");
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      if (file.size > 5 * 1024 * 1024) {
        throw new Error("File too large (max 5MB)");
      }
      const ok =
        file.type.startsWith("text/") ||
        /\.(txt|md|markdown|csv|json|xml|html?)$/i.test(file.name);
      if (!ok) {
        throw new Error(
          "Unsupported file type. Use .txt, .md, .csv, .json, .xml, or .html",
        );
      }
      const text = await file.text();
      onLoad(text, file.name);
      setLastSource(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "File read failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="bg-card border rounded-2xl p-4 space-y-3"
      data-testid="reader-mode"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
        <FileText className="w-3.5 h-3.5" />
        Reader Mode
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        {urlFetchEnabled ? (
          <>
            <div className="relative flex-1">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
              <Input
                type="url"
                inputMode="url"
                placeholder="Paste a URL — article, blog post, plain-text page…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleFetchUrl();
                  }
                }}
                className="pl-9 h-10 rounded-xl"
                disabled={busy}
                data-testid="reader-url-input"
              />
            </div>
            <Button
              onClick={handleFetchUrl}
              disabled={busy || !url.trim()}
              className="rounded-xl gap-2"
              data-testid="reader-fetch-button"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Globe className="w-4 h-4" />
              )}
              Fetch
            </Button>
          </>
        ) : (
          <p className="flex-1 text-xs text-muted-foreground self-center">
            Upload a text file from your device to read it aloud.
          </p>
        )}
        <Button
          variant="outline"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          className="rounded-xl gap-2"
          data-testid="reader-upload-button"
        >
          <Upload className="w-4 h-4" />
          Upload
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.md,.markdown,.csv,.json,.xml,.html,.htm,text/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = "";
          }}
          data-testid="reader-file-input"
        />
      </div>
      {error && (
        <p
          className="text-xs text-destructive font-mono"
          data-testid="reader-error"
        >
          {error}
        </p>
      )}
      {lastSource && !error && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="reader-loaded-source"
        >
          Loaded: <span className="font-semibold">{lastSource}</span>
        </p>
      )}
    </div>
  );
}

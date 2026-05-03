import { useState, useEffect, useCallback, useRef } from "react";
import type { BookChapter } from "@/lib/extractText";

// Reading queue: lightweight "read it later" list of articles + books that
// the user has loaded via Reader Mode. Persisted in localStorage so the
// queue survives reloads and offline use. Keep payloads bounded so the
// browser's ~5MB localStorage budget doesn't blow up.

export interface QueuedBook {
  bookId: string;
  title: string;
  chapters: BookChapter[];
}

export type QueueItem = {
  id: string;
  source: string; // URL or file name
  title: string; // human-readable label
  addedAt: number;
  lastReadAt: number;
  // Resume position. For articles this is the character offset of the next
  // word to speak. For books this is unused (chapter position is tracked
  // separately under `speakit:book:<bookId>`).
  resumeChar: number;
} & (
  | { kind: "article"; text: string }
  | { kind: "book"; book: QueuedBook }
);

const STORAGE_KEY = "speakify-queue";
const MAX_ITEMS = 50;
// Per-item soft cap (~1.5MB) so a single huge EPUB can't crowd everything
// else out of localStorage. Larger payloads are still queued but truncated
// in storage; the original text in the textarea is unaffected.
const MAX_PAYLOAD_CHARS = 1_500_000;

function isQueueItem(v: unknown): v is QueueItem {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string") return false;
  if (typeof o.source !== "string") return false;
  if (typeof o.title !== "string") return false;
  if (typeof o.addedAt !== "number") return false;
  if (typeof o.lastReadAt !== "number") return false;
  if (typeof o.resumeChar !== "number") return false;
  if (o.kind === "article") return typeof o.text === "string";
  if (o.kind === "book") {
    const b = o.book as Record<string, unknown> | undefined;
    return (
      !!b &&
      typeof b.bookId === "string" &&
      typeof b.title === "string" &&
      Array.isArray(b.chapters)
    );
  }
  return false;
}

function readFromStorage(): QueueItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isQueueItem);
  } catch {
    return [];
  }
}

function writeToStorage(items: QueueItem[]) {
  if (typeof window === "undefined") return;
  // Try writing; on quota errors, drop oldest items until it fits.
  let attempt = items.slice();
  for (let i = 0; i < 5 && attempt.length > 0; i++) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(attempt));
      return;
    } catch {
      attempt = attempt.slice(0, Math.max(1, attempt.length - 5));
    }
  }
  // Final fallback: clear stored queue rather than crashing.
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

function truncateForStorage(item: QueueItem): QueueItem {
  if (item.kind === "article") {
    if (item.text.length > MAX_PAYLOAD_CHARS) {
      return { ...item, text: item.text.slice(0, MAX_PAYLOAD_CHARS) };
    }
    return item;
  }
  // For books, trim each chapter's text proportionally if the total would
  // overflow.
  const total = item.book.chapters.reduce((n, c) => n + c.text.length, 0);
  if (total <= MAX_PAYLOAD_CHARS) return item;
  const scale = MAX_PAYLOAD_CHARS / total;
  return {
    ...item,
    book: {
      ...item.book,
      chapters: item.book.chapters.map((c) => ({
        ...c,
        text: c.text.slice(0, Math.max(200, Math.floor(c.text.length * scale))),
      })),
    },
  };
}

function dedupeKey(item: QueueItem): string {
  if (item.kind === "book") return `book:${item.book.bookId}`;
  return `article:${item.source}`;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useReadingQueue() {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  // Pending resume hint surfaced to the page when an item is loaded that
  // has a non-zero saved position. The page can show a "Resume" button
  // that speaks from the saved offset. Cleared after consumption.
  const [pendingResume, setPendingResume] = useState<{
    queueId: string;
    resumeChar: number;
  } | null>(null);
  const queueRef = useRef<QueueItem[]>([]);

  useEffect(() => {
    const initial = readFromStorage();
    queueRef.current = initial;
    setQueue(initial);
  }, []);

  const persist = useCallback((next: QueueItem[]) => {
    queueRef.current = next;
    setQueue(next);
    writeToStorage(next);
  }, []);

  const addArticle = useCallback(
    (input: { source: string; title: string; text: string }): string | null => {
      const text = input.text;
      if (!text.trim()) return null;
      const stamp = Date.now();
      const incoming: QueueItem = {
        id: makeId(),
        source: input.source,
        title: input.title || input.source,
        addedAt: stamp,
        lastReadAt: stamp,
        resumeChar: 0,
        kind: "article",
        text,
      };
      const stored = truncateForStorage(incoming);
      const key = dedupeKey(incoming);
      const filtered = queueRef.current.filter((q) => dedupeKey(q) !== key);
      const next = [stored, ...filtered].slice(0, MAX_ITEMS);
      persist(next);
      return incoming.id;
    },
    [persist],
  );

  const addBook = useCallback(
    (input: { source: string; book: QueuedBook }): string | null => {
      if (!input.book.chapters.length) return null;
      const stamp = Date.now();
      const incoming: QueueItem = {
        id: makeId(),
        source: input.source,
        title: input.book.title || input.source,
        addedAt: stamp,
        lastReadAt: stamp,
        resumeChar: 0,
        kind: "book",
        book: input.book,
      };
      const stored = truncateForStorage(incoming);
      const key = dedupeKey(incoming);
      const filtered = queueRef.current.filter((q) => dedupeKey(q) !== key);
      const next = [stored, ...filtered].slice(0, MAX_ITEMS);
      persist(next);
      return incoming.id;
    },
    [persist],
  );

  // Update resume position + lastReadAt for an item. No-op when the item
  // doesn't exist (it may have been removed from another tab).
  const updateProgress = useCallback(
    (id: string, resumeChar: number) => {
      const cur = queueRef.current;
      const idx = cur.findIndex((q) => q.id === id);
      if (idx === -1) return;
      const safe = Math.max(0, Math.floor(resumeChar));
      const existing = cur[idx];
      if (existing.resumeChar === safe) return;
      const next = cur.slice();
      next[idx] = { ...existing, resumeChar: safe, lastReadAt: Date.now() };
      persist(next);
    },
    [persist],
  );

  const touchLastRead = useCallback(
    (id: string) => {
      const cur = queueRef.current;
      const idx = cur.findIndex((q) => q.id === id);
      if (idx === -1) return;
      const next = cur.slice();
      next[idx] = { ...cur[idx], lastReadAt: Date.now() };
      persist(next);
    },
    [persist],
  );

  const removeItem = useCallback(
    (id: string) => {
      const next = queueRef.current.filter((q) => q.id !== id);
      persist(next);
    },
    [persist],
  );

  const clear = useCallback(() => {
    persist([]);
  }, [persist]);

  // Find the existing queue id for a given source/bookId so the page can
  // associate the active item without re-adding it.
  const findArticleId = useCallback((source: string): string | null => {
    const found = queueRef.current.find(
      (q) => q.kind === "article" && q.source === source,
    );
    return found?.id ?? null;
  }, []);

  const findBookId = useCallback((bookId: string): string | null => {
    const found = queueRef.current.find(
      (q) => q.kind === "book" && q.book.bookId === bookId,
    );
    return found?.id ?? null;
  }, []);

  const requestResume = useCallback(
    (queueId: string, resumeChar: number) => {
      if (resumeChar > 0) setPendingResume({ queueId, resumeChar });
      else setPendingResume(null);
    },
    [],
  );

  const clearPendingResume = useCallback(() => {
    setPendingResume(null);
  }, []);

  return {
    queue,
    addArticle,
    addBook,
    updateProgress,
    touchLastRead,
    removeItem,
    clear,
    findArticleId,
    findBookId,
    pendingResume,
    requestResume,
    clearPendingResume,
  };
}

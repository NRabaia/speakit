import { useState, useEffect, useCallback, useRef } from "react";
import type { BookChapter } from "@/lib/extractText";

export interface QueuedBook {
  bookId: string;
  title: string;
  chapters: BookChapter[];
}

export type QueueItem = {
  id: string;
  source: string;
  title: string;
  addedAt: number;
  lastReadAt: number;
  resumeChar: number;
} & (
  | { kind: "article"; text: string }
  | { kind: "book"; book: QueuedBook }
);

export type AddOutcome =
  | { ok: true; id: string }
  | { ok: false; reason: "empty" | "quota" };

const STORAGE_KEY = "speakify-queue";
const MAX_ITEMS = 50;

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

// Try to write the full list; on quota failure, drop oldest entries (queue
// is newest-first) until it fits. Returns true on success, false if even
// the smallest non-empty payload couldn't be persisted.
function tryWriteToStorage(items: QueueItem[]): boolean {
  if (typeof window === "undefined") return true;
  if (items.length === 0) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  }
  let attempt = items.slice();
  while (attempt.length > 0) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(attempt));
      return true;
    } catch {
      attempt = attempt.slice(0, attempt.length - 1);
    }
  }
  return false;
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

  // Apply an in-memory update first, then attempt to persist. If the
  // persisted form had to drop items to fit quota, narrow in-memory
  // state to the persisted subset so storage and UI stay consistent.
  // If persistence failed entirely (single item too large), restore the
  // previous in-memory queue so we don't pretend the add succeeded.
  const persistOrRollback = useCallback(
    (next: QueueItem[]): "ok" | "quota" => {
      const prior = queueRef.current;
      queueRef.current = next;
      setQueue(next);
      const ok = tryWriteToStorage(next);
      if (!ok) {
        queueRef.current = prior;
        setQueue(prior);
        return "quota";
      }
      const stored = readFromStorage();
      if (stored.length !== next.length) {
        queueRef.current = stored;
        setQueue(stored);
      }
      return "ok";
    },
    [],
  );

  const addArticle = useCallback(
    (input: { source: string; title: string; text: string }): AddOutcome => {
      const text = input.text;
      if (!text.trim()) return { ok: false, reason: "empty" };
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
      const key = dedupeKey(incoming);
      const filtered = queueRef.current.filter((q) => dedupeKey(q) !== key);
      const next = [incoming, ...filtered].slice(0, MAX_ITEMS);
      const result = persistOrRollback(next);
      if (result === "quota") return { ok: false, reason: "quota" };
      return { ok: true, id: incoming.id };
    },
    [persistOrRollback],
  );

  const addBook = useCallback(
    (input: { source: string; book: QueuedBook }): AddOutcome => {
      if (!input.book.chapters.length) return { ok: false, reason: "empty" };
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
      const key = dedupeKey(incoming);
      const filtered = queueRef.current.filter((q) => dedupeKey(q) !== key);
      const next = [incoming, ...filtered].slice(0, MAX_ITEMS);
      const result = persistOrRollback(next);
      if (result === "quota") return { ok: false, reason: "quota" };
      return { ok: true, id: incoming.id };
    },
    [persistOrRollback],
  );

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
      persistOrRollback(next);
    },
    [persistOrRollback],
  );

  const touchLastRead = useCallback(
    (id: string) => {
      const cur = queueRef.current;
      const idx = cur.findIndex((q) => q.id === id);
      if (idx === -1) return;
      const next = cur.slice();
      next[idx] = { ...cur[idx], lastReadAt: Date.now() };
      persistOrRollback(next);
    },
    [persistOrRollback],
  );

  const removeItem = useCallback(
    (id: string) => {
      const next = queueRef.current.filter((q) => q.id !== id);
      persistOrRollback(next);
    },
    [persistOrRollback],
  );

  const clear = useCallback(() => {
    persistOrRollback([]);
  }, [persistOrRollback]);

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

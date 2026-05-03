import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ListMusic,
  Trash2,
  X,
  ChevronDown,
  BookOpen,
  FileText,
  Globe,
} from "lucide-react";
import type { QueueItem } from "@/hooks/useReadingQueue";

interface QueuePanelProps {
  queue: QueueItem[];
  activeId: string | null;
  onSelect: (item: QueueItem) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

function formatRelativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

function payloadSize(item: QueueItem): number {
  if (item.kind === "article") return item.text.length;
  return item.book.chapters.reduce((n, c) => n + c.text.length, 0);
}

function formatChars(n: number): string {
  if (n < 1000) return `${n} chars`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k chars`;
  return `${(n / 1_000_000).toFixed(1)}M chars`;
}

function progressPct(item: QueueItem): number {
  if (item.kind !== "article") return 0;
  const total = item.text.length;
  if (total === 0) return 0;
  return Math.min(100, Math.round((item.resumeChar / total) * 100));
}

export function QueuePanel({
  queue,
  activeId,
  onSelect,
  onRemove,
  onClear,
}: QueuePanelProps) {
  return (
    <Collapsible
      className="border rounded-2xl bg-card overflow-hidden"
      data-testid="panel-queue"
    >
      <CollapsibleTrigger
        className="w-full flex items-center justify-between p-6 hover:bg-muted/50 transition-colors group"
        data-testid="button-queue-toggle"
      >
        <div className="flex items-center gap-3">
          <ListMusic className="w-5 h-5 text-muted-foreground" />
          <div className="text-left">
            <h3 className="font-semibold">Listening queue</h3>
            <p className="text-sm text-muted-foreground mt-1">
              {queue.length === 0
                ? "Articles and books from Reader Mode will be saved here"
                : `${queue.length} ${queue.length === 1 ? "item" : "items"} saved locally`}
            </p>
          </div>
        </div>
        <ChevronDown className="w-5 h-5 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">
        {queue.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            Drop a file or paste a URL above — it'll show up here for later.
          </div>
        ) : (
          <>
            <ul
              className="divide-y max-h-96 overflow-y-auto"
              data-testid="list-queue"
            >
              {queue.map((item) => {
                const isActive = item.id === activeId;
                const Icon =
                  item.kind === "book"
                    ? BookOpen
                    : /^https?:/i.test(item.source)
                      ? Globe
                      : FileText;
                const pct = progressPct(item);
                return (
                  <li
                    key={item.id}
                    className={`group/item flex items-start gap-3 p-4 transition-colors ${isActive ? "bg-primary/5" : "hover:bg-muted/40"}`}
                    data-testid={`queue-item-${item.id}`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelect(item)}
                      className="flex-1 text-left min-w-0 space-y-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded-md px-1 -mx-1"
                      data-testid={`button-queue-select-${item.id}`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
                        <p
                          className="text-sm font-semibold truncate"
                          title={item.title}
                          data-testid={`queue-title-${item.id}`}
                        >
                          {item.title}
                        </p>
                        {isActive && (
                          <span
                            className="text-[10px] uppercase tracking-widest font-mono text-primary shrink-0"
                            data-testid={`queue-active-${item.id}`}
                          >
                            now
                          </span>
                        )}
                      </div>
                      <p
                        className="text-xs text-muted-foreground truncate"
                        title={item.source}
                      >
                        {item.source}
                      </p>
                      <div className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground/80">
                        <span>{formatRelativeTime(item.lastReadAt)}</span>
                        <span>·</span>
                        <span>{formatChars(payloadSize(item))}</span>
                        {item.kind === "book" && (
                          <>
                            <span>·</span>
                            <span>
                              {item.book.chapters.length} chapter
                              {item.book.chapters.length === 1 ? "" : "s"}
                            </span>
                          </>
                        )}
                        {item.kind === "article" && pct > 0 && (
                          <>
                            <span>·</span>
                            <span data-testid={`queue-progress-${item.id}`}>
                              {pct}% read
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => onRemove(item.id)}
                      className="h-8 w-8 flex-shrink-0 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 transition-opacity"
                      aria-label="Remove from queue"
                      data-testid={`button-queue-remove-${item.id}`}
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex justify-end p-4 border-t bg-muted/20">
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-2 text-muted-foreground hover:text-destructive"
                    data-testid="button-queue-clear"
                  >
                    <Trash2 className="w-4 h-4" />
                    Clear queue
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Clear listening queue?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This will permanently remove all {queue.length} saved{" "}
                      {queue.length === 1 ? "item" : "items"} from this browser.
                      This cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel data-testid="button-queue-clear-cancel">
                      Cancel
                    </AlertDialogCancel>
                    <AlertDialogAction
                      onClick={onClear}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      data-testid="button-queue-clear-confirm"
                    >
                      Clear queue
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

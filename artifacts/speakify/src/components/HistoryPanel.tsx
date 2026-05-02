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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { History, Trash2, X, ChevronDown } from "lucide-react";
import type { HistoryItem } from "@/hooks/useHistory";

interface HistoryPanelProps {
  history: HistoryItem[];
  onSelect: (text: string) => void;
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

export function HistoryPanel({ history, onSelect, onRemove, onClear }: HistoryPanelProps) {
  return (
    <Collapsible className="border rounded-2xl bg-card overflow-hidden" data-testid="panel-history">
      <CollapsibleTrigger
        className="w-full flex items-center justify-between p-6 hover:bg-muted/50 transition-colors group"
        data-testid="button-history-toggle"
      >
        <div className="flex items-center gap-3">
          <History className="w-5 h-5 text-muted-foreground" />
          <div className="text-left">
            <h3 className="font-semibold">Recent texts</h3>
            <p className="text-sm text-muted-foreground mt-1">
              {history.length === 0
                ? "Spoken texts will be saved here for quick replay"
                : `${history.length} ${history.length === 1 ? "item" : "items"} saved locally`}
            </p>
          </div>
        </div>
        <ChevronDown className="w-5 h-5 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">
        {history.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            Your history is empty. Press play to add your first entry.
          </div>
        ) : (
          <>
            <ul className="divide-y max-h-96 overflow-y-auto" data-testid="list-history">
              {history.map((item) => (
                <li
                  key={item.id}
                  className="group/item flex items-start gap-3 p-4 hover:bg-muted/40 transition-colors"
                  data-testid={`history-item-${item.id}`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect(item.text)}
                    className="flex-1 text-left min-w-0 space-y-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded-md px-1 -mx-1"
                    data-testid={`button-history-select-${item.id}`}
                  >
                    <p className="text-sm leading-relaxed line-clamp-2 break-words">
                      {item.text}
                    </p>
                    <span className="text-xs font-mono text-muted-foreground/70">
                      {formatRelativeTime(item.timestamp)}
                    </span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => onRemove(item.id)}
                    className="h-8 w-8 flex-shrink-0 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 transition-opacity"
                    aria-label="Remove from history"
                    data-testid={`button-history-remove-${item.id}`}
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </li>
              ))}
            </ul>
            <div className="flex justify-end p-4 border-t bg-muted/20">
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-2 text-muted-foreground hover:text-destructive"
                    data-testid="button-history-clear"
                  >
                    <Trash2 className="w-4 h-4" />
                    Clear history
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Clear all history?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This will permanently remove all {history.length}{" "}
                      saved {history.length === 1 ? "text" : "texts"} from this browser. This cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel data-testid="button-history-clear-cancel">
                      Cancel
                    </AlertDialogCancel>
                    <AlertDialogAction
                      onClick={onClear}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      data-testid="button-history-clear-confirm"
                    >
                      Clear history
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

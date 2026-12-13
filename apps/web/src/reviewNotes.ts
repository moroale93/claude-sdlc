import { useCallback, useEffect, useState } from "react";

/** A draft comment on a passage of the document under review, sent with the gate decision. */
export interface ReviewNote {
  id: string;
  /** The selected text, as shown. */
  quote: string;
  comment: string;
}

export interface ReviewNotes {
  notes: ReviewNote[];
  /** Adds a comment and returns its id. */
  add: (quote: string, comment: string) => string;
  remove: (id: string) => void;
  clear: () => void;
}

const QUOTE_MAX = 2_000;
const storageKey = (key: string) => `foundry:review-notes:${key}`;

function load(key: string | null): ReviewNote[] {
  if (!key) return [];
  try {
    const raw = localStorage.getItem(storageKey(key));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as ReviewNote[]) : [];
  } catch {
    return [];
  }
}

function store(key: string | null, notes: ReviewNote[]): void {
  if (!key) return;
  try {
    if (notes.length) localStorage.setItem(storageKey(key), JSON.stringify(notes));
    else localStorage.removeItem(storageKey(key));
  } catch {
    // Storage full or disabled: the notes still live in memory.
  }
}

/**
 * Draft review comments for one version of one stage's document. `key` is null when no gate is
 * open. Drafts are kept in localStorage, so a reload does not lose them.
 */
export function useReviewNotes(key: string | null): ReviewNotes {
  const [notes, setNotes] = useState<ReviewNote[]>(() => load(key));
  useEffect(() => setNotes(load(key)), [key]);

  const change = useCallback(
    (fn: (prev: ReviewNote[]) => ReviewNote[]) =>
      setNotes((prev) => {
        const next = fn(prev);
        store(key, next);
        return next;
      }),
    [key],
  );

  const add = useCallback(
    (quote: string, comment: string) => {
      const id = crypto.randomUUID();
      const trimmed = quote.trim();
      const shortQuote =
        trimmed.length > QUOTE_MAX ? `${trimmed.slice(0, QUOTE_MAX - 1)}…` : trimmed;
      change((prev) => [...prev, { id, quote: shortQuote, comment: comment.trim() }]);
      return id;
    },
    [change],
  );
  const remove = useCallback(
    (id: string) => change((prev) => prev.filter((n) => n.id !== id)),
    [change],
  );
  const clear = useCallback(() => change(() => []), [change]);

  return { notes, add, remove, clear };
}

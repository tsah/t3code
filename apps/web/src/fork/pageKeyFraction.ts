export interface PageKey {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

/** How far a paging key scrolls, in views: PageDown/Up a whole one, ctrl+d/u half of one. */
export function pageKeyFraction(event: PageKey): number | null {
  if (event.altKey || event.metaKey || event.shiftKey) return null;
  if (!event.ctrlKey && event.key === "PageDown") return 1;
  if (!event.ctrlKey && event.key === "PageUp") return -1;
  if (event.ctrlKey && event.key === "d") return 0.5;
  if (event.ctrlKey && event.key === "u") return -0.5;
  return null;
}

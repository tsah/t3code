import { create } from "zustand";
import type { Annotation } from "./annotate.logic";

const NO_ANNOTATIONS: ReadonlyArray<Annotation> = [];

/** Annotation mode is open in at most one thread; drafts stay in memory per thread until sent or discarded. */
interface AnnotateState {
  readonly openThreadKey: string | null;
  readonly drafts: Readonly<Record<string, ReadonlyArray<Annotation>>>;
}

const useAnnotateStore = create<AnnotateState>(() => ({ openThreadKey: null, drafts: {} }));

export function openAnnotateMode(threadKey: string): void {
  useAnnotateStore.setState({ openThreadKey: threadKey });
}

export function closeAnnotateMode(): void {
  useAnnotateStore.setState({ openThreadKey: null });
}

export function useAnnotateModeOpen(threadKey: string | null): boolean {
  return useAnnotateStore((state) => threadKey !== null && state.openThreadKey === threadKey);
}

export function useAnnotations(threadKey: string): ReadonlyArray<Annotation> {
  return useAnnotateStore((state) => state.drafts[threadKey] ?? NO_ANNOTATIONS);
}

export function updateAnnotations(
  threadKey: string,
  update: (annotations: ReadonlyArray<Annotation>) => ReadonlyArray<Annotation>,
): void {
  useAnnotateStore.setState((state) => {
    const next = update(state.drafts[threadKey] ?? NO_ANNOTATIONS);
    const { [threadKey]: _previous, ...rest } = state.drafts;
    return { drafts: next.length === 0 ? rest : { ...rest, [threadKey]: next } };
  });
}

export function discardAnnotations(threadKey: string): void {
  updateAnnotations(threadKey, () => NO_ANNOTATIONS);
}

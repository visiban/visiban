import { Component, Suspense, lazy, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type AnalyticsView from "./AnalyticsView";
import { focusSurvivor } from "../../utils/focusSurvivor";
import { clearChunkReloadFlag, reloadOnceForChunkFailure } from "../../utils/chunkReload";

type Props = ComponentProps<typeof AnalyticsView>;

/** Marks an error as "the chunk never arrived", so a render error inside the view still reaches the Section boundary. */
const CHUNK_FAILED = Symbol("analyticsChunkFailed");

function load() {
  return import("./AnalyticsView").then((mod) => {
    clearChunkReloadFlag();
    return mod;
  }, (err: unknown): Promise<never> => {
    // A stale hash after a deploy: one automatic reload (#2944). The page is going away, so stay pending.
    if (reloadOnceForChunkFailure()) return new Promise<never>(() => {});
    const error = err instanceof Error ? err : new Error(String(err));
    (error as Error & { [CHUNK_FAILED]?: true })[CHUNK_FAILED] = true;
    throw error;
  });
}

// React.lazy caches a rejected import forever, so Retry swaps in a fresh lazy component (#2829).
let View = lazy(load);

interface BoundaryProps { children: ReactNode; onRetry: () => void }
interface BoundaryState { error: Error | null }

class ChunkBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  render() {
    const { error } = this.state;
    // Absent or non-chunk error: not ours. Rethrow so SectionErrorBoundary shows its usual fallback.
    if (error && !(CHUNK_FAILED in error)) throw error;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="flex items-center justify-center p-8">
        <div className="bg-surface rounded-lg border border-danger/30 p-6 max-w-md w-full text-center">
          <h2 className="text-danger font-semibold text-sm mb-1">Analytics couldn&apos;t load</h2>
          <p className="text-fg-tertiary text-xs mb-3">The Analytics view didn&apos;t download. Check your connection and try again. If it keeps failing, reload the page.</p>
          <button
            type="button"
            onClick={(e) => {
              // The card unmounts into a fallback with nothing focusable: hand focus to the landmark first (#2575).
              focusSurvivor(e.currentTarget.closest<HTMLElement>('main, [role="dialog"]') ?? document.querySelector<HTMLElement>("main"));
              View = lazy(load); this.setState({ error: null }); this.props.onRetry(); }}
            className="bg-button-primary hover:bg-button-primary-hover text-on-primary text-xs font-medium px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
}

/** Suspense fallback: the visible line is aria-hidden; it tells the always-mounted live region when to speak. */
function PendingCue({ onPending }: { onPending: (pending: boolean) => void }) {
  useEffect(() => {
    onPending(true);
    return () => onPending(false);
  }, [onPending]);
  return <div aria-hidden="true" className="p-8 text-center text-sm text-fg-tertiary">Loading Analytics…</div>;
}

/** The Analytics view, fetched on first use: the Board never pays for it (#2829). */
export default function LazyAnalyticsView(props: Props) {
  const [, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  return (
    <>
      {/* Mounted before the load starts and only its text changes: a live region mounted already filled is not reliably announced. */}
      <div role="status" className="sr-only">{pending ? "Loading Analytics…" : ""}</div>
      <ChunkBoundary onRetry={() => setAttempt((n) => n + 1)}>
        <Suspense fallback={<PendingCue onPending={setPending} />}>
          <View {...props} />
        </Suspense>
      </ChunkBoundary>
    </>
  );
}

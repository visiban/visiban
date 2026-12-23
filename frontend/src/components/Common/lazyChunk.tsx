import { Component, Suspense, lazy, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { focusSurvivor } from "../../utils/focusSurvivor";
import { clearChunkReloadFlag, reloadOnceForChunkFailure } from "../../utils/chunkReload";

/**
 * Code-split a component with the chunk-failure handling the Analytics view introduced (#2829,
 * #2944), shared by every lazy route and dialog (#3374):
 *
 * - while the chunk downloads: a polite live-region message, plus a visible "Loading …" line unless `quiet`;
 * - a stale hash after a deploy: one automatic reload, then an inline card with Retry (never a blank page);
 * - a render error inside the loaded component is rethrown to the nearest SectionErrorBoundary.
 *
 * React.lazy caches a rejected import forever, so Retry swaps in a fresh lazy component.
 */

/** Marks an error as "the chunk never arrived", so a render error inside the view still reaches the Section boundary. */
const CHUNK_FAILED = Symbol("chunkFailed");

interface Options {
  /** Names the thing in the loading message and the failure card, e.g. "Analytics". */
  label: string;
  /** Dialogs and sheets float over the page, so a visible loading line there would sit in the wrong place. */
  quiet?: boolean;
}

interface BoundaryProps { children: ReactNode; label: string; onRetry: () => void }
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
    const { label } = this.props;
    const title = label.charAt(0).toUpperCase() + label.slice(1);
    return (
      <div role="alert" className="flex items-center justify-center p-8">
        <div className="bg-surface rounded-lg border border-danger/30 p-6 max-w-md w-full text-center">
          <h2 className="text-danger font-semibold text-sm mb-1">{title} couldn&apos;t load</h2>
          <p className="text-fg-tertiary text-xs mb-3">{title} didn&apos;t download. Check your connection and try again. If it keeps failing, reload the page.</p>
          <button
            type="button"
            onClick={(e) => {
              // The card unmounts into a fallback with nothing focusable: hand focus to the landmark first (#2575).
              focusSurvivor(e.currentTarget.closest<HTMLElement>('main, [role="dialog"]') ?? document.querySelector<HTMLElement>("main"));
              this.setState({ error: null });
              this.props.onRetry();
            }}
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
// eslint-disable-next-line react-refresh/only-export-components -- the file exports a component factory, not a component
function PendingCue({ onPending, label, quiet }: { onPending: (pending: boolean) => void; label: string; quiet: boolean }) {
  useEffect(() => {
    onPending(true);
    return () => onPending(false);
  }, [onPending]);
  return quiet ? null : <div aria-hidden="true" className="p-8 text-center text-sm text-fg-tertiary">Loading {label}…</div>;
}

export function lazyChunk<P extends object>(importer: () => Promise<{ default: ComponentType<P> }>, { label, quiet = false }: Options): ComponentType<P> {
  const load = () =>
    importer().then((mod) => {
      clearChunkReloadFlag();
      return mod;
    }, (err: unknown): Promise<never> => {
      // A stale hash after a deploy: one automatic reload (#2944). The page is going away, so stay pending.
      if (reloadOnceForChunkFailure()) return new Promise<never>(() => {});
      const error = err instanceof Error ? err : new Error(String(err));
      (error as Error & { [CHUNK_FAILED]?: true })[CHUNK_FAILED] = true;
      throw error;
    });
  let View = lazy(load);

  return function LazyChunk(props: P) {
    const [, setAttempt] = useState(0);
    const [pending, setPending] = useState(false);
    const Loaded = View as unknown as ComponentType<P>;
    return (
      <>
        {/* Mounted before the load starts and only its text changes: a live region mounted already filled is not reliably announced. */}
        <div role="status" className="sr-only">{pending ? `Loading ${label}…` : ""}</div>
        <ChunkBoundary label={label} onRetry={() => { View = lazy(load); setAttempt((n) => n + 1); }}>
          <Suspense fallback={<PendingCue onPending={setPending} label={label} quiet={quiet} />}>
            <Loaded {...props} />
          </Suspense>
        </ChunkBoundary>
      </>
    );
  };
}

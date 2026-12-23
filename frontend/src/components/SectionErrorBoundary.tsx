import { Component, type ErrorInfo, type ReactNode } from "react";
import { focusSurvivor } from "../utils/focusSurvivor";

interface Props {
  children: ReactNode;
  /** Short label for the section shown in the fallback UI (e.g. "Board", "Analytics"). */
  section: string;
  /** When this changes (a route change, say) a shown fallback is cleared and the children render again (#3370). */
  resetKey?: string;
  /** For a boundary around a dialog or sheet: adds a Close button to the fallback so the user can leave it (#3370). */
  onDismiss?: () => void;
}

interface State {
  error: Error | null;
}

/**
 * Lightweight error boundary for wrapping individual UI sections.
 *
 * Unlike the root ErrorBoundary (which renders a full-page crash screen), this
 * component renders an inline fallback so the rest of the application remains
 * functional. For example, if the analytics panel throws, the board grid and
 * card detail panel continue to work.
 *
 * Source of change: Gemini Pro external codebase review (2026-04-01).
 */
export default class SectionErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.section}] Uncaught error:`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="flex items-center justify-center p-8">
          <div className="bg-surface rounded-lg border border-danger/30 p-6 max-w-md w-full text-center">
            <h2 className="text-danger font-semibold text-sm mb-1">
              {this.props.section} failed to load
            </h2>
            <p className="text-fg-tertiary text-xs mb-3">
              An unexpected error occurred. Try again, or use the menu to go elsewhere.
            </p>
            <pre className="text-xs text-fg-muted bg-sunken rounded p-2 overflow-auto max-h-24 mb-3 text-left">
              {this.state.error.message}
            </pre>
            <button
              onClick={(e) => {
                // Retry unmounts with the fallback: hand focus to the surrounding landmark first (#2575).
                const card = e.currentTarget.closest<HTMLElement>('main, [role="dialog"]');
                focusSurvivor(card ?? document.querySelector<HTMLElement>("main"));
                this.setState({ error: null });
              }}
              className="bg-button-primary hover:bg-button-primary-hover text-on-primary text-xs font-medium px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Retry
            </button>
            {this.props.onDismiss && (
              <button
                type="button"
                onClick={this.props.onDismiss}
                className="ml-2 bg-surface border border-line-strong text-fg text-xs font-medium px-3 py-1.5 rounded transition hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Close
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

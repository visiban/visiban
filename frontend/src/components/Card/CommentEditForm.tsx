import { useEffect, useRef, useState } from "react";

interface CommentEditFormProps {
  initialBody: string;
  /** Saves the new body; reject to keep the form open with an error. */
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
}

/**
 * Inline editor for your own comment (#3136). A plain textarea, like the
 * composer: #2896 replaces both with the rich editor later, so this stays
 * minimal. Enter with Ctrl or Cmd saves, Escape cancels.
 */
export default function CommentEditForm({ initialBody, onSave, onCancel }: CommentEditFormProps) {
  const [draft, setDraft] = useState(initialBody);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const blank = draft.trim() === "";

  const save = async () => {
    // Re-entry guard: a double Ctrl+Enter sends one PATCH.
    if (saving || blank) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch {
      setError("Couldn't save your edit. Please try again.");
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        ref={ref}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }}
        aria-label="Edit comment"
        maxLength={10000}
        rows={3}
        className="w-full bg-surface border border-line rounded-lg px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis resize-y"
      />
      <div className="flex items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || blank}
          className="max-sm:min-h-11 max-sm:min-w-11 px-2.5 py-1 rounded bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="max-sm:min-h-11 max-sm:min-w-11 px-2 py-1 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Cancel
        </button>
        <p role="status" aria-live="polite" aria-atomic="true" className={error ? "text-danger" : "sr-only"}>{error}</p>
      </div>
    </div>
  );
}

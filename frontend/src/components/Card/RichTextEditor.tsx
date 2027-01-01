import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { isImeComposing } from "../../utils/imeComposition";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useEditor, EditorContent, ReactRenderer, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TextStyle, Color } from "@tiptap/extension-text-style";
import { Placeholder } from "@tiptap/extensions";
import MentionExtension from "@tiptap/extension-mention";
// @tiptap/pm is the required peer of @tiptap/react and @tiptap/core (same
// version); PluginKey is the only way to address the suggestion plugin.
import { PluginKey } from "@tiptap/pm/state";
import type { MentionOptions } from "@tiptap/extension-mention";
import { Markdown } from "tiptap-markdown";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { BoardUser, CardAttachment, EffectiveBoardMember } from "../../types";
import { userDisplayName } from "../../types";
import MentionList from "./MentionList";
import { InlineImage, InlineImageContext, RichLink, useInlineImageViewer } from "./RichInline";
import { AttachmentImage, ImageFileInput, ImageIcon, LinkAddressForm, LinkIcon, isAllowedLink, useInlineMedia, useRemovedImageSync, type ResolveAttachment } from "./RichCommentEditor";
import { ATTACHMENT_SRC, richUrlTransform } from "../../utils/richComment";
import { placeFixedElement, subscribeVisualViewport, type AnchoredSide } from "../../hooks/useAnchoredPlacement";
import type { MentionListRef } from "./MentionList";
import MarkdownSourceField from "./MarkdownSourceField";
import { editorWouldLose, LiteralText, pasteAsMarkdown, pasteLeftOutNote, spellOutPastedHtml } from "./markdownFidelity";
import { useMountedRef } from "../../hooks/useMountedRef";
import { InlineConfirm } from "../Page";
import { forgetKeptDraft, readKeptDraft, registerDescriptionDraftGuard, writeKeptDraft } from "./descriptionDraftGuard";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import ActiveUnderline from "../Common/ActiveUnderline";
import CustomColorPanel from "../Common/CustomColorPanel";
import { DISMISS_LAYER_ATTR } from "../../utils/dismissLayer";
import ColorSpan from "./RichTextColorSpan";
import { editColorPlugin } from "./richTextEditColor";
import { cssColorToHex } from "../../utils/colorContrast";
import { COLOR_STYLE_PATTERN } from "../../utils/richTextSanitize";
import { PencilIcon } from "../Layout/shellIcons";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";

/**
 * Our own key for the mention suggestion plugin, so the popup can end the
 * suggestion the same way Escape does (a metadata-only `{ exit: true }`
 * transaction, as `@tiptap/suggestion`'s `exitSuggestion` dispatches). Hiding
 * the element alone would leave the suggestion active and still capturing
 * Enter and the arrow keys.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the rich comment editor reads the same suggestion state
export const mentionSuggestionKey = new PluginKey("mentionSuggestion");

/**
 * Combobox half of the ARIA pattern for the mention popup (#2149). TipTap owns
 * the editor element, so the attributes are set on `editor.view.dom` directly
 * while the suggestion is active (ProseMirror only rewrites attributes it set
 * itself, so these survive its re-renders) and removed on exit.
 *
 * WAI-ARIA 1.2 combobox: the focused element itself is the combobox, so while
 * the list is open the contenteditable's `role="textbox"` becomes
 * `role="combobox"`, matching `MentionTextarea`. Only attributes ARIA 1.2
 * supports on `combobox` are set (no `aria-multiline`), and it gets an accessible name
 * (the placeholder) if it has none. Every attribute touched is snapshotted and
 * restored, not just the role. `aria-expanded` is not supported on `textbox`, so keeping
 * the textbox role and adding only `aria-activedescendant` would not announce
 * that a list opened. Focus never leaves the editor.
 */
const COMBOBOX_ATTRS = [
  "role",
  "aria-label",
  "aria-expanded",
  "aria-haspopup",
  "aria-autocomplete",
  "aria-controls",
  "aria-activedescendant",
] as const;

type ComboboxSnapshot = Record<(typeof COMBOBOX_ATTRS)[number], string | null>;

function snapshotAttrs(dom: HTMLElement): ComboboxSnapshot {
  return Object.fromEntries(COMBOBOX_ATTRS.map((a) => [a, dom.getAttribute(a)])) as ComboboxSnapshot;
}

function setMentionCombobox(
  dom: HTMLElement,
  state: { listboxId: string; activeId: string } | null,
  label: string,
) {
  dom.setAttribute("role", "combobox");
  if (!dom.getAttribute("aria-label") && !dom.getAttribute("aria-labelledby")) {
    dom.setAttribute("aria-label", label);
  }
  dom.setAttribute("aria-autocomplete", "list");
  dom.setAttribute("aria-haspopup", "listbox");
  dom.setAttribute("aria-expanded", state ? "true" : "false");
  if (state) {
    dom.setAttribute("aria-controls", state.listboxId);
    dom.setAttribute("aria-activedescendant", state.activeId);
  } else {
    dom.removeAttribute("aria-controls");
    dom.removeAttribute("aria-activedescendant");
  }
}

function clearMentionCombobox(dom: HTMLElement, snapshot: ComboboxSnapshot) {
  for (const a of COMBOBOX_ATTRS) {
    const v = snapshot[a];
    if (v === null) dom.removeAttribute(a);
    else dom.setAttribute(a, v);
  }
}

interface Props {
  value: string;
  /**
   * Return the save's promise where there is one: the editor closes only once it resolves and keeps
   * the text when it rejects (#3662), and a file answered "Remove file" waits for it (#3309).
   */
  onSave: (value: string) => void | Promise<unknown>;
  /** The sentence for a rejected `onSave`, shown in the editor above Try again (#3662). */
  describeSaveError?: (err: unknown) => string;
  /** The draft was dropped (Cancel or Discard), so an error about it elsewhere is out of date. */
  onDraftDropped?: () => void;
  readOnly?: boolean;
  placeholder?: string;
  members?: EffectiveBoardMember[];
  minHeight?: string;
  /** When true, shows explicit Save + Cancel buttons instead of blur-to-save */
  showActions?: boolean;
  /**
   * The card description (#3128): while a changed draft is open, every exit that would unmount the
   * editor asks first through the shared guard in `descriptionDraftGuard.ts`, a reload asks through
   * the browser, and a draft lost to an exit nothing can stop (browser Back) is kept in this tab's
   * sessionStorage under this key and restored the next time the editor opens.
   */
  draftKey?: string;
  /**
   * The card's attachments (#3268). View mode resolves an `attachment:<id>` image against these
   * only; without them every image shows the "Removed image" placeholder.
   */
  attachments?: CardAttachment[];
  /**
   * Inline images (#3268), the comment editor's code path: uploads one pasted, dropped or chosen
   * image with `source=description`; null when it was refused. Absent: no Image button, no inline paste.
   */
  onUploadImage?: (file: File) => Promise<CardAttachment | null>;
  /** Files that are not images: added to Links and files, not inline. */
  onUploadFiles?: (files: File[]) => void;
  /** Attachment ids deleted since (an upload's Undo): their images leave the draft. */
  removedIds?: ReadonlySet<number>;
  /** Links and files keys pending removal (`a<id>`): those images show as removed and skip the viewer, as in a comment. */
  hiddenKeys?: ReadonlySet<string>;
  /**
   * Removes files from Links and files (undoable there). When set, deleting an inline image from
   * the draft asks "Also remove the file from Links and files?" with keep as the default. Called only
   * after the save of a text that no longer references them succeeds, never on Cancel (#3309).
   */
  onRemoveFiles?: (atts: CardAttachment[]) => void;
}

// A small set of text color presets (dark-theme values; view mode adjusts them per theme, #2097).
// Stored as inline HTML spans in markdown. ProseMirror serializes the style from
// dom.style.cssText, so it is written as <span style="color: rgb(r, g, b);">text</span>
// even though the presets below are hex (the sanitizer accepts both forms).
const TEXT_COLORS: { label: string; value: string }[] = [
  { label: "Default",  value: ""        },
  { label: "White",    value: "#f1f5f9" },
  { label: "Red",      value: "#f87171" },
  { label: "Orange",   value: "#fb923c" },
  { label: "Yellow",   value: "#fbbf24" },
  { label: "Green",    value: "#4ade80" },
  { label: "Blue",     value: "#60a5fa" },
  { label: "Purple",   value: "#c084fc" },
  { label: "Pink",     value: "#f472b6" },
];

// Toolbar button: icon-only variant per design system
function ToolbarButton({
  onClick,
  active,
  title,
  action = false,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  action?: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => {
        // Prevent blur on the editor when clicking toolbar buttons
        e.preventDefault();
        onClick();
      }}
      // Keyboard activation fires click with detail 0; a mouse click already acted on mousedown.
      onClick={(e) => { if (e.detail === 0) onClick(); }}
      title={title}
      aria-label={title}
      // An action button (Insert image) is not a toggle: no pressed state.
      aria-pressed={action ? undefined : active ?? false}
      className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 relative px-2 py-1 rounded text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
        active
          ? "bg-surface-active text-fg"
          : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
      }`}
    >
      {children}
      <ActiveUnderline active={active ?? false} />
    </button>
  );
}

const sameColor = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Seed for the custom panel when the selection carries no color of its own. */
const CUSTOM_FALLBACK = "#60A5FA";

// Color swatch picker rendered in the toolbar
function ColorPicker({
  editor,
  containerRef,
  currentColor,
  onSelect,
  onOutsideBlurSave,
}: {
  editor: Editor | null;
  containerRef: RefObject<HTMLDivElement | null>;
  currentColor: string;
  onSelect: (color: string) => void;
  /** Blur-save for a press outside the whole editor while the custom panel holds focus. */
  onOutsideBlurSave: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  // Captured when the custom panel opens: focus moves into the panel, and the
  // editor's own selection must still be what Apply colors.
  const rangeRef = useRef<{ from: number; to: number }>({ from: 0, to: 0 });
  const [panelKey, setPanelKey] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);

  const close = useCallback(() => {
    setOpen(false);
    setCustom(false);
  }, []);

  // Cancel and Escape put the caret back where it was; the panel's focus is gone.
  const closeAndRestore = useCallback(() => {
    close();
    editor?.chain().focus().setTextSelection(rangeRef.current).run();
  }, [close, editor]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // composedPath, not contains(): pressing the Custom swatch unmounts it during this
      // very event, and a listener re-attached by that render still sees the press.
      if (ref.current && e.composedPath().includes(ref.current)) return;
      const wasCustom = custom;
      close();
      // The editor is unfocused while the panel is open, so its onBlur will not fire
      // for a press outside the whole editor: save-and-exit here, discarding the draft.
      if (wasCustom && !containerRef.current?.contains(target)) onOutsideBlurSave();
    };
    document.addEventListener("mousedown", handler);
    return () => {
      document.removeEventListener("mousedown", handler);
    };
  }, [open, custom, close, containerRef, onOutsideBlurSave]);

  // Priority 33 — above RichTextEditor edit-mode cancel (31) so Escape closes the
  // color picker without also exiting edit mode in the same keypress.
  useEscapeStack(() => {
    if (!open) return false;
    if (custom) closeAndRestore();
    else close();
  }, 33);

  // The wider panels (Custom body, and the 5-per-row swatch grid on a coarse pointer) are
  // shifted to stay inside the editor container. Measured net of the shift already applied,
  // because the panel stays mounted when switching between the two bodies.
  const shiftRef = useRef(0);
  shiftRef.current = shift;
  useLayoutEffect(() => {
    const pop = popoverRef.current;
    const box = containerRef.current;
    if (!open || !pop || !box) {
      setShift(0);
      return;
    }
    const popRect = pop.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    const base = shiftRef.current;
    const overflow = popRect.right - base - boxRect.right;
    setShift(overflow > 0 ? -Math.min(overflow, popRect.left - base - boxRect.left) : 0);
    if (custom) pop.scrollIntoView?.({ block: "nearest" });
  }, [open, custom, containerRef]);

  // Any non-empty color value (including White) means a color is actively set.
  // Previously excluded #f1f5f9 (White) from the active state, causing the
  // toolbar indicator to show as inactive when the user explicitly chose White.
  const active = currentColor !== "";
  const isPreset = TEXT_COLORS.some((c) => sameColor(c.value, currentColor));
  const customSelected = active && !isPreset;

  const toggle = () => {
    if (open) close();
    else setOpen(true);
  };
  const choose = (value: string) => {
    onSelect(value);
    close();
  };
  const openCustom = () => {
    const sel = editor?.state.selection;
    rangeRef.current = { from: sel?.from ?? 0, to: sel?.to ?? 0 };
    setPanelKey((k) => k + 1);
    setCustom(true);
  };

  return (
    <div
      ref={ref}
      className="relative"
      // Tab out of the open popover discards it silently (a null relatedTarget is a
      // window blur or a removed node, not a Tab, and must not close it).
      onBlur={(e) => {
        if (!open || !e.relatedTarget) return;
        // Settle first: a pointer press inside the panel moves focus through
        // transient targets, so judge where focus actually landed.
        setTimeout(() => {
          const now = document.activeElement;
          if (now && now !== document.body && !ref.current?.contains(now)) close();
        }, 0);
      }}
    >
      <button
        type="button"
        onMouseDown={(e) => { e.preventDefault(); toggle(); }}
        // Keyboard activation fires click with detail 0; a mouse click already acted on mousedown.
        onClick={(e) => { if (e.detail === 0) toggle(); }}
        title="Text color"
        aria-label="Text color"
        aria-expanded={open}
        className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 px-2 py-1 rounded text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis relative flex items-center gap-1 ${
          active ? "bg-surface-active text-fg" : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
        }`}
      >
        <span aria-hidden="true" style={{ borderBottom: `2px solid ${currentColor || "rgb(var(--fg-tertiary))"}` }}>A</span>
        {/* Menu trigger, not a toggle (no aria-pressed): the underline is the non-color cue that a color is set (#2188). */}
        <ActiveUnderline active={active} />
      </button>
      {open && (
        <div
          ref={popoverRef}
          {...{ [DISMISS_LAYER_ATTR]: "" }}
          style={shift ? { marginLeft: shift } : undefined}
          // Pressing the panel's padding or preview would otherwise move focus to <body>
          // and blur-save the editor out from under the draft. Controls keep their own focus.
          // Only a control INSIDE the popover counts: closest() also climbs past it, and the
          // card sheet's own tabindex="-1" would otherwise let the press focus the sheet,
          // which closes the panel (#2223).
          onMouseDown={(e) => {
            if (!custom) return;
            const control = (e.target as Element).closest("input,button,[tabindex]");
            if (!control || !e.currentTarget.contains(control)) e.preventDefault();
          }}
          className={`absolute top-full left-0 mt-1 z-50 bg-surface border border-line-strong rounded-lg shadow-xl p-2 ${
            custom ? "w-max" : "flex flex-wrap gap-2.5 w-40 [@media(pointer:coarse)]:w-[17.5rem]"
          }`}
        >
          {custom ? (
            <CustomColorPanel
              key={panelKey}
              value={currentColor || null}
              fallbackColor={CUSTOM_FALLBACK}
              onChange={(hex) => {
                const range = rangeRef.current;
                editor?.chain().focus().setTextSelection(range).setColor(hex).run();
                close();
              }}
              onCancel={closeAndRestore}
              focusSquare
            />
          ) : (
            <>
              {TEXT_COLORS.map((c) => {
                const selected = sameColor(currentColor, c.value);
                return (
                  <button
                    key={c.label}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      choose(c.value);
                    }}
                    onClick={(e) => { if (e.detail === 0) choose(c.value); }}
                    title={c.label}
                    aria-label={`Text color ${c.label}`}
                    aria-pressed={selected}
                    className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 w-5 h-5 rounded-full border-2 transition hover:scale-110 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                      selected
                        ? "border-fg ring-2 ring-fg ring-offset-2 ring-offset-surface"
                        : "border-line-strong"
                    }`}
                    style={{ backgroundColor: c.value || "rgb(var(--fg-tertiary))" }}
                  />
                );
              })}
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); openCustom(); }}
                onClick={(e) => { if (e.detail === 0) openCustom(); }}
                title="Custom"
                aria-label="Text color Custom"
                aria-haspopup="dialog"
                aria-pressed={customSelected}
                className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 w-5 h-5 rounded-full border-2 transition hover:scale-110 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                  customSelected
                    ? "border-fg ring-2 ring-fg ring-offset-2 ring-offset-surface"
                    : "border-line-strong"
                }`}
                style={
                  customSelected
                    ? { backgroundColor: currentColor }
                    : { background: "conic-gradient(#f87171, #fbbf24, #4ade80, #60a5fa, #c084fc, #f87171)" }
                }
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Extend the Mention node with a markdown serializer so @username round-trips
// through tiptap-markdown's getMarkdown() as plain @username text.
const MentionWithMarkdown = MentionExtension.extend({
  addOptions() {
    // Tiptap 3 types every MentionOptions field as required, so spreading a
    // possibly-undefined `this.parent?.()` leaves them all optional and no longer
    // satisfies the return type. `extend()` always supplies a parent for an
    // extension that defines addOptions (Mention does), so assert it here rather
    // than restating each inherited field.
    const parent = this.parent?.() as MentionOptions;
    return {
      ...parent,
    };
  },
  // tiptap-markdown reads a node's serializer from its storage, never its options (#3268): without
  // this, the comment editor (html: false) wrote a picked mention as "[mention]" and nobody was
  // notified. `_` is escaped as plainToMarkdown does; the server undoes Markdown escapes before it
  // looks a mention up.
  addStorage() {
    return {
      ...this.parent?.(),
      markdown: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Tiptap doesn't export markdown serializer state/node types
        serialize(state: any, node: any) {
          state.write(`@${String(node.attrs.id).replace(/_/g, "\\_")}`);
        },
      },
    };
  },
});

// Allowlist-based sanitization schema for card descriptions rendered via rehypeRaw.
// rehypeRaw is required to preserve <span style="color:..."> tags written by the
// Tiptap Color extension. rehypeSanitize with this schema strips <script>, event
// handlers, javascript: hrefs, and all other unsafe HTML while permitting only the
// specific color: style value the Color extension emits.
const SANITIZE_SCHEMA = {
  ...defaultSchema,
  // Same link and image allowlist as a comment (#3268, threat model on #2887 item 3): a link is
  // http, https or mailto, and an image source only ever `attachment:` (raw `<img>` included).
  protocols: { ...defaultSchema.protocols, href: ["http", "https", "mailto"], src: ["attachment"] },
  attributes: {
    ...defaultSchema.attributes,
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      ["style", COLOR_STYLE_PATTERN],
    ],
  },
};

const VIEW_COMPONENTS = {
  span: ColorSpan,
  img: ({ src, alt }: { src?: string; alt?: string }) => <InlineImage src={typeof src === "string" ? src : undefined} alt={alt} />,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => <RichLink href={href}>{children}</RichLink>,
};
const NO_ATTACHMENTS: CardAttachment[] = [];
// Public demo (#2896, decided 2026-12-05): a description's links show as plain text, so the
// shared demo never serves a clickable link someone typed there (a stored `[text](url)` rendered
// as a link before this). Images are dropped the same way. Seeded text keeps showing.
const DEMO_VIEW_COMPONENTS = {
  span: ColorSpan,
  a: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  img: ({ alt }: { alt?: string }) => <span>{alt || "Image"}</span>,
};

/**
 * The Mention extension with its suggestion popup (#3268: shared by the description editor and the
 * rich comment editor, so both keep the same autocomplete, combobox semantics and placement).
 * `mentionJustClosedRef` is set for one tick when the popup consumes an Escape, so the editor's own
 * Escape handling can ignore that keypress.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shared with the rich comment editor so both keep one mention autocomplete
export function buildMentionExtension(
  membersRef: { current: EffectiveBoardMember[] | undefined },
  placeholder: string,
  mentionJustClosedRef: { current: boolean },
) {
  return MentionWithMarkdown.configure({
    HTMLAttributes: { class: "mention" },
    // Serialize the mention node to @username when copying as plain text.
    renderText: ({ node }) => `@${node.attrs.id}`,
    suggestion: {
      items: ({ query }: { query: string }): BoardUser[] => {
        if (!membersRef.current?.length) return [];
        return membersRef.current
          .map((m) => m.user)
          .filter((u) => {
            const q = query.toLowerCase();
            return (
              u.username.toLowerCase().startsWith(q) ||
              userDisplayName(u).toLowerCase().startsWith(q)
            );
          })
          .slice(0, 6);
      },
      pluginKey: mentionSuggestionKey,
      render: () => {
        let component: ReactRenderer<MentionListRef>;
        let popup: HTMLDivElement;
        // Placed from its measured height per the #1455 rules (below the
        // caret, else above, else bottom-pinned), and the side found on
        // the first measurement is kept while the typed query narrows the
        // list, so it never jumps across the caret (#1457).
        let side: AnchoredSide | undefined;
        let clientRect: (() => DOMRect | null) | null | undefined;
        const place = (rect: DOMRect) => {
          side = placeFixedElement(popup, rect, side, true) ?? side;
        };
        // A resize changes the viewport the popup was fitted to: end the
        // suggestion (onExit then removes the popup), as Escape does.
        let endSuggestion = () => {};
        // A scroll re-anchors to the live caret instead of dismissing: the
        // named exception in frontend/CLAUDE.md. ProseMirror and the
        // browser scroll the caret into view as the query is typed, which
        // happens exactly when the caret is near the edge, so a
        // scroll-dismiss would close the list mid-word.
        const onScroll = (e: Event) => {
          if (!popup || (e.target instanceof Node && popup.contains(e.target))) return;
          const rect = clientRect?.();
          if (rect) place(rect);
        };
        const onResize = () => endSuggestion();
        // The on-screen keyboard changes the visible viewport without a caret move (#2138):
        // re-anchor, never end the suggestion.
        const onViewportChange = () => {
          const rect = popup ? clientRect?.() : null;
          if (rect) place(rect);
        };
        let unsubscribeViewport: (() => void) | undefined;
        let resizeObserver: ResizeObserver | undefined;
        let editorDom: HTMLElement | undefined;
        let snapshot: ComboboxSnapshot | null = null;
        let comboboxOn = false;
        const onEditorBlur = () => endSuggestion();
        // Stable identity so MentionList's effect does not re-fire per render.
        const onActiveChange = (state: { listboxId: string; activeId: string } | null) => {
          if (editorDom && comboboxOn) setMentionCombobox(editorDom, state, placeholder);
        };

        return {
          onStart(props) {
            component = new ReactRenderer(MentionList, {
              props: { ...props, onActiveChange },
              editor: props.editor,
            });
            // Always create the popup, hidden: `clientRect()` can return
            // null until the suggestion's decoration renders, and the list
            // itself renders later still. A later update or resize
            // observation places and shows it.
            clientRect = props.clientRect;
            const { editor } = props;
            endSuggestion = () => {
              if (editor.isDestroyed) return;
              editor.view.dispatch(editor.state.tr.setMeta(mentionSuggestionKey, { exit: true }));
            };
            editorDom = editor.view.dom as HTMLElement;
            snapshot = snapshotAttrs(editorDom);
            // The attributes go on at start, while the popup can still be
            // visibility:hidden (it is placed once the caret rect and list
            // height exist). That window is a frame or so and harmless: the
            // option ids only become reachable once the list renders, and
            // aria-controls/activedescendant are set only then.
            comboboxOn = true;
            setMentionCombobox(editorDom, null, placeholder);
            editorDom.addEventListener("blur", onEditorBlur);
            popup = document.createElement("div");
            popup.dataset.testid = "mention-popup";
            popup.style.position = "fixed";
            popup.style.zIndex = "9999";
            // Scrolls when placeFixedElement caps it to the larger side (#2163).
            popup.style.overflowY = "auto";
            document.body.appendChild(popup);
            popup.appendChild(component.element);
            window.addEventListener("scroll", onScroll, true);
            window.addEventListener("resize", onResize);
            unsubscribeViewport = subscribeVisualViewport(onViewportChange);
            popup.style.visibility = "hidden";
            const rect = clientRect?.();
            if (rect) place(rect);
            // ReactRenderer commits the list asynchronously (and React may
            // defer it while the user is still typing), so the height read
            // above can be 0 or stale. Re-place whenever the list's size
            // actually changes: its first render, and each narrowing.
            if (typeof ResizeObserver !== "undefined") {
              resizeObserver = new ResizeObserver(() => {
                const next = clientRect?.();
                if (next && popup.isConnected) place(next);
              });
              resizeObserver.observe(popup);
            }
          },
          onUpdate(props) {
            component.updateProps(props);
            if (props.clientRect) clientRect = props.clientRect;
            const rect = clientRect?.();
            if (rect && popup) place(rect);
          },
          onKeyDown({ event }) {
            if (event.key === "Escape" && !isImeComposing(event)) {
              popup?.remove();
              comboboxOn = false;
              if (editorDom && snapshot) clearMentionCombobox(editorDom, snapshot);
              // Signal that this Escape was consumed by the mention popup so
              // the useEscapeStack handler at priority 31 doesn't also cancel
              // edit mode in the same keypress.
              mentionJustClosedRef.current = true;
              setTimeout(() => { mentionJustClosedRef.current = false; }, 0);
              return true;
            }
            return component.ref?.onKeyDown({ event }) ?? false;
          },
          onExit() {
            comboboxOn = false;
            if (editorDom) {
              editorDom.removeEventListener("blur", onEditorBlur);
              if (snapshot) clearMentionCombobox(editorDom, snapshot);
              editorDom = undefined;
            }
            resizeObserver?.disconnect();
            window.removeEventListener("scroll", onScroll, true);
            window.removeEventListener("resize", onResize);
            unsubscribeViewport?.();
            unsubscribeViewport = undefined;
            popup?.remove();
            component?.destroy();
          },
        };
      },
    },
  });
}

const SECONDARY_BUTTON = "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 transition rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const PRIMARY_BUTTON = "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded transition font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

export default function RichTextEditor({
  value,
  onSave,
  describeSaveError,
  onDraftDropped,
  readOnly = false,
  placeholder = "Add a description…",
  members,
  minHeight = "min-h-32",
  showActions = false,
  draftKey,
  attachments = NO_ATTACHMENTS,
  onUploadImage,
  onUploadFiles,
  removedIds,
  hiddenKeys,
  onRemoveFiles,
}: Props) {
  const demoMode = useInstanceFlags().demo_mode;
  const { context: imageContext, viewer: imageViewer } = useInlineImageViewer(attachments, hiddenKeys);
  const [isEditing, setIsEditing] = useState(false);
  const isEditingRef = useRef(false);
  isEditingRef.current = isEditing;
  const containerRef = useRef<HTMLDivElement>(null);
  // Captures the committed value at the moment the user clicks to edit,
  // so Cancel can restore it without calling onSave.
  const originalValueRef = useRef(value);
  const baselineRef = useRef("");
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // The exit waiting on the prompt (#3128): run on Discard, dropped on Keep editing. Null for
  // Escape, whose Discard only leaves the editor.
  const pendingExitRef = useRef<(() => void) | null>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  // The draft as of the last edit, readable in the unmount cleanup, after the editor is gone.
  const latestDraftRef = useRef<string | null>(null);
  const [restoredDraft, setRestoredDraft] = useState(false);
  // #3661: the draft's Markdown while it holds something the editor would lose (a table). The plain
  // Markdown field then stands in for the editor; null while the editor itself holds the draft.
  const [source, setSourceState] = useState<string | null>(null);
  const sourceTextRef = useRef<string | null>(null);
  const sourceCaretRef = useRef<number | null>(null);
  const [pasteNote, setPasteNote] = useState<string | null>(null); // what the last paste left out
  // #3662: the text of a save on its way, and the reason the last one failed. The editor stays open for both.
  const [saving, setSaving] = useState(false);
  const savingTextRef = useRef<string | null>(null);
  const savingMarkedRef = useRef<number[]>([]); // the "Remove file" answers that save carries
  // One edit, from entering to leaving: a save that settles after its draft was discarded must not touch the next.
  const sessionRef = useRef(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mountedRef = useMountedRef();
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  // The server description the open draft was started from, kept with the draft (#3128) so a
  // restore can say the description changed elsewhere since, rather than overwrite it silently.
  const draftBaseRef = useRef(value);
  const [restoredOverChange, setRestoredOverChange] = useState(false);
  // Set by every deliberate exit (Escape, Cancel, Save) so the focus move to the
  // enclosing dialog does not fire the blur-save with stale content (#2182).
  const exitingRef = useRef(false);
  // Keep the latest members list accessible in the suggestion closure without
  // recreating the Tiptap editor whenever the members prop changes.
  const membersRef = useRef<EffectiveBoardMember[] | undefined>(members);
  // Set to true for one microtask tick when the mention-suggestion popup handles
  // an Escape key. Prevents the same keypress from also cancelling edit mode.
  const mentionJustClosedRef = useRef(false);
  useEffect(() => {
    membersRef.current = members;
  }, [members]);

  // The image node resolves `attachment:<id>` against the card's files, like the comment editor.
  const { editorRef, sourceRef, knownRef, insertFiles, handlePaste, handleDrop } = useInlineMedia(demoMode ? undefined : onUploadImage, onUploadFiles);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const removedIdsRef = useRef(removedIds);
  removedIdsRef.current = removedIds;
  const resolveRef = useRef<ResolveAttachment>(() => undefined);
  resolveRef.current = (src) => {
    const m = ATTACHMENT_SRC.exec(src);
    if (!m || m[1] === "missing") return undefined;
    const id = Number(m[1]);
    if (removedIds?.has(id)) return undefined;
    // Only a file uploaded inline previews, as in view mode (a Links and files upload shows nothing).
    const found = attachments.find((a) => a.id === id);
    if (found) return found.source === "description" || found.source === "comment" ? found : undefined;
    return knownRef.current.get(id);
  };
  const [linkOpen, setLinkOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Inline images in the draft, to see which one the user just deleted (#3268), and the deleted
  // ones whose file is still in Links and files: each is asked about, one at a time.
  const imageIdsRef = useRef<Set<number>>(new Set());
  const onRemoveFilesRef = useRef(onRemoveFiles);
  onRemoveFilesRef.current = onRemoveFiles;
  // Files answered "Remove file" in this draft, removed only once a save without them succeeds (#3309).
  const markedRef = useRef<Set<number>>(new Set());
  const lastSavedRef = useRef<string | null>(null);
  const hiddenKeysRef = useRef(hiddenKeys);
  hiddenKeysRef.current = hiddenKeys;
  const [askRemove, setAskRemove] = useState<CardAttachment[]>([]);

  const editor = useEditor({
    extensions: [
      // Tiptap 3's StarterKit bundles Link (with autolink: true) and Underline.
      // Autolink would turn a bare URL typed into a description into a link mark,
      // and Ctrl+U would start emitting <u> HTML, so autolink and Underline stay
      // off. The link mark itself is on (#3268): without it, an edit silently
      // dropped every stored link. It keeps the comment editor's rules: no
      // autolink, http, https and mailto only. The demo keeps it off, since it
      // refuses description links.
      StarterKit.configure({
        underline: false,
        text: false, // LiteralText below
        link: demoMode ? false : { autolink: false, linkOnPaste: false, openOnClick: false, isAllowedUri: (url) => isAllowedLink(url) },
      }),
      // An `attachment:` image survives an edit, and the Image button and a paste put one there (#3268).
      AttachmentImage.configure({ resolveRef }),
      LiteralText,
      TextStyle,
      // Editing view shows each stored color through the same per-theme adjustment as
      // view mode, as a decoration only; the stored hex is untouched (#2099).
      Color.extend({ addProseMirrorPlugins() { return [editColorPlugin()]; } }),
      Placeholder.configure({ placeholder }),
      Markdown.configure({
        // html: true (default) is required — html: false strips <span style="color:...">
        // from the serialized output, silently discarding text colors on save.
        // Trade-off: html: true means tiptap-markdown will parse HTML-like sequences
        // (e.g. </path> in URL paths or self-closing tags like />) as raw HTML nodes.
        // In practice this is rare and the content round-trips correctly for typical
        // card descriptions. If the slash-parsing edge case becomes a user complaint,
        // investigate tiptap-markdown's `escapeSlash` option (added in 0.8.x).
        transformPastedText: true,
        transformCopiedText: false,
      }),
      buildMentionExtension(membersRef, placeholder, mentionJustClosedRef),
    ],
    content: value,
    editable: true,
    editorProps: {
      // The comment editor's own handlers: images inline, other files listed, rich text keeps its
      // images. The parser's link and image filter is the marks' and the image node's (#3268).
      // A table goes first (#3661): a spreadsheet's clipboard also holds a picture of the cells.
      handlePaste: (_view, event) => takePaste(event.clipboardData) || tookFiles(handlePaste(event)),
      handleDrop: (view, event) => {
        const drag = event as DragEvent;
        return (!view.dragging && takePaste(drag.dataTransfer, view.posAtCoords?.({ left: drag.clientX, top: drag.clientY })?.pos)) || tookFiles(handleDrop(drag));
      },
      transformPastedHTML: (html) => spellOutPastedHtml(html, editorRef.current),
    },
    onUpdate: ({ editor: ed }) => {
      const now = new Set<number>();
      ed.state.doc.descendants((node) => {
        if (node.type.name !== "image") return;
        const m = ATTACHMENT_SRC.exec(String(node.attrs.src));
        if (m && m[1] !== "missing") now.add(Number(m[1]));
      });
      const gone = [...imageIdsRef.current].filter((id) => !now.has(id));
      imageIdsRef.current = now;
      // An image that is back (Undo in the editor) is no longer a question.
      const asked = gone
        .filter((id) => !removedIdsRef.current?.has(id))
        .map((id) => attachmentsRef.current.find((a) => a.id === id))
        .filter((a): a is CardAttachment => !!a && a.source === "description");
      // Asked again (restored, then deleted again): the new answer replaces the old one.
      for (const a of asked) markedRef.current.delete(a.id);
      setAskRemove((prev) => [...prev.filter((a) => !now.has(a.id)), ...(onRemoveFilesRef.current ? asked.filter((a) => !prev.some((p) => p.id === a.id)) : [])]);
    },
    onBlur: ({ event }) => {
      // Don't save if focus moved to a toolbar button, color picker, or action button —
      // all of these are inside containerRef
      if (containerRef.current?.contains(event.relatedTarget as Node)) return;
      // When showActions is true the Save button is the only save trigger — blur does nothing
      if (showActions) return;
      if (exitingRef.current) return;
      submit(false);
    },
  });

  // What Save would send: the Markdown field's text as it is, or the editor's own serialization.
  const currentMarkdown = useCallback(
    () => sourceTextRef.current ?? editor?.storage.markdown?.getMarkdown() ?? "",
    [editor],
  );
  const setSource = useCallback((text: string | null) => {
    sourceTextRef.current = text;
    setSourceState(text);
  }, []);
  const editSource = (text: string) => {
    setSource(text);
    latestDraftRef.current = text;
  };
  function tookFiles(took: boolean): boolean {
    if (took) setPasteNote(null);
    return took;
  }
  function takePaste(data: DataTransfer | null, at?: number): boolean {
    const pasted = editorRef.current && pasteAsMarkdown(editorRef.current, data, at);
    setPasteNote(pasteLeftOutNote(editorRef.current, data, at, !!pasted));
    if (!pasted) return false;
    sourceCaretRef.current = pasted.caret;
    setLinkOpen(false);
    editSource(pasted.markdown);
    return true;
  }

  // Every save goes through here (#3309). The text being saved decides which marked files go: one it
  // still references (Ctrl+Z, a second copy) stays, and a failed save keeps them all. A later save
  // that brings the reference back before this one settles keeps the file too.
  function commitSave(md: string) {
    const marked = [...markedRef.current];
    markedRef.current.clear();
    lastSavedRef.current = md;
    const saved = onSave(md);
    if (!marked.length) return saved;
    void Promise.resolve(saved).then(() => {
      const referenced = new Set([...(lastSavedRef.current ?? "").matchAll(/attachment:([1-9]\d{0,18})/g)].map((m) => Number(m[1])));
      const files = attachmentsRef.current.filter((a) => marked.includes(a.id) && !referenced.has(a.id) && !removedIdsRef.current?.has(a.id) && !hiddenKeysRef.current?.has(`a${a.id}`));
      if (files.length) onRemoveFilesRef.current?.(files);
      // The draft is still open (#3662): Try again asks for the same files.
    }, () => { for (const id of marked) markedRef.current.add(id); });
    return saved;
  }

  editorRef.current = editor;
  useRemovedImageSync(editor, removedIds, knownRef);

  // Keep editor content in sync when the value prop changes externally.
  //
  // #3374: every effect below that touches the editor first skips a destroyed one. useEditor creates
  // the editor during render and tiptap destroys it 1 ms later unless the component has committed by
  // then. A render React time-slices (the card sheet's first render after its lazy chunk arrives is a
  // Suspense retry, which yields) commits later than that, so this commit's effects receive an editor
  // that is already destroyed (its commandManager is null and `editor.commands` throws). Tiptap then
  // creates a fresh one and re-renders, and these effects run again with it.
  useEffect(() => {
    if (!editor || editor.isDestroyed || isEditing) return;
    const current = editor.storage.markdown?.getMarkdown() ?? "";
    if (current !== value) {
      editor.commands.setContent(value);
    }
  }, [value, editor, isEditing]);

  const enterEdit = useCallback(() => {
    if (readOnly) return;
    originalValueRef.current = value;
    // The editor's own serialization of the entry content, so markdown it merely
    // normalizes does not count as an unsaved change (#3096). Text the editor would lose part of is
    // edited as it is stored (#3661).
    const asSource = !!editor && !editor.isDestroyed && editorWouldLose(editor, value);
    sourceCaretRef.current = value.length;
    setSource(asSource ? value : null);
    baselineRef.current = asSource ? value : editor?.storage.markdown?.getMarkdown() ?? value;
    lastSavedRef.current = null;
    setConfirmingDiscard(false);
    setAskRemove([]);
    markedRef.current.clear();
    savingMarkedRef.current = [];
    setLinkOpen(false);
    imageIdsRef.current = new Set(
      [...value.matchAll(/attachment:([1-9]\d{0,18})/g)].map((m) => Number(m[1])),
    );
    pendingExitRef.current = null;
    latestDraftRef.current = null;
    draftBaseRef.current = value;
    exitingRef.current = false;
    setIsEditing(true);
    if (!asSource) setTimeout(() => editor?.commands.focus("end"), 0);
  }, [readOnly, editor, value, setSource]);

  // Leaving edit mode unmounts the focused control, which would drop focus to
  // <body> (#2182, same class as #2087/#2170). Hand it to the enclosing dialog
  // first; the pencil cannot take it because its onFocus re-enters edit mode.
  const exitEdit = useCallback((moveFocus = true) => {
    exitingRef.current = true;
    sessionRef.current += 1;
    savingTextRef.current = null;
    setSaving(false);
    setConfirmingDiscard(false);
    setRestoredDraft(false);
    setRestoredOverChange(false);
    setSource(null);
    setPasteNote(null);
    setSaveError(null);
    if (draftKey) forgetKeptDraft(draftKey);
    // A save can land after the person has moved on to another field (#3662): that focus is theirs.
    const active = document.activeElement;
    if (moveFocus && containerRef.current && (!active || active === document.body || containerRef.current.contains(active))) focusEnclosingDialog(containerRef.current);
    setIsEditing(false);
  }, [draftKey, setSource]);

  // #3662: the editor closes only once the save is confirmed. Until then the text stays in it, and in
  // this tab's storage, so a refusal, a dropped connection or a session that ended loses nothing.
  function submit(moveFocus = true) {
    if (readOnlyRef.current || savingTextRef.current !== null) return;
    const md = currentMarkdown();
    const marked = [...markedRef.current];
    const base = draftBaseRef.current;
    const saved = commitSave(md);
    if (!saved) {
      exitEdit(moveFocus);
      return;
    }
    const session = sessionRef.current;
    savingTextRef.current = md;
    savingMarkedRef.current = marked;
    setSaving(true);
    setSaveError(null);
    if (draftKey) writeKeptDraft(draftKey, md, draftBaseRef.current, marked);
    saved.then(() => {
      if (!mountedRef.current) {
        // Kept when the card closed mid-save; it is stored now. Text typed on after Save stays, as a
        // draft over what was just stored: its own save is not a change made elsewhere.
        const kept = draftKey ? readKeptDraft(draftKey) : null;
        if (!draftKey || !kept) return;
        if (kept.draft === md) forgetKeptDraft(draftKey);
        else if (kept.base === base) writeKeptDraft(draftKey, kept.draft, md, kept.remove);
        return;
      }
      if (sessionRef.current !== session) return;
      savingTextRef.current = null;
      savingMarkedRef.current = [];
      setSaving(false);
      if (currentMarkdown() === md) {
        exitEdit(moveFocus);
        return;
      }
      // Typed on while it was saving: that text is a new draft over the one just stored.
      if (draftKey) forgetKeptDraft(draftKey);
      originalValueRef.current = md;
      baselineRef.current = md;
      draftBaseRef.current = md;
      setRestoredDraft(false);
      setChangedElsewhere(false);
    }, (err: unknown) => {
      if (!mountedRef.current || sessionRef.current !== session) return;
      savingTextRef.current = null;
      savingMarkedRef.current = [];
      setSaving(false);
      setSaveError(describeSaveError?.(err) ?? "Couldn't save.");
    });
  }

  const handleCancel = useCallback(() => {
    markedRef.current.clear();
    editor?.commands.setContent(originalValueRef.current);
    exitEdit();
    onDraftDropped?.();
  }, [editor, exitEdit, onDraftDropped]);

  const copyRef = useRef<HTMLButtonElement>(null);
  const focusDraft = useCallback(() => {
    if (sourceTextRef.current !== null) containerRef.current?.querySelector("textarea")?.focus();
    else editor?.commands.focus();
  }, [editor]);

  // Focus goes back to the editor before the prompt (and its focused button) unmounts.
  const keepEditing = useCallback(() => {
    pendingExitRef.current = null;
    // Locked, the editor takes no focus: Copy text does, once it is back in the prompt's place.
    if (readOnlyRef.current) setTimeout(() => copyRef.current?.focus(), 0);
    else focusDraft();
    setConfirmingDiscard(false);
  }, [focusDraft]);

  // Discard drops the draft, then carries on with the exit that asked (#3128): the sheet closes,
  // the tab switches, the other card opens. From Escape there is no pending exit.
  const discard = useCallback(() => {
    const proceed = pendingExitRef.current;
    pendingExitRef.current = null;
    handleCancel();
    proceed?.();
  }, [handleCancel]);

  const isDirty = useCallback(
    () => !!editor && !editor.isDestroyed && currentMarkdown() !== baselineRef.current,
    [editor, currentMarkdown],
  );
  // Whether an exit would drop text. Not while that very text is being saved (#3662): it is kept for
  // this tab until the save lands, so the exit goes ahead as it always has after Save.
  const wouldDrop = useCallback(
    () => !exitingRef.current && isDirty() && savingTextRef.current !== currentMarkdown(),
    [isDirty, currentMarkdown],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const track = () => { latestDraftRef.current = currentMarkdown(); };
    editor.on("update", track);
    return () => { editor.off("update", track); };
  }, [editor, currentMarkdown]);

  // #3128: the shared guard every unmounting exit asks. A changed draft shows the Escape prompt and
  // holds the exit; a second exit while it shows only moves focus back to it.
  useEffect(() => {
    if (!draftKey || !isEditing) return;
    return registerDescriptionDraftGuard((proceed) => {
      if (!wouldDrop()) return false;
      pendingExitRef.current = proceed;
      if (confirmingDiscard) promptRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      else setConfirmingDiscard(true);
      return true;
    }, wouldDrop);
  }, [draftKey, isEditing, wouldDrop, confirmingDiscard]);

  // A reload, closing the tab or leaving the site: the browser's own "Leave site?" prompt.
  useEffect(() => {
    if (!draftKey || !isEditing) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // Also while that text is being saved (#3662), unlike the exits above: a closed tab takes its
      // kept copy with it, and the save can still fail.
      if (exitingRef.current || !isDirty()) return;
      e.preventDefault();
      // Older browsers show the prompt only when returnValue is set.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [draftKey, isEditing, isDirty]);

  // An unmount no exit could ask about (browser Back, an in-app route change, a session that ended): keep the draft for
  // this tab instead of dropping it. An exit that went through Discard, Save or Cancel has set
  // exitingRef, so it keeps nothing.
  useEffect(() => {
    if (!draftKey) return;
    return () => {
      const draft = latestDraftRef.current;
      if (!isEditingRef.current || exitingRef.current || draft === null) return;
      if (draft === baselineRef.current) forgetKeptDraft(draftKey);
      else writeKeptDraft(draftKey, draft, draftBaseRef.current, [...new Set([...markedRef.current, ...savingMarkedRef.current])]);
    };
  }, [draftKey]);

  // ...and restore it the next time this editor opens, in edit mode, unfocused, with a note. Someone
  // who can no longer edit gets it read-only, to copy or discard (#3662).
  const lockedRef = useRef(false);
  const restoreCheckedRef = useRef<string | null>(null); // the key it looked under: the signed-in user can load late
  useEffect(() => {
    // A destroyed editor must not use up the one restore check: the live one that replaces it restores.
    if (!draftKey || !editor || editor.isDestroyed || restoreCheckedRef.current === draftKey || isEditingRef.current) return;
    restoreCheckedRef.current = draftKey;
    const kept = readKeptDraft(draftKey);
    if (!kept) return;
    forgetKeptDraft(draftKey);
    const { draft, base, remove } = kept;
    originalValueRef.current = value;
    // An unknown base (a draft kept in the earlier format) shows no warning. A known one is carried
    // forward, so a draft kept again after this restore still compares with where it began.
    draftBaseRef.current = base ?? value;
    baselineRef.current = editorWouldLose(editor, value) ? value : editor.storage.markdown?.getMarkdown() ?? value;
    if (draft === baselineRef.current || draft === value) return;
    sourceCaretRef.current = null;
    if (editorWouldLose(editor, draft)) setSource(draft);
    else editor.commands.setContent(draft);
    latestDraftRef.current = draft;
    markedRef.current = new Set(remove);
    exitingRef.current = false;
    if (readOnly) {
      // Locked from the start, so the effect below does not move focus to Copy text.
      lockedRef.current = true;
      editor.setEditable(false, false);
    }
    setIsEditing(true);
    setRestoredDraft(true);
    // Trimmed, as the server stores it.
    setRestoredOverChange(base !== null && base.trim() !== value.trim());
  }, [draftKey, editor, readOnly, value, setSource]);

  // "Also remove the file from Links and files?" (#3268): keep is the default and the Escape answer;
  // Remove only marks the file: the card's undoable removal runs after the save (#3309).
  const keepFile = useCallback(() => {
    setAskRemove((prev) => prev.slice(1));
    focusDraft();
  }, [focusDraft]);
  const removeFile = useCallback(() => {
    const att = askRemove[0];
    if (att) markedRef.current.add(att.id);
    setAskRemove((prev) => prev.slice(1));
    focusDraft();
  }, [askRemove, focusDraft]);
  const askedName = askRemove[0] ? askRemove[0].title || askRemove[0].filename : null;
  useConfirmAnnouncement(isEditing && askedName ? `Also remove the file from Links and files? ${askedName}` : null);

  // Priority 31 — fires after ColorPicker (33) but before CardDetail panel-close (30).
  // With an unchanged draft, the first Escape cancels the edit and the second closes
  // the panel. With a changed draft, Escape alternates between asking to discard and
  // keeping the draft, and never reaches the panel close (#3096).
  // When the mention suggestion popup just consumed an Escape, the flag short-circuits
  // this handler so only the popup is dismissed (not the edit mode too).
  useEscapeStack(() => {
    if (mentionJustClosedRef.current) return; // mention popup was just closed, stop chain
    if (!isEditing) return false; // not editing — pass to lower-priority handlers
    // Its text is on its way (#3662): Escape goes on to the sheet, as it did once Save had closed the editor.
    if (savingTextRef.current !== null && !wouldDrop()) return false;
    // A second Escape answers the prompt with its safe choice.
    if (confirmingDiscard) { keepEditing(); return; }
    // The delete question's safe answer: keep the file (#3268).
    if (askRemove.length) { keepFile(); return; }
    // #3096: Escape never drops a changed draft without asking. The Cancel button
    // is an explicit discard and does not ask.
    if (isDirty()) {
      pendingExitRef.current = null;
      setConfirmingDiscard(true);
      return;
    }
    handleCancel();
  }, 31);

  // Never overwrite silently: when the description changed since the draft began, the note says so
  // and the user decides (Save replaces the other change, Cancel drops the draft). #3128, after the
  // column settings' "This column changed elsewhere".
  // #3361: another session saved the description while this editor was open. An untouched draft
  // simply follows it; a typed one is kept and says so, so Save never overwrites theirs unannounced.
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const seenValueRef = useRef(value);
  useEffect(() => {
    // Before seenValueRef moves: the live editor that replaces a destroyed one must still see this value as new.
    if (editor?.isDestroyed) return;
    const unchanged = value === seenValueRef.current;
    seenValueRef.current = value;
    if (!editor || !isEditing) { setChangedElsewhere(false); return; }
    if (unchanged) return;
    originalValueRef.current = value; // Cancel now restores theirs.
    // Our own save coming back (#3662), or theirs is the very text in the editor: nothing to ask about.
    const stored = value.trim();
    if (stored === savingTextRef.current?.trim() || stored === lastSavedRef.current?.trim()) {
      draftBaseRef.current = value;
      return;
    }
    if (stored === currentMarkdown().trim()) {
      baselineRef.current = currentMarkdown();
      setChangedElsewhere(false);
      setRestoredDraft(false);
      return;
    }
    if (isDirty() || restoredDraft) { setChangedElsewhere(true); return; }
    imageIdsRef.current = new Set([...value.matchAll(/attachment:([1-9]\d{0,18})/g)].map((m) => Number(m[1])));
    const asSource = editorWouldLose(editor, value);
    // The two fields swap here: focus follows only if it was in this one, never out of another control.
    const swapped = asSource !== (sourceTextRef.current !== null);
    const hadFocus = !!containerRef.current?.contains(document.activeElement);
    sourceCaretRef.current = hadFocus ? value.length : null;
    setSource(asSource ? value : null);
    if (!asSource) editor.commands.setContent(value, { emitUpdate: false });
    if (!asSource && swapped && hadFocus) setTimeout(() => editor.commands.focus("end"), 0);
    baselineRef.current = asSource ? value : editor.storage.markdown?.getMarkdown() ?? value;
    draftBaseRef.current = value;
    latestDraftRef.current = null; // or an unmount keeps the superseded text as "unsaved changes"
    // Only a new server value matters here; isDirty and restoredDraft are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [value, editor, isEditing]);

  // #3662: editing ended under the person (their role changed). Typed text stays on screen, read-only,
  // to copy; an untouched editor just closes. Nothing is sent: the server would refuse it.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !isEditing || readOnly === lockedRef.current) return;
    if (readOnly && !isDirty()) {
      exitEdit();
      return;
    }
    lockedRef.current = readOnly;
    editor.setEditable(!readOnly, false);
    // The toolbar and Save are gone, and the editor no longer takes focus.
    const active = document.activeElement;
    if (readOnly && !(active instanceof HTMLTextAreaElement) && (!active || active === document.body || containerRef.current?.contains(active))) copyRef.current?.focus();
  }, [readOnly, editor, isEditing, isDirty, exitEdit]);
  const locked = readOnly && isEditing;
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  useEffect(() => {
    if (copied !== "done") return;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copyDraft = async () => {
    setCopied(null);
    try {
      await navigator.clipboard.writeText(currentMarkdown());
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  };
  const lockedNote = "You can no longer edit this description. Your text wasn't saved: copy it before you leave.";
  useConfirmAnnouncement(locked ? lockedNote : null);

  const elsewhereNote = "Description changed elsewhere. Save replaces it; Cancel keeps theirs.";
  useConfirmAnnouncement(isEditing && changedElsewhere ? elsewhereNote : null);
  const restoredNote = restoredOverChange
    ? "Unsaved changes restored. This description changed elsewhere since; Save replaces that change."
    : "Unsaved changes restored";
  // The restored-draft note mounts with its text, so it is announced through the same standing
  // live region as the prompt rather than its own role="status" (#3128).
  useConfirmAnnouncement(isEditing && confirmingDiscard ? "Discard unsaved changes?" : isEditing && restoredDraft && !locked ? restoredNote : null);

  // Same as the editor's onBlur save, for a press outside the editor while the custom
  // color panel (which holds focus) is open: onBlur cannot fire then (#2097).
  const blurSave = () => {
    if (showActions || exitingRef.current) return;
    setConfirmingDiscard(false);
    submit(false);
  };

  // A parsed span may carry `rgb(r, g, b)`: normalize to hex so the swatch compare and the
  // custom panel seed see one form.
  const rawColor = (editor?.getAttributes("textStyle").color as string) ?? "";
  const currentColor = cssColorToHex(rawColor)?.toLowerCase() ?? rawColor;

  if (!isEditing) {
    return (
      // role="presentation": click-to-edit on the surface is a pointer shortcut; the
      // keyboard path is the pencil button below, which is a real tab stop that
      // enters edit mode on focus/Enter/Space (#1376).
      <div
        role="presentation"
        className={`group relative ${readOnly ? "" : "cursor-text"}`}
        // A click on an inline image's link opens the viewer (or a new tab): it is not a click-to-edit.
        onClick={readOnly ? undefined : (e) => { if (!(e.target as HTMLElement).closest("[data-inline-image] a")) enterEdit(); }}
      >
        {/* Pencil icon — visible on hover when editable, per design system pattern */}
        {!readOnly && (
          <button
            type="button"
            onClick={enterEdit}
            className="max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 inline-flex items-center justify-center absolute top-0 right-0 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition p-1 rounded text-fg-muted hover:text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            title="Edit description"
            aria-label="Edit description"
            tabIndex={0}
            onFocus={enterEdit}
          >
            <PencilIcon className="w-4 h-4" />
          </button>
        )}

        {/* Hover border signals editability */}
        <div
          className={`rounded-lg px-3 py-2 ${readOnly ? "" : "max-sm:pr-11"} border transition ${minHeight} ${
            readOnly
              ? "border-transparent"
              : "border-transparent group-hover:border-line-emphasis"
          }`}
        >
          {value.trim() ? (
            // prose prose-sm provides spacing/layout; explicit [&_el]: selectors
            // override colors — more reliable than prose-p:text-* modifiers across
            // Tailwind JIT scan contexts. rehypeRaw renders <span style="color:...">
            // from the Color extension.
            <div className={[
              "prose prose-sm max-w-none text-fg-secondary",
              "[&_h1]:text-fg [&_h1]:font-semibold",
              "[&_h2]:text-fg [&_h2]:font-semibold",
              "[&_h3]:text-fg [&_h3]:font-semibold",
              "[&_p]:text-fg-secondary [&_p]:leading-relaxed",
              "[&_strong]:text-fg",
              "[&_em]:text-fg-secondary",
              "[&_li]:text-fg-secondary",
              "[&_a]:text-info [&_a]:no-underline hover:[&_a]:underline",
              "[&_code]:text-fg [&_code]:bg-surface-hover [&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs",
              "[&_pre]:bg-sunken [&_pre]:border [&_pre]:border-line [&_pre]:rounded-lg",
              "[&_blockquote]:border-l-4 [&_blockquote]:border-line-strong [&_blockquote]:pl-4 [&_blockquote]:text-fg-tertiary",
              "[&_hr]:border-line",
            ].join(" ")}>
              <InlineImageContext.Provider value={imageContext}>
                <ReactMarkdown urlTransform={richUrlTransform} rehypePlugins={[rehypeRaw, [rehypeSanitize, SANITIZE_SCHEMA]]} components={demoMode ? DEMO_VIEW_COMPONENTS : VIEW_COMPONENTS}>{value}</ReactMarkdown>
              </InlineImageContext.Provider>
              {imageViewer}
            </div>
          ) : (
            !readOnly && (
              <span className="text-sm text-fg-muted italic">{placeholder}</span>
            )
          )}
        </div>
      </div>
    );
  }

  // Edit mode — containerRef wraps everything (toolbar + editor + actions) so
  // the blur-check correctly covers all child elements including Save/Cancel.
  return (
    <div ref={containerRef} className="flex flex-col gap-1">
      {/* Toolbar. The Markdown field (#3661) has none: its buttons act on the editor. */}
      {source === null && !locked && (
      <div className="flex items-center gap-0.5 px-1 py-0.5 bg-surface-hover rounded-t-lg border border-line-strong border-b-0 flex-wrap">
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleBold().run()}
          active={editor?.isActive("bold")}
          title="Bold (Ctrl+B)"
        >
          <strong>B</strong>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          active={editor?.isActive("italic")}
          title="Italic (Ctrl+I)"
        >
          <em>I</em>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleCode().run()}
          active={editor?.isActive("code")}
          title="Inline code"
        >
          {"</>"}
        </ToolbarButton>
        <div className="w-px h-4 bg-surface-active mx-0.5" />
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          active={editor?.isActive("bulletList")}
          title="Bullet list"
        >
          ≡
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          active={editor?.isActive("orderedList")}
          title="Numbered list"
        >
          1.
        </ToolbarButton>
        <div className="w-px h-4 bg-surface-active mx-0.5" />
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          active={editor?.isActive("heading", { level: 2 })}
          title="Heading"
        >
          H
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          active={editor?.isActive("blockquote")}
          title="Blockquote"
        >
          "
        </ToolbarButton>
        <div className="w-px h-4 bg-surface-active mx-0.5" />
        <ColorPicker
          editor={editor}
          containerRef={containerRef}
          onOutsideBlurSave={blurSave}
          currentColor={currentColor}
          onSelect={(color) => {
            if (color === "") {
              editor?.chain().focus().unsetColor().run();
            } else {
              editor?.chain().focus().setColor(color).run();
            }
          }}
        />
        {/* Link and Image (#3268): icon-only, the comment editor's pair. Neither shows on the demo,
            which refuses links and images in a description; Image also needs uploads on. */}
        {!demoMode && (
          <>
            <div className="w-px h-4 bg-surface-active mx-0.5" />
            <ToolbarButton onClick={() => setLinkOpen((o) => !o)} active={linkOpen} title="Insert link">
              <LinkIcon />
            </ToolbarButton>
            {onUploadImage && (
              <ToolbarButton onClick={() => fileInputRef.current?.click()} title="Insert image" action>
                <ImageIcon />
              </ToolbarButton>
            )}
            <ImageFileInput inputRef={fileInputRef} insertFiles={insertFiles} />
          </>
        )}
        {linkOpen && !demoMode && (
          <LinkAddressForm
            editor={editor}
            onClose={() => { setLinkOpen(false); editor?.commands.focus(); }}
            className="basis-full border-t border-line px-1 py-0.5"
          />
        )}
      </div>
      )}

      {/* Editor area.
          onKeyDown stopPropagation prevents board-level single-key shortcuts
          (e.g. "f" for filter) from firing while the user is typing here.
          Escape is intentionally excluded so it reaches useEscapeStack, where the
          edit-mode handler (priority 31) runs before the panel close (30): it cancels
          an unchanged draft, or asks before discarding a changed one (#3096). */}
      {source !== null ? (
        <div role="presentation" onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}>
          <MarkdownSourceField
            ref={sourceRef}
            value={source}
            onChange={editSource}
            members={members}
            ariaLabel="Description, as Markdown"
            removedIds={removedIds}
            insertFiles={insertFiles}
            readOnly={locked}
            caret={sourceCaretRef.current}
            noteClassName="pb-1"
            className={`${minHeight} bg-sunken border ${locked ? "border-line" : "border-info"} rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
          />
        </div>
      ) : (
      <EditorContent
        editor={editor}
        onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}
        className={[
          "w-full text-sm bg-sunken border px-3 py-2",
          locked ? "border-line rounded-lg" : "border-info rounded-b-lg",
          "outline-none",
          minHeight,
          "relative overflow-y-auto resize-y",
          // Base text color on the root tiptap element — prevents browser-default
          // black text from showing against the dark bg-sunken background
          "[&_.tiptap]:outline-none",
          "[&_.tiptap]:min-h-full",
          "[&_.tiptap]:text-fg-secondary",
          "[&_.tiptap]:caret-white",
          "[&_.tiptap_p]:text-fg-secondary [&_.tiptap_p]:leading-relaxed [&_.tiptap_p]:mb-2",
          "[&_.tiptap_h2]:text-fg [&_.tiptap_h2]:font-semibold [&_.tiptap_h2]:text-base [&_.tiptap_h2]:mb-1",
          "[&_.tiptap_h3]:text-fg [&_.tiptap_h3]:font-semibold [&_.tiptap_h3]:text-sm [&_.tiptap_h3]:mb-1",
          "[&_.tiptap_ul]:list-disc [&_.tiptap_ul]:pl-4 [&_.tiptap_ul]:mb-2 [&_.tiptap_ul_li]:text-fg-secondary",
          "[&_.tiptap_ol]:list-decimal [&_.tiptap_ol]:pl-4 [&_.tiptap_ol]:mb-2 [&_.tiptap_ol_li]:text-fg-secondary",
          "[&_.tiptap_code]:bg-surface-hover [&_.tiptap_code]:text-fg [&_.tiptap_code]:rounded [&_.tiptap_code]:px-1 [&_.tiptap_code]:text-xs",
          "[&_.tiptap_pre]:bg-surface [&_.tiptap_pre]:border [&_.tiptap_pre]:border-line [&_.tiptap_pre]:rounded [&_.tiptap_pre]:p-2 [&_.tiptap_pre]:mb-2",
          "[&_.tiptap_blockquote]:border-l-2 [&_.tiptap_blockquote]:border-line-strong [&_.tiptap_blockquote]:pl-3 [&_.tiptap_blockquote]:text-fg-tertiary [&_.tiptap_blockquote]:mb-2",
          "[&_.tiptap_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)] [&_.tiptap_.is-editor-empty:first-child::before]:text-fg-muted [&_.tiptap_.is-editor-empty:first-child::before]:italic [&_.tiptap_.is-editor-empty:first-child::before]:float-left [&_.tiptap_.is-editor-empty:first-child::before]:pointer-events-none",
          // Mention chips in the editor
          "[&_.mention]:bg-info/20 [&_.mention]:text-info-on-tint [&_.mention]:rounded [&_.mention]:px-1 [&_.mention]:font-medium",
        ].join(" ")}
      />
      )}

      {/* Save / Cancel — only shown when showActions is true.
          onMouseDown with preventDefault keeps editor focus so we can read the
          final content via getMarkdown() before the blur event fires. */}
      {confirmingDiscard && (
        // mousedown preventDefault: a press on the prompt's text must not move focus out of
        // the editor's container. Without showActions, focus leaving it saves, as elsewhere.
        <div
          ref={promptRef}
          role="presentation"
          className="pt-1"
          onMouseDown={(e) => e.preventDefault()}
          onBlur={(e) => { if (!containerRef.current?.contains(e.relatedTarget as Node | null)) blurSave(); }}
        >
          <InlineConfirm
            message="Discard unsaved changes?"
            actionLabel="Discard"
            // "Keep editing", not "Cancel" (#3128): the prompt now answers a close, a tab or a card
            // swap too, where "Cancel" would sit beside the editor's own Cancel, which discards.
            cancelLabel={locked ? "Keep text" : "Keep editing"}
            onConfirm={discard}
            onCancel={keepEditing}
          />
        </div>
      )}

      {askedName && !confirmingDiscard && !locked && (
        // mousedown preventDefault: a press on the prompt's text must not move focus out of the editor's container.
        <div key={askRemove[0].id} role="presentation" className="pt-1" onMouseDown={(e) => e.preventDefault()}>
          <InlineConfirm
            message={<>Also remove the file from Links and files?<span className="block text-xs text-fg-muted break-words">{askedName}</span></>}
            actionLabel="Remove file"
            cancelLabel="Keep file"
            onConfirm={removeFile}
            onCancel={keepFile}
          />
        </div>
      )}

      <p role="status" data-testid="description-paste-note" className={pasteNote && !locked ? "pt-1 text-xs text-fg-secondary" : "sr-only"}>
        {locked ? null : pasteNote}
      </p>

      {/* Always mounted, so a failure is announced (#3453). */}
      <p role="alert" data-testid="description-save-error" className={saveError && !locked ? "pt-1 text-xs text-danger break-words" : "sr-only"}>
        {saveError && !locked ? `${saveError} Your text is kept here.` : null}
      </p>

      {locked && !confirmingDiscard && (
        <div className="flex flex-wrap justify-end items-center gap-3 pt-1">
          <p className="mr-auto text-xs text-warning-on-tint" data-testid="description-locked">{lockedNote}</p>
          <span role="status" className={copied ? "text-xs text-fg-secondary" : "sr-only"}>
            {copied === "done" ? "Copied" : copied === "failed" ? "Couldn't copy. Select the text and copy it instead." : null}
          </span>
          <button type="button" onClick={handleCancel} className={SECONDARY_BUTTON}>Discard text</button>
          <button ref={copyRef} type="button" onClick={() => void copyDraft()} className={`${PRIMARY_BUTTON} hover:bg-button-primary-hover`}>Copy text</button>
        </div>
      )}

      {showActions && !locked && !confirmingDiscard && (
        <div className="flex justify-end items-center gap-3 pt-1">
          {changedElsewhere && <p className="mr-auto text-xs text-warning-on-tint">{elsewhereNote}</p>}
          {restoredDraft && !changedElsewhere && (
            // #3128: the draft came back from an exit that could not ask (browser Back).
            <p className="mr-auto text-xs text-fg-secondary" data-testid="description-draft-restored">{restoredNote}</p>
          )}
          <button
            type="button"
            onMouseDown={(e) => { e.preventDefault(); handleCancel(); }}
            // Keyboard activation fires click with detail 0; a mouse click already
            // acted on mousedown, so detail > 0 must not run it a second time.
            onClick={(e) => { if (e.detail === 0) handleCancel(); }}
            disabled={saving}
            className={`${SECONDARY_BUTTON} disabled:opacity-40`}
          >
            Cancel
          </button>
          <button
            type="button"
            onMouseDown={(e) => { e.preventDefault(); submit(); }}
            onClick={(e) => { if (e.detail === 0) submit(); }}
            aria-disabled={saving || undefined}
            className={`${PRIMARY_BUTTON} ${saving ? "opacity-40 cursor-not-allowed" : "hover:bg-button-primary-hover"}`}
          >
            {saveError ? "Try again" : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}

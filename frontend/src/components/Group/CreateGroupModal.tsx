import { errorFieldProps } from "../../utils/fieldError";
import { useCallback, useMemo, useState, useRef } from "react";
import { createGroup } from "../../api/groups";
import type { Group } from "../../types";
import ModalWrapper from "../shared/ModalWrapper";
import { isImeComposing } from "../../utils/imeComposition";
import { CheckIcon } from "../Common/StatusIcons";
import { useShellNavData } from "../../contexts/ShellNavContext";
import { createParentReason, groupLevel, levelLabel, pathWithSelf, MAX_GROUP_LEVEL } from "../../utils/groupParents";
import GroupParentPicker from "./GroupParentPicker";

const DESCRIPTION_MAX = 500;
const DESCRIPTION_WARN = 450;
/** #3460: the centered panel (640px and wider) never outgrows a short screen; the body scrolls between the header and
 *  footer. Below 640px the bottom sheet's own 90dvh cap wins. */
const PANEL_CAP = "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]";

interface Props {
  /** The parent the picker starts on, when the viewer may place a group under it; otherwise Top level. */
  parentGroup?: Group;
  onCreated: (group: Group) => void;
  onClose: () => void;
  /** Where focus goes on close if the opener is gone (ModalWrapper `restoreFocusTo`). */
  restoreFocusTo?: () => HTMLElement | null;
}

type Phase = "creating" | "post-creation";

export default function CreateGroupModal({ parentGroup, onCreated, onClose, restoreFocusTo }: Props) {
  const [phase, setPhase] = useState<Phase>("creating");
  const [createdGroup, setCreatedGroup] = useState<Group | null>(null);
  const [createdSubgroups, setCreatedSubgroups] = useState<Group[]>([]);

  // --- Creating phase state ---
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The picker reads the shell's full group list; a parent handed in by the opener is merged in so it is always listed.
  const { groups: shellGroups } = useShellNavData();
  const groups = useMemo(
    () => (parentGroup && !shellGroups.some((g) => g.id === parentGroup.id) ? [...shellGroups, parentGroup] : shellGroups),
    [shellGroups, parentGroup],
  );
  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const disabledReason = useCallback((g: Group) => createParentReason(g, byId), [byId]);
  const [parentId, setParentId] = useState<number | null>(
    parentGroup && createParentReason(byId.get(parentGroup.id) ?? parentGroup, byId) === null ? parentGroup.id : null,
  );
  const parent = parentId !== null ? byId.get(parentId) ?? null : null;
  const inputRef = useRef<HTMLInputElement>(null);
  // A field is marked only when the message is about the name (#3381).
  const [nameInvalid, setNameInvalid] = useState(false);
  const [subgroupNameInvalid, setSubgroupNameInvalid] = useState(false);

  // --- Post-creation phase state ---
  const [subgroupName, setSubgroupName] = useState("");
  const [subgroupSaving, setSubgroupSaving] = useState(false);
  const [subgroupError, setSubgroupError] = useState<string | null>(null);
  const subgroupInputRef = useRef<HTMLInputElement>(null);

  const handleCreate = async () => {
    if (!name.trim() || saving || description.length > DESCRIPTION_MAX) return;
    setSaving(true);
    setError(null);
    setNameInvalid(false);
    try {
      const group = await createGroup({
        name: name.trim(),
        description: description.trimEnd() || undefined,
        parent: parentId,
      });
      onCreated(group);
      // Transition to post-creation state so the user can add subgroups
      // (or sub-subgroups when parentGroup is set) in one flow.
      setCreatedGroup(group);
      setPhase("post-creation");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string; parent?: string[]; name?: string[] } } })?.response?.data;
      setError(detail?.detail ?? detail?.parent?.[0] ?? detail?.name?.[0] ?? "Failed to create group.");
      setNameInvalid(Boolean(!detail?.detail && !detail?.parent?.[0] && detail?.name?.[0]));
    } finally {
      setSaving(false);
    }
  };

  const handleAddSubgroup = async () => {
    if (!subgroupName.trim() || !createdGroup || subgroupSaving) return;
    // #3460: "+ Add" disables itself while saving, which would drop focus. The input only goes
    // read-only, so focus moved here stays through the request.
    subgroupInputRef.current?.focus();
    setSubgroupSaving(true);
    setSubgroupError(null);
    setSubgroupNameInvalid(false);
    try {
      const subgroup = await createGroup({
        name: subgroupName.trim(),
        parent: createdGroup.id,
      });
      onCreated(subgroup);
      setCreatedSubgroups((prev) => [...prev, subgroup]);
      setSubgroupName("");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string; parent?: string[]; name?: string[] } } })?.response?.data;
      setSubgroupError(detail?.detail ?? detail?.parent?.[0] ?? detail?.name?.[0] ?? "Failed to create subgroup.");
      setSubgroupNameInvalid(Boolean(!detail?.detail && !detail?.parent?.[0] && detail?.name?.[0]));
    } finally {
      setSubgroupSaving(false);
    }
  };

  const descriptionCountColor =
    description.length > DESCRIPTION_MAX
      ? "text-danger"
      : description.length >= DESCRIPTION_WARN
        ? "text-warning"
        : "text-fg-muted";

  // --- Post-creation phase ---
  // Build ancestor breadcrumb for the post-creation state so the user
  // knows exactly where in the hierarchy subgroups will be created.
  const breadcrumbParts: { id: number; name: string }[] = [];
  if (parent) {
    // A parent the list cannot walk (not loaded) still carries its own ancestors.
    if (parent.parent !== null && !byId.has(parent.parent) && parent.ancestors) breadcrumbParts.push(...parent.ancestors);
    breadcrumbParts.push(...pathWithSelf(parent, byId).map((g) => ({ id: g.id, name: g.name })));
  }
  if (createdGroup) {
    breadcrumbParts.push({ id: createdGroup.id, name: createdGroup.name });
  }

  if (phase === "post-creation" && createdGroup) {
    return (
      <ModalWrapper
        restoreFocusTo={restoreFocusTo}
        open={true}
        onClose={onClose}
        title={`${createdGroup.name} created`}
        maxWidth="max-w-sm"
        placement="bottom"
        noPadding
        panelClassName={PANEL_CAP}
      >
        <div className="flex flex-col gap-3 px-6 pb-4 relative min-h-0 overflow-y-auto max-sm:px-4">
          {breadcrumbParts.length > 1 && (
            <nav aria-label="Group breadcrumb" className="flex flex-wrap items-center">
              {breadcrumbParts.map((part, i) => (
                <span key={part.id} className="flex items-center">
                  {i > 0 && <span className="text-fg-faint mx-1.5 select-none" aria-hidden="true">/</span>}
                  <span
                    className={`text-sm max-w-[12rem] break-words ${i === breadcrumbParts.length - 1 ? "text-fg font-medium" : "text-fg-tertiary"}`}
                    title={part.name}
                  >
                    {part.name}
                  </span>
                </span>
              ))}
            </nav>
          )}
          <div>
            <label htmlFor="create-subgroup-name" className="block text-xs font-medium text-fg-tertiary uppercase tracking-wide mb-1.5">
              Add Subgroups
            </label>
            <div className="flex items-center gap-2">
              <input
                id="create-subgroup-name"
                ref={subgroupInputRef}
                autoFocus
                value={subgroupName}
                onChange={(e) => { setSubgroupName(e.target.value); setSubgroupError(null); }}
                {...errorFieldProps(subgroupNameInvalid ? subgroupError : null, "create-subgroup-error")}
                onKeyDown={(e) => {
                  // void: handleAddSubgroup already catches its own rejection
                  // and surfaces it via subgroupError.
                  if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); void handleAddSubgroup(); }
                }}
                placeholder="Subgroup name"
                readOnly={subgroupSaving}
                aria-disabled={subgroupSaving || undefined}
                className="flex-1 min-w-0 bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted transition read-only:text-fg-muted"
              />
              <button
                onClick={handleAddSubgroup}
                disabled={!subgroupName.trim() || subgroupSaving}
                className="text-sm font-medium bg-button-primary text-on-primary px-3 py-1.5 rounded hover:bg-button-primary-hover disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis whitespace-nowrap"
              >
                {subgroupSaving ? "Adding…" : "+ Add"}
              </button>
            </div>
          </div>
          <p id="create-subgroup-error" role="alert" className="text-xs min-h-4 break-words">
            {subgroupError && <span className="text-danger">{subgroupError}</span>}
          </p>
          {createdSubgroups.length > 0 && (
            <div className="relative max-h-40 shrink-0 overflow-y-auto">
              {createdSubgroups.map((sg, i) => (
                <div
                  key={sg.id}
                  className={`flex items-center gap-2 py-2 px-3 text-sm text-fg-secondary${i < createdSubgroups.length - 1 ? " border-b border-line" : ""}`}
                >
                  <span className="shrink-0 text-success"><CheckIcon size={12} /></span>
                  <span className="min-w-0 break-words">{sg.name}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-3 px-6 py-4 max-sm:px-4 border-t border-line">
          <button
            onClick={onClose}
            className="text-sm font-medium bg-button-primary text-on-primary px-4 py-1.5 rounded hover:bg-button-primary-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Done
          </button>
        </div>
      </ModalWrapper>
    );
  }

  // --- Creating phase ---
  const level = parent ? groupLevel(parent, byId) + 1 : 1;
  const previewPath = parent ? pathWithSelf(parent, byId) : [];
  const label = "block text-sm font-medium text-fg mb-1.5";
  const field = "w-full bg-surface border border-line rounded-md px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis placeholder-fg-muted transition";

  return (
    <ModalWrapper
      restoreFocusTo={restoreFocusTo}
      open={true}
      onClose={onClose}
      title="New group"
      subtitle="Groups hold boards and people. Members of the parent get access automatically."
      maxWidth="max-w-[600px]"
      placement="bottom"
      noPadding
      panelClassName={PANEL_CAP}
    >
      <div className="flex flex-col gap-4 px-6 py-4 relative min-h-0 overflow-y-auto max-sm:px-4">
        <div>
          <label htmlFor="create-group-name" className={label}>Name</label>
          <input
            id="create-group-name"
            ref={inputRef}
            autoFocus
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            {...errorFieldProps(nameInvalid ? error : null, "create-group-error")}
            onKeyDown={(e) => {
              // void: handleCreate already catches its own rejection and
              // surfaces it via `error`.
              if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); void handleCreate(); }
            }}
            placeholder={parent ? "e.g. Backend" : "e.g. Engineering"}
            className={field}
          />
        </div>
        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="create-group-description" className={label}>Description <span className="font-normal text-fg-muted">(optional)</span></label>
            <span className={`text-xs ${descriptionCountColor}`}>{description.length}/{DESCRIPTION_MAX}</span>
          </div>
          <textarea
            id="create-group-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What is this group for?"
            className={`${field} resize-none`}
          />
        </div>
        <div>
          <span className={label}>Parent group</span>
          <GroupParentPicker groups={groups} value={parentId} onChange={setParentId} disabledReason={disabledReason} label="Parent group" />
          <p className="text-xs text-fg-tertiary mt-1.5">Defaults to the group you selected, if any. Grayed-out groups say why you can&rsquo;t pick them.</p>
          <div className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-fg-secondary">
            <span>Will be created at</span>
            {(previewPath.length ? previewPath.map((g) => g.name) : ["Top level"]).map((segment, i) => (
              <span key={i} className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
                <span aria-hidden="true" className="text-fg-tertiary">&rsaquo;</span>
                <span className="min-w-0 break-words">{segment}</span>
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
              <span aria-hidden="true" className="text-fg-tertiary">&rsaquo;</span>
              <span className="font-semibold text-fg min-w-0 break-words">{name.trim() || "Untitled group"}</span>
            </span>
            <span role="status" className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${level >= MAX_GROUP_LEVEL ? "bg-warning/20 text-warning-on-tint" : "bg-info/20 text-info-on-tint"}`}>
              {levelLabel(level)}
            </span>
          </div>
        </div>
      </div>
      {/* #3460: outside the scrolling body, so a failed create is in view. The live region stays mounted
          but takes no room until there is a message. */}
      <div className="border-t border-line px-6 py-4 max-sm:px-4">
        <p id="create-group-error" className={`text-xs break-words ${error ? "mb-3" : ""}`} role="alert">
          {error && <span className="text-danger">{error}</span>}
        </p>
        <div className="flex items-center justify-end gap-3">
        <button onClick={onClose} className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
        <button
          onClick={handleCreate}
          disabled={!name.trim() || saving || description.length > DESCRIPTION_MAX}
          className="text-sm font-medium bg-button-primary text-on-primary px-4 py-1.5 rounded hover:bg-button-primary-hover disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {saving ? "Creating…" : "Create group"}
        </button>
        </div>
      </div>
    </ModalWrapper>
  );
}

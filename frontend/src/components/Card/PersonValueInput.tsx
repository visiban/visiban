import type { FieldDefinitionShape } from "../../types";
import { userDisplayName } from "../../types";
import { usePeople } from "../../contexts/PeopleContext";
import { FORMER_MEMBER, pickerPeople } from "../../utils/people";
import Avatar from "../Common/Avatar";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";

interface Props {
  definition: FieldDefinitionShape;
  /** The stored user id as a decimal string; `""` or undefined for none. */
  value: string | undefined;
  /** `""` clears. Return the save promise on an autosave surface. */
  onCommit: (value: string) => void | Promise<void>;
  disabled?: boolean;
  /** Above the surrounding panel or modal, so Escape closes only this menu. */
  escapePriority?: number;
  ariaDescribedBy?: string;
  /** Draw a dashed border while empty (#2570 field set blocks). */
  dashedWhenEmpty?: boolean;
}

/** The value editor for a `person` custom field (#1392): one board person, or nobody. */
export default function PersonValueInput({ definition, value, onCommit, disabled, escapePriority = 39, ariaDescribedBy, dashedWhenEmpty = false }: Props) {
  const people = usePeople();
  const stored = value ?? "";
  const options = pickerPeople(people).map((user) => ({
    value: String(user.id),
    label: user.id === people.currentUserId ? `${userDisplayName(user)} (you)` : userDisplayName(user),
    leading: <Avatar user={user} size="xs" />,
    description: undefined as string | undefined,
  }));
  // A stored value that is not a board person stays selected. Choosing it again repeats the stored
  // value, which the server accepts.
  if (stored !== "" && !people.byId.has(stored)) {
    options.push({ value: stored, label: FORMER_MEMBER, leading: <Avatar user={null} size="xs" />, description: "No longer on this board" });
  }
  const selected = stored === "" ? null : stored;
  const current = options.find((o) => o.value === selected);

  const commit = (next: string) => {
    // A failed save is reported by the surface (indicator and rollback), which keeps the stored value.
    void Promise.resolve(onCommit(next)).catch(() => {});
  };

  const dropdown = (
    <SingleSelectDropdown
      label="Choose a person"
      ariaLabel={definition.name}
      searchLabel={`Search people for ${definition.name}`}
      emptyText="No matching people"
      options={options}
      selected={selected}
      // Picking the selected row reports null; it is not a clear, so nothing is sent.
      onChange={(next) => { if (next !== null) commit(next); }}
      menuActions={selected === null ? undefined : [{ key: "clear", label: "Clear", onSelect: () => commit("") }]}
      portalMenu
      optionRole="menuitemradio"
      className={`w-full justify-between [@media(pointer:coarse)]:min-h-11 ${dashedWhenEmpty && selected === null ? "border-dashed" : ""}`}
      labelClassName="truncate min-w-0 flex-1"
      triggerPrefix={current?.leading}
      triggerTitle={current?.label}
      escapePriority={escapePriority}
      ariaDescribedBy={ariaDescribedBy}
    />
  );
  // The shared dropdown has no disabled state; a disabled fieldset disables its trigger.
  return disabled ? <fieldset disabled className="min-w-0 opacity-40">{dropdown}</fieldset> : dropdown;
}

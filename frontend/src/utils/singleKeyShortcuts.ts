import { useSyncExternalStore } from "react";

/**
 * The "Single-key shortcuts" setting (#3615, WCAG 2.1.4 Character Key Shortcuts). On by default. Off, no plain
 * letter, digit or punctuation key runs a command anywhere, so dictated words and stray presses do nothing.
 *
 * Kept per browser (localStorage, like the other `user:prefs:*` keys), not on the account: it follows the input
 * method in use on this device (speech input here, a keyboard there), and it must apply from the first key press,
 * before the signed-in user has loaded.
 */
const STORAGE_KEY = "user:prefs:single-key-shortcuts";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function load(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

let enabled = load();

// Another tab changed it (a null key is localStorage.clear()).
window.addEventListener("storage", (e) => {
  if (e.key !== null && e.key !== STORAGE_KEY) return;
  enabled = load();
  emit();
});

export function setSingleKeyShortcuts(on: boolean): void {
  enabled = on;
  try {
    if (on) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, "off");
  } catch {
    // localStorage unavailable (private browsing, quota exceeded): the choice lasts for this visit only
  }
  emit();
}

/**
 * True when the setting is off and `e` is a single-character shortcut: a printable key without Ctrl, ⌘ or Alt
 * (Shift alone still types a character, so Shift+A counts). Every handler that acts on such a key returns early on
 * this. Space, Enter, Escape, arrows and other named keys are never blocked: they operate the focused control.
 */
export function singleKeyShortcutBlocked(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return !enabled && e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
}

/** The setting, for hints: a tooltip, menu row or `aria-keyshortcuts` never names a key that is off. */
export function useSingleKeyShortcuts(): boolean {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => enabled,
  );
}

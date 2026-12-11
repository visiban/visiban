import { LockIcon, type StatusIconSize } from "../Common/StatusIcons";

/** Decorative lock for a linked card on a board the viewer can't open (#1104); the shared padlock since #3021. */
export default function LockGlyph({ className = "", size = 12 }: { className?: string; size?: StatusIconSize }) {
  return <LockIcon size={size} className={className} />;
}

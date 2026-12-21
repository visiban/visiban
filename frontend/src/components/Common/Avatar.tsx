import { getInitials } from "./avatarText";
import type { AvatarUser } from "./avatarText";

const PALETTE = [
  "bg-palette-teal",
  "bg-warning-bg",
  "bg-palette-violet",
  "bg-palette-rose",
  "bg-primary",
  "bg-palette-emerald",
  "bg-warning-bg",
  "bg-palette-cyan",
];

function hashUsername(username: string): number {
  let hash = 0;
  for (let i = 0; i < username.length; i++) {
    hash = (hash * 31 + username.charCodeAt(i)) >>> 0;
  }
  return hash;
}


const SIZE_CLASSES = {
  xs: "w-5 h-5 text-xs",
  // #3317: the Compact card's owner, 18 px so the one-line row stays 26 px at Dense; same text size as xs, one initial.
  card: "w-[18px] h-[18px] text-xs",
  sm: "w-6 h-6 text-xs",
  trigger: "w-7 h-7 text-xs",
  md: "w-8 h-8 text-sm",
  lg: "w-10 h-10 text-base",
};

interface Props {
  user: AvatarUser | null | undefined;
  size?: keyof typeof SIZE_CLASSES;
  className?: string;
}

export default function Avatar({ user, size = "md", className = "" }: Props) {
  const sizeClass = SIZE_CLASSES[size];
  const base = `rounded-full flex items-center justify-center overflow-hidden shrink-0 font-medium ${sizeClass} ${className}`;

  if (!user) {
    return <div className={`${base} bg-fg-muted text-surface`}>?</div>;
  }

  if (user.avatar_url) {
    return (
      <img
        src={user.avatar_url}
        alt={user.display_name ?? user.username ?? ""}
        className={`${base} object-cover`}
      />
    );
  }

  // Two letters at 12 px measure about 21-24 px, which clips in the 18 px `card` circle (#3317), so that size shows one.
  const initials = size === "card" ? Array.from(getInitials(user))[0] ?? "" : getInitials(user);
  const colorClass = PALETTE[hashUsername(user.username ?? "") % PALETTE.length];
  const displayName = user.display_name?.trim() || `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim() || user.username;
  return (
    <div className={`${base} ${colorClass} text-on-primary`} title={displayName}>
      {initials}
    </div>
  );
}

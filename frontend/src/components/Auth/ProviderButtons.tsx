import { PROVIDER_META, ProviderIcon, providerLabel } from "../Common/ProviderIcons";
import { enabledProviders, type AuthProviders, type ProviderId } from "./providers";

// min-h, not h: a long SSO name wraps and the button grows with it.
const CLASSES =
  "flex w-full items-center justify-center gap-3 min-h-9 max-sm:min-h-12 px-4 py-1.5 [overflow-wrap:anywhere] rounded text-sm font-medium transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

/**
 * "Continue with <provider>" buttons for the providers this instance turned on, in the brand
 * styling of #1328 (PROVIDER_META), or for the one in `only`. While `pendingId` is being opened
 * every button is `aria-disabled`, never `disabled`, so the pressed one keeps focus; `onSelect`
 * must ignore a press meanwhile (useProviderStart does).
 */
export default function ProviderButtons({ providers, only, pendingId, onSelect }: {
  providers: AuthProviders | null;
  only?: ProviderId;
  pendingId: ProviderId | null;
  onSelect: (id: ProviderId) => void;
}) {
  const ids = only ? [only] : enabledProviders(providers);
  if (ids.length === 0) return null;
  const nameOf = (id: ProviderId) => providerLabel(id, providers?.oidc_name);
  return (
    <div className="flex flex-col gap-2">
      {ids.map((id) => {
        const pending = pendingId === id;
        const state = pending ? "cursor-progress" : pendingId ? "opacity-40 cursor-not-allowed" : "";
        // No hover fill while a start is pending: the buttons don't act.
        const brand = pendingId
          ? PROVIDER_META[id].buttonClassName.split(" ").filter((c) => !c.includes("hover:bg-")).join(" ")
          : PROVIDER_META[id].buttonClassName;
        return (
          <button
            key={id}
            type="button"
            aria-disabled={pendingId ? true : undefined}
            onClick={() => onSelect(id)}
            className={`${CLASSES} ${brand} ${state}`}
          >
            {id === "oidc" && !only ? null : <ProviderIcon id={id} className="w-5 h-5 shrink-0" />}
            <span className="min-w-0">{pending ? `Opening ${nameOf(id)}…` : `Continue with ${nameOf(id)}`}</span>
          </button>
        );
      })}
      <p role="status" className="sr-only">{pendingId ? `Opening ${nameOf(pendingId)}…` : ""}</p>
    </div>
  );
}

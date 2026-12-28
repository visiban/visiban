// The validation message shared by the column "Stale after" field and the Rules & limits table (#3060, canvas artboard 6):
// icon plus red edge plus text, so the message is never color alone.
export default function StaleFieldError({ id, children, className = "" }: { id: string; children: React.ReactNode; className?: string }) {
  return (
    <p id={id} role="alert" className={`flex items-start gap-1.5 text-xs text-danger ${className}`.trim()}>
      <svg aria-hidden="true" className="w-3.5 h-3.5 shrink-0 mt-px" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.75v3.5M8 10.75v.01" /></svg>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

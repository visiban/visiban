/**
 * Loading placeholder rows for one of the fetched card-detail sections
 * (#1914, frame 6), sized like that section's rows. Decorative: the body's
 * aria-busy and the one-time status line announce the load (Time per stage
 * carries its own aria-busy). The pulse stops under reduced motion.
 */
export default function SectionSkeleton({ rows, testId }: { rows: number; testId: string }) {
  return (
    <div aria-hidden="true" data-testid={testId} className="flex flex-col gap-1.5 mb-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-7 rounded bg-surface-active animate-pulse motion-reduce:animate-none" style={{ width: `${90 - i * 20}%` }} />
      ))}
    </div>
  );
}

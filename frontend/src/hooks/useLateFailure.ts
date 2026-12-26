import { useMountedRef } from "./useMountedRef";

/**
 * An editor's save, with one addition: a failure that arrives after the editor has unmounted goes to `onLateFailure`.
 * The editor's own error line is gone by then, while the surface around it may still be open and able to say so
 * (#3508). An editor that is still mounted reports the failure itself, so `onLateFailure` is not called.
 * Without `onLateFailure` the save is returned as it is.
 */
export function useLateFailure<A extends unknown[], R>(
  save: (...args: A) => Promise<R>,
  onLateFailure: ((err: unknown) => void) | undefined,
): (...args: A) => Promise<R> {
  const mounted = useMountedRef();
  if (!onLateFailure) return save;
  return (...args: A) => {
    const saving = save(...args);
    void saving.catch((err: unknown) => { if (!mounted.current) onLateFailure(err); });
    return saving;
  };
}

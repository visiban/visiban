/**
 * Ties a form field to its error slot (#3381): spread onto the field, with
 * `errorId` on the slot. The slot itself stays mounted with `role="alert"`, so
 * the message is announced; this makes it reachable from the field afterwards.
 */
export function errorFieldProps(error: unknown, errorId: string) {
  return error
    ? ({ "aria-invalid": true, "aria-describedby": errorId } as const)
    : {};
}

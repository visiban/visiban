import { useEffect, useRef, type RefObject } from "react";

/** True while the component is mounted: a save that settles later has no inline place left to report to (#3508). */
export function useMountedRef(): RefObject<boolean> {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

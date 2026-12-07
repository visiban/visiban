import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import type { KeyboardSensorOptions, MouseSensorOptions, SensorDescriptor, TouchSensorOptions } from "@dnd-kit/core";
import { useMemo } from "react";

/**
 * Turns a sensor off without removing it (#2963). DndContext passes its `sensors` into a
 * `useEffect` dependency array, so swapping the list for an empty one (2 entries vs 0) made
 * React warn that the array changed size. Every sensor here stays in the list and reads
 * `disabled` from its own options at activation time instead: a disabled sensor's activator
 * declines the gesture, so nothing starts a drag, and the list keeps the same length.
 */
export interface DragGate { disabled?: boolean }

type AnyActivator = { handler: (...args: never[]) => boolean | undefined };

/** Wraps a sensor's activators so each declines while the sensor's options say `disabled`. */
export function gateActivators<A extends AnyActivator>(activators: readonly A[] | undefined): A[] {
  // `?? []`: test files that mock @dnd-kit/core stub the sensor classes without activators.
  return (activators ?? []).map((activator) => ({
    ...activator,
    handler: ((...args: Parameters<A["handler"]>) =>
      !(args[1] as DragGate | undefined)?.disabled && activator.handler(...args)) as A["handler"],
  }));
}

/** True when every sensor in a `useDragSensors` list is turned off: what "drag is off" means. */
export function dragSensorsDisabled(sensors: readonly SensorDescriptor<object>[]): boolean {
  return sensors.every((s) => (s.options as DragGate | undefined)?.disabled === true);
}

/**
 * MouseSensor that only starts on the primary (left) button. Stock MouseSensor
 * rejects only right-click, so a middle-button press would start a drag and
 * fight middle-click autoscroll; the PointerSensor it replaced (#1287)
 * accepted only the primary button, and this keeps that behavior.
 */
export class PrimaryButtonMouseSensor extends MouseSensor {
  static activators = gateActivators((MouseSensor.activators ?? []).map((activator) => ({
    ...activator,
    handler: (...args: Parameters<typeof activator.handler>) =>
      (args[0].nativeEvent as MouseEvent).button === 0 && activator.handler(...args),
  })));
}

/** TouchSensor that honors `disabled` (#2963). */
export class GatedTouchSensor extends TouchSensor {
  static activators = gateActivators(TouchSensor.activators);
}

/** KeyboardSensor that honors `disabled` (#2963). */
export class GatedKeyboardSensor extends KeyboardSensor {
  static activators = gateActivators(KeyboardSensor.activators);
}

/**
 * Mouse drags start after 5px of movement so a plain click on a card still
 * opens it instead of starting a drag.
 */
export const MOUSE_ACTIVATION = { distance: 5 } as const;

/**
 * Touch drags start on press-and-hold (#1287). A distance constraint cannot
 * work on touch: the board scrolls on both axes, so the browser claims the
 * first few pixels of finger movement as a pan and cancels the pointer before
 * any threshold is reached. A 250ms hold lets a quick swipe keep scrolling
 * while a long press picks the card up. `tolerance` is how far the finger may
 * drift during the hold before the gesture is treated as a scroll instead.
 */
export const TOUCH_ACTIVATION = { delay: 250, tolerance: 5 } as const;

/**
 * Drag sensors for every DndContext in the app.
 *
 * Deliberately MouseSensor + TouchSensor rather than PointerSensor: pointer
 * events report touch as pointers too, so a PointerSensor alongside a
 * TouchSensor would race it for the same gesture. dnd-kit recommends this
 * split whenever touch and mouse need different activation constraints.
 *
 * `keyboard` adds dnd-kit's KeyboardSensor. It is opt-in because the board
 * grid has never had keyboard dragging (cards move from the keyboard through
 * the card-detail Move popover), while the Board Settings field lists relied
 * on DndContext's default sensors, which include it.
 *
 * `sortable` (only meaningful with `keyboard`) swaps the sensor's default
 * coordinate getter, which moves the dragged item a fixed ~25px per arrow
 * press, for dnd-kit's `sortableKeyboardCoordinates`, which moves it to the
 * neighboring item (#1739). Off by default so no other caller changes.
 *
 * `enabled: false` turns drag off while keeping every sensor in the list (#2963, see
 * `DragGate`). It only stops a new drag from starting: one already in progress runs to its
 * drop, so a caller that must refuse that drop checks its own gate at drop time (#2325).
 */
export function useDragSensors({ keyboard = false, sortable = false, enabled = true }: { keyboard?: boolean; sortable?: boolean; enabled?: boolean } = {}) {
  const disabled = !enabled;
  // Memoized so the list keeps its identity across renders, not only its length.
  const mouseOptions = useMemo<MouseSensorOptions & DragGate>(() => ({ activationConstraint: MOUSE_ACTIVATION, disabled }), [disabled]);
  const touchOptions = useMemo<TouchSensorOptions & DragGate>(() => ({ activationConstraint: TOUCH_ACTIVATION, disabled }), [disabled]);
  const keyOptions = useMemo<KeyboardSensorOptions & DragGate>(
    () => (sortable ? { coordinateGetter: sortableKeyboardCoordinates, disabled } : { disabled }),
    [sortable, disabled],
  );
  const mouse = useSensor(PrimaryButtonMouseSensor, mouseOptions);
  const touch = useSensor(GatedTouchSensor, touchOptions);
  const keys = useSensor(GatedKeyboardSensor, keyOptions);
  // useSensors drops null entries, so this is safe to vary per call site.
  return useSensors(mouse, touch, keyboard ? keys : null);
}

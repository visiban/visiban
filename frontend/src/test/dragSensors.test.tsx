/**
 * useDragSensors (#1287) against the real @dnd-kit DndContext — no mocking of
 * the dnd library. This file covers the activation constraints that decide
 * whether a gesture is a drag at all, and that a drag reports its drop target.
 * A card moving between columns in the real board is covered end to end in
 * e2e/board.spec.ts.
 *
 * jsdom notes:
 *   - TouchSensor attaches touchmove/touchend to the touched element itself
 *     (touch events keep targeting the original element), so move/end are
 *     dispatched on the card, not on document.
 *   - jsdom has TouchEvent but no Touch constructor, so `touches` and
 *     `changedTouches` are defined directly on each event instance.
 *   - MouseSensor attaches mousemove/mouseup to document.
 *   - The touch hold uses real timers: dnd-kit's delay is a plain setTimeout,
 *     and faking timers also fakes requestAnimationFrame, which dnd-kit uses
 *     while a drag is active.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, act, renderHook } from '@testing-library/react'
import { DndContext, KeyboardSensor, TouchSensor, closestCenter, useDraggable, useDroppable, useSensors } from '@dnd-kit/core'
import type { DragEndEvent } from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { GatedKeyboardSensor, GatedTouchSensor, MOUSE_ACTIVATION, PrimaryButtonMouseSensor, TOUCH_ACTIVATION, dragSensorsDisabled, gateActivators, useDragSensors } from '../hooks/useDragSensors'

const COL_B: DOMRect = Object.assign(
  { left: 300, top: 0, right: 500, bottom: 300, width: 200, height: 300, x: 300, y: 0 },
  { toJSON: () => ({}) },
) as DOMRect

function DroppableColumn({ id, rect }: { id: string; rect: DOMRect }) {
  const { setNodeRef } = useDroppable({ id })
  return (
    <div
      ref={(el) => {
        if (el) {
          el.getBoundingClientRect = () => rect
          setNodeRef(el)
        }
      }}
      data-testid={id}
    />
  )
}

function DraggableCard({ id }: { id: string }) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id })
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} data-testid={id}>
      Card
    </div>
  )
}

function TestBoard({ onDragStart, onDragEnd, enabled = true, keyboard = false }: { onDragStart: () => void; onDragEnd: (e: DragEndEvent) => void; enabled?: boolean; keyboard?: boolean }) {
  const sensors = useDragSensors({ enabled, keyboard })
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <DraggableCard id="card-1" />
      <DroppableColumn id="col-b" rect={COL_B} />
    </DndContext>
  )
}

function touch(type: string, x: number, y: number): TouchEvent {
  const event = new TouchEvent(type, { bubbles: true, cancelable: true })
  const point = [{ clientX: x, clientY: y, identifier: 0 }]
  // touchend has no active touches; the lifted finger is in changedTouches.
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : point })
  Object.defineProperty(event, 'changedTouches', { value: point })
  return event
}

function mouse(type: string, x: number, y: number, button = 0): MouseEvent {
  return new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX: x, clientY: y })
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('useDragSensors — touch (#1287)', () => {
  it('press-and-hold then move drags the card to the drop target', async () => {
    const onDragStart = vi.fn()
    const onDragEnd = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={onDragEnd} />)
    const card = getByTestId('card-1')

    await act(async () => {
      card.dispatchEvent(touch('touchstart', 100, 150))
      await wait(TOUCH_ACTIVATION.delay + 50)
    })
    expect(onDragStart).toHaveBeenCalledOnce()

    await act(async () => {
      card.dispatchEvent(touch('touchmove', 400, 150))
    })
    await act(async () => {
      card.dispatchEvent(touch('touchend', 400, 150))
    })

    expect(onDragEnd).toHaveBeenCalledOnce()
    const event: DragEndEvent = onDragEnd.mock.calls[0][0]
    expect(event.active.id).toBe('card-1')
    expect(event.over?.id).toBe('col-b')
  })

  it('a swipe that moves before the hold completes never starts a drag (the board keeps scrolling)', async () => {
    const onDragStart = vi.fn()
    const onDragEnd = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={onDragEnd} />)
    const card = getByTestId('card-1')

    await act(async () => {
      card.dispatchEvent(touch('touchstart', 100, 150))
      // Beyond the 5px tolerance, well inside the 250ms hold.
      card.dispatchEvent(touch('touchmove', 100 + TOUCH_ACTIVATION.tolerance + 20, 150))
      await wait(TOUCH_ACTIVATION.delay + 50)
      card.dispatchEvent(touch('touchend', 125, 150))
    })

    expect(onDragStart).not.toHaveBeenCalled()
    expect(onDragEnd).not.toHaveBeenCalled()
  })

  it('a quick tap never starts a drag', async () => {
    const onDragStart = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} />)
    const card = getByTestId('card-1')

    await act(async () => {
      card.dispatchEvent(touch('touchstart', 100, 150))
      card.dispatchEvent(touch('touchend', 100, 150))
      await wait(TOUCH_ACTIVATION.delay + 50)
    })

    expect(onDragStart).not.toHaveBeenCalled()
  })
})

describe('useDragSensors — mouse (unchanged desktop behavior)', () => {
  it('movement under 5px does not start a drag, so a click still opens the card', async () => {
    const onDragStart = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} />)

    await act(async () => {
      getByTestId('card-1').dispatchEvent(mouse('mousedown', 100, 150))
      document.dispatchEvent(mouse('mousemove', 100 + MOUSE_ACTIVATION.distance - 2, 150))
      document.dispatchEvent(mouse('mouseup', 100 + MOUSE_ACTIVATION.distance - 2, 150))
    })

    expect(onDragStart).not.toHaveBeenCalled()
  })

  it('movement past 5px drags the card to the drop target', async () => {
    const onDragEnd = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={vi.fn()} onDragEnd={onDragEnd} />)

    getByTestId('card-1').dispatchEvent(mouse('mousedown', 100, 150))
    await act(async () => {
      document.dispatchEvent(mouse('mousemove', 400, 150))
    })
    await act(async () => {
      document.dispatchEvent(mouse('mouseup', 400, 150))
    })

    expect(onDragEnd).toHaveBeenCalledOnce()
    expect(onDragEnd.mock.calls[0][0].over?.id).toBe('col-b')
  })
})

describe('useDragSensors — mouse buttons', () => {
  it('a middle-button press and move never starts a drag (primary button only, as PointerSensor was)', async () => {
    const onDragStart = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} />)

    await act(async () => {
      getByTestId('card-1').dispatchEvent(mouse('mousedown', 100, 150, 1))
      document.dispatchEvent(mouse('mousemove', 400, 150, 1))
      document.dispatchEvent(mouse('mouseup', 400, 150, 1))
    })

    expect(onDragStart).not.toHaveBeenCalled()
  })
})

describe('useDragSensors — sensor set', () => {
  it('uses mouse + touch only by default (the board grid has no keyboard drag)', () => {
    const { result } = renderHook(() => useDragSensors())
    expect(result.current.map((s) => s.sensor)).toEqual([PrimaryButtonMouseSensor, GatedTouchSensor])
  })

  it('adds the keyboard sensor on request, preserving DndContext default keyboard reordering', () => {
    const { result } = renderHook(() => useDragSensors({ keyboard: true }))
    expect(result.current.map((s) => s.sensor)).toEqual([PrimaryButtonMouseSensor, GatedTouchSensor, GatedKeyboardSensor])
  })

  it('sets the sortable coordinate getter only when `sortable` is requested (#1739)', () => {
    const keyboardOptions = (opts?: { keyboard?: boolean; sortable?: boolean }) => {
      const { result } = renderHook(() => useDragSensors(opts))
      return result.current.find((s) => (s.sensor as unknown) === GatedKeyboardSensor)?.options as
        | { coordinateGetter?: unknown }
        | undefined
    }
    expect(keyboardOptions({ keyboard: true, sortable: true })?.coordinateGetter).toBe(sortableKeyboardCoordinates)
    expect(keyboardOptions({ keyboard: true })?.coordinateGetter).toBeUndefined()
  })
})

describe('useDragSensors — enabled: false keeps the list and turns drag off (#2963)', () => {
  it('the gated sensors are the stock ones underneath', () => {
    expect(Object.getPrototypeOf(GatedTouchSensor)).toBe(TouchSensor)
    expect(Object.getPrototypeOf(GatedKeyboardSensor)).toBe(KeyboardSensor)
  })

  it('keeps the same sensors, in the same order, and marks every one disabled', () => {
    const { result, rerender } = renderHook(({ enabled }) => useDragSensors({ enabled, keyboard: true }), { initialProps: { enabled: true } })
    const on = result.current
    expect(dragSensorsDisabled(on)).toBe(false)
    rerender({ enabled: false })
    expect(result.current.map((s) => s.sensor)).toEqual(on.map((s) => s.sensor))
    expect(dragSensorsDisabled(result.current)).toBe(true)
    rerender({ enabled: true })
    expect(dragSensorsDisabled(result.current)).toBe(false)
  })

  it('keeps the list identity across renders while `enabled` holds', () => {
    const { result, rerender } = renderHook(() => useDragSensors())
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })

  it('a disabled mouse drag never starts', async () => {
    const onDragStart = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} enabled={false} />)
    await act(async () => {
      getByTestId('card-1').dispatchEvent(mouse('mousedown', 100, 150))
      document.dispatchEvent(mouse('mousemove', 400, 150))
      document.dispatchEvent(mouse('mouseup', 400, 150))
    })
    expect(onDragStart).not.toHaveBeenCalled()
  })

  it('a disabled touch hold never starts a drag', async () => {
    const onDragStart = vi.fn()
    const { getByTestId } = render(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} enabled={false} />)
    const card = getByTestId('card-1')
    await act(async () => {
      card.dispatchEvent(touch('touchstart', 100, 150))
      await wait(TOUCH_ACTIVATION.delay + 50)
      card.dispatchEvent(touch('touchend', 100, 150))
    })
    expect(onDragStart).not.toHaveBeenCalled()
  })

  it('a disabled keyboard pick-up never starts, an enabled one does', async () => {
    const onDragStart = vi.fn()
    const { getByTestId, rerender } = render(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} enabled={false} keyboard />)
    const card = getByTestId('card-1')
    card.focus()
    await act(async () => { card.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Space', key: ' ' })) })
    expect(onDragStart).not.toHaveBeenCalled()
    rerender(<TestBoard onDragStart={onDragStart} onDragEnd={vi.fn()} enabled keyboard />)
    await act(async () => { card.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Space', key: ' ' })) })
    expect(onDragStart).toHaveBeenCalledOnce()
  })

  it('turning drag off and on again never makes React warn about the sensor list changing size', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { rerender } = render(<TestBoard onDragStart={vi.fn()} onDragEnd={vi.fn()} enabled />)
      rerender(<TestBoard onDragStart={vi.fn()} onDragEnd={vi.fn()} enabled={false} />)
      rerender(<TestBoard onDragStart={vi.fn()} onDragEnd={vi.fn()} enabled />)
      expect(errors.mock.calls.flat().join(' ')).not.toMatch(/changed size between renders/)
    } finally {
      errors.mockRestore()
    }
  })

  it('control: swapping in an empty list, as the board did before #2963, does make React warn', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Swapping({ enabled }: { enabled: boolean }) {
      const sensors = useDragSensors()
      const none = useSensors()
      return <DndContext sensors={enabled ? sensors : none}><DraggableCard id="card-1" /></DndContext>
    }
    try {
      const { rerender } = render(<Swapping enabled />)
      rerender(<Swapping enabled={false} />)
      expect(errors.mock.calls.flat().join(' ')).toMatch(/changed size between renders/)
    } finally {
      errors.mockRestore()
    }
  })

  it('gateActivators tolerates a sensor class with no activators (mocked @dnd-kit/core)', () => {
    expect(gateActivators(undefined)).toEqual([])
  })
})

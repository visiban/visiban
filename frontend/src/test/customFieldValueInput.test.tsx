import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { useEffect, useState } from 'react'
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import CustomFieldValueInput from '../components/Card/CustomFieldValueInput'
import type { FieldDefinitionShape } from '../types'
import { useEscapeStack } from '../hooks/useEscapeStack'
import { stallEventLoopAfterWaitFor } from './eventLoopStall'
import { filledAlert, filledAlerts } from "./findAlert";

/**
 * #1236 — CustomFieldValueInput owns real, documented state logic (per-type
 * commit timing, a re-sync-on-external-change effect, and the `debounceMs=0`
 * caller contract for #1140) that had zero direct or indirect test coverage.
 * See the component's own JSDoc for the contract this file asserts.
 */

function textDef(overrides: Partial<FieldDefinitionShape> = {}): FieldDefinitionShape {
  return { name: 'Notes', field_type: 'text', choices: [], help_text: '', ...overrides }
}

function numberDef(overrides: Partial<FieldDefinitionShape> = {}): FieldDefinitionShape {
  return { name: 'Score', field_type: 'number', choices: [], help_text: '', ...overrides }
}

function dateDef(overrides: Partial<FieldDefinitionShape> = {}): FieldDefinitionShape {
  return { name: 'Due', field_type: 'date', choices: [], help_text: '', ...overrides }
}

function dropdownDef(overrides: Partial<FieldDefinitionShape> = {}): FieldDefinitionShape {
  return { name: 'Status', field_type: 'dropdown', choices: ['Red', 'Green', 'Blue'], help_text: '', ...overrides }
}

function checkboxDef(overrides: Partial<FieldDefinitionShape> = {}): FieldDefinitionShape {
  return { name: 'Approved', field_type: 'checkbox', choices: [], help_text: '', ...overrides }
}

describe('CustomFieldValueInput', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  describe('text — 600ms debounce (default)', () => {
    it('does not commit before 600ms', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      act(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } })
      })
      expect(onCommit).not.toHaveBeenCalled()
      act(() => {
        vi.advanceTimersByTime(599)
      })
      expect(onCommit).not.toHaveBeenCalled()
    })

    it('commits at exactly 600ms', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      act(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } })
      })
      act(() => {
        vi.advanceTimersByTime(600)
      })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('hello')
    })

    it('rapid typing resets the debounce — only the final value commits once', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      const input = screen.getByRole('textbox')
      act(() => {
        fireEvent.change(input, { target: { value: 'h' } })
        vi.advanceTimersByTime(400)
        fireEvent.change(input, { target: { value: 'he' } })
        vi.advanceTimersByTime(400)
        fireEvent.change(input, { target: { value: 'hel' } })
        vi.advanceTimersByTime(400)
      })
      // Each keystroke was < 600ms after the last, so nothing has committed yet.
      expect(onCommit).not.toHaveBeenCalled()
      act(() => {
        vi.advanceTimersByTime(600)
      })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('hel')
    })

    it('debounceMs=0 commits immediately (#1140 explicit-Save-button contract)', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} debounceMs={0} />)
      act(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } })
      })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('hello')
    })
  })

  describe('number — 600ms debounce (default)', () => {
    it('does not commit before 600ms', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={numberDef()} value="" onCommit={onCommit} />)
      act(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '42' } })
        vi.advanceTimersByTime(599)
      })
      expect(onCommit).not.toHaveBeenCalled()
    })

    it('commits at exactly 600ms', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={numberDef()} value="" onCommit={onCommit} />)
      act(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '42' } })
        vi.advanceTimersByTime(600)
      })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('42')
    })

    it('debounceMs=0 commits immediately', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={numberDef()} value="" onCommit={onCommit} debounceMs={0} />)
      act(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '42' } })
      })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('42')
    })
  })

  describe('date — commits on blur or Enter, no debounce (#3363)', () => {
    it('does not commit while a year is being typed, and commits the whole date on blur', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { container } = render(<CustomFieldValueInput definition={dateDef()} value="" onCommit={onCommit} />)
      const input = container.querySelector('input[type="date"]')!
      // What a browser reports after each typed year digit: real dates, but partial years.
      for (const v of ['0002-12-31', '0020-12-31', '0202-12-31', '2026-12-31']) {
        act(() => { fireEvent.change(input, { target: { value: v } }) })
      }
      expect(onCommit).not.toHaveBeenCalled()
      // One input throughout: focus stays on the element the user is typing into.
      expect(container.querySelector('input[type="date"]')).toBe(input)
      act(() => { fireEvent.blur(input) })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('2026-12-31')
      expect(vi.getTimerCount()).toBe(0)
    })

    it('Enter commits; an unchanged blur and a half-entered date do not', () => {
      const onCommit = vi.fn()
      const { container } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      const input = container.querySelector('input[type="date"]') as HTMLInputElement
      fireEvent.blur(input)
      expect(onCommit).not.toHaveBeenCalled()
      fireEvent.change(input, { target: { value: '2026-10-01' } })
      input.focus()
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(onCommit).toHaveBeenCalledWith('2026-10-01')
      // A browser reports "" with badInput while a segment is incomplete: that never clears the field.
      onCommit.mockClear()
      Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } })
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.blur(input)
      expect(onCommit).not.toHaveBeenCalled()
      expect(input).toHaveValue('2026-01-01')
    })

    // #1993 — the visible text follows the user's date_format; the native
    // input (and so the committed payload) stays ISO.
    it.each([
      ['MM/DD/YYYY', '11/26/2026'],
      ['DD/MM/YYYY', '26/11/2026'],
      ['YYYY-MM-DD', '2026-11-26'],
    ])('shows the stored ISO date as %s', (fmt, expected) => {
      const { container } = render(
        <CustomFieldValueInput definition={dateDef()} value="2026-11-26" onCommit={vi.fn()} userDateFormat={fmt} />,
      )
      expect(screen.getByText(expected)).toBeInTheDocument()
      expect((container.querySelector('input[type="date"]') as HTMLInputElement).value).toBe('2026-11-26')
    })

    it('defaults to MM/DD/YYYY and does not shift the day (no Date parsing)', () => {
      render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={vi.fn()} />)
      expect(screen.getByText('01/01/2026')).toBeInTheDocument()
    })

    it('never formats a legacy non-ISO value (#1121 type change): the defensive §5(b) branch renders instead', () => {
      const { container } = render(<CustomFieldValueInput definition={dateDef()} value="12-25-2026" onCommit={vi.fn()} userDateFormat="DD/MM/YYYY" />)
      expect(screen.getByText(/doesn't match this field's current type/)).toBeInTheDocument()
      expect(screen.queryByText('25/2026/12')).not.toBeInTheDocument()
      expect(container.querySelector('input[type="date"]')).toBeNull()
    })

    it('keeps the empty placeholder', () => {
      render(<CustomFieldValueInput definition={dateDef()} value="" onCommit={vi.fn()} userDateFormat="DD/MM/YYYY" />)
      expect(screen.getByText('Select a date')).toBeInTheDocument()
    })

    it('clear button commits an empty string immediately', () => {
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={dateDef()} value="2026-10-01" onCommit={onCommit} />)
      fireEvent.click(screen.getByTitle('Clear date'))
      expect(onCommit).toHaveBeenCalledWith('')
    })
  })

  describe('dropdown — commits immediately, no debounce', () => {
    it('portals the menu out of its container so a scrolling ancestor cannot clip it (#1478)', () => {
      const { container } = render(<CustomFieldValueInput definition={dropdownDef()} value="" onCommit={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: /— No value —/ }))
      const menu = screen.getByRole('menu')
      expect(container.contains(menu)).toBe(false)
      expect(menu.style.position).toBe('fixed')
    })

    it('selecting an option calls onCommit synchronously', async () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={dropdownDef()} value="" onCommit={onCommit} />)
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: /— No value —/ }))
      })
      act(() => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Green' }))
      })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('Green')
    })
  })

  describe('checkbox — commits immediately, no debounce', () => {
    it('toggling calls onCommit synchronously with "true"/"false" strings', () => {
      // ToggleField's wrapper div and its inner switch button both carry an
      // onClick, so a click on the switch bubbles into a second onChange
      // call (pre-existing Toggle.tsx behavior, not something this
      // component introduces) — assert the resulting value, not the count.
      vi.useFakeTimers()
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={checkboxDef()} value="false" onCommit={onCommit} />)
      act(() => {
        fireEvent.click(screen.getByRole('switch'))
      })
      expect(onCommit).toHaveBeenCalled()
      expect(onCommit).toHaveBeenLastCalledWith('true')
      // No timer needed — the commit already happened synchronously.
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('a change elsewhere never replaces or is overwritten by a draft (#3445)', () => {
    const notice = () => screen.queryByText(/elsewhere/)

    it('text: keeps the typed draft, says so, and its pending save does not fire over theirs', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="original" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
      rerender(<CustomFieldValueInput definition={textDef()} value="theirs" onCommit={onCommit} />)
      expect(screen.getByRole('textbox')).toHaveValue('mine')
      expect(notice()).toHaveTextContent('Changed elsewhere to "theirs". Saving replaces it.')
      expect(notice()).toHaveAttribute('role', 'status')
      act(() => { vi.advanceTimersByTime(2000) })
      expect(onCommit).not.toHaveBeenCalled()
      // Typing on does not start a timer either; leaving the field saves the draft, on purpose.
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine!' } })
      act(() => { vi.advanceTimersByTime(2000) })
      expect(onCommit).not.toHaveBeenCalled()
      fireEvent.blur(screen.getByRole('textbox'))
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('mine!')
      expect(notice()).toBeNull()
    })

    it('text: the echo of our own save is not a change elsewhere, and newer typing survives it', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'abc' } })
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('abc')
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'abcd' } })
      rerender(<CustomFieldValueInput definition={textDef()} value="abc" onCommit={onCommit} />)
      expect(screen.getByRole('textbox')).toHaveValue('abcd')
      expect(notice()).toBeNull()
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('abcd')
      // The server stored our value in its own form: shown, with no notice.
      rerender(<CustomFieldValueInput definition={textDef()} value="ABCD" onCommit={onCommit} />)
      expect(screen.getByRole('textbox')).toHaveValue('ABCD')
      expect(notice()).toBeNull()
    })

    it('Use theirs drops the draft without saving and returns focus to the field', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
      rerender(<CustomFieldValueInput definition={textDef()} value="theirs" onCommit={onCommit} />)
      const theirs = screen.getByRole('button', { name: 'Use theirs' })
      // Moving focus to the button does not save the draft first.
      fireEvent.blur(screen.getByRole('textbox'), { relatedTarget: theirs })
      expect(onCommit).not.toHaveBeenCalled()
      fireEvent.click(theirs)
      expect(screen.getByRole('textbox')).toHaveValue('theirs')
      expect(screen.getByRole('textbox')).toHaveFocus()
      expect(notice()).toBeNull()
      act(() => { vi.advanceTimersByTime(2000) })
      expect(onCommit).not.toHaveBeenCalled()
    })

    it('url: a typed address is kept with a notice, and Cleared elsewhere reads as such', () => {
      const onCommit = vi.fn()
      const def = { name: 'Link', field_type: 'url' as const, choices: [], help_text: '' }
      const { rerender } = render(<CustomFieldValueInput definition={def} value="https://a.example" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://mine.example' } })
      rerender(<CustomFieldValueInput definition={def} value="" onCommit={onCommit} />)
      expect(screen.getByRole('textbox')).toHaveValue('https://mine.example')
      expect(notice()).toHaveTextContent('Cleared elsewhere. Saving replaces it.')
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
      expect(onCommit).toHaveBeenCalledWith('https://mine.example')
    })

    it('number: the draft waits for Enter instead of the timer', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={numberDef()} value="1" onCommit={onCommit} />)
      const input = screen.getByRole('textbox', { name: 'Score' })
      fireEvent.change(input, { target: { value: '5' } })
      rerender(<CustomFieldValueInput definition={numberDef()} value="9" onCommit={onCommit} />)
      expect(input).toHaveValue('5')
      expect(notice()).toHaveTextContent('Changed elsewhere to "9".')
      act(() => { vi.advanceTimersByTime(2000) })
      expect(onCommit).not.toHaveBeenCalled()
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(onCommit).toHaveBeenCalledWith('5')
    })

    it('date: a picked, unsaved date is kept and the notice uses the user\'s format', () => {
      const onCommit = vi.fn()
      const { container, rerender } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      const input = container.querySelector('input[type="date"]')!
      fireEvent.change(input, { target: { value: '2026-02-02' } })
      rerender(<CustomFieldValueInput definition={dateDef()} value="2026-03-03" onCommit={onCommit} />)
      expect(input).toHaveValue('2026-02-02')
      expect(notice()).toHaveTextContent('Changed elsewhere to "03/03/2026".')
      fireEvent.blur(input)
      expect(onCommit).toHaveBeenCalledWith('2026-02-02')
    })

    it('text: our own save echoed back stripped is not a change elsewhere, and the newer draft still saves', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello ' } })
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('hello ')
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello w' } })
      // The server stores "hello " as "hello".
      rerender(<CustomFieldValueInput definition={textDef()} value="hello" onCommit={onCommit} />)
      expect(notice()).toBeNull()
      expect(screen.getByRole('textbox')).toHaveValue('hello w')
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('hello w')
      expect(onCommit).toHaveBeenCalledTimes(2)
    })

    it('text: the stripped echo leaves the typed trailing space alone when nothing newer was typed', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello ' } })
      act(() => { vi.advanceTimersByTime(600) })
      rerender(<CustomFieldValueInput definition={textDef()} value="hello" onCommit={onCommit} />)
      // Typing on after the echo must not lose the space ("hellow").
      expect(screen.getByRole('textbox')).toHaveValue('hello ')
      expect(notice()).toBeNull()
    })

    // The server keeps an ASCII number as typed and rewrites only `_` and non-ASCII digits; matching
    // "1.50" to "1.5" is defensive, in case a later server stores another written form.
    it('number: our "1.50" echoed back as "1.5" is not a change elsewhere (defensive)', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={numberDef()} value="1" onCommit={onCommit} />)
      const input = screen.getByRole('textbox', { name: 'Score' })
      fireEvent.change(input, { target: { value: '1.50' } })
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('1.50')
      fireEvent.change(input, { target: { value: '1.505' } })
      rerender(<CustomFieldValueInput definition={numberDef()} value="1.5" onCommit={onCommit} />)
      expect(notice()).toBeNull()
      expect(input).toHaveValue('1.505')
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('1.505')
    })

    it('text: the echo of an older send does not wind the field back, and the next keystroke builds on the newest', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'a' } })
      act(() => { vi.advanceTimersByTime(600) })
      fireEvent.change(input, { target: { value: 'ab' } })
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit.mock.calls.map((c) => c[0])).toEqual(['a', 'ab'])
      // The reply to "a" arrives; "ab" is still unanswered.
      rerender(<CustomFieldValueInput definition={textDef()} value="a" onCommit={onCommit} />)
      expect(input).toHaveValue('ab')
      expect(notice()).toBeNull()
      fireEvent.change(input, { target: { value: 'abc' } })
      act(() => { vi.advanceTimersByTime(600) })
      expect(onCommit).toHaveBeenLastCalledWith('abc')
      // The reply to "ab", then to "abc": the field keeps the newest, and the last echo is shown.
      rerender(<CustomFieldValueInput definition={textDef()} value="ab" onCommit={onCommit} />)
      expect(input).toHaveValue('abc')
      rerender(<CustomFieldValueInput definition={textDef()} value="abc" onCommit={onCommit} />)
      expect(input).toHaveValue('abc')
      expect(notice()).toBeNull()
      // With nothing outstanding, someone else's value is shown as before.
      rerender(<CustomFieldValueInput definition={textDef()} value="theirs" onCommit={onCommit} />)
      expect(input).toHaveValue('theirs')
    })

    it('a different value arriving while our save is unanswered is still a change elsewhere', () => {
      vi.useFakeTimers()
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="" onCommit={onCommit} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello ' } })
      act(() => { vi.advanceTimersByTime(600) })
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello w' } })
      rerender(<CustomFieldValueInput definition={textDef()} value="goodbye" onCommit={onCommit} />)
      expect(notice()).toHaveTextContent('Changed elsewhere to "goodbye".')
      act(() => { vi.advanceTimersByTime(2000) })
      expect(onCommit).toHaveBeenCalledTimes(1)
    })

    it('the status region mounts empty when a draft begins and is filled only when theirs arrives', () => {
      const onCommit = vi.fn()
      const { rerender } = render(<CustomFieldValueInput definition={textDef()} value="a" onCommit={onCommit} />)
      expect(screen.queryByRole('status')).toBeNull()
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ab' } })
      const region = screen.getByRole('status')
      expect(region).toBeEmptyDOMElement()
      rerender(<CustomFieldValueInput definition={textDef()} value="theirs" onCommit={onCommit} />)
      // The same node, now holding the notice: a region that mounts with its text is not reliably read.
      expect(screen.getByRole('status')).toBe(region)
      expect(region).toHaveTextContent('Changed elsewhere to "theirs".')
    })

    it('date: Tab from the field through Clear to Use theirs saves nothing, and Use theirs takes theirs', () => {
      const onCommit = vi.fn()
      const { container, rerender } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      const input = container.querySelector('input[type="date"]') as HTMLInputElement
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: '2026-02-02' } })
      rerender(<CustomFieldValueInput definition={dateDef()} value="2026-03-03" onCommit={onCommit} />)
      const clear = screen.getByRole('button', { name: 'Clear date' })
      const theirs = screen.getByRole('button', { name: 'Use theirs' })
      // DOM order is input, Clear, Use theirs: each Tab stays inside the field.
      expect(clear.compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      fireEvent.blur(input, { relatedTarget: clear })
      fireEvent.blur(clear, { relatedTarget: theirs })
      expect(onCommit).not.toHaveBeenCalled()
      fireEvent.click(theirs)
      expect(input).toHaveValue('2026-03-03')
      expect(notice()).toBeNull()
      expect(onCommit).not.toHaveBeenCalled()
    })

    it('date: leaving the field from Clear saves the picked date', () => {
      const onCommit = vi.fn()
      const { container } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      const input = container.querySelector('input[type="date"]') as HTMLInputElement
      fireEvent.change(input, { target: { value: '2026-02-02' } })
      const clear = screen.getByRole('button', { name: 'Clear date' })
      fireEvent.blur(input, { relatedTarget: clear })
      expect(onCommit).not.toHaveBeenCalled()
      fireEvent.blur(clear, { relatedTarget: document.body })
      expect(onCommit).toHaveBeenCalledWith('2026-02-02')
    })
  })

  describe('text, number and URL: closing or hiding the page without a blur (#3478)', () => {
    const hide = () => act(() => { window.dispatchEvent(new Event('pagehide')) })
    const type = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
    const urlDef = () => ({ ...textDef(), name: 'Link', field_type: 'url' }) as FieldDefinitionShape
    const cases = [
      ['text', textDef(), 'old', 'new', 'new'],
      ['number', numberDef(), '1', '42', '42'],
      ['URL', urlDef(), 'https://a.example', 'b.example/x', 'https://b.example/x'],
    ] as const
    beforeEach(() => { vi.useFakeTimers() })

    describe.each(cases)('%s', (_type, definition, value, typed, saved) => {
      it('unmounting saves the typed value once, and its timer does not save it again', () => {
        const onCommit = vi.fn()
        const { unmount } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        type(typed)
        unmount()
        act(() => { vi.advanceTimersByTime(5000) })
        expect(onCommit.mock.calls).toEqual([[saved]])
      })

      it('hiding the page saves it once, and neither the timer, a blur nor the unmount after it does', () => {
        const onCommit = vi.fn()
        const { unmount } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        type(typed)
        hide()
        hide()
        act(() => { vi.advanceTimersByTime(5000) })
        fireEvent.blur(screen.getByRole('textbox'))
        unmount()
        expect(onCommit.mock.calls).toEqual([[saved]])
      })

      it('both page events before a render save it once', () => {
        const onCommit = vi.fn()
        render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        type(typed)
        act(() => { window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('pagehide')) })
        expect(onCommit).toHaveBeenCalledTimes(1)
      })

      it('clearing the field is an edit too', () => {
        const onCommit = vi.fn()
        const { unmount } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        type('')
        unmount()
        expect(onCommit.mock.calls).toEqual([['']])
      })

      it('saves nothing untouched, typed back to the saved value, or on a plain re-render', () => {
        const onCommit = vi.fn()
        const { unmount, rerender } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        hide()
        type(typed)
        rerender(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        expect(onCommit).not.toHaveBeenCalled()
        type(value)
        hide()
        unmount()
        expect(onCommit).not.toHaveBeenCalled()
      })

      it('a draft held against a change elsewhere is not saved', () => {
        const onCommit = vi.fn()
        const { unmount, rerender } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        type(typed)
        const theirs = definition.field_type === 'number' ? '7' : 'https://theirs.example'
        rerender(<CustomFieldValueInput definition={definition} value={theirs} onCommit={onCommit} />)
        expect(screen.getByRole('button', { name: 'Use theirs' })).toBeInTheDocument()
        hide()
        unmount()
        expect(onCommit).not.toHaveBeenCalled()
      })

      it('an edit after the hide is saved by the unmount', () => {
        const onCommit = vi.fn()
        const { unmount } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
        type(typed)
        hide()
        type(`${saved}5`)
        unmount()
        expect(onCommit.mock.calls).toEqual([[saved], [`${saved}5`]])
      })

      it('behind an explicit Save button, closing hands over nothing more', () => {
        const onCommit = vi.fn()
        const { unmount } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} debounceMs={0} />)
        type(typed)
        const before = onCommit.mock.calls.length
        hide()
        unmount()
        expect(onCommit).toHaveBeenCalledTimes(before)
      })
    })

    it.each([
      ['a number that is not one yet', numberDef(), '1', '-'],
      ['a URL with a refused scheme', urlDef(), '', 'javascript:alert(1)'],
    ])('%s is not saved', (_name, definition, value, typed) => {
      const onCommit = vi.fn()
      const { unmount } = render(<CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />)
      type(typed)
      hide()
      unmount()
      expect(onCommit).not.toHaveBeenCalled()
    })

    it('a URL blur and the close in one update send it once', () => {
      const onCommit = vi.fn()
      const { unmount } = render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} />)
      type('https://b.example')
      act(() => { fireEvent.blur(screen.getByRole('textbox')); unmount() })
      expect(onCommit.mock.calls).toEqual([['https://b.example']])
    })

    it.each([
      ['text', textDef(), 'old', 'new', 'old'],
      ['number', numberDef(), '1', '42', '1'],
      ['number with a unit', { ...numberDef(), number_prefix: '$' }, '1', '42', '1'],
      ['URL', urlDef(), 'https://a.example', 'https://b.example', 'https://a.example'],
      ['stored value that no longer matches the type', numberDef(), 'abc', '42', ''],
    ])('Escape drops a %s edit, so the timer and the unmount have nothing to save', (_name, definition, value, typed, shown) => {
      const onCommit = vi.fn()
      const { unmount } = render(<div role="dialog" tabIndex={-1}><CustomFieldValueInput definition={definition as FieldDefinitionShape} value={value} onCommit={onCommit} /></div>)
      act(() => { screen.getByRole('textbox').focus() })
      type(typed)
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
      expect(screen.getByRole('textbox')).toHaveValue(shown)
      expect(screen.getByRole('dialog')).toHaveFocus()
      act(() => { vi.advanceTimersByTime(5000) })
      unmount()
      expect(onCommit).not.toHaveBeenCalled()
    })

    it.each([['number', '1'], ['mismatched', 'abc']])('behind an explicit Save button, Escape in a %s field goes to the host', (_name, value) => {
      const onHostEscape = vi.fn()
      function Host() { useEscapeStack(onHostEscape, 30); return <CustomFieldValueInput definition={numberDef()} value={value} onCommit={vi.fn()} debounceMs={0} /> }
      render(<Host />)
      act(() => { screen.getByRole('textbox').focus() })
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
      expect(onHostEscape).toHaveBeenCalledTimes(1)
    })

    it.each([['number', '1'], ['mismatched', 'abc']])('a %s field that lost focus leaves Escape to the host', (_name, value) => {
      const onHostEscape = vi.fn()
      function Host() { useEscapeStack(onHostEscape, 30); return <CustomFieldValueInput definition={numberDef()} value={value} onCommit={vi.fn()} /> }
      render(<Host />)
      const input = screen.getByRole('textbox')
      act(() => { input.focus(); input.blur() })
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(onHostEscape).toHaveBeenCalledTimes(1)
    })
  })

  describe('date: closing without a blur (#3363)', () => {
    it('unmounting with a picked, unsaved date saves it', () => {
      const onCommit = vi.fn()
      const { container, unmount } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      fireEvent.change(container.querySelector('input[type="date"]')!, { target: { value: '2026-02-02' } })
      unmount()
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('2026-02-02')
    })

    it('unmounting saves nothing for an untouched, already-saved or half-entered date', () => {
      const onCommit = vi.fn()
      const first = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      first.unmount()
      const second = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      const input = second.container.querySelector('input[type="date"]') as HTMLInputElement
      fireEvent.change(input, { target: { value: '2026-02-02' } })
      fireEvent.blur(input)
      expect(onCommit).toHaveBeenCalledTimes(1)
      second.unmount()
      expect(onCommit).toHaveBeenCalledTimes(1)
      const third = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      const half = third.container.querySelector('input[type="date"]') as HTMLInputElement
      Object.defineProperty(half, 'validity', { configurable: true, value: { badInput: true } })
      fireEvent.change(half, { target: { value: '' } })
      third.unmount()
      expect(onCommit).toHaveBeenCalledTimes(1)
    })

    it('unmounting mid-year saves nothing: a partly typed year is not a date', () => {
      const onCommit = vi.fn()
      const { container, unmount } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
      fireEvent.change(container.querySelector('input[type="date"]')!, { target: { value: '0002-12-31' } })
      unmount()
      expect(onCommit).not.toHaveBeenCalled()
    })

    describe('hiding or leaving the page', () => {
      const setVisibility = (v: 'hidden' | 'visible') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
      afterEach(() => { setVisibility('visible') })

      it('the tab going hidden saves a picked date once; pagehide and unmount after it do not save it again', () => {
        const onCommit = vi.fn()
        const { container, unmount } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
        fireEvent.change(container.querySelector('input[type="date"]')!, { target: { value: '2026-02-02' } })
        setVisibility('hidden')
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(onCommit).toHaveBeenCalledTimes(1)
        expect(onCommit).toHaveBeenCalledWith('2026-02-02')
        unmount()
        expect(onCommit).toHaveBeenCalledTimes(1)
      })

      it('pagehide saves a whole date but not a partial year, a visible change is not a hide, and the listeners go on unmount', () => {
        const onCommit = vi.fn()
        const { container, unmount } = render(<CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />)
        const input = container.querySelector('input[type="date"]')!
        fireEvent.change(input, { target: { value: '0020-02-02' } })
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(onCommit).not.toHaveBeenCalled()
        fireEvent.change(input, { target: { value: '2026-02-02' } })
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(onCommit).not.toHaveBeenCalled()
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(onCommit).toHaveBeenCalledTimes(1)
        fireEvent.change(input, { target: { value: '2026-03-03' } })
        unmount()
        expect(onCommit).toHaveBeenCalledTimes(2)
        act(() => { window.dispatchEvent(new Event('pagehide')) })
        expect(onCommit).toHaveBeenCalledTimes(2)
      })

    })

    it('Escape in the focused field puts the saved date back and leaves the host open', () => {
      const onCommit = vi.fn()
      const onClose = vi.fn()
      function Host() {
        useEscapeStack(onClose, 30)
        return (
          <div role="dialog" aria-label="Panel" tabIndex={-1}>
            <CustomFieldValueInput definition={dateDef()} value="2026-01-01" onCommit={onCommit} />
          </div>
        )
      }
      const { container, unmount } = render(<Host />)
      const input = container.querySelector('input[type="date"]') as HTMLInputElement
      input.focus()
      fireEvent.change(input, { target: { value: '2026-02-02' } })
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(input).toHaveValue('2026-01-01')
      expect(onClose).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(screen.getByRole('dialog'))
      unmount()
      expect(onCommit).not.toHaveBeenCalled()
    })
  })

  describe('re-sync on external value change', () => {
    it('updates the displayed value when `value` changes from outside mid-edit', () => {
      const onCommit = vi.fn()
      const { rerender } = render(
        <CustomFieldValueInput definition={textDef()} value="original" onCommit={onCommit} />,
      )
      expect(screen.getByRole('textbox')).toHaveValue('original')

      // Simulate a WS update replacing the whole card with a new value for
      // this field while the input isn't mid-edit.
      rerender(<CustomFieldValueInput definition={textDef()} value="from server" onCommit={onCommit} />)
      expect(screen.getByRole('textbox')).toHaveValue('from server')
    })

    it('re-syncs to empty when the external value is cleared', () => {
      const onCommit = vi.fn()
      const { rerender } = render(
        <CustomFieldValueInput definition={textDef()} value="something" onCommit={onCommit} />,
      )
      rerender(<CustomFieldValueInput definition={textDef()} value={undefined} onCommit={onCommit} />)
      expect(screen.getByRole('textbox')).toHaveValue('')
    })

    it('re-syncs a dropdown selection when the external value changes', () => {
      const onCommit = vi.fn()
      const { rerender } = render(
        <CustomFieldValueInput definition={dropdownDef()} value="Red" onCommit={onCommit} />,
      )
      expect(screen.getByRole('button', { name: /Red/ })).toBeInTheDocument()
      rerender(<CustomFieldValueInput definition={dropdownDef()} value="Blue" onCommit={onCommit} />)
      expect(screen.getByRole('button', { name: /Blue/ })).toBeInTheDocument()
    })
    it('keeps an edit typed before the mount effects run (#1319)', async () => {
      // Mounted by a resolved promise, outside act(), the way a card panel
      // mounts after its fetch. The external-value sync used to be a useEffect,
      // which also runs on mount: an edit landing between the commit and that
      // effect was overwritten by it. See ./eventLoopStall for the window.
      let mountEffectsRan = false
      function Probe() {
        useEffect(() => { mountEffectsRan = true }, [])
        return null
      }
      function MountAfterFetch() {
        const [ready, setReady] = useState(false)
        useEffect(() => { void Promise.resolve().then(() => setReady(true)) }, [])
        if (!ready) return null
        return (
          <>
            <CustomFieldValueInput definition={textDef()} value="from server" onCommit={vi.fn()} debounceMs={60_000} />
            <Probe />
          </>
        )
      }
      render(<MountAfterFetch />)
      const input = await waitFor(() => {
        const el = screen.getByRole('textbox')
        stallEventLoopAfterWaitFor()
        return el
      })
      // Proves the test is inside the window: effects from that commit are still pending.
      expect(mountEffectsRan).toBe(false)
      fireEvent.change(input, { target: { value: 'typed' } })
      expect(screen.getByRole('textbox')).toHaveValue('typed')
    })
  })

  describe('§5(b) defensive-rendering contract', () => {
    it('shows a fallback text input when the stored value does not parse for the current type', () => {
      const onCommit = vi.fn()
      render(<CustomFieldValueInput definition={numberDef()} value="not-a-number" onCommit={onCommit} />)
      expect(screen.getByText(/Stored value doesn't match this field's current type/)).toBeInTheDocument()
      expect(screen.getByPlaceholderText('Enter a new value')).toBeInTheDocument()
    })
  })
})

// #3509: compared with the saved value alone, putting it back while another value is on its way sent nothing, and the other one stayed.
describe.each([
  ['date', '2026-05-01', '2026-06-01'],
  ['url', 'https://old.example/', 'https://new.example/'],
] as const)('CustomFieldValueInput %s — the saved value put back while another is on its way (#3509)', (type, saved, other) => {
  const definition = { name: 'Field', field_type: type, choices: [], help_text: '' }
  const field = (value: string, onCommit: (v: string) => void) => <CustomFieldValueInput definition={definition} value={value} onCommit={onCommit} />
  const input = () => screen.getByLabelText('Field') as HTMLInputElement
  const pick = (value: string) => { act(() => { input().focus() }); fireEvent.change(input(), { target: { value } }) }
  const leave = () => act(() => { input().blur() })

  it('is sent on leaving the field, and the echo of the other does not replace it', () => {
    const onCommit = vi.fn()
    const { rerender } = render(field(saved, onCommit))
    pick(other); leave()
    pick(saved); leave()
    expect(onCommit.mock.calls).toEqual([[other], [saved]])
    rerender(field(other, onCommit))
    expect(input()).toHaveValue(saved)
    rerender(field(saved, onCommit))
    leave()
    expect(onCommit).toHaveBeenCalledTimes(2)
  })

  it('is sent once when the page hides or the field goes away without a blur', () => {
    const onCommit = vi.fn()
    const { unmount } = render(field(saved, onCommit))
    pick(other); leave()
    pick(saved)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    unmount()
    expect(onCommit.mock.calls).toEqual([[other], [saved]])
  })

  it('is not sent when Escape shows it: that drops the edit, not the value on its way', () => {
    const onCommit = vi.fn()
    render(field(saved, onCommit))
    pick(other); leave()
    pick(type === 'date' ? '2026-07-01' : 'https://third.example/')
    fireEvent.keyDown(input(), { key: 'Escape' })
    leave()
    expect(onCommit.mock.calls).toEqual([[other]])
  })

  it('is not sent again when it is itself on its way', () => {
    const onCommit = vi.fn()
    render(field(saved, onCommit))
    pick(other); leave()
    pick(saved); leave()
    pick(other); pick(saved); leave()
    expect(onCommit.mock.calls).toEqual([[other], [saved]])
  })

  it('sends nothing on a visit that changes nothing', () => {
    const onCommit = vi.fn()
    const { rerender } = render(field(saved, onCommit))
    pick(other); leave()
    rerender(field(other, onCommit))
    act(() => { input().focus() }); leave()
    expect(onCommit).toHaveBeenCalledTimes(1)
  })
})

describe('CustomFieldValueInput date — picker owned by the input (#1376)', () => {
  it('clicking/activating the focusable date input opens the picker, not a wrapper div', () => {
    const showPicker = vi.fn()
    const proto = HTMLInputElement.prototype as HTMLInputElement & { showPicker?: () => void }
    const original = proto.showPicker
    proto.showPicker = showPicker
    try {
      const { container } = render(<CustomFieldValueInput definition={dateDef()} value="" onCommit={vi.fn()} />)
      const input = container.querySelector('input[type="date"]') as HTMLInputElement
      expect(input).toHaveAccessibleName('Due')
      input.focus()
      expect(input).toHaveFocus()
      fireEvent.click(input)
      expect(showPicker).toHaveBeenCalledTimes(1)
    } finally {
      proto.showPicker = original
    }
  })
})

describe('CustomFieldValueInput — url (#1390)', () => {
  const urlDef = (): FieldDefinitionShape => ({ name: 'Runbook', field_type: 'url', choices: [], help_text: '' })

  afterEach(() => {
    cleanup()
  })

  it('renders a url input with the specified attributes', () => {
    render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={vi.fn()} />)
    const input = screen.getByRole('textbox', { name: 'Runbook' })
    expect(input).toHaveAttribute('type', 'url')
    expect(input).toHaveAttribute('inputmode', 'url')
    expect(input).toHaveAttribute('placeholder', 'https://example.com')
    expect(input).toHaveAttribute('maxlength', '500')
    expect(input).toHaveAttribute('autocomplete', 'off')
  })

  it('does not commit per keystroke, even with debounceMs=0', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} debounceMs={0} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://example.com' } })
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('normalizes a bare domain and commits on blur', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'example.com' } })
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('https://example.com')
    expect(input).toHaveValue('https://example.com')
  })

  it('commits on Enter, and a following blur does not save twice', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/a' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('https://example.com/a')
  })

  it('does not commit an invalid scheme, keeps the typed text and shows the error', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="https://saved.example" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
    fireEvent.blur(input)
    expect(onCommit).not.toHaveBeenCalled()
    expect(input).toHaveValue('javascript:alert(1)')
    expect(screen.getByText('Enter a web address starting with http:// or https://')).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.className).toContain('border-danger')
    // The danger indicator survives focus.
    expect(input.className).toContain('focus:ring-danger-emphasis')
    expect(input.className).not.toContain('focus:border-transparent')
    expect(input.className).not.toContain('focus:ring-primary-emphasis')
    const slot = document.getElementById(input.getAttribute('aria-describedby')!)
    expect(slot).toHaveTextContent('Enter a web address starting with http:// or https://')
  })

  it('shows the generic copy for an unparseable address', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://exa mple.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByText('Enter a valid web address')).toBeInTheDocument()
  })

  it('Escape reverts to the saved value and clears the error', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="https://saved.example" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'ftp://nope' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('Enter a web address starting with http:// or https://')).toBeInTheDocument()
    input.focus()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('https://saved.example')
    expect(screen.queryByText('Enter a web address starting with http:// or https://')).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it('commits "" when cleared', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="https://saved.example" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledWith('')
  })

  it('always renders the reserved slot, with an Open link helper for a saved value', () => {
    render(<CustomFieldValueInput definition={urlDef()} value="https://saved.example/x" onCommit={vi.fn()} />)
    const link = screen.getByRole('link', { name: 'Open link in new tab' })
    expect(link).toHaveTextContent('Open link ↗')
    expect(link).toHaveAttribute('href', 'https://saved.example/x')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('shows a server error only while the rejected value is still in the input', () => {
    const onCommit = vi.fn()
    const { rerender } = render(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    // A value the client accepts but the server (hypothetically) refuses.
    fireEvent.change(input, { target: { value: 'https://example.com' } })
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledWith('https://example.com')
    rerender(<CustomFieldValueInput definition={urlDef()} value="" onCommit={onCommit} serverError="Enter a valid web address" />)
    expect(screen.getByText('Enter a valid web address')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'https://example.com/other' } })
    expect(screen.queryByText('Enter a valid web address')).not.toBeInTheDocument()
  })

  it('hides the Open link helper while the input holds unsaved text', () => {
    render(<CustomFieldValueInput definition={urlDef()} value="https://saved.example" onCommit={vi.fn()} />)
    expect(screen.getByRole('link', { name: 'Open link in new tab' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://typed.example' } })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('points aria-describedby at the error only while one is shown, and announces it', () => {
    render(<CustomFieldValueInput definition={urlDef()} value="https://saved.example" onCommit={vi.fn()} />)
    const input = screen.getByRole('textbox')
    // The helper link is not the input's description.
    expect(input).not.toHaveAttribute('aria-describedby')
    fireEvent.change(input, { target: { value: 'ftp://nope' } })
    fireEvent.blur(input)
    const alert = filledAlert()
    expect(alert).toHaveTextContent('Enter a web address starting with http:// or https://')
    expect(input).toHaveAttribute('aria-describedby', alert.id)
    input.focus()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).not.toHaveAttribute('aria-describedby')
    expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument()
  })

  it('edits a legacy javascript: value through the blur/Enter editor, never per keystroke', () => {
    const onCommit = vi.fn()
    render(<CustomFieldValueInput definition={urlDef()} value="javascript:alert(1)" onCommit={onCommit} debounceMs={0} />)
    expect(screen.getByText(/Stored value doesn't match/)).toBeInTheDocument()
    const input = screen.getByRole('textbox', { name: 'Runbook' })
    expect(input).toHaveAttribute('type', 'url')
    // No link for the legacy value.
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'example.com' } })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('https://example.com')
  })

  it('shows a server error in the legacy editor too', () => {
    const onCommit = vi.fn()
    const { rerender } = render(<CustomFieldValueInput definition={urlDef()} value="javascript:alert(1)" onCommit={onCommit} />)
    const input = screen.getByRole('textbox', { name: 'Runbook' })
    fireEvent.change(input, { target: { value: 'https://example.com' } })
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledWith('https://example.com')
    // The save is refused; the stored legacy value is unchanged.
    rerender(<CustomFieldValueInput definition={urlDef()} value="javascript:alert(1)" onCommit={onCommit} serverError="Enter a valid web address" />)
    expect(filledAlert()).toHaveTextContent('Enter a valid web address')
    expect(input).toHaveValue('https://example.com')
  })
})

describe('CustomFieldValueInput — Escape through the stack (#2036)', () => {
  afterEach(() => { vi.clearAllMocks() })
  const onCommit = vi.fn()
  function Host({ def, onClose, escapePriority }: { def: FieldDefinitionShape; onClose: () => void; escapePriority?: number }) {
    useEscapeStack(onClose, 30)
    return (
      <div role="dialog" aria-label="Panel" tabIndex={-1}>
        <CustomFieldValueInput definition={def} value="saved" onCommit={onCommit} escapePriority={escapePriority} />
      </div>
    )
  }

  it.each([
    ['text', textDef()],
    ['url', { name: 'Link', field_type: 'url', choices: [], help_text: '' } as FieldDefinitionShape],
  ])('Escape in a focused %s input reverts it and leaves the host open; the next Escape closes it', (_n, def) => {
    const onClose = vi.fn()
    render(<Host def={def} onClose={onClose} />)
    const input = screen.getByRole('textbox')
    input.focus()
    fireEvent.change(input, { target: { value: 'edited' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('saved')
    expect(input).not.toHaveFocus()
    // #2082: focus moves to the enclosing dialog, never <body>.
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    // flushSync before blur: the URL blur-commit must not save the half-typed text.
    expect(onCommit).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('falls back to blur when there is no focusable dialog ancestor (#2082)', () => {
    render(<CustomFieldValueInput definition={textDef()} value="saved" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')
    input.focus()
    fireEvent.change(input, { target: { value: 'edited' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('saved')
    expect(input).not.toHaveFocus()
  })

  it('Escape with the input unfocused reaches the host', () => {
    const onClose = vi.fn()
    render(<Host def={textDef()} onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('honors an escapePriority above a modal close handler', () => {
    const onClose = vi.fn()
    function ModalHost() {
      useEscapeStack(onClose, 40)
      return <CustomFieldValueInput definition={textDef()} value="saved" onCommit={vi.fn()} escapePriority={45} />
    }
    render(<ModalHost />)
    const input = screen.getByRole('textbox')
    input.focus()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })
})

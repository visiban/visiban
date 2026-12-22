import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ForceChangePasswordModal from '../components/Auth/ForceChangePasswordModal'
import { errorFieldProps } from '../utils/fieldError'
import type { User } from '../types'

vi.mock('../api/auth', () => ({ changePassword: vi.fn() }))

const SRC = resolve(__dirname, '..')
// Another session owns CardDetail.tsx while this lands; its slots are tracked separately.
const NOT_YET = ['components/Card/CardDetail.tsx']

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sources(path)
    return path.endsWith('.tsx') && !path.endsWith('.test.tsx') ? [path] : []
  })
}

describe('form errors are announced (#3381)', () => {
  it('keeps the alert mounted and ties the message to the fields', () => {
    render(<ForceChangePasswordModal user={{ id: 1 } as User} onChanged={vi.fn()} />)
    const alert = screen.getByRole('alert')
    const confirm = screen.getByLabelText('Confirm new password')
    expect(alert).toBeEmptyDOMElement()
    expect(confirm).not.toHaveAttribute('aria-invalid')
    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: 'abcdefghijk1' } })
    fireEvent.change(confirm, { target: { value: 'different-password' } })
    fireEvent.submit(confirm.closest('form')!)
    expect(alert.textContent).not.toBe('')
    expect(confirm).toHaveAttribute('aria-invalid', 'true')
    expect(confirm).toHaveAccessibleDescription(alert.textContent!)
  })

  it('adds nothing to a field without an error', () => {
    expect(errorFieldProps(null, 'x')).toEqual({})
    expect(errorFieldProps('', 'x')).toEqual({})
    expect(errorFieldProps('Required', 'x')).toEqual({ 'aria-invalid': true, 'aria-describedby': 'x' })
  })

  // Any `{fooError && <span|p ...>}` slot needs a live region on itself or just above it.
  it('has no error slot outside a live region', () => {
    const silent: string[] = []
    for (const path of sources(SRC)) {
      const rel = path.slice(SRC.length + 1)
      if (NOT_YET.includes(rel)) continue
      const lines = readFileSync(path, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!/\{(error|\w+Error) && <(p|span)\b/.test(line)) return
        const around = lines.slice(Math.max(0, i - 4), i + 1).join('\n')
        if (!/role="(alert|status)"|aria-live|errorId/.test(around)) silent.push(`${rel}:${i + 1}`)
      })
    }
    expect(silent).toEqual([])
  })
})

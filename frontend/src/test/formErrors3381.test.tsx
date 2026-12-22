import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import CreateBoardModal from '../components/Board/CreateBoardModal'
import ForceChangePasswordModal from '../components/Auth/ForceChangePasswordModal'
import { errorFieldProps } from '../utils/fieldError'
import type { User } from '../types'
import AddSwimlaneModal from '../components/Swimlane/AddSwimlaneModal'
import * as boardsApi from '../api/boards'
import { Field } from '../components/Page/parts'

vi.mock('../api/auth', () => ({ changePassword: vi.fn() }))
vi.mock('../api/boards', async (original) => ({
  ...(await original<typeof import('../api/boards')>()),
  listBoardTemplates: vi.fn().mockResolvedValue([]),
}))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

const SRC = resolve(__dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sources(path)
    return path.endsWith('.tsx') && !path.endsWith('.test.tsx') ? [path] : []
  })
}

const ERROR_NAME = /(^errors?|Errors?)(Message|Msg|Text)?$/

/** Whether a rendered expression reads an error variable (`error`, `errors.host`, `x ?? ""`). */
function readsError(e: ts.Expression): boolean {
  if (ts.isIdentifier(e)) return ERROR_NAME.test(e.text)
  if (ts.isPropertyAccessExpression(e)) return ERROR_NAME.test(e.name.text) || readsError(e.expression)
  if (ts.isElementAccessExpression(e)) return readsError(e.expression)
  if (ts.isCallExpression(e)) return ts.isIdentifier(e.expression) && /Error/.test(e.expression.text)
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return readsError(e.left)
  }
  return false
}

/** The #2232 split: visible danger text, with a sibling alert slot that reads the same variable. */
function announcedBySibling(node: ts.JsxExpression, file: ts.SourceFile): boolean {
  const own = node.expression && ts.isBinaryExpression(node.expression) ? node.expression.left : node.expression
  if (!own || !ts.isJsxElement(node.parent) || !ts.isJsxElement(node.parent.parent)) return false
  return node.parent.parent.children.some((sibling) =>
    ts.isJsxElement(sibling) && sibling !== node.parent &&
    sibling.openingElement.attributes.getText(file).includes('role="alert"') &&
    sibling.children.some((c) => ts.isJsxExpression(c) && c.expression?.getText(file) === own.getText(file)))
}

/** `file:line` of every error rendered in danger text with no live region around it. */
function silentErrors(rel: string, text: string): string[] {
  const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent) && readsError(node.expression)) {
      let danger = false
      let live = false
      for (let up: ts.Node = node.parent; up; up = up.parent) {
        if (!ts.isJsxElement(up)) continue
        for (const attr of up.openingElement.attributes.properties) {
          if (!ts.isJsxAttribute(attr)) continue
          const name = attr.name.getText(file)
          const value = attr.initializer?.getText(file) ?? ''
          if (name === 'className' && /text-danger/.test(value)) danger = true
          if (name === 'aria-live' || (name === 'role' && /^"(alert|status)"$/.test(value))) live = true
        }
      }
      if (danger && !live && !announcedBySibling(node, file)) found.push(`${rel}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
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

  it('marks the new-board name only when the message is about the name', async () => {
    const onConfirm = vi.fn().mockRejectedValue({ response: { data: { name: ['Name taken.'] } } })
    render(<CreateBoardModal onConfirm={onConfirm} onCancel={vi.fn()} />)
    const name = screen.getByPlaceholderText(/Q3 Pipeline/)
    fireEvent.change(name, { target: { value: 'Roadmap' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(name).toHaveAccessibleDescription('Name taken.'))
    expect(name).toHaveAttribute('aria-invalid', 'true')

    onConfirm.mockRejectedValue({ response: { data: { detail: 'Server busy.' } } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await screen.findByText('Server busy.')
    expect(name).not.toHaveAttribute('aria-invalid')
  })

  it('adds nothing to a field without an error', () => {
    expect(errorFieldProps(null, 'x')).toEqual({})
    expect(errorFieldProps('', 'x')).toEqual({})
    expect(errorFieldProps('Required', 'x')).toEqual({ 'aria-invalid': true, 'aria-describedby': 'x' })
  })

  // Any error variable rendered as text inside a `text-danger` element needs a
  // live region on that element or an ancestor. A conditional `role={...}` does
  // not count: the region has to be mounted before the message arrives.
  it('has no error slot outside a live region', () => {
    const silent: string[] = []
    for (const path of sources(SRC)) {
      const rel = path.slice(SRC.length + 1)
      const text = readFileSync(path, 'utf8')
      // Only a `text-danger` element can be reported, so skip parsing the rest.
      if (text.includes('text-danger')) silent.push(...silentErrors(rel, text))
    }
    expect(silent).toEqual([])
    // Parsing is CPU-bound and many times slower under coverage on a loaded runner.
  }, 60_000)

  it.each([
    '<p><span className="text-danger">{error}</span></p>',
    '<span className="text-danger">{countedError}</span>',
    '<p className="text-danger">{revokeError.message}</p>',
    '<p>{errors.host ? <span className="text-danger">{errors.host}</span> : null}</p>',
    '<p role={createError ? "alert" : undefined}><span className="text-danger">{createError}</span></p>',
  ])('the guard catches %s', (jsx) => {
    expect(silentErrors('x.tsx', `const x = ${jsx}`)).toHaveLength(1)
  })
})

describe('a generic failure marks no field (#3381)', () => {
  it.each([
    [{ detail: 'Server busy.' }, false],
    [{ name: ['Name taken.'] }, true],
  ])('new swimlane: %o', async (data, invalid) => {
    vi.spyOn(boardsApi, 'createSwimlane').mockRejectedValue({ response: { data } })
    render(<AddSwimlaneModal boardId={1} onClose={vi.fn()} onAdded={vi.fn()} />)
    const name = screen.getByPlaceholderText('Swimlane name')
    fireEvent.change(name, { target: { value: 'Ops' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await screen.findByText(invalid ? 'Name taken.' : 'Server busy.')
    expect(name.getAttribute('aria-invalid')).toBe(invalid ? 'true' : null)
  })

  it('keeps the shared Field slot mounted while empty', () => {
    const { rerender } = render(<Field label="Email" autoComplete="off" />)
    const slot = screen.getByRole('alert')
    expect(slot).toBeEmptyDOMElement()
    rerender(<Field label="Email" autoComplete="off" error="Required." />)
    expect(slot).toHaveTextContent('Required.')
  })
})

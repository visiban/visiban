import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useDocumentTitle } from '../hooks/useDocumentTitle'

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

// Routes whose element titles itself, and the file that must do it.
const SELF_TITLED: Record<string, string> = {
  '/share/:token': 'pages/ShareBoardPage.tsx',
  '/groups/:id': 'pages/GroupDetail.tsx',
  '/boards/:id': 'App.tsx',
  '/needs-reassignment': 'pages/NeedsReassignmentPage.tsx',
}

function Page({ title }: { title: string | null }) {
  useDocumentTitle(title)
  return null
}

describe('useDocumentTitle (#3382)', () => {
  it('titles the tab, follows changes and restores on leaving', () => {
    document.title = 'Visiban'
    const { rerender, unmount } = render(<Page title="Board" />)
    expect(document.title).toBe('Board – Visiban')
    rerender(<Page title="Roadmap" />)
    expect(document.title).toBe('Roadmap – Visiban')
    rerender(<Page title={null} />)
    expect(document.title).toBe('Visiban')
    rerender(<Page title="Home" />)
    unmount()
    expect(document.title).toBe('Visiban')
  })

  it('every route in the router sets a title', () => {
    const routes = read('App.tsx').split('\n').filter((l) => /<Route path="/.test(l))
    expect(routes.length).toBeGreaterThan(10)
    const untitled = routes.filter((line) => {
      const path = /path="([^"]+)"/.exec(line)![1]
      // Redirects, the signed-in shell and the blank forced-change backdrop show no page of their own.
      if (/<Navigate /.test(line) || /element=\{\s*$/.test(line) || /bg-sunken" \/>\}/.test(line)) return false
      if (/<Titled title="[^"]+">|<NotFoundPage /.test(line)) return false
      const file = SELF_TITLED[path]
      return !file || !read(file).includes('useDocumentTitle(')
    })
    expect(untitled).toEqual([])
  })
})

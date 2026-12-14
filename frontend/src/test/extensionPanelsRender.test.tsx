import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import ExtensionPanels from '../components/Board/ExtensionPanels'
import { parseExtensionPanels, type ExtensionPanel } from '../components/Board/parseExtensionPanels'

/** The renderer half of #1770 (parseExtensionPanels has its own suite): enterprise panels are untrusted text. */

const stats: ExtensionPanel = {
  id: 'p1',
  type: 'stats',
  title: 'Revenue',
  description: 'Closed this quarter',
  items: [
    { label: 'Won', value: 12, hint: 'vs 9 last quarter' },
    { label: 'Pipeline', value: null },
    { label: 'Owner', value: 'Dana' },
  ],
}

const table: ExtensionPanel = {
  id: 'p2',
  type: 'table',
  title: 'Top accounts',
  columns: [
    { key: 'name', label: 'Account', align: 'left' },
    { key: 'arr', label: 'ARR', align: 'right' },
  ],
  rows: [
    { name: 'Acme', arr: 1200 },
    { name: 'Globex', arr: null },
  ],
}

describe('ExtensionPanels renderer', () => {
  it('renders nothing for an empty list', () => {
    const { container } = render(<ExtensionPanels panels={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders each panel as a labelled group with its title and description', () => {
    render(<ExtensionPanels panels={[stats, table]} />)
    expect(screen.getByTestId('extension-panels')).toBeInTheDocument()
    const group = screen.getByRole('group', { name: 'Revenue' })
    expect(within(group).getByText('Closed this quarter')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Top accounts' })).toBeInTheDocument()
  })

  it('renders stats items with label, value and hint, and an em dash for a null value', () => {
    render(<ExtensionPanels panels={[stats]} />)
    const group = screen.getByRole('group', { name: 'Revenue' })
    expect(within(group).getByText('Won').nextElementSibling).toHaveTextContent('12')
    expect(within(group).getByText('vs 9 last quarter')).toBeInTheDocument()
    expect(within(group).getByText('Pipeline').nextElementSibling).toHaveTextContent('—')
    expect(within(group).getByText('Dana')).toBeInTheDocument()
  })

  it('renders a table with column headers, right alignment, and a dash for an empty cell', () => {
    render(<ExtensionPanels panels={[table]} />)
    const t = screen.getByRole('table', { name: 'Top accounts' })
    expect(within(t).getByRole('columnheader', { name: 'ARR' })).toHaveClass('text-right')
    expect(within(t).getByRole('columnheader', { name: 'Account' })).toHaveClass('text-left')
    const rows = within(t).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(within(rows[1]).getByText('1200')).toBeInTheDocument()
    expect(within(rows[2]).getAllByRole('cell')[1]).toHaveTextContent('—')
  })

  it('shows "No data." spanning every column for a table with no rows', () => {
    render(<ExtensionPanels panels={[{ ...(table as Extract<ExtensionPanel, { type: 'table' }>), rows: [] }]} />)
    const cell = screen.getByText('No data.')
    expect(cell).toHaveAttribute('colspan', '2')
  })

  it('renders hostile strings as inert text and never derives DOM ids from the payload', () => {
    const hostile: ExtensionPanel = {
      id: '"><img src=x onerror=alert(1)>',
      type: 'stats',
      title: '<b>bold</b>',
      items: [{ label: '<script>x</script>', value: '<i>v</i>' }],
    }
    const { container } = render(<ExtensionPanels panels={[hostile]} />)
    expect(container.querySelector('img, script, b, i')).toBeNull()
    expect(screen.getByText('<b>bold</b>')).toBeInTheDocument()
    const group = screen.getByRole('group')
    expect(group.getAttribute('aria-labelledby')).not.toContain('onerror')
    expect(container.innerHTML).not.toContain('onerror')
  })

  it('renders only the known panels a parsed payload leaves behind (unknown types are dropped upstream)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const parsed = parseExtensionPanels([
      { id: 'u', type: 'chart', title: 'Nope', data: { items: [] } },
      null,
      { id: 's', type: 'stats', title: 'Kept', data: { items: [{ label: 'A', value: 1 }] } },
    ])
    render(<ExtensionPanels panels={parsed} />)
    expect(screen.getAllByRole('group')).toHaveLength(1)
    expect(screen.getByRole('group', { name: 'Kept' })).toBeInTheDocument()
    expect(screen.queryByText('Nope')).toBeNull()
  })
})

describe('series panel (#1774)', () => {
  const chart: ExtensionPanel = {
    id: 'c1',
    type: 'series',
    title: 'Throughput trend',
    labels: ['Mon', 'Tue', 'Wed', 'Thu'],
    series: [
      { label: 'Done', values: [1, 3, null, 4] },
      { label: 'Started', values: [2, -2, 5, 1] },
      { label: 'Only one', values: [null, null, null, 2] },
    ],
  }

  it.each([
    [300, 0],
    [600, 3],
  ])('at a %spx frame draws %s direct labels and always the legend (#3145)', (measured, labels) => {
    vi.stubGlobal('ResizeObserver', class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe() { this.cb([{ contentRect: { width: measured } } as ResizeObserverEntry], this as unknown as ResizeObserver) }
      disconnect() {}
    })
    try {
      render(<ExtensionPanels panels={[chart]} />)
      const img = screen.getByRole('img', { name: /Throughput trend/ })
      expect(img).toHaveAttribute('width', String(measured))
      expect([...img.querySelectorAll('text')].filter((t) => ['Done', 'Started', 'Only one'].includes(t.textContent ?? ''))).toHaveLength(labels)
      expect(within(screen.getByRole('list', { name: 'Throughput trend legend' })).getAllByRole('listitem')).toHaveLength(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('draws an image named by the title and a text summary, with a legend per series', () => {
    render(<ExtensionPanels panels={[chart]} />)
    const img = screen.getByRole('img', { name: /Throughput trend/ })
    expect(img).toHaveAccessibleName(/3 series over 4 points, Mon to Thu: Done, Started, Only one\./)
    const legend = screen.getByRole('list', { name: 'Throughput trend legend' })
    expect(within(legend).getAllByRole('listitem')).toHaveLength(3)
    // Series are told apart without color: a distinct dash per line.
    expect(img.querySelectorAll('polyline')).toHaveLength(2) // Done: one run (Thu is a lone mark); Started: one run
    expect(img.querySelectorAll('[stroke-dasharray]').length).toBeGreaterThan(0)
  })

  it('wraps a long unbroken series label inside its legend item', () => {
    const long = 'x'.repeat(80)
    const panel: ExtensionPanel = { ...chart, series: [{ label: long, values: [1, 2, 3, 4] }] } as ExtensionPanel
    render(<ExtensionPanels panels={[panel]} />)
    const legend = screen.getByRole('list', { name: /legend/ })
    expect(within(legend).getByText(long)).toHaveClass('min-w-0', '[overflow-wrap:anywhere]')
  })

  it('tells four series apart by pairwise-distinct dash patterns and mark shapes', () => {
    const four = {
      ...chart,
      series: ['A', 'B', 'C', 'D'].map((label, i) => ({ label, values: [1 + i, 2 + i, 3 + i] })),
    }
    render(<ExtensionPanels panels={[four]} />)
    const img = screen.getByRole('img', { name: /Throughput trend/ })
    const lines = [...img.querySelectorAll('polyline')]
    expect(lines).toHaveLength(4)
    const dashes = lines.map((l) => l.getAttribute('stroke-dasharray') ?? 'solid')
    expect(new Set(dashes).size).toBe(4)
    // Mark shape per series, read from the last mark of each (one per tag type here).
    const shapeOf = (el: Element) => (el.tagName === 'polygon' ? `polygon:${el.getAttribute('points')?.split(' ').length}` : el.tagName)
    const marks = [...img.querySelectorAll('circle, rect, polygon')]
    const kinds = new Set(marks.map((m) => shapeOf(m)))
    expect(kinds.size).toBeGreaterThanOrEqual(4)
  })

  it('offers the same data as a table, with gaps shown as a dash', async () => {
    const { default: userEvent } = await import('@testing-library/user-event')
    render(<ExtensionPanels panels={[chart]} />)
    await userEvent.click(screen.getByRole('button', { name: 'table' }))
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Point', 'Done', 'Started', 'Only one'])
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(5)
    expect(rows[3]).toHaveTextContent('Wed—5—')
    await userEvent.click(screen.getByRole('button', { name: 'chart' }))
    expect(screen.getByRole('img', { name: /Throughput trend/ })).toBeInTheDocument()
  })

  it('draws a single point and an all-null series without crashing', () => {
    const lone: ExtensionPanel = {
      id: 'c2', type: 'series', title: 'Lone', labels: ['Only'],
      series: [{ label: 'A', values: [5] }, { label: 'B', values: [null] }],
    }
    render(<ExtensionPanels panels={[lone]} />)
    expect(screen.getByRole('img', { name: /Lone/ })).toBeInTheDocument()
  })

  it('draws an all-zero series on a flat axis', () => {
    const zero: ExtensionPanel = {
      id: 'c3', type: 'series', title: 'Flat', labels: ['a', 'b'], series: [{ label: 'Z', values: [0, 0] }],
    }
    render(<ExtensionPanels panels={[zero]} />)
    expect(screen.getByRole('img', { name: /Flat/ })).toBeInTheDocument()
  })

  it('renders payload text as text and takes no class, color or link from it', () => {
    const evil: ExtensionPanel = {
      id: 'c4', type: 'series', title: '<img src=x onerror=alert(1)>', labels: ['<b>x</b>', 'https://evil.test'],
      series: [{ label: '<script>1</script> a very long series label indeed', values: [1, 2] }],
    }
    const { container } = render(<ExtensionPanels panels={[evil]} />)
    expect(container.querySelector('script, b, a')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('series extreme magnitudes (#1774)', () => {
  it('axisTicks terminates on a non-finite max', async () => {
    const { axisTicks } = await import('../utils/chartScale')
    expect(axisTicks(Infinity)).toEqual([0])
    expect(axisTicks(1.5e308).length).toBeLessThan(20)
    expect(axisTicks(NaN)).toEqual([0])
    expect(axisTicks(1e15).length).toBeLessThan(20)
  })

  it('renders a mixed-sign panel at the cap without hanging', () => {
    const cap = 1e15
    const p: ExtensionPanel = {
      id: 'big', type: 'series', title: 'Big', labels: ['a', 'b'],
      series: [{ label: 'S', values: [cap, -cap] }],
    }
    render(<ExtensionPanels panels={[p]} />)
    expect(screen.getByRole('img', { name: /Big/ })).toBeInTheDocument()
  })
})

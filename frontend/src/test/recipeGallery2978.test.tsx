import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ImportBoardModal from '../components/Board/ImportBoardModal'
import SampleGallery from '../components/Board/SampleGallery'
import { getSampleBoardFile, getSampleBundleFile, listSampleBoards } from '../api/boards'
import type { SampleBoardSummary } from '../types'

// #2978: samples with a `recipe` lead the gallery as "Set up for a job"; the rest wait behind a toggle.
vi.mock('../api/auth', () => ({ getSiteConfig: vi.fn().mockResolvedValue({}) }))
vi.mock('../api/boards', () => ({ listSampleBoards: vi.fn(), getSampleBoardFile: vi.fn(), getSampleBundleFile: vi.fn() }))

const sample = (id: string, over: Partial<SampleBoardSummary> = {}): SampleBoardSummary => ({
  id, title: id.toUpperCase(), description: `${id} description.`, swimlane_theme: 'team', card_count: 20,
  includes: ['labels', 'history'], order: 1, schema_version: 2, date_anchor: '2026-03-15', child_sample_id: null, recipe: null, ...over,
})
const recipe = (id: string, over: Partial<SampleBoardSummary> = {}) =>
  sample(id, { recipe: { job: `Run ${id}.`, uses: ['A lane per team, with its lead', 'WIP limits'], leaves_out: ['Checks'] }, ...over })

// Manifest order, so the two kinds are interleaved. Three recipes: the last recipe row is short.
const LIST = [
  sample('o1'), recipe('r1'), recipe('r2', { child_sample_id: 'o2' }), sample('o2'),
  recipe('r3', { recipe: { job: 'Run r3.', uses: ['Labels'], leaves_out: [] } }), sample('o3', { includes: ['labels'] }),
]
const card = (id: string) => {
  const title = id.toUpperCase()
  return screen.getByRole('button', { name: (n) => n === `Use this setup: ${title}` || n === `Use this sample: ${title}` })
}
const titles = () => screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)
const dropzone = () => screen.getByRole('button', { name: /Click to select a \.json, \.csv or \.zip file/ })

async function open(list = LIST) {
  ;(listSampleBoards as Mock).mockResolvedValue(list)
  const user = userEvent.setup()
  render(<ImportBoardModal onImportGroup={vi.fn()} onImport={vi.fn()} onCancel={vi.fn()} />)
  await screen.findByRole('heading', { name: 'Set up for a job' })
  return user
}

beforeEach(() => {
  for (const f of [getSampleBoardFile, getSampleBundleFile]) (f as Mock).mockReset().mockResolvedValue(new Blob(['{}']))
})
afterEach(() => {
  // @ts-expect-error — test cleanup of an optional browser API
  delete window.matchMedia
})

describe('Recipe gallery (#2978)', () => {
  it('shows only the setups, with their count, helper and help link', async () => {
    await open()
    expect(titles()).toEqual(['R1', 'R2', 'R3'])
    expect(screen.getByText('3 setups')).toBeInTheDocument()
    expect(screen.getByText('Each setup is a ready-made board with example cards. You’ll choose what to include next.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Learn more about sample boards, opens docs' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Other samples' })).toBeNull()
    expect(screen.queryByText(/samples? includes?$/i)).toBeNull()
    expect(screen.getByRole('list', { name: 'Set up for a job' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show 3 other samples' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('a setup card says its job, what it uses and leaves out, and describes its button with them', async () => {
    await open()
    const r1 = within(card('r1').closest('li')!)
    expect(r1.getByText('Run r1.')).toBeInTheDocument()
    expect(r1.getByText('Uses: A lane per team, with its lead. WIP limits.')).toBeInTheDocument()
    expect(r1.queryByText(/Swimlanes by|description\.|linked boards/)).toBeNull()
    expect(r1.queryByRole('group', { name: 'Includes' })).toBeNull()
    expect(card('r1')).toHaveTextContent('Use this setup')
    expect(card('r1')).toHaveAccessibleDescription('Run r1. Uses: A lane per team, with its lead. WIP limits. Leaves out: Checks.')
    expect(card('r2')).toHaveAccessibleDescription(/Leaves out: Checks\. 2 linked boards ?: R2 and O2$/)
    // An empty "leaves out" has no line.
    expect(card('r3')).toHaveAccessibleDescription('Run r3. Uses: Labels.')
  })

  it('expanding focuses the first other sample; hiding keeps focus on the toggle', async () => {
    const user = await open()
    await user.click(screen.getByRole('button', { name: 'Show 3 other samples' }))
    await waitFor(() => expect(card('o1')).toHaveFocus())
    const others = within(screen.getByRole('list', { name: 'Other samples' }))
    expect(others.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['O1', 'O2', 'O3'])
    // The shared set is computed over these samples only; the one that differs shows its own.
    expect(screen.getByText('Most samples include')).toBeInTheDocument()
    expect(others.getAllByRole('group', { name: 'Includes' })).toHaveLength(1)
    const hide = screen.getByRole('button', { name: 'Hide other samples' })
    await user.click(hide)
    expect(screen.getByRole('button', { name: 'Show 3 other samples' })).toHaveFocus()
    expect(card('r3')).toHaveAttribute('tabindex', '0') // the remembered card is hidden
  })

  it('names one other sample in the singular, and has no toggle when there is none', async () => {
    await open([recipe('r1'), sample('o1')])
    expect(screen.getByText('1 setup')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show 1 other sample' })).toBeInTheDocument()
  })

  it('has no toggle when every sample is a setup', async () => {
    await open([recipe('r1')])
    expect(screen.queryByRole('button', { name: /other sample/ })).toBeNull()
  })

  it('is one Tab stop, and the arrow keys cross the sections in the same column', async () => {
    const user = await open()
    await user.click(screen.getByRole('button', { name: 'Show 3 other samples' }))
    await waitFor(() => expect(card('o1')).toHaveFocus())
    const press = async (key: string, id: string) => {
      await user.keyboard(`{${key}}`)
      expect(card(id)).toHaveFocus()
    }
    // Rows: r1 r2 / r3 / o1 o2 / o3
    await press('ArrowUp', 'r3')
    await press('ArrowUp', 'r1')
    await press('ArrowUp', 'r1')
    await press('ArrowDown', 'r3')
    await press('ArrowDown', 'o1')
    await press('ArrowRight', 'o2')
    await press('ArrowUp', 'r3') // clamped: that row has one card
    await press('ArrowRight', 'o1')
    await press('ArrowDown', 'o3')
    await press('ArrowDown', 'o3')
    await press('Home', 'r1')
    await press('End', 'o3')
    await press('Home', 'r1')
    await press('ArrowRight', 'r2')
    await press('ArrowRight', 'r3')
    await press('ArrowLeft', 'r2')
    expect(screen.getAllByRole('button', { name: /^Use this/ }).filter((b) => b.tabIndex === 0)).toEqual([card('r2')])
  })

  it('Down from the second column lands in the second column, or the last card there is', async () => {
    const user = await open([recipe('r1'), recipe('r2'), sample('o1')])
    await user.click(screen.getByRole('button', { name: 'Show 1 other sample' }))
    await waitFor(() => expect(card('o1')).toHaveFocus())
    await user.keyboard('{Home}{ArrowRight}{ArrowDown}')
    expect(card('o1')).toHaveFocus()
  })

  it('in one column, Down and Up step one card across the sections', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 559px'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia
    const user = await open()
    await user.click(screen.getByRole('button', { name: 'Show 3 other samples' }))
    await waitFor(() => expect(card('o1')).toHaveFocus())
    await user.keyboard('{ArrowUp}')
    expect(card('r3')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(card('o1')).toHaveFocus()
  })

  it('"Go to upload" focuses the dropzone, and holds still while the gallery is disabled', async () => {
    const user = await open()
    await user.click(screen.getByRole('button', { name: 'Have a file? Go to upload' }))
    expect(dropzone()).toHaveFocus()
    render(
      <SampleGallery samples={LIST} listState="ready" pending={null} expanded={false} onExpandedChange={vi.fn()} onSelect={vi.fn()}
        onRetryList={vi.fn()} focusRequest={null} onGoToUpload={vi.fn()} disabled />,
    )
    expect(screen.getAllByRole('button', { name: 'Have a file? Go to upload' })[1]).toBeDisabled()
  })

  it('imports a setup like any sample, and says how to leave the example cards out', async () => {
    const user = await open()
    await user.click(card('r1'))
    await screen.findByText(/From sample:/)
    expect(getSampleBoardFile).toHaveBeenCalledWith('r1', expect.any(AbortSignal))
    expect(screen.getByRole('group', { name: 'Include' })).toHaveAccessibleDescription(
      'Board structure (name, columns, swimlanes, custom fields) is always imported. To set up the board without example cards, clear Cards.')
  })

  it('a linked setup fetches both boards and never shows that line; nor does an ordinary sample', async () => {
    const user = await open()
    await user.click(card('r2'))
    const both = await screen.findByRole('checkbox', { name: 'Also import its child board, O2' })
    expect(getSampleBundleFile).toHaveBeenCalledWith('r2', expect.any(AbortSignal))
    await user.click(both)
    expect(screen.getByRole('group', { name: 'Include' })).toHaveAccessibleDescription(/is always imported\.$/)
    await user.click(screen.getByRole('button', { name: /^Change sample/ }))
    await waitFor(() => expect(card('r2')).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'Show 3 other samples' }))
    await user.click(card('o1'))
    await screen.findByText(/From sample:/)
    expect(screen.getByRole('group', { name: 'Include' })).toHaveAccessibleDescription(/is always imported\.$/)
  })

  it('Change after an other sample opens the section again and returns to it', async () => {
    const user = await open()
    await user.click(screen.getByRole('button', { name: 'Show 3 other samples' }))
    await user.click(card('o3'))
    await screen.findByText(/From sample:/)
    await user.click(screen.getByRole('button', { name: /^Change sample/ }))
    await waitFor(() => expect(card('o3')).toHaveFocus())
  })

  it('a setup that fails to load offers Try again', async () => {
    ;(getSampleBoardFile as Mock).mockRejectedValueOnce(new Error('network'))
    const user = await open()
    await user.click(card('r1'))
    expect(await screen.findByRole('button', { name: 'Try again, R1 sample' })).toHaveTextContent('Try again')
  })
})

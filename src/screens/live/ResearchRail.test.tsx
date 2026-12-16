import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { cardsIn } from '@/engine/model'
import type { MapStore } from '@/engine/store'
import { fixtureStore } from './fixture'
import { fixtureSession } from './fixture-session'
import { LiveHarness } from './harness'
import { seedResearch } from './research-fixture'
import { ResearchRail } from './ResearchRail'
import type { SessionActions } from './session'
import { TopicCard } from './TopicCard'

const topicNamed = (store: MapStore, title: string) =>
  Object.values(store.getState().topics).find(
    topic => topic.kind === 'topic' && topic.title === title
  )

function show(seed = true, actions: Partial<SessionActions> = {}) {
  const store = fixtureStore({ until: 's022' })
  const { session } = fixtureSession({ until: 's022' })
  const first = seed ? seedResearch(store, session) : null
  const onNotify = vi.fn()
  const onFocusTopic = vi.fn()
  const lead = topicNamed(store, 'Lead times')
  render(
    <LiveHarness
      store={store}
      session={session}
      actions={actions}
      onNotify={onNotify}
      onFocusTopic={onFocusTopic}
    >
      <ResearchRail />
      <TopicCard topicId={lead?.id ?? ''} />
    </LiveHarness>
  )
  return { store, session, first, onNotify, onFocusTopic, lead }
}

const rail = () => screen.getByRole('region', { name: /^RESEARCH/ })

const item = (question: RegExp) =>
  screen
    .getByRole('button', { name: question, expanded: false })
    .closest('li') as HTMLElement

describe('ResearchRail', () => {
  it('is a box to ask in, and nothing else, until something is asked', () => {
    show(false)
    expect(
      screen.getByRole('textbox', { name: 'Research a question on the web' })
    ).toBeVisible()
    expect(within(rail()).queryByRole('list')).toBeNull()
    expect(screen.getByRole('heading', { name: 'RESEARCH' })).toBeVisible()
  })

  it('asks what was typed, under the topic the talk is on', () => {
    const research = vi.fn()
    const { store } = show(false, { research })
    const box = screen.getByRole('textbox', {
      name: 'Research a question on the web',
    })
    fireEvent.change(box, { target: { value: '  MAS licence for a fund  ' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    // The fixture's talk is on Lead times at this point.
    expect(research).toHaveBeenCalledWith(
      'MAS licence for a fund',
      topicNamed(store, 'Lead times')?.id
    )
    expect(box).toHaveValue('')

    fireEvent.keyDown(box, { key: 'Enter' })
    expect(research).toHaveBeenCalledTimes(1)
  })

  it('lists what was asked, newest first, with how far each is', () => {
    show()
    const rows = screen
      .getAllByRole('listitem')
      .filter(row => row.hasAttribute('data-research-id'))
    expect(rows.map(row => row.getAttribute('data-status'))).toEqual([
      'running',
      'done',
      'done',
    ])
    expect(rows[0]).toHaveTextContent('00:02:21 · looking it up…')
    expect(rows[1]).toHaveTextContent('00:02:08 · answer ready')
    expect(rows[2]).toHaveTextContent('00:01:36 · answer ready')
    expect(within(rows[2] as HTMLElement).getByText('new')).toBeVisible()
    expect(within(rail()).getByRole('status')).toHaveTextContent(
      '1 new · 1 out'
    )
  })

  it('opens an answer with its pages, and that takes the new mark off', () => {
    const readResearch = vi.fn()
    const openSource = vi.fn()
    const { session } = show(true, { readResearch, openSource })
    const fee = item(/setup fee/)
    expect(within(fee).queryByText(/sits in the middle/)).toBeNull()
    fireEvent.click(within(fee).getByRole('button', { name: /setup fee/ }))

    const cardId = fee.getAttribute('data-research-id') ?? ''
    expect(readResearch).toHaveBeenCalledWith(cardId)
    expect(within(fee).getByText(/sits in the middle \[1\]\[2\]/)).toBeVisible()
    const sources = within(fee).getByRole('list', { name: 'Sources' })
    expect(within(sources).getAllByRole('button')).toHaveLength(2)
    expect(sources).toHaveTextContent('uniform-buyer.example')

    fireEvent.click(within(sources).getAllByRole('button')[1] as HTMLElement)
    expect(openSource).toHaveBeenCalledWith(cardId, 1)
    expect(
      within(fee).getByText(/Written on this PC from these pages/)
    ).toBeVisible()
    expect(session.getState().research[cardId]?.query).toMatch(/setup fee/)
  })

  it('shows where on the map a question came up', () => {
    const { onFocusTopic, store } = show()
    const fee = item(/setup fee/)
    fireEvent.click(within(fee).getByRole('button', { name: /setup fee/ }))
    fireEvent.click(within(fee).getByRole('button', { name: 'Show on map' }))
    expect(onFocusTopic).toHaveBeenCalledWith(topicNamed(store, 'Pricing')?.id)
  })

  it('says what to do when the search is not set up, and can ask again', () => {
    const openSettings = vi.fn()
    const retryResearch = vi.fn()
    const { session } = show(true, { openSettings, retryResearch })
    const [cardId, out] = Object.entries(session.getState().research).find(
      ([, research]) => research.status === 'running'
    ) ?? ['', undefined]
    if (!out) throw new Error('no running research in the fixture')
    act(() =>
      session.setState(state => ({
        research: {
          ...state.research,
          [cardId]: {
            ...out,
            status: 'failed',
            reason: 'no_key',
            unread: true,
          },
        },
      }))
    )

    const failed = item(/Dongguan/)
    expect(failed).toHaveTextContent('no answer')
    fireEvent.click(within(failed).getByRole('button', { name: /Dongguan/ }))
    expect(within(failed).getByRole('alert')).toHaveTextContent(
      'Web search is not set up yet. It needs a key, in Settings.'
    )
    fireEvent.click(
      within(failed).getByRole('button', { name: 'Open Settings' })
    )
    expect(openSettings).toHaveBeenCalledWith('research')
    fireEvent.click(within(failed).getByRole('button', { name: 'Ask again' }))
    expect(retryResearch).toHaveBeenCalledWith(cardId)
  })

  it('takes research off the map on Remove, with an undo', () => {
    const { store, onNotify, lead } = show()
    const before = cardsIn(store.getState(), lead?.id ?? '').length
    const polos = item(/28 days a normal lead time/)
    fireEvent.click(within(polos).getByRole('button', { name: /28 days/ }))
    fireEvent.click(within(polos).getByRole('button', { name: 'Remove' }))
    expect(cardsIn(store.getState(), lead?.id ?? '')).toHaveLength(before - 1)
    expect(onNotify).toHaveBeenCalledWith('Research removed from the map.')
    expect(screen.queryByText(/28 days a normal lead time/)).toBeNull()
    store.undo()
    expect(cardsIn(store.getState(), lead?.id ?? '')).toHaveLength(before)
  })
})

describe('a research card on the map', () => {
  it('shows the question and how far it is, and opens in the rail', () => {
    const readResearch = vi.fn()
    show(true, { readResearch })
    const card = screen.getByRole('button', {
      name: 'Research: Dongguan polo factories: minimum order quantity',
    })
    expect(card).toHaveTextContent('looking it up…')
    expect(card.closest('li')).toHaveAttribute('data-research', 'running')

    const answered = screen.getByRole('button', {
      name: /^Research: Is 28 days a normal lead time/,
    })
    expect(answered).toHaveTextContent('answer ready')
    fireEvent.click(answered)
    // The same question is now open in the rail, with its answer.
    expect(screen.getByText(/within the normal range \[1\]/)).toBeVisible()
    expect(readResearch).toHaveBeenCalledWith(
      answered.closest('li')?.getAttribute('data-card-id')
    )
  })

  it('offers to check any other card on the web', () => {
    const research = vi.fn()
    const { onNotify, lead, store } = show(false, { research })
    const [note] = cardsIn(store.getState(), lead?.id ?? '')
    const row = screen.getByText(note?.text ?? '').closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Research this' }))
    expect(research).toHaveBeenCalledWith(note?.text, lead?.id)
    expect(onNotify).toHaveBeenCalledWith(
      'Looking it up. The answer comes under Research.'
    )
  })
})

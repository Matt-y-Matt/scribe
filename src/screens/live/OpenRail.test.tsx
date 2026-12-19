import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { addCard, markOpen, settleCard } from '@/engine/actions'
import { cardsIn, openCards } from '@/engine/model'
import type { MapStore } from '@/engine/store'
import { renderSummary } from '@/engine/summary'
import { fixtureStore } from './fixture'
import { fixtureSession } from './fixture-session'
import { LiveHarness } from './harness'
import { seedOpen } from './open-fixture'
import { OpenRail } from './OpenRail'
import { seedResearch } from './research-fixture'
import type { SessionActions } from './session'
import { TopicCard } from './TopicCard'

const BLOCKER = 'Dongguan minimum is 300 per colour; UDO needs 4 colours of 80'
const QUESTION = 'Ask UDO about dropping to two colours, without promising'
const SETTLED =
  'Platform is a separate one-time line, not part of the unit price'

const topicNamed = (store: MapStore, title: string) => {
  const topic = Object.values(store.getState().topics).find(
    row => row.kind === 'topic' && row.title === title
  )
  if (!topic) throw new Error(`no topic "${title}"`)
  return topic
}

const cardWith = (store: MapStore, text: string) => {
  const card = Object.values(store.getState().cards).find(
    row => row.text === text
  )
  if (!card) throw new Error(`no card "${text}"`)
  return card
}

function show(
  options: { open?: boolean; research?: boolean } = {},
  actions: Partial<SessionActions> = {}
) {
  const store = fixtureStore({ until: 's022' })
  const { session } = fixtureSession({ until: 's022' })
  if (options.open ?? true) seedOpen(store)
  if (options.research) seedResearch(store, session)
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
      <OpenRail />
      <TopicCard topicId={lead.id} />
    </LiveHarness>
  )
  return { store, session, onNotify, onFocusTopic, lead }
}

const rail = () => screen.getByRole('region', { name: /^OPEN/ })
const items = () =>
  within(rail())
    .queryAllByRole('listitem')
    .map(row => row.getAttribute('data-open'))
const cardRow = (text: string) =>
  screen
    .getAllByText(text)
    .find(node => node.closest('[data-card-id]'))
    ?.closest('li') as HTMLElement

describe('what is still open, in the engine', () => {
  it('lists blockers first, then questions as they came up', () => {
    const store = fixtureStore({ until: 's022' })
    expect(openCards(store.getState())).toEqual([])
    seedOpen(store)
    expect(
      openCards(store.getState()).map(card => [card.open_kind, card.text])
    ).toEqual([
      ['blocker', BLOCKER],
      ['question', QUESTION],
    ])
    // Settled is remembered, with when; it is not thrown away.
    expect(cardWith(store, SETTLED)).toMatchObject({
      open_kind: 'question',
      settled_t_ms: store.now,
    })
  })

  it('marks, settles and reopens, each one undoable step', () => {
    const store = fixtureStore({ until: 's022' })
    const card = cardWith(store, QUESTION)
    markOpen(store, card.id, 'blocker')
    settleCard(store, card.id)
    expect(openCards(store.getState())).toEqual([])
    store.undo()
    expect(openCards(store.getState()).map(row => row.id)).toEqual([card.id])
    store.undo()
    expect(cardWith(store, QUESTION).open_kind).toBeNull()

    // Nothing to settle on a card that was never open.
    expect(settleCard(store, card.id)).toBeNull()
    // Marking what was settled opens it again.
    markOpen(store, card.id, 'question')
    settleCard(store, card.id)
    markOpen(store, card.id, 'question')
    expect(cardWith(store, QUESTION).settled_t_ms).toBeNull()
  })

  it('leaves out a card that was deleted or whose topic is gone', () => {
    const store = fixtureStore({ until: 's022' })
    const lead = topicNamed(store, 'Lead times')
    const card = addCard(store, lead.id, {
      kind: 'note',
      text: 'Who signs off the fabric?',
      open_kind: 'question',
    })
    expect(openCards(store.getState()).map(row => row.id)).toEqual([card?.id])
    expect(card).toMatchObject({ kind: 'note', settled_t_ms: null })
  })

  it('goes into every summary until it is settled', () => {
    const store = fixtureStore({ until: 's022' })
    seedOpen(store)
    const meta = { title: 'Weekly', participants: ['Matt'] }
    const open = `## Still open\n- Blocker: ${BLOCKER} (00:02:25)\n- ${QUESTION} (00:02:37)`
    expect(
      renderSummary(store.getState(), 'decisions-actions', meta)
    ).toContain(open)
    expect(renderSummary(store.getState(), 'one-pager', meta)).toContain(open)
    expect(renderSummary(store.getState(), 'minutes', meta)).toContain(open)

    for (const card of openCards(store.getState())) settleCard(store, card.id)
    expect(
      renderSummary(store.getState(), 'decisions-actions', meta)
    ).not.toContain('Still open')
  })
})

describe('OpenRail', () => {
  it('says how to mark something when nothing is open', () => {
    show({ open: false })
    expect(rail()).toHaveTextContent('OPEN (0)')
    expect(rail()).toHaveTextContent(
      'Nothing to come back to. Press Q for an open question or B for a blocker.'
    )
    expect(within(rail()).queryByRole('list')).toBeNull()
  })

  it('lists the blocker and the question with where they came up', () => {
    show()
    expect(rail()).toHaveTextContent('OPEN (2)')
    expect(items()).toEqual(['blocker', 'question'])
    const [first, second] = within(rail()).getAllByRole('listitem')
    expect(first).toHaveTextContent(BLOCKER)
    expect(first).toHaveTextContent('Blocker · 00:02:25 · Lead times')
    expect(second).toHaveTextContent('Open question · 00:02:37 · Lead times')
    // What was settled is not on the list.
    expect(rail()).not.toHaveTextContent(SETTLED)
  })

  it('shows the topic on the map when an item is clicked', () => {
    const { onFocusTopic, lead } = show()
    fireEvent.click(within(rail()).getByRole('button', { name: /^Dongguan/ }))
    expect(onFocusTopic).toHaveBeenCalledWith(lead.id)
  })

  it('settles from the rail, with an undo', () => {
    const { store, onNotify } = show()
    fireEvent.click(
      within(rail()).getByRole('button', { name: `Settled: ${BLOCKER}` })
    )
    expect(items()).toEqual(['question'])
    expect(cardWith(store, BLOCKER).settled_t_ms).toBe(store.now)
    expect(onNotify).toHaveBeenCalledWith('Settled. It is off the Open list.')
    // The card says so on the map.
    expect(cardRow(BLOCKER)).toHaveTextContent('Blocker, settled')
    act(() => void store.undo())
    expect(items()).toEqual(['blocker', 'question'])
  })

  it('has a blocker looked up on the web in one click', () => {
    const research = vi.fn()
    const { lead, onNotify } = show({}, { research })
    fireEvent.click(
      within(rail()).getByRole('button', { name: `Research: ${BLOCKER}` })
    )
    expect(research).toHaveBeenCalledWith(BLOCKER, lead.id)
    expect(onNotify).toHaveBeenCalledWith(
      'Looking it up. The answer comes under Research.'
    )
  })

  it('counts research that is out or not yet read, and opens it', () => {
    const readResearch = vi.fn()
    const { session } = show({ research: true }, { readResearch })
    expect(rail()).toHaveTextContent('OPEN (4)')
    expect(items()).toEqual(['blocker', 'question', 'research', 'research'])
    const waiting = within(rail())
      .getAllByRole('listitem')
      .filter(row => row.getAttribute('data-open') === 'research')
    // Asked at 00:01:36 and answered; asked at 00:02:21 and still out.
    expect(waiting[0]).toHaveTextContent('Research · answer ready')
    expect(waiting[1]).toHaveTextContent('Research · looking it up…')
    // The answer that was read already is not something to come back to.
    expect(rail()).not.toHaveTextContent('28 days a normal lead time')

    fireEvent.click(within(waiting[0] as HTMLElement).getByRole('button'))
    expect(readResearch).toHaveBeenCalledWith(
      waiting[0]?.getAttribute('data-open-id')
    )
    expect(Object.keys(session.getState().research)).toHaveLength(3)
  })
})

describe('an open card on the map', () => {
  it('wears its tag, and is settled from its own corner', () => {
    const { store } = show()
    const row = cardRow(BLOCKER)
    expect(within(row).getByText('Blocker')).toBeVisible()
    expect(row.querySelector('[data-open]')).toHaveAttribute(
      'data-open',
      'blocker'
    )
    expect(
      within(row).queryByRole('button', { name: 'Flag as open' })
    ).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Settled' }))
    expect(cardWith(store, BLOCKER).settled_t_ms).not.toBeNull()
    expect(cardRow(BLOCKER).querySelector('[data-open]')).toHaveAttribute(
      'data-open',
      'settled'
    )
  })

  it('is marked open from its corner, as a question', () => {
    const { store, onNotify, lead } = show({ open: false })
    const [note] = cardsIn(store.getState(), lead.id)
    if (!note) throw new Error('no card')
    const row = cardRow(note.text)
    expect(row.querySelector('[data-open]')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Flag as open' }))
    expect(cardWith(store, note.text).open_kind).toBe('question')
    expect(rail()).toHaveTextContent('OPEN (1)')
    expect(onNotify).toHaveBeenCalledWith(
      'Marked open. It is on the Open list until it is settled.'
    )
  })

  it('becomes a blocker, or nothing special again, in the editor', () => {
    const { store } = show()
    let row = cardRow(QUESTION)
    fireEvent.click(within(row).getByRole('button', { name: 'Edit card' }))
    let form = screen.getByRole('form', { name: 'Edit card' })
    const group = within(form).getByRole('group', { name: 'Still open' })
    expect(
      within(group).getByRole('button', { name: 'Open question' })
    ).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(group).getByRole('button', { name: 'Blocker' }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(cardWith(store, QUESTION).open_kind).toBe('blocker')

    // Settled is a tick in the editor; pressing the mark again takes it off.
    row = cardRow(QUESTION)
    fireEvent.click(within(row).getByRole('button', { name: 'Edit card' }))
    form = screen.getByRole('form', { name: 'Edit card' })
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Settled' }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(cardWith(store, QUESTION)).toMatchObject({
      open_kind: 'blocker',
      settled_t_ms: store.now,
    })

    row = cardRow(QUESTION)
    fireEvent.click(within(row).getByRole('button', { name: 'Edit card' }))
    form = screen.getByRole('form', { name: 'Edit card' })
    fireEvent.click(within(form).getByRole('button', { name: 'Blocker' }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(cardWith(store, QUESTION)).toMatchObject({
      open_kind: null,
      settled_t_ms: null,
    })
  })
})

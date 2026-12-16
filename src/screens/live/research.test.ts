import { describe, expect, it, vi } from 'vitest'
import { addCard, addTopic } from '@/engine/actions'
import { cardsIn, topicsUnder, unplannedHeader } from '@/engine/model'
import { MapStore } from '@/engine/store'
import type { JobRow, WebResult } from '@/ipc'
import { BackendError } from '@/lib/backend'
import {
  createResearcher,
  jobOf,
  researchByCard,
  researchCounts,
  researchOf,
  researchStatus,
  RESEARCH_TOPIC,
  type Research,
} from './research'
import { createSessionStore, emptySession } from './session'

const PAGES: WebResult[] = [
  {
    title: 'Lead times',
    url: 'https://a.example/lead',
    content: '20–30 days.',
  },
  { title: 'Polos', url: 'https://b.example/polos', content: 'Caps 12 days.' },
]

const chatReply = (answer: string, found = true) =>
  JSON.stringify({ message: { content: JSON.stringify({ found, answer }) } })

function setup(
  patch: {
    webSearch?: (query: string) => Promise<WebResult[]>
    ollamaChat?: (body: string) => Promise<string>
  } = {}
) {
  const store = new MapStore({
    meeting: {
      id: 'm_1',
      title: 'Weekly',
      mode: 'group',
      participants: ['Matt', 'Zach'],
    },
    agenda: ['Suppliers'],
  })
  const session = createSessionStore(emptySession('m_1', 'Weekly'))
  const saved: JobRow[] = []
  const backend = {
    webSearch: vi.fn(patch.webSearch ?? (async () => PAGES)),
    ollamaChat: vi.fn(
      patch.ollamaChat ?? (async () => chatReply('About 28 days [1].'))
    ),
    saveJob: vi.fn(async (job: JobRow) => {
      saved.push(job)
    }),
    openSource: vi.fn(async () => undefined),
  }
  const researcher = createResearcher({
    backend,
    store,
    session,
    meetingId: 'm_1',
  })
  const header = Object.values(store.getState().topics).find(
    topic => topic.title === 'Suppliers'
  )
  const topic = addTopic(store, header?.id ?? '', 'Lead times')
  if (!topic) throw new Error('no topic')
  const only = () => {
    const all = Object.values(session.getState().research)
    expect(all).toHaveLength(1)
    return all[0] as Research
  }
  return { store, session, backend, researcher, topic, saved, only }
}

describe('asking for research', () => {
  it('marks the spot at once and brings the answer back later', async () => {
    let found: (pages: WebResult[]) => void = () => undefined
    const { store, researcher, topic, backend, saved, only } = setup({
      webSearch: () => new Promise(resolve => (found = resolve)),
    })
    store.tick(125_000)
    const asking = researcher.ask('  Is 28 days\n normal for polos? ', topic.id)

    // Before the search answers: the card is on the map, under the topic.
    const [card] = cardsIn(store.getState(), topic.id)
    expect(card).toMatchObject({
      kind: 'research',
      text: 'Is 28 days normal for polos?',
      source: 'scribe',
      created_t_ms: 125_000,
    })
    expect(only()).toMatchObject({
      cardId: card?.id,
      status: 'running',
      unread: false,
      askedTMs: 125_000,
    })
    expect(researchStatus(only())).toBe('looking it up…')
    expect(backend.webSearch).toHaveBeenCalledWith(
      'Is 28 days normal for polos?'
    )

    found(PAGES)
    await expect(asking).resolves.toBe(card?.id)
    expect(only()).toMatchObject({
      status: 'done',
      answer: 'About 28 days [1].',
      found: true,
      unread: true,
      reason: null,
      sources: [
        { title: 'Lead times', url: 'https://a.example/lead' },
        { title: 'Polos', url: 'https://b.example/polos' },
      ],
    })
    expect(researchStatus(only())).toBe('answer ready')
    // Saved when asked and again when answered, under one id.
    expect(saved.map(job => job.status)).toEqual(['running', 'done'])
    expect(new Set(saved.map(job => job.id)).size).toBe(1)
    expect(saved[1]).toMatchObject({
      meeting_id: 'm_1',
      kind: 'research',
      query: 'Is 28 days normal for polos?',
      card_id: card?.id,
    })
  })

  it('tells the model the topic, and never the pages’ text to the session', async () => {
    const { researcher, topic, backend, only } = setup()
    await researcher.ask('polo lead time', topic.id)
    const body = JSON.parse(backend.ollamaChat.mock.calls[0]?.[0] ?? '{}') as {
      messages: { content: string }[]
    }
    expect(body.messages[1]?.content).toContain('IT CAME UP UNDER: Lead times')
    expect(JSON.stringify(only())).not.toContain('20–30 days.')
  })

  it('goes where the talk is when no topic is named', async () => {
    const { store, researcher, topic } = setup()
    const other = addTopic(store, topic.parent_id ?? '', 'Prices')
    store.tick(10_000)
    addCard(store, other?.id ?? '', { kind: 'note', text: 'Quote 42 a set' })
    await researcher.ask('usual price of a polo')
    expect(
      cardsIn(store.getState(), other?.id ?? '').map(card => card.kind)
    ).toEqual(['note', 'research'])
  })

  it('makes a Research topic when the map has nothing yet', async () => {
    const { store } = setup()
    const empty = new MapStore({
      meeting: store.getState().meeting,
      agenda: [],
    })
    const session = createSessionStore(emptySession('m_1', 'Weekly'))
    const lone = createResearcher({
      backend: {
        webSearch: async () => [],
        ollamaChat: async () => '',
        saveJob: async () => undefined,
        openSource: async () => undefined,
      },
      store: empty,
      session,
      meetingId: 'm_1',
    })
    await lone.ask('first question')
    await lone.ask('second question')
    const unplanned = unplannedHeader(empty.getState())
    const topics = topicsUnder(empty.getState(), unplanned?.id ?? '')
    // One Research topic, with both questions in it.
    expect(topics.map(topic => topic.title)).toEqual([RESEARCH_TOPIC])
    expect(
      cardsIn(empty.getState(), topics[0]?.id ?? '').map(card => card.text)
    ).toEqual(['first question', 'second question'])
  })

  it('asks nothing for an empty question', async () => {
    const { store, researcher, topic, backend } = setup()
    await expect(researcher.ask('   ', topic.id)).resolves.toBeNull()
    expect(cardsIn(store.getState(), topic.id)).toEqual([])
    expect(backend.webSearch).not.toHaveBeenCalled()
  })

  it('can be undone like anything else a person does', async () => {
    const { store, researcher, topic } = setup()
    await researcher.ask('polo lead time', topic.id)
    expect(cardsIn(store.getState(), topic.id)).toHaveLength(1)
    store.undo()
    expect(cardsIn(store.getState(), topic.id)).toHaveLength(0)
  })
})

describe('when there is no answer', () => {
  it.each([
    ['no_search_key', 'no_key'],
    ['search_refused', 'refused'],
    ['search_limit', 'limit'],
  ] as const)('says why the search did not run (%s)', async (kind, reason) => {
    const { store, researcher, topic, backend, only, saved } = setup({
      webSearch: async () => {
        throw new BackendError({ kind })
      },
    })
    await researcher.ask('polo lead time', topic.id)
    // The card stays: it still marks what to come back to.
    expect(cardsIn(store.getState(), topic.id)).toHaveLength(1)
    expect(only()).toMatchObject({ status: 'failed', reason, unread: true })
    expect(researchStatus(only())).toBe('no answer')
    expect(backend.ollamaChat).not.toHaveBeenCalled()
    expect(saved.at(-1)?.status).toBe('failed')
  })

  it('says so when the PC is offline or the search breaks', async () => {
    const offline = setup({
      webSearch: async () => {
        throw new BackendError({ kind: 'search_offline', detail: 'dns' })
      },
    })
    await offline.researcher.ask('q', offline.topic.id)
    expect(offline.only().reason).toBe('offline')

    const broken = setup({
      webSearch: async () => {
        throw new Error('boom')
      },
    })
    await broken.researcher.ask('q', broken.topic.id)
    expect(broken.only().reason).toBe('search')
  })

  it('does not ask the model when no page was found', async () => {
    const { researcher, topic, backend, only } = setup({
      webSearch: async () => [],
    })
    await researcher.ask('polo lead time', topic.id)
    expect(only()).toMatchObject({
      status: 'done',
      answer: null,
      found: false,
      sources: [],
      reason: null,
    })
    expect(researchStatus(only())).toBe('nothing found')
    expect(backend.ollamaChat).not.toHaveBeenCalled()
  })

  it('keeps the pages when the model on this PC writes nothing', async () => {
    const { researcher, topic, only } = setup({
      ollamaChat: async () => {
        throw new BackendError({ kind: 'local_ai', detail: 'down' })
      },
    })
    await researcher.ask('polo lead time', topic.id)
    expect(only()).toMatchObject({
      status: 'done',
      answer: null,
      reason: 'model',
    })
    expect(only().sources).toHaveLength(2)
    expect(researchStatus(only())).toBe('2 pages found')
  })

  it('keeps "the pages do not say" apart from an answer', async () => {
    const { researcher, topic, only } = setup({
      ollamaChat: async () => chatReply('They cover caps only [2].', false),
    })
    await researcher.ask('polo lead time', topic.id)
    expect(only()).toMatchObject({ status: 'done', found: false })
    expect(researchStatus(only())).toBe('not answered')
  })

  it('asks again on request, with the same card and job', async () => {
    let online = false
    const { store, researcher, topic, only, saved } = setup({
      webSearch: async () => {
        if (!online)
          throw new BackendError({ kind: 'search_offline', detail: '' })
        return PAGES
      },
    })
    const cardId = await researcher.ask('polo lead time', topic.id)
    expect(only().status).toBe('failed')
    online = true
    await researcher.retry(cardId ?? '')
    expect(only()).toMatchObject({
      status: 'done',
      answer: 'About 28 days [1].',
      reason: null,
    })
    expect(cardsIn(store.getState(), topic.id)).toHaveLength(1)
    expect(new Set(saved.map(job => job.id)).size).toBe(1)
  })
})

describe('reading and opening', () => {
  it('drops the new mark once, and saves that', async () => {
    const { researcher, topic, only, saved } = setup()
    const cardId = (await researcher.ask('polo lead time', topic.id)) ?? ''
    expect(researchCounts({ [cardId]: only() })).toEqual({
      running: 0,
      unread: 1,
    })
    const before = saved.length
    researcher.read(cardId)
    researcher.read(cardId)
    expect(only().unread).toBe(false)
    expect(saved).toHaveLength(before + 1)
    expect(researchOf(saved.at(-1) as JobRow)?.unread).toBe(false)
  })

  it('opens a source by its place in the saved job', async () => {
    const { researcher, topic, backend, only } = setup()
    const cardId = (await researcher.ask('polo lead time', topic.id)) ?? ''
    researcher.openSource(cardId, 1)
    expect(backend.openSource).toHaveBeenCalledWith(only().jobId, 1)
    researcher.openSource(cardId, 7)
    researcher.openSource('c_unknown', 0)
    expect(backend.openSource).toHaveBeenCalledTimes(1)
  })
})

describe('saved research', () => {
  const done: Research = {
    jobId: 'j_1',
    cardId: 'c_1',
    query: 'polo lead time',
    status: 'done',
    answer: 'About 28 days [1].',
    found: true,
    sources: [{ title: 'Lead times', url: 'https://a.example/lead' }],
    reason: null,
    unread: true,
    askedTMs: 125_000,
  }

  it('comes back as it was saved', () => {
    expect(researchOf(jobOf('m_1', done))).toEqual(done)
    expect(researchByCard([jobOf('m_1', done)])).toEqual({ c_1: done })
  })

  it('says research the app was closed on was cut off', () => {
    const running = jobOf('m_1', {
      ...done,
      status: 'running',
      answer: null,
      sources: [],
      unread: false,
    })
    expect(researchOf(running)).toMatchObject({
      status: 'failed',
      reason: 'interrupted',
    })
  })

  it('leaves out rows that are not research or have no card', () => {
    const row = jobOf('m_1', done)
    expect(researchOf({ ...row, kind: 'export' })).toBeNull()
    expect(researchOf({ ...row, card_id: null })).toBeNull()
    // A result that cannot be read is still the question.
    expect(researchOf({ ...row, result_json: '{' })).toMatchObject({
      query: 'polo lead time',
      answer: null,
      sources: [],
    })
  })
})

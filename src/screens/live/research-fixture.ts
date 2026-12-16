import { addCard } from '@/engine/actions'
import type { MapStore } from '@/engine/store'
import type { WebResult } from '@/ipc'
import { createResearcher, type Research } from './research'
import type { SessionActions, SessionStore } from './session'

// Research in the `?screen=live-research` state and in a plain `vite dev`:
// there is no core and no web behind a fixture, so the search answers with
// made-up pages after a moment and the "model" with a made-up answer. The
// sites are example names; nothing here is a fact about anything.

const PAGES: WebResult[] = [
  {
    title: 'Garment lead times: what to expect from South China factories',
    url: 'https://sourcing-notes.example/lead-times-south-china',
    content:
      'Knitted polo shirts usually take 20 to 30 days from fabric approval. A new fabric mill adds 7 to 10 days.',
  },
  {
    title: 'Polo shirt production timeline',
    url: 'https://apparel-handbook.example/polo-timeline',
    content:
      'Caps and other cut-and-sew accessories run 10 to 14 days. Polos run longer because the knit fabric is made to order.',
  },
  {
    title: 'Forum: is 28 days normal for polos?',
    url: 'https://makers-forum.example/t/28-days-polos',
    content: 'Several buyers report 25 to 35 days in peak season.',
  },
]

const ANSWER =
  'Twenty to thirty days from fabric approval is usual for knitted polos, so 28 days is within the normal range [1]. A change of fabric mill by itself adds 7 to 10 days [1]. Caps run 10 to 14 days [2]. Buyers report 25 to 35 days in peak season [3].'

const WAIT_MS = 1_800

const topicNamed = (store: MapStore, title: string) =>
  Object.values(store.getState().topics).find(
    topic => topic.kind === 'topic' && topic.title === title
  )

/**
 * Puts three pieces of research on the fixture meeting: one answered and
 * read, one answered and new, one still out. Returns the first's card id,
 * which the screen opens.
 */
export function seedResearch(
  store: MapStore,
  session: SessionStore
): string | null {
  const rows: {
    topic: string
    query: string
    tMs: number
    research: Partial<Research>
  }[] = [
    {
      topic: 'Lead times',
      query: 'Is 28 days a normal lead time for polo shirts from Guangzhou?',
      tMs: 128_000,
      research: {
        status: 'done',
        answer: ANSWER,
        found: true,
        sources: PAGES.map(({ title, url }) => ({ title, url })),
      },
    },
    {
      topic: 'Pricing',
      query: 'Usual one-time setup fee for a staff uniform ordering platform',
      tMs: 96_000,
      research: {
        status: 'done',
        answer:
          'The pages quote one-time setup fees of 5,000 to 10,000 for a branded ordering site, so 7,500 sits in the middle [1][2].',
        found: true,
        unread: true,
        sources: [
          {
            title: 'What a branded uniform store costs to set up',
            url: 'https://uniform-buyer.example/setup-costs',
          },
          {
            title: 'Pricing guide for B2B ordering portals',
            url: 'https://portal-pricing.example/guide',
          },
        ],
      },
    },
    {
      topic: 'Lead times',
      query: 'Dongguan polo factories: minimum order quantity',
      tMs: 141_000,
      research: { status: 'running' },
    },
  ]

  const research: Record<string, Research> = {}
  let first: string | null = null
  rows.forEach((row, index) => {
    const topic = topicNamed(store, row.topic)
    if (!topic) return
    const card = addCard(
      store,
      topic.id,
      { kind: 'research', text: row.query, t_ms: row.tMs },
      'scribe'
    )
    if (!card) return
    first ??= card.id
    research[card.id] = {
      jobId: `j_fixture_${index + 1}`,
      cardId: card.id,
      query: row.query,
      status: 'running',
      answer: null,
      found: false,
      sources: [],
      reason: null,
      unread: false,
      askedTMs: row.tMs,
      ...row.research,
    }
  })
  session.setState({ research })
  return first
}

/** Research that answers from the made-up pages, for a page with no core. */
export function fixtureResearch(
  store: MapStore,
  session: SessionStore
): Pick<
  SessionActions,
  'research' | 'retryResearch' | 'readResearch' | 'openSource'
> {
  const researcher = createResearcher({
    store,
    session,
    meetingId: session.getState().meetingId,
    backend: {
      webSearch: () =>
        new Promise(resolve => setTimeout(() => resolve(PAGES), WAIT_MS)),
      ollamaChat: async () =>
        JSON.stringify({
          message: {
            content: JSON.stringify({ found: true, answer: ANSWER }),
          },
        }),
      saveJob: async () => undefined,
      openSource: async () => undefined,
    },
  })
  return {
    research: (query, topicId) => {
      store.tick(session.getState().elapsedMs)
      void researcher.ask(query, topicId)
    },
    retryResearch: cardId => void researcher.retry(cardId),
    readResearch: researcher.read,
    openSource: researcher.openSource,
  }
}

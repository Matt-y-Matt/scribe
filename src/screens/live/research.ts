import { ulid } from 'ulid'
import { addCard, addTopic } from '@/engine/actions'
import { topicsUnder, unplannedHeader } from '@/engine/model'
import { answerFromSources } from '@/engine/research'
import type { MapStore } from '@/engine/store'
import type { JobRow } from '@/ipc'
import { reasonOf, type Backend } from '@/lib/backend'
import { logger } from '@/lib/logger'
import { lastTouchedTopicId } from './live-context'
import type { SessionStore } from './session'

// Research mid-meeting, PRD F7. The host hits something that needs checking,
// asks for it, and the meeting goes on: a research card marks the spot on the
// map at once, the search and the reading happen behind, and the answer
// arrives in the Research rail with a "new" mark for when the talk comes
// back to it. Never a dialog, never a sound.
//
// What leaves this PC is the question, on the host's word (CLAUDE.md rule
// 4). The pages come back and the model on this PC writes the answer.

/** Why there is no answer, when there is none. */
export type ResearchReason =
  /** No search key in Settings. */
  | 'no_key'
  /** The search service refused the key. */
  | 'refused'
  /** The search service's limit was reached. */
  | 'limit'
  /** The search service could not be reached. */
  | 'offline'
  /** The search failed some other way. */
  | 'search'
  /** Pages were found; the model on this PC wrote nothing from them. */
  | 'model'
  /** The app was closed before the answer came. */
  | 'interrupted'

export interface ResearchSource {
  title: string
  url: string
}

/** One thing the host asked to have looked up, and how far it is. */
export interface Research {
  jobId: string
  /** The research card on the map that marks where it was asked. */
  cardId: string
  /** The question, as it was asked and as it went out. */
  query: string
  status: 'running' | 'done' | 'failed'
  /** What the model on this PC wrote from the pages, or null. */
  answer: string | null
  /** False when the pages found do not answer the question. */
  found: boolean
  sources: readonly ResearchSource[]
  reason: ResearchReason | null
  /** Back and not looked at yet: the "new" mark. */
  unread: boolean
  /** The meeting clock when it was asked. */
  askedTMs: number
}

export const RESEARCH_TOPIC = 'Research'

interface SavedResult {
  answer?: string | null
  found?: boolean
  sources?: ResearchSource[]
  reason?: ResearchReason | null
  unread?: boolean
  asked_t_ms?: number
}

/** The row a piece of research is saved as. */
export function jobOf(meetingId: string, research: Research): JobRow {
  const result: SavedResult = {
    answer: research.answer,
    found: research.found,
    sources: [...research.sources],
    reason: research.reason,
    unread: research.unread,
    asked_t_ms: research.askedTMs,
  }
  return {
    id: research.jobId,
    meeting_id: meetingId,
    kind: 'research',
    query: research.query,
    status: research.status,
    result_json: JSON.stringify(result),
    card_id: research.cardId,
  }
}

/**
 * A saved row as research, or null for a row that is not research. A row
 * still marked running was cut off when the app closed: nothing is working
 * on it any more, and it says so.
 */
export function researchOf(job: JobRow): Research | null {
  if (job.kind !== 'research' || !job.card_id) return null
  let saved: SavedResult = {}
  try {
    saved = JSON.parse(job.result_json ?? '{}') as SavedResult
  } catch {
    // A row that cannot be read is shown as the question alone.
  }
  const cutOff = job.status === 'running'
  return {
    jobId: job.id,
    cardId: job.card_id,
    query: job.query,
    status: cutOff ? 'failed' : job.status,
    answer: saved.answer ?? null,
    found: saved.found ?? false,
    sources: saved.sources ?? [],
    reason: cutOff ? 'interrupted' : (saved.reason ?? null),
    unread: saved.unread ?? false,
    askedTMs: saved.asked_t_ms ?? 0,
  }
}

/** A meeting's saved research, by the card that stands for each. */
export function researchByCard(
  jobs: readonly JobRow[]
): Record<string, Research> {
  const byCard: Record<string, Research> = {}
  for (const job of jobs) {
    const research = researchOf(job)
    if (research) byCard[research.cardId] = research
  }
  return byCard
}

const REASONS: Record<string, ResearchReason> = {
  no_search_key: 'no_key',
  search_refused: 'refused',
  search_limit: 'limit',
  search_offline: 'offline',
}

export interface ResearchDeps {
  backend: Pick<Backend, 'webSearch' | 'ollamaChat' | 'saveJob' | 'openSource'>
  store: MapStore
  session: SessionStore
  meetingId: string
}

/** What a meeting's research does, for the session's actions. */
export interface Researcher {
  /**
   * Looks `query` up. The card goes under `topicId`, or the topic the talk
   * is on, or a Research topic when the map has none yet. Resolves when the
   * answer is in, with the card's id; null when there was nothing to ask.
   */
  ask(query: string, topicId?: string | null): Promise<string | null>
  /** Asks again what failed or found nothing. */
  retry(cardId: string): Promise<void>
  /** The host has looked at it: the "new" mark goes. */
  read(cardId: string): void
  openSource(cardId: string, index: number): void
}

export function createResearcher(deps: ResearchDeps): Researcher {
  const { backend, store, session, meetingId } = deps

  const save = (research: Research) => {
    backend
      .saveJob(jobOf(meetingId, research))
      .catch((error: unknown) =>
        logger.error('research could not be saved', { reason: reasonOf(error) })
      )
  }
  const put = (research: Research) => {
    session.setState(state => ({
      research: { ...state.research, [research.cardId]: research },
    }))
    save(research)
  }

  /** The topic a question with no place of its own goes under. */
  const home = (topicId?: string | null): string | null => {
    const state = store.getState()
    if (topicId && state.topics[topicId]?.kind === 'topic') return topicId
    const current = lastTouchedTopicId(state)
    if (current) return current
    const unplanned = unplannedHeader(state)
    if (!unplanned) return null
    const known = topicsUnder(state, unplanned.id).find(
      topic => topic.title === RESEARCH_TOPIC && topic.status !== 'pinned'
    )
    return (
      known?.id ??
      addTopic(store, unplanned.id, RESEARCH_TOPIC, 'scribe')?.id ??
      null
    )
  }

  const run = async (asked: Research) => {
    const topic =
      store.getState().topics[
        store.getState().cards[asked.cardId]?.topic_id ?? ''
      ]
    let pages
    try {
      pages = await backend.webSearch(asked.query)
    } catch (error) {
      const reason = REASONS[reasonOf(error) ?? ''] ?? 'search'
      put({ ...asked, status: 'failed', reason, unread: true })
      return
    }
    const sources = pages.map(({ title, url }) => ({ title, url }))
    if (pages.length === 0) {
      put({ ...asked, status: 'done', found: false, sources, unread: true })
      return
    }
    try {
      const finding = await answerFromSources(
        body => backend.ollamaChat(body),
        {
          question: asked.query,
          about: topic && topic.title !== RESEARCH_TOPIC ? topic.title : null,
          sources: pages,
        }
      )
      put({
        ...asked,
        status: 'done',
        answer: finding.answer,
        found: finding.found,
        sources,
        unread: true,
      })
    } catch (error) {
      // The pages are still worth having: the host can open them.
      logger.error('the research answer could not be written', {
        reason: reasonOf(error),
      })
      put({ ...asked, status: 'done', reason: 'model', sources, unread: true })
    }
  }

  return {
    ask: async (typed, topicId) => {
      const query = typed.trim().replace(/\s+/g, ' ')
      if (query === '') return null
      const topic = home(topicId)
      if (!topic) return null
      const card = addCard(
        store,
        topic,
        { kind: 'research', text: query },
        'scribe'
      )
      if (!card) return null
      const asked: Research = {
        jobId: `j_${ulid()}`,
        cardId: card.id,
        query: card.text,
        status: 'running',
        answer: null,
        found: false,
        sources: [],
        reason: null,
        unread: false,
        askedTMs: card.created_t_ms,
      }
      put(asked)
      await run(asked)
      return card.id
    },
    retry: async cardId => {
      const before = session.getState().research[cardId]
      if (!before || before.status === 'running') return
      const asked: Research = {
        ...before,
        status: 'running',
        answer: null,
        found: false,
        sources: [],
        reason: null,
        unread: false,
      }
      put(asked)
      await run(asked)
    },
    read: cardId => {
      const research = session.getState().research[cardId]
      if (research?.unread) put({ ...research, unread: false })
    },
    openSource: (cardId, index) => {
      const research = session.getState().research[cardId]
      if (!research?.sources[index]) return
      backend.openSource(research.jobId, index).catch((error: unknown) =>
        logger.error('a source could not be opened', {
          reason: reasonOf(error),
        })
      )
    },
  }
}

/** One line on how far a piece of research is: on its card and in the rail. */
export function researchStatus(research: Research): string {
  if (research.status === 'running') return 'looking it up…'
  if (research.status === 'failed') return 'no answer'
  const pages = research.sources.length
  if (pages === 0) return 'nothing found'
  if (research.answer === null) {
    return `${pages} ${pages === 1 ? 'page' : 'pages'} found`
  }
  return research.found ? 'answer ready' : 'not answered'
}

/** Research still out, then research that is back and not yet looked at. */
export function researchCounts(research: Readonly<Record<string, Research>>): {
  running: number
  unread: number
} {
  let running = 0
  let unread = 0
  for (const item of Object.values(research)) {
    if (item.status === 'running') running += 1
    else if (item.unread) unread += 1
  }
  return { running, unread }
}

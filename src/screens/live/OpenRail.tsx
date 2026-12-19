import { Check, Search } from 'lucide-react'
import { useStore } from 'zustand'
import { settleCard } from '@/engine/actions'
import { openCards, type Card } from '@/engine/model'
import { clock } from './format'
import { OPEN_LABEL } from './kinds'
import { useLive } from './live-context'
import { OpenIcon } from './OpenTag'
import { researchStatus, type Research } from './research'

// The Open rail: what the meeting still has to come back to. Questions
// nobody could answer and blockers, marked by a person (Q, B, or the mark on
// a card), and research that is still out or back and not yet read. One
// list, so "is anything left?" has one place to look before Stop. Nothing
// here is added by the note-taker, and nothing leaves the list by itself.

const tool =
  'flex size-5 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-2'

function OpenItem({ card }: { card: Card }) {
  const { store, state, actions, notify, focusTopic, setActiveTopicId } =
    useLive()
  if (card.open_kind == null) return null
  const topic = state.topics[card.topic_id]
  return (
    <li
      data-open-id={card.id}
      data-open={card.open_kind}
      className="flex items-start gap-1.5 rounded-md border px-2 py-1.5"
    >
      <OpenIcon kind={card.open_kind} decorative className="mt-[3px]" />
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={() => {
          setActiveTopicId(card.topic_id)
          focusTopic(card.topic_id)
        }}
      >
        <span className="line-clamp-2 text-body">{card.text}</span>
        <span className="block truncate text-meta text-text-muted">
          {OPEN_LABEL[card.open_kind]} · {clock(card.created_t_ms)}
          {topic ? ` · ${topic.title}` : ''}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Research: ${card.text}`}
        className={tool}
        onClick={() => {
          actions.research(card.text, card.topic_id)
          notify('Looking it up. The answer comes under Research.')
        }}
      >
        <Search size={11} aria-hidden />
      </button>
      <button
        type="button"
        aria-label={`Settled: ${card.text}`}
        className={tool}
        onClick={() => {
          settleCard(store, card.id)
          notify('Settled. It is off the Open list.')
        }}
      >
        <Check size={11} aria-hidden />
      </button>
    </li>
  )
}

/** Research that is out, or back and not yet opened. */
function WaitingItem({ research }: { research: Research }) {
  const { showResearch } = useLive()
  return (
    <li
      data-open-id={research.cardId}
      data-open="research"
      className="flex items-start gap-1.5 rounded-md border px-2 py-1.5"
    >
      <Search
        size={12}
        aria-hidden
        className="mt-[3px] shrink-0 text-research"
      />
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={() => showResearch(research.cardId)}
      >
        <span className="line-clamp-2 text-body">{research.query}</span>
        <span className="block truncate text-meta text-text-muted">
          Research · {researchStatus(research)}
        </span>
      </button>
    </li>
  )
}

export function OpenRail() {
  const { state, session } = useLive()
  const research = useStore(session, held => held.research)
  const cards = openCards(state)
  const waiting = Object.values(research)
    .filter(item => {
      const card = state.cards[item.cardId]
      return (
        card !== undefined &&
        card.status !== 'dismissed' &&
        (item.status === 'running' || item.unread)
      )
    })
    .sort((a, b) => a.askedTMs - b.askedTMs || (a.jobId < b.jobId ? -1 : 1))
  const count = cards.length + waiting.length

  return (
    <section
      aria-labelledby="open-title"
      className={`flex max-h-[30%] min-h-0 flex-col overflow-hidden border-b ${
        count === 0 ? 'shrink-0' : ''
      }`}
    >
      <h2
        id="open-title"
        className="flex h-9 shrink-0 items-center justify-between px-3 text-meta font-semibold text-text-muted"
      >
        OPEN <span className="font-mono font-normal">({count})</span>
      </h2>
      {count === 0 ? (
        <p className="px-3 pb-3 text-secondary text-text-muted">
          Nothing to come back to. Press Q for an open question or B for a
          blocker.
        </p>
      ) : (
        <ul
          aria-label="Still open"
          className="flex min-h-0 flex-col gap-1 overflow-y-auto px-2 pb-2"
        >
          {cards.map(card => (
            <OpenItem key={card.id} card={card} />
          ))}
          {waiting.map(item => (
            <WaitingItem key={item.cardId} research={item} />
          ))}
        </ul>
      )}
    </section>
  )
}

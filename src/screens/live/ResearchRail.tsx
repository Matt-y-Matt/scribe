import { ChevronDown, ChevronRight, Hourglass, Search } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/button'
import { deleteCard } from '@/engine/actions'
import { hostOf } from '@/engine/research'
import { cn } from '@/lib/utils'
import { clock } from './format'
import { useLive } from './live-context'
import { researchCounts, researchStatus, type Research } from './research'

// The Research rail, PRD F7.3: where the host asks for something to be
// checked, and where the answers wait. A question typed here is looked up on
// the web while the meeting goes on; its card on the map marks where it came
// up. An answer that is back says "new" until it is opened. Nothing here
// opens by itself, makes a sound or covers the map.

/** Why there is no answer, and whether Settings is where to fix it. */
function problem(
  research: Research
): { text: string; settings: boolean } | null {
  if (research.status === 'running') return null
  switch (research.reason) {
    case 'no_key':
      return {
        text: 'Web search is not set up yet. It needs a key, in Settings.',
        settings: true,
      }
    case 'refused':
      return {
        text: 'The search service refused the key saved in Settings.',
        settings: true,
      }
    case 'limit':
      return {
        text: 'The search key has used up its searches for now.',
        settings: false,
      }
    case 'offline':
      return {
        text: 'The search could not be reached. Is this PC online?',
        settings: false,
      }
    case 'search':
      return { text: 'The search failed.', settings: false }
    case 'interrupted':
      return {
        text: 'Scribe was closed before the answer came.',
        settings: false,
      }
    case 'model':
      return {
        text: 'The model on this PC did not write an answer. The pages found are below.',
        settings: false,
      }
    case null:
      if (research.sources.length === 0) {
        return {
          text: 'The search found no page for this. Try other words.',
          settings: false,
        }
      }
      return research.found
        ? null
        : {
            text: 'The pages found do not answer this as asked.',
            settings: false,
          }
  }
}

function Item({ research, open }: { research: Research; open: boolean }) {
  const {
    store,
    state,
    actions,
    notify,
    showResearch,
    focusTopic,
    setActiveTopicId,
  } = useLive()
  const card = state.cards[research.cardId]
  const topic = card ? state.topics[card.topic_id] : undefined
  const running = research.status === 'running'
  const wrong = problem(research)
  const Chevron = open ? ChevronDown : ChevronRight
  // Asking again makes sense for what failed and for what found nothing.
  const again =
    !running && (research.status === 'failed' || research.answer === null)

  return (
    <li
      data-research-id={research.cardId}
      data-status={research.status}
      className={cn('rounded-md border', open && 'border-research')}
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-start gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-2"
        onClick={() => showResearch(open ? null : research.cardId)}
      >
        <Chevron
          size={12}
          aria-hidden
          className="mt-[3px] shrink-0 text-text-muted"
        />
        <span className="min-w-0 flex-1">
          <span className={cn('block text-body', !open && 'line-clamp-2')}>
            {research.query}
          </span>
          <span className="flex items-center gap-1.5 text-meta text-text-muted">
            {running && (
              <Hourglass size={10} aria-hidden className="shrink-0" />
            )}
            <span>
              {clock(research.askedTMs)} · {researchStatus(research)}
            </span>
            {research.unread && (
              <span className="rounded-md bg-research px-1 font-semibold text-surface">
                new
              </span>
            )}
          </span>
        </span>
      </button>

      {open && (
        <div className="flex flex-col gap-2 px-2 pb-2">
          {research.answer !== null && (
            <p className="text-body">{research.answer}</p>
          )}
          {wrong && (
            <p
              role={research.status === 'failed' ? 'alert' : 'status'}
              className="text-secondary text-text-muted"
            >
              {wrong.text}
            </p>
          )}
          {research.sources.length > 0 && (
            <ol aria-label="Sources" className="flex flex-col">
              {research.sources.map((source, index) => (
                <li key={`${index}:${source.url}`}>
                  <button
                    type="button"
                    title={source.url}
                    className="flex w-full items-baseline gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-surface-2"
                    onClick={() => actions.openSource(research.cardId, index)}
                  >
                    <span className="shrink-0 font-mono text-meta text-research">
                      [{index + 1}]
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-1 text-secondary">
                        {source.title}
                      </span>
                      <span className="block truncate text-meta text-text-muted">
                        {hostOf(source.url)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          {research.answer !== null && (
            <p className="text-meta text-text-muted">
              Written on this PC from these pages. Open a page before relying on
              a figure.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {topic && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setActiveTopicId(topic.id)
                  focusTopic(topic.id)
                }}
              >
                Show on map
              </Button>
            )}
            {again && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => actions.retryResearch(research.cardId)}
              >
                Ask again
              </Button>
            )}
            {wrong?.settings && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => actions.openSettings('research')}
              >
                Open Settings
              </Button>
            )}
            {card && !running && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  deleteCard(store, card.id)
                  showResearch(null)
                  notify('Research removed from the map.')
                }}
              >
                Remove
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  )
}

export function ResearchRail() {
  const { state, session, actions, activeTopicId, researchOpenId } = useLive()
  const research = useStore(session, live => live.research)
  const [typed, setTyped] = useState('')
  const list = useRef<HTMLUListElement>(null)

  // Only research whose card is still on the map; newest first.
  const items = Object.values(research)
    .filter(item => {
      const card = state.cards[item.cardId]
      return card && card.status !== 'dismissed'
    })
    .sort((a, b) => b.askedTMs - a.askedTMs || (a.jobId < b.jobId ? 1 : -1))
  const { running, unread } = researchCounts(
    Object.fromEntries(items.map(item => [item.cardId, item]))
  )

  useEffect(() => {
    if (!researchOpenId) return
    list.current
      ?.querySelector(`[data-research-id="${researchOpenId}"]`)
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [researchOpenId])

  const ask = () => {
    const query = typed.trim()
    if (query === '') return
    actions.research(query, activeTopicId)
    setTyped('')
  }
  const onKeyDown = (event: KeyboardEvent) => {
    // Nothing typed here is a key of the map.
    event.stopPropagation()
    if (event.key === 'Enter') ask()
    if (event.key === 'Escape') setTyped('')
  }

  const counts = [
    unread > 0 && `${unread} new`,
    running > 0 && `${running} out`,
  ].filter(Boolean)

  return (
    <section
      aria-labelledby="research-title"
      // An answer being read gets more of the rail than a list of questions.
      className={`flex min-h-0 flex-col overflow-hidden border-b ${
        items.some(item => item.cardId === researchOpenId)
          ? 'max-h-[55%]'
          : 'max-h-[40%]'
      } ${items.length === 0 ? 'shrink-0' : ''}`}
    >
      <h2
        id="research-title"
        className="flex h-9 shrink-0 items-center justify-between px-3 text-meta font-semibold text-text-muted"
      >
        RESEARCH
        {counts.length > 0 && (
          <span role="status" className="font-mono font-normal">
            {counts.join(' · ')}
          </span>
        )}
      </h2>
      <label className="mx-2 mb-2 flex h-7 shrink-0 items-center gap-2 rounded-md border bg-surface px-2 focus-within:border-accent">
        <Search size={12} aria-hidden className="shrink-0 text-research" />
        <input
          aria-label="Research a question on the web"
          placeholder="Check something on the web"
          value={typed}
          onChange={event => setTyped(event.target.value)}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-text-muted"
        />
        {typed.trim() !== '' && (
          <kbd className="font-mono text-meta text-text-muted">Enter</kbd>
        )}
      </label>
      {items.length > 0 && (
        <ul
          ref={list}
          className="flex min-h-0 flex-col gap-1 overflow-y-auto px-2 pb-2"
        >
          {items.map(item => (
            <Item
              key={item.cardId}
              research={item}
              open={researchOpenId === item.cardId}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

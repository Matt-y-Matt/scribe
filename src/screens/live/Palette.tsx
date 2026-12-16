import { AudioLines, Globe, LayoutList, Search } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useStore } from 'zustand'
import { researchRequest } from '@/engine/research'
import { cn } from '@/lib/utils'
import { clock } from './format'
import { KindIcon } from './KindIcon'
import { useLive } from './live-context'
import { searchMeeting, type PaletteHit } from './palette-search'

// Ctrl+K (UI_SPEC §4.6): find a topic, a card or something that was said,
// and go there. A topic or a card brings its topic into view on the map; a
// line of the transcript plays. Anything typed can also be looked up on the
// web (PRD F7.1): "research …", "check …" and "look up …" put that first. It
// sits over the map without dimming it and goes away on Escape or a click
// elsewhere: not a dialog that stops the meeting (rule 4.3).

/** Looking what was typed up on the web: the one row that leaves the meeting. */
interface WebRow {
  type: 'web'
  id: 'web'
  text: string
}

type Row = PaletteHit | WebRow

const GROUP: Record<Row['type'], string> = {
  topic: 'Topics',
  card: 'Cards',
  line: 'Said',
  web: 'On the web',
}

const DOES: Record<Row['type'], string> = {
  topic: 'show',
  card: 'show',
  line: 'play',
  web: 'look up',
}

export function Palette({ onClose }: { onClose: () => void }) {
  const {
    state,
    session,
    actions,
    activeTopicId,
    focusTopic,
    setActiveTopicId,
    notify,
  } = useLive()
  const segments = useStore(session, live => live.segments)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  const typed = query.trim()
  const request = researchRequest(typed)
  // "check the MAS rule" is searched in the meeting as "the MAS rule".
  const hits = searchMeeting(state, segments, request.query, clock)
  const web: WebRow[] =
    typed === '' ? [] : [{ type: 'web', id: 'web', text: request.query }]
  const rows: Row[] = request.asked ? [...web, ...hits] : [...hits, ...web]
  const chosen = Math.min(at, rows.length - 1)

  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [chosen])

  const go = (row: Row) => {
    if (row.type === 'web') {
      actions.research(row.text, activeTopicId)
      notify('Looking it up. The answer comes under Research.')
    } else if (row.type === 'line') {
      actions.playSpan(row.t0Ms, row.t1Ms)
    } else {
      const topicId = row.type === 'topic' ? row.id : row.topicId
      setActiveTopicId(topicId)
      focusTopic(topicId)
    }
    onClose()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // Nothing typed here is a key of the map.
    event.stopPropagation()
    if (event.key === 'Escape') onClose()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setAt(Math.min(chosen + 1, rows.length - 1))
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setAt(Math.max(chosen - 1, 0))
    }
    if (event.key === 'Enter') {
      const row = rows[chosen]
      if (row) go(row)
    }
  }

  return (
    <>
      {/* A click anywhere else closes it. Nothing is dimmed. */}
      <button
        type="button"
        aria-label="Close search"
        tabIndex={-1}
        className="absolute inset-0 z-30 cursor-default"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-label="Search this meeting"
        className="fade-in absolute top-3 left-1/2 z-30 flex max-h-[70%] w-[520px] max-w-[calc(100%-32px)] -translate-x-1/2 flex-col rounded-md border bg-surface"
        onKeyDown={onKeyDown}
      >
        <label className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <Search size={14} aria-hidden className="text-text-muted" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="palette-hits"
            aria-label="Search this meeting"
            placeholder="Find a topic, a card or something said, or check a question on the web"
            value={query}
            onChange={event => {
              setQuery(event.target.value)
              setAt(0)
            }}
            className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-text-muted"
          />
          <kbd className="font-mono text-meta text-text-muted">Esc</kbd>
        </label>
        {hits.length === 0 && (
          <p role="status" className="px-3 py-3 text-body text-text-muted">
            {typed === ''
              ? 'No topics yet.'
              : `Nothing in this meeting matches “${request.query}”.`}
          </p>
        )}
        {rows.length > 0 && (
          <ul
            ref={list}
            id="palette-hits"
            role="listbox"
            aria-label="Results"
            className="min-h-0 overflow-y-auto p-1"
          >
            {rows.map((row, index) => (
              <li key={`${row.type}:${row.id}`} role="presentation">
                {row.type !== rows[index - 1]?.type && (
                  <p className="px-2 pt-2 pb-1 text-meta font-semibold text-text-muted">
                    {GROUP[row.type].toUpperCase()}
                  </p>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === chosen}
                  tabIndex={-1}
                  className={cn(
                    'flex w-full items-start gap-2 rounded-md px-2 py-1 text-left',
                    index === chosen ? 'bg-accent-soft' : 'hover:bg-surface-2'
                  )}
                  onPointerMove={() => setAt(index)}
                  onClick={() => go(row)}
                >
                  {row.type === 'card' ? (
                    <KindIcon kind={row.kind} className="mt-[3px]" />
                  ) : row.type === 'topic' ? (
                    <LayoutList
                      size={12}
                      aria-hidden
                      className="mt-[3px] shrink-0 text-text-muted"
                    />
                  ) : row.type === 'web' ? (
                    <Globe
                      size={12}
                      aria-hidden
                      className="mt-[3px] shrink-0 text-research"
                    />
                  ) : (
                    <AudioLines
                      size={12}
                      aria-hidden
                      className="mt-[3px] shrink-0 text-text-muted"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-body">
                      {row.type === 'web'
                        ? `Check “${row.text}” on the web`
                        : row.text}
                    </span>
                    <span className="block truncate text-meta text-text-muted">
                      {row.type === 'web'
                        ? 'These words leave this PC. The meeting carries on.'
                        : row.meta}
                    </span>
                  </span>
                  <span className="shrink-0 text-meta text-text-muted">
                    {DOES[row.type]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

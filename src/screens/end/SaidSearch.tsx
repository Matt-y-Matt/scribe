import { Play, Search } from 'lucide-react'
import { useDeferredValue, useEffect, useState } from 'react'
import type { SegmentFinal } from '@/ipc'
import { clock } from '../live/format'
import type { SessionActions } from '../live/session'

// "What did we say about the deposit?": the end screen's search of the
// transcript. A line found plays from there, and the playback bar stops it.

const MIN_QUERY = 2
const MAX_HITS = 30

export function SaidSearch({
  search,
  onPlay,
}: {
  search: SessionActions['search']
  /** Plays the recording on from this moment. */
  onPlay: (tMs: number) => void
}) {
  const [typed, setTyped] = useState('')
  const query = useDeferredValue(typed.trim())
  const [found, setFound] = useState<SegmentFinal[] | null>(null)
  const [failed, setFailed] = useState(false)
  const asked = query.length >= MIN_QUERY
  const hits = asked ? found : null

  useEffect(() => {
    if (query.length < MIN_QUERY) return
    let gone = false
    search(query).then(
      lines => {
        if (gone) return
        setFailed(false)
        setFound([...lines].sort((a, b) => a.t0_ms - b.t0_ms))
      },
      () => {
        if (!gone) setFailed(true)
      }
    )
    return () => {
      gone = true
    }
  }, [query, search])

  return (
    <section
      aria-label="Search what was said"
      className="flex flex-col gap-1.5"
    >
      <label className="flex h-8 items-center gap-2 rounded-md border bg-surface px-2 focus-within:border-accent">
        <Search size={14} aria-hidden className="text-text-muted" />
        <input
          type="search"
          aria-label="Search what was said"
          placeholder="Search what was said in this meeting"
          value={typed}
          onChange={event => setTyped(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') setTyped('')
          }}
          className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-text-muted"
        />
      </label>
      {failed && (
        <p role="alert" className="text-secondary">
          The transcript could not be searched.
        </p>
      )}
      {hits !== null && !failed && (
        <div role="status" className="text-meta text-text-muted">
          {hits.length === 0
            ? `Nobody said “${query}”.`
            : `${hits.length} ${hits.length === 1 ? 'line' : 'lines'}. Click one to play on from there.`}
        </div>
      )}
      {hits !== null && hits.length > 0 && (
        <ul
          aria-label="Lines found"
          className="max-h-64 overflow-y-auto rounded-md border bg-surface"
        >
          {hits.slice(0, MAX_HITS).map(line => (
            <li key={line.id} className="border-b last:border-b-0">
              <button
                type="button"
                title="Play from here"
                className="flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-surface-2"
                onClick={() => onPlay(line.t0_ms)}
              >
                <Play
                  size={12}
                  aria-hidden
                  className="mt-1 shrink-0 text-text-muted"
                />
                <span className="shrink-0 font-mono text-meta leading-5 text-text-muted">
                  {clock(line.t0_ms)}
                </span>
                <span className="min-w-0 text-secondary">
                  <span className="text-text-muted">
                    {line.speaker_label}:{' '}
                  </span>
                  {line.text}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

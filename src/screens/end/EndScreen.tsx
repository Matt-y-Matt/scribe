import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/button'
import { confirmCards } from '@/engine/actions'
import { listedOf, meetingTurns, speakerNames } from '@/engine/speakers'
import type { MapStore } from '@/engine/store'
import { draftsOf, listedCards, wrapUpOf } from '@/engine/summary'
import { reasonOf, useBackend } from '@/lib/backend'
import { useCleanupProgress } from '@/lib/jobs'
import { logger } from '@/lib/logger'
import { fileNameOf, transcriptText } from '@/lib/meeting-files'
import { clock } from '../live/format'
import { useMapState } from '../live/live-context'
import { NowPlaying } from '../live/NowPlaying'
import type { SessionActions, SessionStore } from '../live/session'
import { ConfirmLists } from './ConfirmLists'
import { Drafts } from './Drafts'
import { ReadBack } from './ReadBack'
import { SaidSearch } from './SaidSearch'
import { SaveButton } from './SaveButton'
import { SummaryPanel } from './SummaryPanel'

// The end screen, UI_SPEC §3.3: where a meeting goes on Stop. The host reads
// what was decided and who owes what, fixes what is wrong, and gets a
// summary and a draft per person from what is left ticked. Nothing leaves
// this PC from here (PRD principle 2): Finish only goes back to Home.

const dayOf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/** In a box where Ctrl+Z means the box's own undo. A tick box is not one. */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && target.type !== 'checkbox')

export function EndScreen({
  store,
  session,
  actions,
}: {
  store: MapStore
  session: SessionStore
  actions: SessionActions
}) {
  const backend = useBackend()
  const state = useMapState(store)
  const meetingId = state.meeting.id
  const elapsedMs = useStore(session, live => live.elapsedMs)
  const segments = useStore(session, live => live.segments)
  const loopback = useStore(session, live => live.loopback)
  const cleaning = useStore(session, live => live.cleaning)
  const reading = useStore(session, live => live.reading)
  const cleanup = useCleanupProgress(meetingId)
  const [readingBack, setReadingBack] = useState(false)
  /** Where the transcript file went, or that it could not be written. */
  const [file, setFile] = useState<{ path: string } | { failed: true } | null>(
    null
  )
  // What was said, as the written summary reads it.
  const transcript = meetingTurns(
    segments,
    speakerNames(state.meeting.participants, loopback, state.meeting.host)
  )

  const meeting = useQuery({
    queryKey: ['meeting', meetingId],
    queryFn: () => backend.getMeeting(meetingId),
  })
  const saved = useQuery({
    queryKey: ['summary', meetingId],
    queryFn: () => backend.getSummary(meetingId),
    staleTime: 0,
    gcTime: 0,
  })

  // The first time a meeting is wrapped up, everything is in: the host
  // takes out what is wrong instead of ticking what is right.
  const seen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!saved.data || seen.current) return
    seen.current = new Set(Object.keys(store.getState().cards))
    const listed = listedCards(store.getState())
    if (saved.data.markdown === null && !listed.some(card => card.confirmed)) {
      confirmCards(
        store,
        listed.map(card => card.id),
        true,
        'engine'
      )
    }
  }, [saved.data, store])

  // The model's last pass over the meeting finishes after Stop: the cards
  // it adds then are in, like the ones that were here when the screen opened.
  useEffect(
    () =>
      store.subscribe(() => {
        const known = seen.current
        if (!known) return
        const late = listedCards(store.getState()).filter(
          card => !known.has(card.id)
        )
        for (const card of Object.values(store.getState().cards)) {
          known.add(card.id)
        }
        const unticked = late.filter(
          card => card.source === 'engine' && !card.confirmed
        )
        if (unticked.length === 0) return
        queueMicrotask(() =>
          confirmCards(
            store,
            unticked.map(card => card.id),
            true,
            'engine'
          )
        )
      }),
    [store]
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || !(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key === 'z') {
        event.preventDefault()
        if (event.shiftKey) store.redo()
        else store.undo()
      } else if (key === 'y') {
        event.preventDefault()
        store.redo()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store])

  const wrap = wrapUpOf(state)
  const started = meeting.data?.started_at_ms ?? meeting.data?.created_at_ms
  const meta = {
    title: state.meeting.title,
    date: started ? dayOf.format(started) : undefined,
    participants: listedOf(state.meeting),
    host: state.meeting.host,
  }

  return (
    <main className="relative flex h-full flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b bg-surface px-3">
        <div className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-text-muted" aria-hidden />
          <span className="text-meta font-semibold text-text-muted">
            STOPPED
          </span>
          <span className="font-mono text-body tabular-nums">
            {clock(elapsedMs)}
          </span>
        </div>
        <Button variant="outline" size="sm" onClick={actions.showMap}>
          Map and recording
        </Button>
        <h1 className="min-w-0 flex-1 truncate border-l pl-3 text-header font-semibold">
          {state.meeting.title}
        </h1>
        <span className="text-secondary text-text-muted">
          Nothing is sent from this screen.
        </span>
        <SaveButton
          label="Transcript"
          title="Save every line of the transcript as a text file"
          save={() =>
            backend.saveTextAs(
              fileNameOf(meta, 'transcript', 'txt'),
              transcriptText(meta, segments, loopback)
            )
          }
          onSaved={setFile}
        />
        <Button
          variant="outline"
          title="The actions, one person at a time, to read to the room"
          disabled={!wrap.actions.some(card => card.confirmed)}
          onClick={() => setReadingBack(true)}
        >
          Read back
        </Button>
        <Button onClick={actions.leave}>Finish</Button>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {file && 'path' in file && (
            <p role="status" className="text-secondary break-words">
              Transcript saved to {file.path}
            </p>
          )}
          {file && 'failed' in file && (
            <p role="alert" className="text-secondary">
              The transcript could not be written there. Try another folder.
            </p>
          )}
          <SaidSearch search={actions.search} onPlay={actions.seekPlay} />
          <p className="text-body text-text-muted">
            Untick what should not be in the summary. Click any text to fix it.
            Every action wants an owner and a date before it leaves the room.
          </p>
          <ConfirmLists
            store={store}
            state={state}
            wrap={wrap}
            onPlay={actions.playSpan}
          />
          <Drafts drafts={draftsOf(state, state.meeting.title)} />
          <NowPlaying
            session={session}
            actions={actions}
            className="sticky bottom-0 mt-auto self-center"
          />
        </div>
        <aside className="flex w-[400px] shrink-0 flex-col border-l bg-surface">
          {saved.isError ? (
            <p role="alert" className="p-4 text-body">
              The summary of this meeting could not be read.
            </p>
          ) : (
            saved.data && (
              <SummaryPanel
                meetingId={meetingId}
                backend={backend}
                state={state}
                meta={meta}
                transcript={transcript}
                cleaning={
                  cleaning && {
                    ...cleaning,
                    startedAtMs: cleanup?.startedAtMs,
                  }
                }
                reading={reading}
                initial={saved.data}
                ask={body => backend.ollamaChat(body)}
                saveAs={(fileName, text) => backend.saveTextAs(fileName, text)}
                onSave={summary => {
                  backend
                    .saveSummary(meetingId, summary)
                    .catch((error: unknown) =>
                      logger.error('the summary could not be saved', {
                        reason: reasonOf(error),
                      })
                    )
                }}
              />
            )
          )}
        </aside>
      </div>
      {readingBack && (
        <ReadBack
          store={store}
          state={state}
          onClose={() => setReadingBack(false)}
        />
      )}
    </main>
  )
}

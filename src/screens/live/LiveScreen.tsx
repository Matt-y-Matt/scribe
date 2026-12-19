import { TriangleAlert } from 'lucide-react'
import { useEffect, useReducer, useState, type ReactNode } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/button'
import type { MapStore } from '@/engine/store'
import { canvasReducer, INITIAL_CANVAS } from './canvas-state'
import { wallClockMs } from './format'
import {
  lastTouchedTopicId,
  LiveContext,
  useLive,
  useMapState,
  type LiveContextValue,
} from './live-context'
import { COLLAPSE_ZOOM, MapCanvas } from './MapCanvas'
import { NowPlaying } from './NowPlaying'
import { Palette } from './Palette'
import { LastTime } from './LastTime'
import { OpenRail } from './OpenRail'
import { PinsRail } from './PinsRail'
import { ResearchRail } from './ResearchRail'
import type { SessionActions, SessionStore } from './session'
import { StatusStrip } from './StatusStrip'
import { Timeline } from './Timeline'
import { TranscriptPanel } from './TranscriptPanel'

// The live meeting screen, UI_SPEC §2: the status strip, the map, the Pins
// rail, the Research rail and the transcript under them, and the timeline.
// The scribe panel joins the transcript as a second tab with voice control.

const TOAST_MS = 4_000

export interface LiveScreenProps {
  store: MapStore
  session: SessionStore
  actions: SessionActions
  /** The zoom the map opens at. */
  zoom?: number
  /** Drawn over everything below the status strip: the settings sheet. */
  overlay?: ReactNode
  /** The day the meeting was held; today, for one that is running. */
  saidOnMs?: number
  /** The moment due dates are judged against; the clock's, unless given. */
  clockMs?: number
  /** A piece of research open in the rail from the start, by its card's id. */
  researchOpen?: string | null
}

function Banner({ alert, children }: { alert?: boolean; children: ReactNode }) {
  return (
    <div
      role={alert ? 'alert' : 'status'}
      className="flex min-h-9 shrink-0 items-center gap-2 border-b bg-surface-2 px-3 py-1 text-body"
    >
      <TriangleAlert
        size={14}
        aria-hidden
        className="shrink-0 text-text-muted"
      />
      {children}
    </div>
  )
}

/** What is wrong, said once, under the status strip. Never a dialog. */
function Banners() {
  const { session, actions } = useLive()
  const noMic = useStore(session, state => state.noMic)
  const notStarted = useStore(session, state => state.notStarted)
  const micLost = useStore(session, state => state.micLost)
  const modelMissing = useStore(session, state => state.modelMissing)
  const notesOff = useStore(session, state => state.notesOff)
  const review = useStore(session, state => state.review)
  if (review) return null

  return (
    <>
      {notStarted && !noMic && (
        <Banner>
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">Not recorded yet.</strong> This
            meeting was set up and never started.
          </span>
          <Button size="sm" onClick={actions.retry}>
            Start recording
          </Button>
        </Banner>
      )}
      {noMic && (
        <Banner alert>
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">No microphone found.</strong>{' '}
            Nothing is being recorded. Plug one in, then try again.
          </span>
          <Button variant="outline" size="sm" onClick={actions.retry}>
            Try again
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => actions.openSettings('audio')}
          >
            Audio settings
          </Button>
        </Banner>
      )}
      {micLost && !noMic && (
        <Banner alert>
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">The microphone stopped.</strong>{' '}
            Scribe carries on as soon as it is back.
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => actions.openSettings('audio')}
          >
            Audio settings
          </Button>
        </Banner>
      )}
      {notesOff && !modelMissing && (
        <Banner>
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">
              The map is not being written.
            </strong>{' '}
            The model on this PC (Ollama) is not answering. The meeting is still
            recorded and transcribed, and the cards catch up as soon as it
            answers.
          </span>
        </Banner>
      )}
      {modelMissing && (
        <Banner>
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">
              No speech model is installed.
            </strong>{' '}
            The meeting is recorded; the transcript is off.
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => actions.openSettings('speech')}
          >
            Download model
          </Button>
        </Banner>
      )}
    </>
  )
}

export function LiveScreen({
  store,
  session,
  actions,
  zoom = 0.8,
  overlay,
  saidOnMs,
  clockMs,
  researchOpen = null,
}: LiveScreenProps) {
  const state = useMapState(store)
  const [canvas, dispatch] = useReducer(canvasReducer, INITIAL_CANVAS)
  const [chosenTopicId, setActiveTopicId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(zoom < COLLAPSE_ZOOM)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [focus, setFocus] = useState<{ nodeId: string; ask: number } | null>(
    null
  )
  const [palette, setPalette] = useState(false)
  const [researchOpenId, setResearchOpenId] = useState(researchOpen)
  const [nowMs] = useState(() => clockMs ?? wallClockMs())
  const [toast, setToast] = useState<{ id: number; message: string } | null>(
    null
  )

  // Ctrl+K opens the search from anywhere on the screen, and closes it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      setPalette(open => !open)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  // The topic the host picked, while it exists; else where the talk is.
  const activeTopicId =
    chosenTopicId && state.topics[chosenTopicId]
      ? chosenTopicId
      : lastTouchedTopicId(state)

  const live: LiveContextValue = {
    store,
    state,
    activeTopicId,
    setActiveTopicId,
    collapsed,
    editingId,
    setEditingId,
    tidy: () => dispatch({ type: 'tidy' }),
    notify: message => setToast({ id: Date.now(), message }),
    session,
    actions,
    focusHeader: nodeId =>
      setFocus(asked => ({ nodeId, ask: (asked?.ask ?? 0) + 1 })),
    focusTopic: nodeId =>
      setFocus(asked => ({ nodeId, ask: (asked?.ask ?? 0) + 1 })),
    openPalette: () => setPalette(true),
    researchOpenId,
    showResearch: cardId => {
      setResearchOpenId(cardId)
      if (cardId) actions.readResearch(cardId)
    },
    saidOnMs: saidOnMs ?? nowMs,
    nowMs,
  }

  return (
    <LiveContext value={live}>
      <main className="flex h-full flex-col bg-bg">
        <StatusStrip />
        <Banners />
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <section aria-label="Map" className="relative min-w-0 flex-1">
              <MapCanvas
                canvas={canvas}
                dispatch={dispatch}
                initialViewport={{ x: 16, y: 20, zoom }}
                onZoom={next => setCollapsed(next < COLLAPSE_ZOOM)}
                focus={focus}
              />
              {toast && (
                <div
                  key={toast.id}
                  role="status"
                  className="fade-in absolute bottom-12 left-4 flex items-center gap-3 rounded-md border bg-surface px-3 py-2 text-body"
                >
                  {toast.message}
                  <button
                    type="button"
                    className="font-semibold text-accent"
                    onClick={() => {
                      store.undo()
                      setToast(null)
                    }}
                  >
                    Undo
                  </button>
                </div>
              )}
            </section>
            <aside
              aria-label="Pins and transcript"
              className="flex min-h-0 w-[320px] shrink-0 flex-col overflow-hidden border-l bg-surface"
            >
              <LastTime />
              <PinsRail />
              <OpenRail />
              <ResearchRail />
              <TranscriptPanel />
            </aside>
          </div>
          <NowPlaying
            session={session}
            actions={actions}
            className="absolute bottom-[132px] left-1/2 -translate-x-1/2"
          />
          <Timeline />
          {palette && <Palette onClose={() => setPalette(false)} />}
          {overlay}
        </div>
      </main>
    </LiveContext>
  )
}

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { MapStore } from '@/engine/store'
import { BackendContext } from '@/lib/backend'
import { fixtureBackend } from '@/lib/fixture-backend'
import { FIXTURE_PINS, fixtureStore, type FixtureOptions } from './fixture'
import { fixtureSession, type FixtureMode } from './fixture-session'
import { MeetingScreen } from './MeetingScreen'
import { seedOpen } from './open-fixture'
import { fixtureResearch, seedResearch } from './research-fixture'
import { installTestHook } from './test-hook'

// The live screen's `?screen=` states (docs/TEST_PLAN.md §8), each the golden
// meeting replayed to the point that state shows.

function fixtureScreen(
  options: FixtureOptions,
  zoom?: number,
  mode: FixtureMode = 'recording',
  lastTime = false,
  /** Three things looked up on the web, one of them open. */
  research = false,
  /** A blocker, an open question and one settled, marked by the host. */
  open = false
) {
  return function LiveFixture() {
    const [store] = useState(() => {
      const map =
        mode === 'no-mic' || mode === 'model-missing' || mode === 'notes-off'
          ? // Nothing was written, so nothing is on the map but the agenda.
            new MapStore({
              meeting: fixtureStore().getState().meeting,
              agenda: ['CLA quote', 'Supplier delays', 'Designer hire'],
            })
          : fixtureStore(options)
      if (open) seedOpen(map)
      return map
    })
    const [{ session, actions, researchOpen }] = useState(() => {
      const made = fixtureSession({ until: options.until, mode, lastTime })
      return {
        session: made.session,
        // No core and no web: a question asked here gets made-up pages.
        actions: { ...made.actions, ...fixtureResearch(store, made.session) },
        researchOpen: research ? seedResearch(store, made.session) : null,
      }
    })
    // The end screen reads and saves the summary: a core that is not there.
    const [backend] = useState(() =>
      fixtureBackend({
        meetings: [
          {
            id: 'm_fixture',
            title: store.getState().meeting.title,
            created_at_ms: Date.UTC(2026, 10, 17, 3, 0),
            started_at_ms: Date.UTC(2026, 10, 17, 3, 0),
            ended_at_ms: Date.UTC(2026, 10, 17, 3, 7),
            duration_ms: session.getState().elapsedMs,
            mode: 'group',
            agenda: [],
            participants: [...store.getState().meeting.participants],
            loopback: false,
            cleaned: false,
          },
        ],
      })
    )
    const [client] = useState(
      () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
    )
    useEffect(() => installTestHook(store, session), [store, session])
    return (
      <QueryClientProvider client={client}>
        <BackendContext value={backend}>
          <MeetingScreen
            store={store}
            session={session}
            actions={actions}
            zoom={zoom}
            researchOpen={researchOpen}
            saidOnMs={Date.UTC(2026, 10, 17, 3, 0)}
            clockMs={
              // In review the meeting is two days old; live, it is today.
              mode === 'review'
                ? Date.UTC(2026, 10, 19, 3, 0)
                : Date.UTC(2026, 10, 17, 3, 7)
            }
          />
        </BackendContext>
      </QueryClientProvider>
    )
  }
}

/** The meeting at its end: every topic, both off-agenda topics pinned. */
export const Live = fixtureScreen({ pins: FIXTURE_PINS })

/** The same, with a suggested move and a suggested merge waiting. */
export const LiveGhost = fixtureScreen({ pins: FIXTURE_PINS, ghosts: true })

/** Mid-meeting, just after the aircon came up: "New topic… Pin it?". */
export const LiveUnplanned = fixtureScreen({ until: 's026' })

/** Below zoom 0.7: cards collapse to kind icons with counts. */
export const LiveZoomedOut = fixtureScreen({ pins: FIXTURE_PINS }, 0.55)

/** Two minutes in, with last week's open actions at the top of the rail. */
export const LiveLastTime = fixtureScreen(
  { until: 's012' },
  undefined,
  'recording',
  true
)

/**
 * Mid-meeting with three things looked up on the web: one answered and open
 * in the rail, one answered and still new, one out.
 */
export const LiveResearch = fixtureScreen(
  { until: 's022' },
  undefined,
  'recording',
  false,
  true
)

/**
 * Mid-meeting with things to come back to: a blocker and an open question
 * on the rail's Open list with the research still out, one question settled.
 */
export const LiveOpen = fixtureScreen(
  { until: 's022' },
  undefined,
  'recording',
  false,
  true,
  true
)

/** Paused mid-meeting: the indicator is grey and nothing is captured. */
export const Paused = fixtureScreen({ until: 's022' }, undefined, 'paused')

/** Start was pressed on a PC with no microphone. */
export const NoMicError = fixtureScreen({}, undefined, 'no-mic')

/** Recording and transcribing, with the local model not answering. */
export const NotesOff = fixtureScreen({ until: 's010' }, undefined, 'notes-off')

/** A finished meeting opened again: the map, the transcript, the recording. */
export const Review = fixtureScreen({ pins: FIXTURE_PINS }, undefined, 'review')

/** Stop was pressed: the end screen, everything ticked. */
export const End = fixtureScreen({ pins: FIXTURE_PINS }, undefined, 'wrap')

/** Recording with no speech model: audio is kept, the transcript is off. */
export const ModelMissing = fixtureScreen(
  { until: 's010' },
  undefined,
  'model-missing'
)

// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AudioPeaks,
  CaptureStatus,
  MeetingInfo,
  PlaybackState,
  RecordingState,
  SegmentFinal,
  TranscriptCleanup,
} from '@/ipc'
import { addCard, addTopic } from '@/engine/actions'
import { BackendError, type Backend } from '@/lib/backend'
import { fixtureBackend, FIXTURE_MODELS } from '@/lib/fixture-backend'
import { DEFAULT_PREFS, usePrefs } from '@/lib/prefs'
import { openMeeting } from './meeting-controller'

afterEach(() => usePrefs.setState(DEFAULT_PREFS))

const meeting = (patch: Partial<MeetingInfo> = {}): MeetingInfo => ({
  id: 'm_1',
  title: 'Bench 60',
  created_at_ms: 1,
  started_at_ms: null,
  ended_at_ms: null,
  duration_ms: 0,
  mode: 'group',
  agenda: ['A', 'B', 'C'],
  participants: ['Matt', 'Kabs'],
  loopback: false,
  cleaned: false,
  ...patch,
})

const segment = (id: string, t0: number, text = 'said'): SegmentFinal => ({
  id,
  meeting_id: 'm_1',
  t0_ms: t0,
  t1_ms: t0 + 2_000,
  speaker_label: 'Room',
  source: 'laptop',
  text,
  confidence: 1,
})

/** A core the test can speak for: every event has a way in. */
function core(row: MeetingInfo, patch: Partial<Backend> = {}) {
  const quiet = () => undefined
  const say: {
    segment: (segment: SegmentFinal) => void
    state: (state: RecordingState) => void
    peaks: (peaks: AudioPeaks) => void
    capture: (status: CaptureStatus) => void
    playback: (state: PlaybackState) => void
  } = {
    segment: quiet,
    state: quiet,
    peaks: quiet,
    capture: quiet,
    playback: quiet,
  }
  const saved: unknown[] = []
  const backend: Backend = {
    ...fixtureBackend({ meetings: [row] }),
    onSegment: listener => ((say.segment = listener), () => undefined),
    onRecordingState: listener => ((say.state = listener), () => undefined),
    onPeaks: listener => ((say.peaks = listener), () => undefined),
    onCaptureStatus: listener => ((say.capture = listener), () => undefined),
    onPlayback: listener => ((say.playback = listener), () => undefined),
    mapSave: async patch => void saved.push(patch),
    ...patch,
  }
  return { backend, say, saved }
}

const open = (backend: Backend, autostart = true) =>
  openMeeting(backend, 'm_1', vi.fn(), autostart, vi.fn())

describe('openMeeting', () => {
  it('starts recording a new meeting with the saved audio choices', async () => {
    usePrefs.setState({ microphone: 'Headset', loopback: true })
    const start = vi.fn<Backend['start']>(async () => ({
      meeting_id: 'm_1',
      state: 'recording',
      elapsed_ms: 0,
      transcribing: false,
    }))
    const { backend } = core(meeting(), { start })
    const running = await open(backend)

    expect(start).toHaveBeenCalledWith('m_1', {
      microphone: 'Headset',
      loopback: true,
      model_id: DEFAULT_PREFS.modelId,
    })
    const state = running.session.getState()
    expect(state.rec).toBe('recording')
    expect(state.loopback).toBe(true)
    expect(state.noMic).toBe(false)
    // The agenda is on the map before anyone speaks (PRD F1.1).
    const headers = Object.values(running.store.getState().topics)
    expect(headers.map(header => header.title).sort()).toEqual([
      'A',
      'B',
      'C',
      'Unplanned',
    ])
  })

  it('says there is no microphone, and starts once one is there', async () => {
    let plugged = false
    const start = vi.fn<Backend['start']>(async () => {
      if (!plugged) throw new BackendError({ kind: 'no_microphone' })
      return {
        meeting_id: 'm_1',
        state: 'recording',
        elapsed_ms: 0,
        transcribing: true,
      }
    })
    const { backend } = core(meeting(), { start })
    const running = await open(backend)
    expect(running.session.getState()).toMatchObject({
      rec: 'idle',
      noMic: true,
    })

    plugged = true
    running.actions.retry()
    await vi.waitFor(() =>
      expect(running.session.getState()).toMatchObject({
        rec: 'recording',
        noMic: false,
      })
    )
  })

  it('does not start a meeting that was only opened from the list', async () => {
    const start = vi.fn<Backend['start']>()
    const { backend } = core(meeting(), { start })
    const running = await open(backend, false)
    expect(start).not.toHaveBeenCalled()
    expect(running.session.getState()).toMatchObject({
      rec: 'idle',
      notStarted: true,
    })
  })

  it('flags a missing speech model until the core says it is transcribing', async () => {
    const { backend, say } = core(meeting(), {
      listModels: async () =>
        FIXTURE_MODELS.map(model => ({ ...model, installed: false })),
    })
    const running = await open(backend)
    expect(running.session.getState().modelMissing).toBe(true)

    say.state({
      meeting_id: 'm_1',
      state: 'recording',
      elapsed_ms: 5_000,
      transcribing: true,
    })
    expect(running.session.getState().modelMissing).toBe(false)
  })

  it('keeps the session in step with the core', async () => {
    const { backend, say } = core(meeting())
    const running = await open(backend)
    const now = () => running.session.getState()

    say.state({
      meeting_id: 'm_1',
      state: 'recording',
      elapsed_ms: 4_000,
      transcribing: true,
    })
    say.segment(segment('s_2', 2_000, 'second'))
    // The other source finished later, but spoke first.
    say.segment(segment('s_1', 0, 'first'))
    say.segment({ ...segment('s_x', 0), meeting_id: 'm_other' })
    expect(now().elapsedMs).toBe(4_000)
    expect(now().segments.map(row => row.text)).toEqual(['first', 'second'])

    say.peaks({ meeting_id: 'm_1', from: 0, peaks: [10, 20] })
    say.peaks({ meeting_id: 'm_1', from: 2, peaks: [30] })
    say.peaks({ meeting_id: 'm_other', from: 0, peaks: [99] })
    expect(now().peaks).toEqual([10, 20, 30])

    say.capture({ source: 'laptop', ok: false })
    expect(now().micLost).toBe(true)
    say.capture({ source: 'laptop', ok: true })
    expect(now().micLost).toBe(false)

    say.playback({ meeting_id: 'm_1', playing: true, t_ms: 1_500 })
    expect(now().playback).toEqual({ playing: true, tMs: 1_500 })

    say.state({
      meeting_id: 'm_1',
      state: 'paused',
      elapsed_ms: 4_000,
      transcribing: true,
    })
    expect(now().rec).toBe('paused')
    say.state({
      meeting_id: 'm_1',
      state: 'stopped',
      elapsed_ms: 6_000,
      transcribing: true,
    })
    // Stop goes to the end screen; the map is one action away, and back.
    expect(now()).toMatchObject({
      rec: 'stopped',
      review: true,
      view: 'wrap',
      elapsedMs: 6_000,
    })
    running.actions.showMap()
    expect(now().view).toBe('map')
    running.actions.wrapUp()
    expect(now().view).toBe('wrap')
  })

  it('brings what is still owed from earlier meetings of the same name', async () => {
    const action = (
      id: string,
      meetingId: string,
      title: string,
      createdAt: number
    ) => ({
      card: {
        id,
        meeting_id: meetingId,
        topic_id: 't_1',
        kind: 'action' as const,
        text: id,
        owner: 'Kabs',
        due_text: null,
        segment_ids: [],
        status: 'accepted' as const,
        source: 'engine' as const,
        created_t_ms: 0,
        confirmed: true,
        done_at_ms: null,
        open_kind: null,
        settled_t_ms: null,
        order_key: 0,
      },
      meeting_title: title,
      meeting_created_at_ms: createdAt,
      topic_title: 'Pricing',
    })
    const setCardDone = vi.fn<Backend['setCardDone']>(async () => undefined)
    const { backend } = core(meeting({ title: 'Weekly', created_at_ms: 100 }), {
      openActions: async () => [
        action('c_same', 'm_0', ' weekly ', 50),
        action('c_other', 'm_x', 'UDO review', 60),
        // This meeting's own actions are on its map, not in the rail.
        action('c_mine', 'm_1', 'Weekly', 100),
      ],
      setCardDone,
    })
    const running = await open(backend)
    const now = () => running.session.getState()
    expect(now().lastTime.map(row => row.card.id)).toEqual(['c_same'])

    running.actions.setDone('c_same', true)
    expect(now().lastTimeDone).toEqual(['c_same'])
    expect(setCardDone).toHaveBeenCalledWith('c_same', true)
    running.actions.setDone('c_same', false)
    expect(now().lastTimeDone).toEqual([])
    expect(setCardDone).toHaveBeenLastCalledWith('c_same', false)
  })

  it('opens the meeting even if the open actions cannot be read', async () => {
    const { backend } = core(meeting(), {
      openActions: async () => {
        throw new BackendError({ kind: 'not_found' })
      },
    })
    const running = await open(backend)
    expect(running.session.getState().lastTime).toEqual([])
    expect(running.session.getState().rec).toBe('recording')
  })

  it('says the map is behind when the local model does not answer', async () => {
    // The core that is not there refuses every request to the model.
    const { backend, say } = core(meeting())
    const running = await open(backend)
    expect(running.session.getState().notesOff).toBe(false)

    const words = Array.from({ length: 30 }, (_, n) => `word${n}`).join(' ')
    say.segment(segment('s_1', 0, words))
    // Three seconds of quiet, then more talk: a run is due.
    say.segment(segment('s_2', 5_000, 'and then'))
    await vi.waitFor(() =>
      expect(running.session.getState().notesOff).toBe(true)
    )
    // The lines are still there to read.
    expect(running.session.getState().segments).toHaveLength(2)
  })

  it('saves the new meeting’s headers, and every later commit', async () => {
    const { backend, saved } = core(meeting())
    const running = await open(backend)
    await vi.waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({ deleted: [] })

    const [header] = Object.values(running.store.getState().topics)
    running.store.commit('rename_topic', 'user', [
      {
        entity: 'topic',
        id: header?.id ?? '',
        before: { title: header?.title },
        after: { title: 'Renamed' },
      },
    ])
    await vi.waitFor(() => expect(saved).toHaveLength(2))
    expect(saved[1]).toMatchObject({ topics: [{ title: 'Renamed' }] })
  })

  it('opens a finished meeting for review with what was saved', async () => {
    const start = vi.fn<Backend['start']>()
    const { backend } = core(
      meeting({ started_at_ms: 1, ended_at_ms: 2, duration_ms: 90_000 }),
      {
        start,
        getSegments: async () => [segment('s_1', 0), segment('s_2', 4_000)],
        getPeaks: async () => [1, 2, 3],
        listHighlights: async () => [
          { id: 'h_1', meeting_id: 'm_1', t0_ms: 0, t1_ms: 900, label: 'x' },
        ],
      }
    )
    const running = await open(backend)
    expect(start).not.toHaveBeenCalled()
    expect(running.session.getState()).toMatchObject({
      rec: 'stopped',
      review: true,
      // A past meeting opens on its map, not on the end screen.
      view: 'map',
      elapsedMs: 90_000,
      peaks: [1, 2, 3],
      modelMissing: false,
    })
    expect(running.session.getState().segments).toHaveLength(2)
    expect(running.session.getState().highlights).toHaveLength(1)
  })

  it('reads a finished meeting for what was decided, when asked', async () => {
    const readings: string[] = []
    const models: string[] = []
    const ollamaChat = vi.fn(async (body: string) => {
      const sent = JSON.parse(body) as {
        format: {
          properties: {
            segments?: { items: { properties: { id: { enum: string[] } } } }
          }
        }
        messages: { content: string }[]
        model: string
      }
      const notes = sent.format.properties.segments
      if (!notes) models.push(sent.model)
      const reply = notes
        ? {
            segments: notes.items.properties.id.enum.map(id => ({
              id,
              type: 'new',
              header: 'OFF',
              topic: 'Launch',
              cards: [
                { kind: 'note', owner: null, due_text: null, text: `On ${id}` },
              ],
            })),
          }
        : {
            about: 'The banner.',
            points: [
              {
                line: 'L1',
                said: 'go with the marsh road shop for the banner',
                type: 'decision',
                owner: null,
                due: null,
                text: 'Print the banner at the Marsh Road shop.',
              },
            ],
          }
      if (!notes) readings.push(sent.messages[1]?.content ?? '')
      return JSON.stringify({ message: { content: JSON.stringify(reply) } })
    })
    const words = (n: number) =>
      Array.from({ length: 30 }, (_, k) => `w${n}x${k}`).join(' ')
    const { backend } = core(
      meeting({
        agenda: [],
        participants: ['Matt', 'Zach'],
        loopback: true,
        started_at_ms: 1,
        ended_at_ms: 2,
        duration_ms: 90_000,
      }),
      {
        ollamaChat,
        getSegments: async () => [
          segment('s_1', 0, words(1)),
          {
            ...segment(
              's_2',
              10_000,
              `we go with the marsh road shop for the banner ${words(2)}`
            ),
            source: 'system',
          },
          segment('s_3', 20_000, words(3)),
        ],
      }
    )
    const { store, actions, session } = await open(backend, false)

    // The notes first. The reading is a choice in Settings, and it is off.
    actions.rebuild()
    await vi.waitFor(() => expect(session.getState().rebuilding).toBeNull())
    expect(readings).toHaveLength(0)

    actions.findOutcomes()
    expect(session.getState().reading).toEqual({ done: 0, of: 1 })
    await vi.waitFor(() => expect(session.getState().reading).toBeNull())

    // The larger model, as for the written summary.
    expect(models).toEqual(['qwen3.5:9b'])
    // About the whole meeting, with its people by name.
    expect(readings).toHaveLength(1)
    expect(readings[0]).toContain('PEOPLE: Matt, Zach')
    expect(readings[0]).toContain('] Zach: we go with the marsh road shop')
    const decisions = Object.values(store.getState().cards).filter(
      card => card.kind === 'decision'
    )
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      text: 'Print the banner at the Marsh Road shop.',
      segment_ids: ['s_2'],
      source: 'engine',
    })
  })

  it('on a call, takes the microphone to be the person Settings names', async () => {
    usePrefs.setState({ myName: 'Matt' })
    const notes: string[] = []
    const readings: string[] = []
    const owners: unknown[] = []
    const ollamaChat = vi.fn(async (body: string) => {
      const sent = JSON.parse(body) as {
        format: {
          properties: {
            segments?: {
              items: {
                properties: {
                  id: { enum: string[] }
                  cards: {
                    items: { properties: { owner: { enum: unknown[] } } }
                  }
                }
              }
            }
          }
        }
        messages: { content: string }[]
      }
      const asked = sent.format.properties.segments?.items.properties
      const said = sent.messages[1]?.content ?? ''
      if (!asked) {
        readings.push(said)
        return JSON.stringify({
          message: { content: JSON.stringify({ about: '', points: [] }) },
        })
      }
      notes.push(said)
      owners.push(...asked.cards.items.properties.owner.enum)
      return JSON.stringify({
        message: {
          content: JSON.stringify({
            segments: asked.id.enum.map(id => ({
              id,
              type: 'new',
              header: 'OFF',
              topic: 'Launch',
              cards: [
                {
                  kind: 'action',
                  owner: 'Matt',
                  due_text: null,
                  text: `Send the file for ${id}`,
                },
              ],
            })),
          }),
        },
      })
    })
    const { backend } = core(
      // Started with "Start now": nobody is listed.
      meeting({
        agenda: [],
        participants: [],
        loopback: true,
        started_at_ms: 1,
        ended_at_ms: 2,
        duration_ms: 90_000,
      }),
      {
        ollamaChat,
        getSegments: async () => [
          segment('s_1', 0, 'I will send the file for the banner tonight'),
          {
            ...segment('s_2', 10_000, 'Good, then we can print on Monday'),
            source: 'system',
            speaker_label: 'System audio',
          },
        ],
      }
    )
    const { store, actions, session } = await open(backend, false)

    actions.rebuild()
    await vi.waitFor(() => expect(session.getState().rebuilding).toBeNull())
    // The note-taker reads the microphone as a person, who can owe something.
    expect(notes.join('\n')).toContain('] Matt: I will send the file')
    expect(notes.join('\n')).toContain('] System audio: Good, then we can')
    expect(notes[0]).toContain('PARTICIPANTS: Matt')
    expect(new Set(owners)).toEqual(new Set(['Matt', null]))
    const owed = Object.values(store.getState().cards).filter(
      card => card.kind === 'action'
    )
    // The model gave both lines' tasks to Matt. Only one line says so.
    expect(owed.map(card => [card.segment_ids[0], card.owner]).sort()).toEqual([
      ['s_1', 'Matt'],
      ['s_2', null],
    ])
    // The list of people is still empty: that is the host's to fill in.
    expect(store.getState().meeting.participants).toEqual([])

    // The second reading takes names from the talk when nobody is listed, so
    // one name from Settings must not become a list of one.
    actions.findOutcomes()
    await vi.waitFor(() => expect(session.getState().reading).toBeNull())
    expect(readings[0]).toContain('PEOPLE: not listed')
    expect(readings[0]).toContain('] Matt: I will send the file')
  })

  it('in a room, the name in Settings changes nothing', async () => {
    usePrefs.setState({ myName: 'Matt' })
    const notes: string[] = []
    const ollamaChat = vi.fn(async (body: string) => {
      const sent = JSON.parse(body) as { messages: { content: string }[] }
      notes.push(sent.messages[1]?.content ?? '')
      return JSON.stringify({
        message: { content: JSON.stringify({ segments: [] }) },
      })
    })
    const { backend } = core(
      meeting({
        agenda: [],
        participants: [],
        loopback: false,
        started_at_ms: 1,
        ended_at_ms: 2,
        duration_ms: 90_000,
      }),
      {
        ollamaChat,
        getSegments: async () => [
          segment('s_1', 0, 'I will send the file for the banner tonight'),
        ],
      }
    )
    const { store, actions, session } = await open(backend, false)

    actions.rebuild()
    await vi.waitFor(() => expect(session.getState().rebuilding).toBeNull())
    expect(notes.join('\n')).toContain('] Room: I will send the file')
    expect(store.getState().meeting.host).toBeUndefined()
  })

  it('after Stop, reads the meeting once its transcript is cleaned up', async () => {
    const order: string[] = []
    const ollamaChat = vi.fn(async (body: string) => {
      const sent = JSON.parse(body) as {
        format: { properties: { points?: unknown } }
      }
      if (sent.format.properties.points) order.push('read')
      return JSON.stringify({
        message: {
          content: JSON.stringify(
            sent.format.properties.points
              ? { about: 'Nothing.', points: [] }
              : { segments: [] }
          ),
        },
      })
    })
    const words = Array.from({ length: 60 }, (_, k) => `word${k}`).join(' ')
    const { backend, say } = core(meeting(), {
      ollamaChat,
      cleanTranscript: async () => {
        order.push('clean')
        return { meeting_id: 'm_1', lines: 1, changed: 0 }
      },
      getSegments: async () => [segment('s_1', 0, words)],
      listModels: async () =>
        FIXTURE_MODELS.map(model => ({ ...model, installed: true })),
    })
    usePrefs.setState({ secondReading: true })
    const { session } = await open(backend, true)
    say.segment(segment('s_1', 0, words))
    say.state({
      meeting_id: 'm_1',
      state: 'stopped',
      elapsed_ms: 6_000,
      transcribing: true,
    })

    // Said at once, so the written summary waits for it.
    expect(session.getState().reading).toEqual({ done: 0, of: 0 })
    await vi.waitFor(() => expect(session.getState().reading).toBeNull())
    expect(order).toEqual(['clean', 'read'])
  })

  it('after Stop, a meeting where nothing was said holds nothing up', async () => {
    const ollamaChat = vi.fn(async () =>
      JSON.stringify({ message: { content: '{"segments":[]}' } })
    )
    const { backend, say } = core(meeting(), { ollamaChat })
    usePrefs.setState({ secondReading: true })
    const { session } = await open(backend, true)
    say.state({
      meeting_id: 'm_1',
      state: 'stopped',
      elapsed_ms: 6_000,
      transcribing: true,
    })
    await vi.waitFor(() => expect(session.getState().reading).toBeNull())
    expect(ollamaChat).not.toHaveBeenCalled()
  })

  it('after Stop, reads nothing unless the host asked for it in Settings', async () => {
    const ollamaChat = vi.fn(async () =>
      JSON.stringify({ message: { content: '{"segments":[]}' } })
    )
    const { backend, say } = core(meeting(), { ollamaChat })
    const { session } = await open(backend, true)
    say.state({
      meeting_id: 'm_1',
      state: 'stopped',
      elapsed_ms: 6_000,
      transcribing: true,
    })
    expect(session.getState().reading).toBeNull()
  })

  it('writes a finished meeting’s notes again, keeping what the host added', async () => {
    const asked: string[] = []
    // A model that notes every turn it is shown under one topic.
    const ollamaChat = vi.fn(async (body: string) => {
      const sent = JSON.parse(body) as {
        format: {
          properties: {
            segments: { items: { properties: { id: { enum: string[] } } } }
          }
        }
        messages: { content: string }[]
      }
      asked.push(sent.messages[1]?.content ?? '')
      const ids = sent.format.properties.segments.items.properties.id.enum
      const reply = {
        segments: ids.map(id => ({
          id,
          type: 'new',
          header: 'OFF',
          topic: 'Launch',
          cards: [
            { kind: 'note', owner: null, due_text: null, text: `From ${id}` },
          ],
        })),
      }
      return JSON.stringify({ message: { content: JSON.stringify(reply) } })
    })
    const words = (n: number) =>
      Array.from({ length: 30 }, (_, k) => `w${n}x${k}`).join(' ')
    const { backend } = core(
      meeting({
        agenda: [],
        participants: ['Matt', 'Zach'],
        loopback: true,
        started_at_ms: 1,
        ended_at_ms: 2,
        duration_ms: 90_000,
      }),
      {
        ollamaChat,
        getSegments: async () => [
          segment('s_1', 0, words(1)),
          segment('s_2', 10_000, words(2)),
          { ...segment('s_3', 20_000, words(3)), source: 'system' },
        ],
      }
    )
    const running = await open(backend, false)
    const { store, actions, session } = running
    // What the old note-taker left, and a card the host wrote.
    const header = Object.values(store.getState().topics)[0]
    const old = addTopic(store, header?.id ?? '', 'Old topic')
    const mine = addTopic(store, header?.id ?? '', 'Mine')
    store.commit('add_card', 'engine', [
      {
        entity: 'card',
        id: 'c_old',
        before: null,
        after: {
          id: 'c_old',
          meeting_id: 'm_1',
          topic_id: old?.id ?? '',
          kind: 'note',
          text: 'Garbled',
          owner: null,
          due_text: null,
          segment_ids: ['s_1'],
          status: 'accepted',
          source: 'engine',
          created_t_ms: 0,
          confirmed: false,
          done_at_ms: null,
          open_kind: null,
          settled_t_ms: null,
          order_key: 0,
        },
      },
    ])
    addCard(store, mine?.id ?? '', { kind: 'action', text: 'Book the room' })

    actions.rebuild()
    expect(session.getState().rebuilding).toMatchObject({ of: 3 })
    await vi.waitFor(() => expect(session.getState().rebuilding).toBeNull())

    const cards = Object.values(store.getState().cards)
    expect(cards.find(card => card.id === 'c_old')).toBeUndefined()
    expect(cards.some(card => card.text === 'Book the room')).toBe(true)
    expect(
      cards.filter(card => card.text.startsWith('From '))
    ).not.toHaveLength(0)
    const titles = Object.values(store.getState().topics).map(t => t.title)
    expect(titles).not.toContain('Old topic')
    expect(titles).toContain('Mine')
    // Read with names, and as a live transcript.
    expect(asked.join('\n')).toContain('Matt: w1x0')
    expect(asked.join('\n')).toContain('Zach: w3x0')
    expect(asked.join('\n')).toContain('THIS IS A LIVE TRANSCRIPT')
  })

  describe('the transcript clean-up', () => {
    const withCleanup = FIXTURE_MODELS.map(model => ({
      ...model,
      installed: model.installed || !model.live,
    }))

    it('runs when the meeting stops, and reads the cleaned lines back', async () => {
      let report: (event: TranscriptCleanup) => void = () => undefined
      let finish: () => void = () => undefined
      const cleanTranscript = vi.fn<Backend['cleanTranscript']>(
        () =>
          new Promise(done => {
            finish = () => done({ meeting_id: 'm_1', lines: 2, changed: 1 })
          })
      )
      let cleanedYet = false
      const { backend, say } = core(meeting(), {
        listModels: async () => withCleanup,
        cleanTranscript,
        onTranscriptCleanup: listener => ((report = listener), () => undefined),
        getSegments: async () =>
          cleanedYet
            ? [segment('s_1', 0, 'Chinese New Year'), segment('s_2', 4_000)]
            : [],
      })
      const running = await open(backend)
      expect(running.session.getState().cleanupModel).toBe(true)
      say.segment(segment('s_1', 0, 'high cost chin years'))
      say.segment(segment('s_2', 4_000))
      expect(cleanTranscript).not.toHaveBeenCalled()

      say.state({
        meeting_id: 'm_1',
        state: 'stopped',
        elapsed_ms: 9_000,
        transcribing: true,
      })
      expect(cleanTranscript).toHaveBeenCalledWith('m_1')
      expect(running.session.getState().cleaning).toEqual({ done: 0, of: 2 })
      report({ meeting_id: 'm_1', done: 1, total: 2 })
      // Another meeting's progress is not this one's.
      report({ meeting_id: 'm_other', done: 9, total: 9 })
      expect(running.session.getState().cleaning).toEqual({ done: 1, of: 2 })

      cleanedYet = true
      finish()
      await vi.waitFor(() =>
        expect(running.session.getState().cleaning).toBeNull()
      )
      expect(running.session.getState()).toMatchObject({ cleaned: true })
      expect(running.session.getState().segments[0]?.text).toBe(
        'Chinese New Year'
      )

      // Once is enough.
      running.actions.cleanTranscript()
      expect(cleanTranscript).toHaveBeenCalledTimes(1)
    })

    it('does nothing without the clean-up model, and gives up quietly on a failure', async () => {
      const cleanTranscript = vi.fn<Backend['cleanTranscript']>(async () => {
        throw new BackendError({ kind: 'busy' })
      })
      const { backend, say } = core(meeting(), { cleanTranscript })
      const running = await open(backend)
      say.segment(segment('s_1', 0))
      say.state({
        meeting_id: 'm_1',
        state: 'stopped',
        elapsed_ms: 9_000,
        transcribing: true,
      })
      expect(cleanTranscript).not.toHaveBeenCalled()

      running.session.setState({ cleanupModel: true })
      running.actions.cleanTranscript()
      await vi.waitFor(() =>
        expect(running.session.getState().cleaning).toBeNull()
      )
      expect(running.session.getState().cleaned).toBe(false)
    })
  })

  it('saves a highlight and plays through the core', async () => {
    const saveHighlight = vi.fn<Backend['saveHighlight']>(async () => undefined)
    const playSpan = vi.fn<Backend['playSpan']>(async () => undefined)
    const seekPlay = vi.fn<Backend['seekPlay']>(async () => undefined)
    const { backend } = core(meeting({ started_at_ms: 1, ended_at_ms: 2 }), {
      saveHighlight,
      playSpan,
      seekPlay,
    })
    const running = await open(backend)

    running.actions.addHighlight(61_000.4, 66_500, 'The price')
    const [highlight] = running.session.getState().highlights
    expect(highlight).toMatchObject({
      meeting_id: 'm_1',
      t0_ms: 61_000,
      t1_ms: 66_500,
      label: 'The price',
    })
    expect(highlight?.id).toMatch(/^h_/)
    expect(saveHighlight).toHaveBeenCalledWith(highlight)

    running.actions.playSpan(1_000, 3_000)
    running.actions.seekPlay(9_000)
    await vi.waitFor(() => {
      expect(playSpan).toHaveBeenCalledWith('m_1', 1_000, 3_000)
      expect(seekPlay).toHaveBeenCalledWith('m_1', 9_000)
    })
  })

  /** What the core says about the recording of m_1. */
  const rec = (state: RecordingState['state']): RecordingState => ({
    meeting_id: 'm_1',
    state,
    elapsed_ms: 0,
    transcribing: true,
  })

  it('pauses a live recording to play part of it back, and goes on after', async () => {
    const pause = vi.fn<Backend['pause']>(async () => rec('paused'))
    const resume = vi.fn<Backend['resume']>(async () => rec('recording'))
    const seekPlay = vi.fn<Backend['seekPlay']>(async () => undefined)
    const { backend, say } = core(meeting(), {
      start: async () => rec('recording'),
      pause,
      resume,
      seekPlay,
    })
    const running = await open(backend)
    expect(running.session.getState().rec).toBe('recording')

    running.actions.seekPlay(4_000)
    await vi.waitFor(() => expect(seekPlay).toHaveBeenCalledWith('m_1', 4_000))
    // The recording pauses before the playback starts.
    expect(pause).toHaveBeenCalledTimes(1)
    expect(pause.mock.invocationCallOrder[0]).toBeLessThan(
      seekPlay.mock.invocationCallOrder[0] ?? 0
    )
    expect(running.session.getState().pausedForPlayback).toBe(true)
    say.state(rec('paused'))

    // A seek stops one playback and starts the next: no resume in between.
    say.playback({ meeting_id: 'm_1', playing: true, t_ms: 4_000 })
    say.playback({ meeting_id: 'm_1', playing: false, t_ms: 5_000 })
    say.playback({ meeting_id: 'm_1', playing: true, t_ms: 8_000 })
    await new Promise(done => setTimeout(done, 600))
    expect(resume).not.toHaveBeenCalled()

    say.playback({ meeting_id: 'm_1', playing: false, t_ms: 9_000 })
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1))
    expect(running.session.getState().pausedForPlayback).toBe(false)
  })

  it('leaves a recording the host paused paused after a playback', async () => {
    const pause = vi.fn<Backend['pause']>(async () => rec('paused'))
    const resume = vi.fn<Backend['resume']>(async () => rec('recording'))
    const { backend, say } = core(meeting(), {
      start: async () => rec('recording'),
      pause,
      resume,
    })
    const running = await open(backend)
    running.actions.pause()
    say.state(rec('paused'))
    running.actions.seekPlay(4_000)
    say.playback({ meeting_id: 'm_1', playing: true, t_ms: 4_000 })
    say.playback({ meeting_id: 'm_1', playing: false, t_ms: 9_000 })
    await new Promise(done => setTimeout(done, 600))
    expect(pause).toHaveBeenCalledTimes(1)
    expect(resume).not.toHaveBeenCalled()
  })
})

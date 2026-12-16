import type {
  AssistantAccess,
  Devices,
  Highlight,
  JobRow,
  MapRows,
  MeetingInfo,
  ModelDownload,
  OpenAction,
  ModelInfo,
  RecordingState,
  SegmentFinal,
  Summary,
} from '@/ipc'
import { BackendError, type Backend, type Unlisten } from './backend'

// A Rust core that is not there: the `?screen=` fixtures, the component tests
// and a plain `vite dev` in a browser all run on this. It remembers what it
// is told for the life of the page and records nothing.

export const FIXTURE_MODELS: ModelInfo[] = [
  {
    id: 'parakeet-tdt-0.6b-v3-int8',
    title: 'Parakeet-TDT 0.6B v3',
    languages: 'English and 24 other European languages',
    licence: 'CC-BY-4.0',
    bytes: 670_576_784,
    installed: true,
    downloading: false,
    live: true,
  },
  {
    id: 'whisper-large-v3-turbo-int8',
    title: 'Whisper large-v3-turbo',
    languages: 'Multilingual (99 languages)',
    licence: 'MIT',
    bytes: 1_036_613_791,
    installed: false,
    downloading: false,
    live: true,
  },
  {
    id: 'qwen3-asr-0.6b-int8',
    title: 'Qwen3-ASR 0.6B',
    languages: '52 languages and dialects, English and Chinese best',
    licence: 'Apache-2.0',
    bytes: 987_015_347,
    installed: false,
    downloading: false,
    live: false,
  },
]

export const FIXTURE_DEVICES: Devices = {
  microphones: ['Microphone (USB Audio Device)', 'Headset (Jabra Evolve2)'],
  default_microphone: 'Microphone (USB Audio Device)',
}

export interface FixtureData {
  meetings: MeetingInfo[]
  models: ModelInfo[]
  devices: Devices
  segments: Record<string, SegmentFinal[]>
  /** The saved map of a meeting, by meeting id. */
  maps: Record<string, MapRows>
  highlights: Record<string, Highlight[]>
  summaries: Record<string, Summary>
  /** A download in progress, replayed to every listener. */
  download: ModelDownload | null
  assistant: AssistantAccess
  /** A web search key is saved. */
  searchKey: boolean
  /** A meeting's saved jobs, by meeting id. */
  jobs: Record<string, JobRow[]>
}

export const FIXTURE_ASSISTANT: AssistantAccess = {
  enabled: false,
  server_path: 'C:\\Program Files\\Scribe\\scribe-mcp.exe',
  claude_desktop: 'not_added',
}

const IDLE: RecordingState = {
  meeting_id: null,
  state: 'idle',
  elapsed_ms: 0,
  transcribing: false,
}

const nothing: Unlisten = () => undefined

export function fixtureBackend(overrides: Partial<FixtureData> = {}): Backend {
  const data: FixtureData = {
    meetings: [],
    models: FIXTURE_MODELS,
    devices: FIXTURE_DEVICES,
    segments: {},
    maps: {},
    highlights: {},
    summaries: {},
    download: null,
    assistant: FIXTURE_ASSISTANT,
    searchKey: false,
    jobs: {},
    ...overrides,
  }
  let recording = IDLE
  let created = 0

  const meeting = (meetingId: string) => {
    const found = data.meetings.find(row => row.id === meetingId)
    if (!found) throw new BackendError({ kind: 'not_found' })
    return found
  }

  return {
    listMeetings: async () => data.meetings,
    getMeeting: async meetingId => meeting(meetingId),
    createMeeting: async request => {
      const row: MeetingInfo = {
        id: `m_fixture_${++created}`,
        title: request.title,
        created_at_ms: Date.now(),
        started_at_ms: null,
        ended_at_ms: null,
        duration_ms: 0,
        mode: request.mode,
        agenda: request.agenda,
        participants: request.participants,
        loopback: false,
        cleaned: false,
      }
      data.meetings = [row, ...data.meetings]
      return row
    },
    renameMeeting: async (meetingId, title) => {
      const renamed = { ...meeting(meetingId), title }
      data.meetings = data.meetings.map(row =>
        row.id === meetingId ? renamed : row
      )
      return renamed
    },
    deleteMeeting: async meetingId => {
      meeting(meetingId)
      if (recording.meeting_id === meetingId && recording.state !== 'stopped') {
        throw new BackendError({ kind: 'busy' })
      }
      data.meetings = data.meetings.filter(row => row.id !== meetingId)
      for (const kept of [
        data.maps,
        data.segments,
        data.highlights,
        data.summaries,
      ] as Record<string, unknown>[]) {
        Reflect.deleteProperty(kept, meetingId)
      }
    },
    // No disk under the fixtures: say where it would have gone.
    saveTextAs: async fileName => `C:\\Users\\you\\Documents\\${fileName}`,
    unfinishedMeetings: async () =>
      data.meetings.filter(
        row => row.started_at_ms !== null && row.ended_at_ms === null
      ),
    recoverMeeting: async meetingId => {
      const row = meeting(meetingId)
      data.meetings = data.meetings.map(other =>
        other.id === meetingId ? { ...other, ended_at_ms: Date.now() } : other
      )
      return {
        meeting_id: meetingId,
        duration_ms: row.duration_ms,
        segments_added: 0,
      }
    },

    // A meeting made at once; no audio, so no progress follows.
    importRecording: async path => {
      const name = (path ?? 'Voice memo.m4a').split(/[\\/]/).pop() ?? ''
      const row: MeetingInfo = {
        id: `m_fixture_${++created}`,
        title: name.replace(/\.[^.]+$/, '') || 'Imported recording',
        created_at_ms: Date.now(),
        started_at_ms: null,
        ended_at_ms: null,
        duration_ms: 0,
        mode: 'group',
        agenda: [],
        participants: [],
        loopback: false,
        cleaned: false,
      }
      data.meetings = [row, ...data.meetings]
      return row
    },
    onImportProgress: () => nothing,
    onFileDrag: () => nothing,

    getSummary: async meetingId =>
      data.summaries[meetingId] ?? { markdown: null, layout: null },
    saveSummary: async (meetingId, summary) => {
      data.summaries[meetingId] = summary
    },

    openActions: async () => {
      const open: OpenAction[] = []
      const oldestFirst = [...data.meetings].sort(
        (a, b) => a.created_at_ms - b.created_at_ms
      )
      for (const row of oldestFirst) {
        const map = data.maps[row.id]
        if (!map) continue
        // Wrapped up: only what the host left ticked. Never wrapped: all.
        const wrapped = map.cards.some(card => card.confirmed)
        for (const card of map.cards) {
          if (card.kind !== 'action' || card.status === 'dismissed') continue
          if (card.done_at_ms !== null || (wrapped && !card.confirmed)) continue
          open.push({
            card,
            meeting_title: row.title,
            meeting_created_at_ms: row.created_at_ms,
            topic_title:
              map.topics.find(topic => topic.id === card.topic_id)?.title ?? '',
          })
        }
      }
      return open.sort(
        (a, b) =>
          a.meeting_created_at_ms - b.meeting_created_at_ms ||
          a.card.created_t_ms - b.card.created_t_ms
      )
    },
    setCardDone: async (cardId, isDone) => {
      for (const [meetingId, map] of Object.entries(data.maps)) {
        data.maps[meetingId] = {
          ...map,
          cards: map.cards.map(card =>
            card.id === cardId
              ? { ...card, done_at_ms: isDone ? Date.now() : null }
              : card
          ),
        }
      }
    },

    listDevices: async () => data.devices,
    listModels: async () => data.models,
    downloadModel: async () => undefined,
    cancelDownload: async () => undefined,
    onModelDownload: listener => {
      if (data.download) listener(data.download)
      return nothing
    },

    start: async meetingId => {
      meeting(meetingId)
      if (data.devices.microphones.length === 0) {
        throw new BackendError({ kind: 'no_microphone' })
      }
      recording = {
        meeting_id: meetingId,
        state: 'recording',
        elapsed_ms: 0,
        transcribing: data.models.some(model => model.installed),
      }
      return recording
    },
    pause: async () => (recording = { ...recording, state: 'paused' }),
    resume: async () => (recording = { ...recording, state: 'recording' }),
    stop: async () => {
      const stopped = { ...recording, state: 'stopped' as const }
      recording = IDLE
      return stopped
    },
    recordingState: async () => recording,
    onRecordingState: () => nothing,
    onSegment: () => nothing,
    onLevels: () => nothing,
    onCaptureStatus: () => nothing,

    getSegments: async meetingId => data.segments[meetingId] ?? [],
    // No core, so no speech model: nothing to clean with.
    cleanTranscript: async () => {
      throw new BackendError({ kind: 'model_missing' })
    },
    onTranscriptCleanup: () => nothing,
    searchSegments: async (meetingId, query) => {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean)
      if (words.length === 0) return []
      const pool =
        meetingId === null
          ? Object.values(data.segments).flat()
          : (data.segments[meetingId] ?? [])
      return pool.filter(segment =>
        words.every(word => segment.text.toLowerCase().includes(word))
      )
    },

    mapLoad: async meetingId =>
      data.maps[meetingId] ?? { topics: [], cards: [], suggestions: [] },
    mapSave: async () => undefined,
    assistantAccess: async () => data.assistant,
    setAssistantAccess: async enabled => {
      data.assistant = { ...data.assistant, enabled }
      return data.assistant
    },
    addToClaudeDesktop: async () => {
      if (data.assistant.claude_desktop === 'not_installed') {
        throw new BackendError({ kind: 'not_found' })
      }
      data.assistant = { ...data.assistant, claude_desktop: 'added' }
      return data.assistant
    },
    ollamaChat: async () => {
      throw new BackendError({ kind: 'local_ai', detail: 'no core' })
    },
    researchSettings: async () => ({ has_key: data.searchKey }),
    setSearchKey: async key => {
      data.searchKey = (key ?? '').trim() !== ''
      return { has_key: data.searchKey }
    },
    webSearch: async () => {
      if (!data.searchKey) throw new BackendError({ kind: 'no_search_key' })
      return []
    },
    saveJob: async job => {
      const others = (data.jobs[job.meeting_id] ?? []).filter(
        row => row.id !== job.id
      )
      data.jobs[job.meeting_id] = [...others, job]
    },
    listJobs: async meetingId => data.jobs[meetingId] ?? [],
    openSource: async () => undefined,

    getPeaks: async () => [],
    onPeaks: () => nothing,
    seekPlay: async () => undefined,
    playSpan: async () => undefined,
    stopPlayback: async () => undefined,
    onPlayback: () => nothing,
    listHighlights: async meetingId => data.highlights[meetingId] ?? [],
    saveHighlight: async highlight => {
      const others = (data.highlights[highlight.meeting_id] ?? []).filter(
        row => row.id !== highlight.id
      )
      data.highlights[highlight.meeting_id] = [...others, highlight]
    },
    deleteHighlight: async highlightId => {
      for (const [meetingId, rows] of Object.entries(data.highlights)) {
        data.highlights[meetingId] = rows.filter(row => row.id !== highlightId)
      }
    },
  }
}

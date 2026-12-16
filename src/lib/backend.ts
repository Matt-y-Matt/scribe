import { getCurrentWebview } from '@tauri-apps/api/webview'
import { createContext, use } from 'react'
import {
  commands,
  events,
  type AppError,
  type AssistantAccess,
  type AudioLevels,
  type AudioPeaks,
  type CaptureStatus,
  type Cleaned,
  type Devices,
  type Highlight,
  type ImportProgress,
  type JobRow,
  type MapPatch,
  type MapRows,
  type MeetingInfo,
  type ModelDownload,
  type ModelInfo,
  type NewMeeting,
  type OpenAction,
  type PlaybackState,
  type RecordingState,
  type Recovered,
  type ResearchSettings,
  type SegmentFinal,
  type StartOptions,
  type Summary,
  type TranscriptCleanup,
  type WebResult,
} from '@/ipc'

// Everything the screens ask of the Rust core, behind one interface. The app
// gives them `tauriBackend`; `?screen=` fixtures and component tests give
// them a fake (fixture-backend.ts). Screens never import `@/ipc` commands
// themselves.

export type Unlisten = () => void

/** Files being dragged over the window: in, dropped, or taken away. */
export type FileDrag =
  | { kind: 'over'; paths: string[] }
  | { kind: 'drop'; paths: string[] }
  | { kind: 'leave' }

export interface Backend {
  listMeetings(): Promise<MeetingInfo[]>
  getMeeting(meetingId: string): Promise<MeetingInfo>
  createMeeting(meeting: NewMeeting): Promise<MeetingInfo>
  renameMeeting(meetingId: string, title: string): Promise<MeetingInfo>
  /**
   * Deletes a meeting for good: recording, transcript, notes, summary.
   * Rejects with `busy` for the meeting being recorded.
   */
  deleteMeeting(meetingId: string): Promise<void>
  /**
   * Opens Windows' Save dialog and writes `text` where the person says.
   * Resolves with the path written, or null when the dialog was closed.
   */
  saveTextAs(fileName: string, text: string): Promise<string | null>
  unfinishedMeetings(): Promise<MeetingInfo[]>
  recoverMeeting(meetingId: string, modelId: string): Promise<Recovered>
  /**
   * Makes a meeting out of a recording file: the one at `path` (dropped on
   * the window), or one picked in Windows' Open dialog when null. Resolves
   * with the new meeting at once, or null when the dialog was closed; the
   * transcribing goes on behind, told by `onImportProgress`.
   */
  importRecording(
    path: string | null,
    modelId: string
  ): Promise<MeetingInfo | null>
  onImportProgress(listener: (event: ImportProgress) => void): Unlisten
  /** Files dragged over the window and dropped on it. */
  onFileDrag(listener: (drag: FileDrag) => void): Unlisten
  /** The written summary; both fields null until one has been saved. */
  getSummary(meetingId: string): Promise<Summary>
  saveSummary(meetingId: string, summary: Summary): Promise<void>
  /** Every action not yet done, across meetings, oldest meeting first. */
  openActions(): Promise<OpenAction[]>
  /** Marks an action done, or open again, without its meeting being open. */
  setCardDone(cardId: string, done: boolean): Promise<void>

  /**
   * Whether an AI assistant on this PC (Claude Desktop, Claude Code, …) may
   * read meetings and add tasks through Scribe's MCP server, and whether
   * Claude Desktop has been pointed at it.
   */
  assistantAccess(): Promise<AssistantAccess>
  /** A cloud switch: on, what the assistant reads leaves this PC with it. */
  setAssistantAccess(enabled: boolean): Promise<AssistantAccess>
  /**
   * Writes Scribe's server into Claude Desktop's settings. Rejects with
   * `not_found` without Claude Desktop, `storage` when its file is unreadable.
   */
  addToClaudeDesktop(): Promise<AssistantAccess>

  listDevices(): Promise<Devices>
  listModels(): Promise<ModelInfo[]>
  downloadModel(modelId: string): Promise<void>
  cancelDownload(modelId: string): Promise<void>
  onModelDownload(listener: (event: ModelDownload) => void): Unlisten

  start(meetingId: string, options: StartOptions): Promise<RecordingState>
  pause(): Promise<RecordingState>
  resume(): Promise<RecordingState>
  stop(): Promise<RecordingState>
  recordingState(): Promise<RecordingState>
  onRecordingState(listener: (state: RecordingState) => void): Unlisten
  onSegment(listener: (segment: SegmentFinal) => void): Unlisten
  onLevels(listener: (levels: AudioLevels) => void): Unlisten
  onCaptureStatus(listener: (status: CaptureStatus) => void): Unlisten

  getSegments(meetingId: string): Promise<SegmentFinal[]>
  /**
   * Hears a finished meeting's transcript again with the clean-up model and
   * saves the lines it heard better. Minutes long; rejects with `busy`
   * while a meeting is recorded and `model_missing` without the model.
   */
  cleanTranscript(meetingId: string): Promise<Cleaned>
  onTranscriptCleanup(listener: (event: TranscriptCleanup) => void): Unlisten
  /** `meetingId` null searches every meeting. */
  searchSegments(
    meetingId: string | null,
    query: string
  ): Promise<SegmentFinal[]>

  mapLoad(meetingId: string): Promise<MapRows>
  mapSave(patch: MapPatch): Promise<void>
  /** One chat request to the Ollama on this PC; both sides are its JSON. */
  ollamaChat(body: string): Promise<string>

  /** Whether a question can be looked up on the web from this PC. */
  researchSettings(): Promise<ResearchSettings>
  /** Saves the web search key, or forgets it with null. */
  setSearchKey(key: string | null): Promise<ResearchSettings>
  /**
   * Looks a question up on the web. `query` leaves this PC; nothing else
   * does. Rejects with `no_search_key`, `search_refused`, `search_limit`,
   * `search_offline` or `search`.
   */
  webSearch(query: string): Promise<WebResult[]>
  saveJob(job: JobRow): Promise<void>
  listJobs(meetingId: string): Promise<JobRow[]>
  /** Opens a saved research job's source in the PC's browser. */
  openSource(jobId: string, index: number): Promise<void>

  getPeaks(meetingId: string): Promise<number[]>
  onPeaks(listener: (peaks: AudioPeaks) => void): Unlisten
  seekPlay(meetingId: string, tMs: number): Promise<void>
  playSpan(meetingId: string, t0Ms: number, t1Ms: number): Promise<void>
  stopPlayback(): Promise<void>
  onPlayback(listener: (state: PlaybackState) => void): Unlisten
  listHighlights(meetingId: string): Promise<Highlight[]>
  saveHighlight(highlight: Highlight): Promise<void>
  deleteHighlight(highlightId: string): Promise<void>
}

/** A command the core refused, with its reason. */
export class BackendError extends Error {
  readonly reason: AppError

  constructor(reason: AppError) {
    super('detail' in reason ? `${reason.kind}: ${reason.detail}` : reason.kind)
    this.name = 'BackendError'
    this.reason = reason
  }
}

/** The reason a backend call failed, when the core gave one. */
export function reasonOf(error: unknown): AppError['kind'] | null {
  return error instanceof BackendError ? error.reason.kind : null
}

type Outcome<T> =
  { status: 'ok'; data: T } | { status: 'error'; error: AppError }

async function ok<T>(call: Promise<Outcome<T>>): Promise<T> {
  const outcome = await call
  if (outcome.status === 'error') throw new BackendError(outcome.error)
  return outcome.data
}

async function done(call: Promise<Outcome<null>>): Promise<void> {
  await ok(call)
}

interface Listenable<T> {
  listen(handler: (event: { payload: T }) => void): Promise<() => void>
}

/** Subscribes at once and unsubscribes even if asked before that settles. */
function listen<T>(event: Listenable<T>, listener: (payload: T) => void) {
  let cancelled = false
  let unlisten: (() => void) | undefined
  void event
    .listen(message => listener(message.payload))
    .then(stop => {
      if (cancelled) stop()
      else unlisten = stop
    })
  return () => {
    cancelled = true
    unlisten?.()
  }
}

export const tauriBackend: Backend = {
  listMeetings: () => ok(commands.listMeetings()),
  getMeeting: meetingId => ok(commands.getMeeting(meetingId)),
  createMeeting: meeting => ok(commands.createMeeting(meeting)),
  renameMeeting: (meetingId, title) =>
    ok(commands.renameMeeting(meetingId, title)),
  deleteMeeting: meetingId => done(commands.deleteMeeting(meetingId)),
  saveTextAs: (fileName, text) => ok(commands.saveTextAs(fileName, text)),
  unfinishedMeetings: () => ok(commands.unfinishedMeetings()),
  recoverMeeting: (meetingId, modelId) =>
    ok(commands.recoverMeeting(meetingId, modelId)),
  importRecording: (path, modelId) =>
    ok(commands.importRecording(path, modelId)),
  onImportProgress: listener => listen(events.importProgress, listener),
  onFileDrag: listener => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === 'enter') {
          listener({ kind: 'over', paths: payload.paths })
        } else if (payload.type === 'drop') {
          listener({ kind: 'drop', paths: payload.paths })
        } else if (payload.type === 'leave') {
          listener({ kind: 'leave' })
        }
      })
      .then(stop => {
        if (cancelled) stop()
        else unlisten = stop
      })
    return () => {
      cancelled = true
      unlisten?.()
    }
  },
  getSummary: meetingId => ok(commands.getSummary(meetingId)),
  saveSummary: (meetingId, summary) =>
    done(commands.saveSummary(meetingId, summary)),
  openActions: () => ok(commands.openActions()),
  setCardDone: (cardId, isDone) => done(commands.setCardDone(cardId, isDone)),
  assistantAccess: () => ok(commands.assistantAccess()),
  setAssistantAccess: enabled => ok(commands.setAssistantAccess(enabled)),
  addToClaudeDesktop: () => ok(commands.addToClaudeDesktop()),

  listDevices: () => ok(commands.listDevices()),
  listModels: () => ok(commands.listModels()),
  downloadModel: modelId => done(commands.downloadModel(modelId)),
  cancelDownload: modelId => done(commands.cancelDownload(modelId)),
  onModelDownload: listener => listen(events.modelDownload, listener),

  start: (meetingId, options) => ok(commands.start(meetingId, options)),
  pause: () => ok(commands.pause()),
  resume: () => ok(commands.resume()),
  stop: () => ok(commands.stop()),
  recordingState: () => ok(commands.recordingState()),
  onRecordingState: listener => listen(events.recordingState, listener),
  onSegment: listener => listen(events.segmentFinal, listener),
  onLevels: listener => listen(events.audioLevels, listener),
  onCaptureStatus: listener => listen(events.captureStatus, listener),

  getSegments: meetingId => ok(commands.getSegments(meetingId)),
  cleanTranscript: meetingId => ok(commands.cleanTranscript(meetingId)),
  onTranscriptCleanup: listener => listen(events.transcriptCleanup, listener),
  searchSegments: (meetingId, query) =>
    ok(commands.searchSegments(meetingId, query)),

  mapLoad: meetingId => ok(commands.mapLoad(meetingId)),
  mapSave: patch => done(commands.mapSave(patch)),
  ollamaChat: body => ok(commands.ollamaChat(body)),
  researchSettings: () => ok(commands.researchSettings()),
  setSearchKey: key => ok(commands.setSearchKey(key)),
  webSearch: query => ok(commands.webSearch(query)),
  saveJob: job => done(commands.saveJob(job)),
  listJobs: meetingId => ok(commands.listJobs(meetingId)),
  openSource: (jobId, index) => done(commands.openSource(jobId, index)),

  getPeaks: meetingId => ok(commands.getPeaks(meetingId)),
  onPeaks: listener => listen(events.audioPeaks, listener),
  seekPlay: (meetingId, tMs) => done(commands.seekPlay(meetingId, tMs)),
  playSpan: (meetingId, t0Ms, t1Ms) =>
    done(commands.playSpan(meetingId, t0Ms, t1Ms)),
  stopPlayback: () => done(commands.stopPlayback()),
  onPlayback: listener => listen(events.playbackState, listener),
  listHighlights: meetingId => ok(commands.listHighlights(meetingId)),
  saveHighlight: highlight => done(commands.saveHighlight(highlight)),
  deleteHighlight: highlightId => done(commands.deleteHighlight(highlightId)),
}

export const BackendContext = createContext<Backend | null>(null)

export function useBackend(): Backend {
  const backend = use(BackendContext)
  if (!backend) throw new Error('useBackend outside a BackendContext')
  return backend
}

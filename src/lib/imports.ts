import { useEffect } from 'react'
import type { ImportProgress } from '@/ipc'
import { reasonOf, type Backend } from './backend'
import { jobs, without } from './jobs'
import { logger } from './logger'
import { writeSummaryOf } from './meeting-files'
import { queryClient } from './query-client'

// Recordings made elsewhere, made into meetings: the core reads the file and
// transcribes it, and says how far it is; when it is done, the written
// summary is started here, as it would be on the end screen.

/** Starts making a meeting of a recording file, or of one picked in the
 * Open dialog when `path` is null. Resolves with the meeting, or null. */
export async function importRecording(
  backend: Backend,
  path: string | null,
  modelId: string
) {
  jobs.setState({ importFailed: null })
  const meeting = await backend.importRecording(path, modelId)
  if (meeting) {
    jobs.setState(state => ({
      importing: {
        ...state.importing,
        [meeting.id]: {
          stage: 'reading',
          done: 0,
          of: 0,
          startedAtMs: Date.now(),
        },
      },
    }))
    await queryClient.invalidateQueries({ queryKey: ['meetings'] })
  }
  return meeting
}

/** What one `import:progress` event does to the jobs. */
export function onImportEvent(backend: Backend, event: ImportProgress): void {
  const id = event.meeting_id
  if (!event.finished) {
    jobs.setState(state => ({
      importing: {
        ...state.importing,
        [id]: {
          stage: event.stage,
          done: event.done,
          of: event.total,
          startedAtMs: state.importing[id]?.startedAtMs ?? Date.now(),
        },
      },
    }))
    return
  }
  jobs.setState(state => ({
    importing: without(state.importing, id),
    importFailed: event.error ?? state.importFailed,
  }))
  void queryClient.invalidateQueries({ queryKey: ['meetings'] })
  if (event.error) return
  // Transcribed: the summary next, by the model on this PC.
  void backend
    .getMeeting(id)
    .then(meeting => writeSummaryOf(backend, meeting))
    .catch((error: unknown) =>
      logger.warn('the imported recording got no summary', {
        reason: reasonOf(error),
      })
    )
}

/**
 * Keeps every import's progress, from the core's events, for as long as
 * the app is open. Mounted once, at the top.
 */
export function useImportEvents(backend: Backend): void {
  useEffect(
    () => backend.onImportProgress(event => onImportEvent(backend, event)),
    [backend]
  )
}

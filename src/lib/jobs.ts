import { useEffect } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { OLLAMA_MODEL } from '@/engine/providers/ollama'
import type { SummaryMeta } from '@/engine/summary'
import type { Turn } from '@/engine/turns'
import {
  renderWritten,
  SUMMARY_MODEL,
  writeMeetingSummary,
  type Noted,
} from '@/engine/written-summary'
import type { Backend } from './backend'
import { reasonOf } from './backend'
import { logger } from './logger'
import { queryClient } from './query-client'

// The long jobs a finished meeting has, kept here and not in a screen, so
// they go on when the host leaves the screen that started them and every
// screen can show how far along they are (the end screen, Home's list):
//
// - the written summary: the model on this PC reads the whole transcript,
//   several minutes for a half-hour meeting. It used to run inside the end
//   screen's summary panel, and leaving the screen threw the work away: two
//   real meetings ended up with nothing but the preset list.
// - the transcript clean-up, which runs in the core; this only listens.

export interface SummaryProgress {
  /** The request under way, from 1. */
  step: number
  of: number
  startedAtMs: number
  /** When the request under way began. */
  stepAtMs: number
  /** How long each finished request took. */
  stepMs: readonly number[]
}

export interface CleanupProgress {
  done: number
  of: number
  startedAtMs: number
}

export interface ImportJob {
  stage: 'reading' | 'transcribing'
  /** Seconds of audio done, of how many (0: the file did not say). */
  done: number
  of: number
  startedAtMs: number
}

interface Jobs {
  summaries: Readonly<Record<string, SummaryProgress>>
  cleaning: Readonly<Record<string, CleanupProgress>>
  importing: Readonly<Record<string, ImportJob>>
  /** Why the last import failed, until the next one starts. */
  importFailed: string | null
}

export const jobs = createStore<Jobs>(() => ({
  summaries: {},
  cleaning: {},
  importing: {},
  importFailed: null,
}))

/** How far a recording file being made into this meeting is, or null. */
export const useImportProgress = (meetingId: string) =>
  useStore(jobs, state => state.importing[meetingId] ?? null)

export const without = <T>(rows: Readonly<Record<string, T>>, key: string) => {
  const { [key]: _gone, ...rest } = rows
  return rest
}

/** How far a meeting's summary is, or null when none is being written. */
export const useSummaryProgress = (meetingId: string) =>
  useStore(jobs, state => state.summaries[meetingId] ?? null)

/** How far a meeting's transcript clean-up is, or null. */
export const useCleanupProgress = (meetingId: string) =>
  useStore(jobs, state => state.cleaning[meetingId] ?? null)

/** A request takes about this long before one has finished to go by. */
const FIRST_GUESS_MS = 60_000

/**
 * The share done, 0–1, and the time left, from how long the finished
 * requests took. The request under way counts as done in proportion to the
 * time it has had, never past nine tenths of it, so the bar keeps moving
 * without arriving before the model does.
 */
export function summaryEstimate(
  progress: SummaryProgress,
  nowMs: number
): { share: number; leftMs: number } {
  const { step, of, stepMs } = progress
  const per =
    stepMs.length > 0
      ? stepMs.reduce((sum, ms) => sum + ms, 0) / stepMs.length
      : FIRST_GUESS_MS
  const inStep = Math.min(0.9, Math.max(0, nowMs - progress.stepAtMs) / per)
  const done = step - 1 + inStep
  return {
    share: Math.min(1, done / of),
    leftMs: Math.max(0, (of - done) * per),
  }
}

export interface SummaryRequest {
  meetingId: string
  /** What was said, as turns. */
  turns: readonly Turn[]
  meta: SummaryMeta
  agenda: readonly string[]
  /** What is ticked when the reading is done: it leads the lists. */
  noted: () => Noted
}

interface Running {
  promise: Promise<string>
  abort: AbortController
}
const running = new Map<string, Running>()

/** The summary being written for a meeting, if one is. */
export function summaryUnderWay(meetingId: string): Promise<string> | null {
  return running.get(meetingId)?.promise ?? null
}

/** Stops a summary being written: the host wrote or chose their own. */
export function cancelSummary(meetingId: string): void {
  running.get(meetingId)?.abort.abort()
}

/**
 * Has the model on this PC write a meeting's summary from its transcript,
 * and saves it as the meeting's summary when it is done, whichever screen is
 * open then. Resolves with the Markdown; a second call for the same meeting
 * while it is under way gets the same promise.
 */
export function writeSummaryInBackground(
  backend: Backend,
  request: SummaryRequest
): Promise<string> {
  const known = running.get(request.meetingId)
  if (known) return known.promise
  const abort = new AbortController()
  const { meetingId } = request
  const startedAtMs = Date.now()
  jobs.setState(state => ({
    summaries: {
      ...state.summaries,
      [meetingId]: {
        step: 1,
        of: 1,
        startedAtMs,
        stepAtMs: startedAtMs,
        stepMs: [],
      },
    },
  }))

  const read = (model: string) => {
    let last = Date.now()
    return writeMeetingSummary(
      body => backend.ollamaChat(body),
      request.turns,
      {
        model,
        title: request.meta.title,
        participants: request.meta.participants,
        agenda: request.agenda,
        noted: request.noted,
        signal: abort.signal,
        onProgress: (step, of) => {
          const now = Date.now()
          jobs.setState(state => {
            const before = state.summaries[meetingId]
            // A request finished when the next one starts.
            const stepMs =
              before && step > 1 ? [...before.stepMs, now - last] : []
            last = now
            return {
              summaries: {
                ...state.summaries,
                [meetingId]: { step, of, startedAtMs, stepAtMs: now, stepMs },
              },
            }
          })
        },
      }
    )
  }

  const promise = (async () => {
    // The larger model first; if it is not there, the one the notes use.
    const summary = await read(SUMMARY_MODEL).catch((error: unknown) => {
      if (abort.signal.aborted) throw error
      return read(OLLAMA_MODEL)
    })
    if (abort.signal.aborted) throw new Error('the host wrote their own')
    const markdown = renderWritten(summary, request.meta)
    await backend.saveSummary(meetingId, { markdown, layout: WRITTEN })
    void queryClient.invalidateQueries({ queryKey: ['summary', meetingId] })
    return markdown
  })()
  running.set(meetingId, { promise, abort })
  void promise
    .catch((error: unknown) => {
      if (!abort.signal.aborted) {
        logger.error('the summary could not be written', {
          reason: reasonOf(error),
        })
      }
    })
    .finally(() => {
      running.delete(meetingId)
      jobs.setState(state => ({
        summaries: without(state.summaries, meetingId),
      }))
    })
  return promise
}

/** The saved layout of a summary the model wrote from the transcript. */
export const WRITTEN = 'written'

/** The clean-up of a meeting ended, done or not: it is no longer shown. */
export function cleanupEnded(meetingId: string): void {
  jobs.setState(state => ({ cleaning: without(state.cleaning, meetingId) }))
}

/**
 * Keeps every meeting's transcript clean-up progress, from the core's
 * events, for as long as the app is open. Mounted once, at the top.
 */
export function useCleanupEvents(backend: Backend): void {
  useEffect(
    () =>
      backend.onTranscriptCleanup(event => {
        jobs.setState(state => {
          if (event.done >= event.total) {
            return { cleaning: without(state.cleaning, event.meeting_id) }
          }
          const before = state.cleaning[event.meeting_id]
          return {
            cleaning: {
              ...state.cleaning,
              [event.meeting_id]: {
                done: event.done,
                of: event.total,
                startedAtMs: before?.startedAtMs ?? Date.now(),
              },
            },
          }
        })
        if (event.done >= event.total) {
          void queryClient.invalidateQueries({ queryKey: ['meetings'] })
        }
      }),
    [backend]
  )
}

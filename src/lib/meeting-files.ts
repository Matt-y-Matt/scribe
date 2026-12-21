import { headersOf, type MapState } from '@/engine/model'
import {
  hostOf,
  listedOf,
  meetingTurns,
  named,
  speakerNames,
} from '@/engine/speakers'
import { wrapUpOf, type SummaryMeta } from '@/engine/summary'
import type { Noted } from '@/engine/written-summary'
import type { CardRow, MapRows, MeetingInfo, SegmentFinal } from '@/ipc'
import type { Backend } from './backend'
import { writeSummaryInBackground, type SummaryRequest } from './jobs'
import { currentPrefs } from './prefs'

// What a meeting gives to take away: its transcript as plain text and its
// summary as Markdown, as files the host saves where they like; and the
// written summary started from Home, without opening the meeting.

const dayOf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`
  return hours > 0 ? `${hours}:${rest}` : rest
}

/** The summary's heading facts: title, the day it was held, the people. */
export function metaOf(
  meeting: MeetingInfo,
  /** "Your name" from Settings; empty when not given. */
  me: string
): SummaryMeta {
  const started = meeting.started_at_ms ?? meeting.created_at_ms
  const host = hostOf(meeting.participants, meeting.loopback, me)
  return {
    title: meeting.title,
    date: dayOf.format(started),
    participants: listedOf({ participants: meeting.participants, host }),
    host,
  }
}

/** "Custore weekly, 19 Nov 2026 - transcript.txt", safe for Windows. */
export function fileNameOf(meta: SummaryMeta, what: string, ext: string) {
  const base = [meta.title, meta.date].filter(Boolean).join(', ')
  const safe = base
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${safe || 'Meeting'} - ${what}.${ext}`
}

/**
 * Every line as it was transcribed, one a line: `[04:33] Matt: …`. The raw
 * transcript, not the joined turns the models read: nothing is left out.
 */
export function transcriptText(
  meta: SummaryMeta,
  segments: readonly SegmentFinal[],
  loopback: boolean
): string {
  const names = speakerNames(meta.participants, loopback, meta.host)
  const head = [
    meta.title,
    [meta.date, meta.participants.join(', ')].filter(Boolean).join(' · '),
    '',
  ]
  const lines = [...segments]
    .sort((a, b) => a.t0_ms - b.t0_ms)
    .map(segment => {
      const line = named(segment, names)
      return `[${clock(line.t0_ms)}] ${line.speaker_label}: ${line.text.trim()}`
    })
  return [...head, ...lines].join('\r\n') + '\r\n'
}

const kept = (card: CardRow) => card.status !== 'dismissed' && card.confirmed

/** What the saved notes hold ticked as decided and owed. */
export function notedOf(rows: MapRows): Noted {
  return {
    decisions: rows.cards
      .filter(card => card.kind === 'decision' && kept(card))
      .map(card => card.text),
    actions: rows.cards
      .filter(card => card.kind === 'action' && kept(card))
      .map(card => ({
        owner: card.owner,
        text: card.text,
        due: card.due_text,
      })),
  }
}

/** What the map on screen holds ticked as decided and owed. */
export function notedOfState(state: MapState): Noted {
  const wrap = wrapUpOf(state)
  return {
    decisions: wrap.decisions
      .filter(card => card.confirmed)
      .map(card => card.text),
    actions: wrap.actions
      .filter(card => card.confirmed)
      .map(card => ({
        owner: card.owner,
        text: card.text,
        due: card.due_text,
      })),
  }
}

/** The agenda the summary is told about: the headers that were planned. */
export function agendaOf(state: MapState): string[] {
  return headersOf(state)
    .filter(header => !header.off_agenda)
    .map(header => header.title)
}

/**
 * Starts the written summary of a meeting that is not open: its transcript
 * and notes are read from this PC first.
 */
export async function writeSummaryOf(
  backend: Backend,
  meeting: MeetingInfo
): Promise<string> {
  const [segments, rows] = await Promise.all([
    backend.getSegments(meeting.id),
    backend.mapLoad(meeting.id),
  ])
  const me = currentPrefs().myName
  const request: SummaryRequest = {
    meetingId: meeting.id,
    turns: meetingTurns(
      segments,
      speakerNames(meeting.participants, meeting.loopback, me)
    ),
    meta: metaOf(meeting, me),
    agenda: meeting.agenda,
    noted: () => notedOf(rows),
  }
  if (request.turns.length === 0) throw new Error('nothing was said')
  return writeSummaryInBackground(backend, request)
}

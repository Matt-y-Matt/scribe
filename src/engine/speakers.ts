import type { SegmentFinal } from '../ipc'
import type { Meeting } from './model'
import { matchOwner } from './owner'
import { toTurns, wordsOf, type Turn } from './turns'

// Who is speaking, as far as the app can tell without voiceprints (those are
// v1.1). The core labels a line by where it was heard: `Room` for this PC's
// microphone, `System audio` for what the PC plays. A model cannot give an
// action to "Room", so where the meeting's own facts settle it, the label
// becomes a name before the note-taker and the summary read the line:
//
// - on a call (system audio recorded) the microphone is the person at this
//   PC: the name they gave in Settings ("Your name"), and without one the
//   first name on the meeting's list of people;
// - if exactly one other person is listed, the system audio is that person;
// - with nobody else listed in the room, the microphone is the one person.
//
// A room with several people stays `Room`, whatever Settings holds: more than
// one of them is behind that microphone.
//
// Anything else stays as the core labelled it. The transcript on screen and
// in the database is not touched.

export interface SpeakerNames {
  laptop?: string
  system?: string
}

export function speakerNames(
  participants: readonly string[],
  loopback: boolean,
  /** The name of the person at this PC, from Settings. Empty when not given. */
  me = ''
): SpeakerNames {
  if (!loopback) {
    return participants.length === 1 ? { laptop: participants[0] } : {}
  }
  const self = me.trim()
  // Spelled the way the meeting's list spells it: "Matthew" there is Matt.
  const laptop = self
    ? (matchOwner(self, participants) ?? self)
    : participants[0]
  if (!laptop) return {}
  const others = participants.filter(name => name !== laptop)
  return others.length === 1 ? { laptop, system: others[0] } : { laptop }
}

/**
 * The person at this PC, when Settings names them and the meeting is a call:
 * the one case where the app knows of someone the list of people may leave
 * out. People list who they are meeting, not themselves.
 */
export function hostOf(
  participants: readonly string[],
  loopback: boolean,
  me: string
): string | undefined {
  return me.trim() ? speakerNames(participants, loopback, me).laptop : undefined
}

type People = Pick<Meeting, 'participants' | 'host'>

/** Who an action can be given to: the people listed and the person at this PC. */
export function ownersOf({ participants, host }: People): string[] {
  return host && !participants.includes(host)
    ? [...participants, host]
    : [...participants]
}

/**
 * The same for a reader that takes names from the talk when nobody is listed
 * (the written summary, the second reading): one name from Settings must not
 * turn that into a list of one, or nobody else could owe anything.
 */
export function listedOf(meeting: People): string[] {
  return meeting.participants.length > 0 ? ownersOf(meeting) : []
}

/** "I'll send it", "let me check": the speaker takes it on. */
const TAKES_ON =
  /\b(i'll|i will|i can|i could|i should|i must|i need to|i have to|i've got to|i'm going to|i am going to|i'm gonna|i'd better|let me|leave (it|that) (to|with) me)\b/i
/** "Can you send it": put to the person spoken to. "You know" is not that. */
const ASKED = /\byou\b(?! know)/i

/**
 * Whether these lines give a task to the person at this PC. A model that is
 * told who the microphone is hands that person whatever they talk about ("you
 * sort it out with them", "she needs to chase that": 5 of 10 on two real
 * calls, docs/NOTES.md 2026-12-21). So the lines have to say it themselves:
 * the host takes it on in so many words, or someone else puts it to "you" or
 * says the host's name.
 */
export function givenToHost(
  lines: readonly { speaker: string; text: string }[],
  host: string
): boolean {
  const name = wordsOf(host)[0]
  return lines.some(line => {
    const text = line.text.replace(/[\u2018\u2019]/g, "'")
    return line.speaker === host
      ? TAKES_ON.test(text)
      : ASKED.test(text) || (!!name && wordsOf(text).includes(name))
  })
}

/** The segment with its speaker named, when the meeting's facts name them. */
export function named(
  segment: SegmentFinal,
  names: SpeakerNames
): SegmentFinal {
  const name =
    segment.source === 'laptop'
      ? names.laptop
      : segment.source === 'system'
        ? names.system
        : undefined
  return name ? { ...segment, speaker_label: name } : segment
}

/** A meeting's transcript as turns, with the speakers named where known. */
export function meetingTurns(
  segments: readonly SegmentFinal[],
  names: SpeakerNames
): Turn[] {
  return toTurns(
    segments.map(segment => ({
      id: segment.id,
      t0: segment.t0_ms,
      t1: segment.t1_ms,
      speaker: named(segment, names).speaker_label,
      source: segment.source,
      text: segment.text,
    }))
  )
}

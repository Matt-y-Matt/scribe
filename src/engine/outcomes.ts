import { z } from 'zod'
import type { SegmentFinal } from '../ipc'
import { cardsIn, type Card, type LogEntry, type MapState } from './model'
import { looseJson } from './providers/ai-sdk'
import {
  OLLAMA_CONTEXT_TOKENS,
  OLLAMA_MODEL,
  type OllamaTransport,
} from './providers/ollama'
import type { MapStore } from './store'
import { givenToHost, listedOf } from './speakers'
import { toTurns, wordsOf, type Turn } from './turns'
import {
  ownerOf,
  sameLine,
  saysNothing,
  stretchesOf,
  SUMMARY_MODEL,
  type Said,
} from './written-summary'

// The second reading: what was decided, and who owes what.
//
// The note-taker goes through a meeting line by line and files what it hears;
// on real speech it files nearly everything as a note. Three real meetings
// gave 44, 45 and 71 notes, no decision and one to three actions (docs/NOTES.md,
// 2026-12-16), and its prompt cannot be told to look harder: six wordings each
// broke its filing. So this is a second, separate question, asked once the
// meeting is over about each few minutes of it in turn: only "what was
// settled here, and what will someone do". It reads whole minutes at once,
// which is what a decision needs: "okay, then we go with that" means nothing
// on the line where it is said. It is asked after Stop and not during the
// meeting because the model that can follow a meeting got about half of it
// right on real recordings; after Stop the larger one has the time.
//
// What it finds goes on the map as cards like any other the engine writes,
// beside the notes of the lines they came from, for the host to tick on the
// end screen. It adds, and it fills in an owner nobody was given; it never
// rewrites or removes a card.

export interface FoundDecision {
  /** The turn it was settled in: the card cites its lines. */
  turn: Turn
  text: string
}

export interface FoundAction {
  turn: Turn
  owner: string | null
  text: string
  due: string | null
}

export interface Outcomes {
  decisions: FoundDecision[]
  actions: FoundAction[]
}

/** Words of transcript read at once: about three minutes of talk. */
export const READING_WORDS = 400
/**
 * Who reads: the larger model where it is pulled, as for the written summary,
 * otherwise the one the notes use. On a real 19-minute meeting the larger one
 * took about 21 s a reading and the smaller 1 to 8 s (docs/NOTES.md).
 */
export const OUTCOME_MODELS: readonly string[] = [SUMMARY_MODEL, OLLAMA_MODEL]
/** A card is one line. Longer than this is a paragraph of the transcript. */
const MAX_TEXT_WORDS = 30
/** A line of which fewer of its telling words were said is made up. */
const SAID_SHARE = 0.5
/** A quote is in the transcript when one turn holds this share of it. */
const QUOTED_SHARE = 0.8
/** What a line with such a quote behind it must still share with the talk. */
const REWORDED_SHARE = 0.25
/** The model's own line stands when it is this close to the best match. */
const LINE_SHARE = 0.6
const REPLY_TOKENS = 1_200
const TIMEOUT_MS = 180_000

/** What a place in the transcript is. Only the first two go on the map. */
export const POINT_TYPES = [
  'decision',
  'action',
  'idea',
  'question',
  'fact',
] as const

export const OUTCOMES_PROMPT = `You read a few minutes of a meeting to find two things: what was decided, and what someone said they will do. The notes are taken by someone else. Do not take notes.

You get the transcript of those minutes, one numbered line each: \`[L4] Speaker: what they said\`. It was made by speech recognition from live talk, so it has mis-heard words, broken sentences and repeats. Read it for what the people meant.

Reply with one JSON object, {"about": "...", "points": [...]}.

"about" comes first: two sentences on what these minutes were about and where the talk ended up.

Then go through the lines in order. Each time someone settles something, puts an idea forward, asks something that matters, or takes on or hands out a task, write one entry in "points". Each entry has:

- "line": the number of the line.
- "said": the few words of that line that show it, copied exactly as they stand ("That's the decision", "I'll write the quote", "we have to ship by May").
- "type": what it is.
  - "decision": it is settled. The people agree in so many words, or the one with the say decides: "that's the decision", "let's do it", "okay, we go with that", "that is final", "we definitely have to", "fine, then she keeps it", a plain yes to a proposal.
  - "action": one person will do one specific thing after the meeting. They offer ("I'll…", "let me…", "I will try to…", "I can…"), or they are asked or told ("can you…", "you need to…", "let me know…").
  - "idea": a proposal, an option, a wish, or a "we should" that nobody settles and nobody takes on.
  - "question": something asked and not answered, or put off ("we need to decide", "which colour do we print?").
  - "fact": a figure, a price, an estimate, an example, something that happened.
- "owner": for an action, who will do it. Someone who offers owns it. Someone who is asked owns it, not the person asking; when two people are talking, that is the other one. Use a name of the people listed; when nobody is listed, the person's name as the transcript says it. null when no name is clear, and for every other type.
- "due": for an action, the deadline in the words that were said ("tomorrow", "by Friday"), otherwise null.
- "text": one short sentence that stands by itself for someone who was not there, with the figures as they were said. A decision says what was settled, never only the words of agreement ("Quote 42 a set for the first batch", not "Forty-two"; "The launch moves to the fifth", not "That is final"). An action starts with a verb ("Book the room", not "I will book the room").

Rules:

1. Be strict with "decision". A sum being worked out, a price someone quotes, a target or a guess is a "fact". A question is a "question" even when the answer would be a decision. If you are not sure it was settled, it is an "idea".
2. Use only what is in the transcript. Never add a fact, a name, a number or a date that is not there.
3. A word or number that makes no sense where it stands is a mis-hearing. Leave it out; never copy it into "text".
4. \`Room\` and \`System audio\` are microphones, not people, and "can" is often heard as "Ken". None of these is an owner.
5. \`ALREADY ON THE NOTES\` lists the decisions and actions the notes hold. Do not write one of them again, except an action listed with "nobody named" when these lines say who will do it.
6. Many minutes settle nothing. Then no entry is a "decision", and that is a good answer.`

const replySchema = z.object({
  about: z.string().nullish(),
  points: z.array(
    z.object({
      line: z.string(),
      said: z.string().nullish(),
      type: z.string(),
      owner: z.string().nullish(),
      due: z.string().nullish(),
      text: z.string(),
    })
  ),
})

const object = (required: string[], properties: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  // In the order the model should write them.
  required,
  properties,
})

/** The reply to one stretch: a line can only be one of those it was shown. */
function replyFormat(
  lines: readonly string[],
  participants: readonly string[]
) {
  const text = { type: 'string' }
  return object(['about', 'points'], {
    // Written first, so the stretch is read before anything is judged: asked
    // for points alone, the model closed the list at once on one stretch in
    // three of a real meeting.
    about: text,
    points: {
      type: 'array',
      // Where, the words that show it, then what it is: a small model that
      // has to say "idea" or "fact" does not call everything a decision.
      items: object(['line', 'said', 'type', 'owner', 'due', 'text'], {
        line: { type: 'string', enum: [...lines] },
        said: text,
        type: { type: 'string', enum: [...POINT_TYPES] },
        owner:
          participants.length > 0
            ? { enum: [...participants, null] }
            : { type: ['string', 'null'] },
        due: { type: ['string', 'null'] },
        text,
      }),
    },
  })
}

const tidy = (value: string) =>
  value
    // The model's own scare quotes around a word it was unsure of: 'him'.
    .replace(/(^|\s)['"]([\p{L}\p{N}-]+)['"](?=[\s.,;:!?]|$)/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()

/** A decision that names fewer things than this only says "agreed". */
const MIN_TELLING = 3
/** Two decisions this few turns apart, about the same thing, are one. */
const NEAR_TURNS = 2
/** The words a mis-heard "can" follows: "okay, can", "yeah, can". */
const AGREEING = new Set(
  'okay ok yeah yes ya yep sure alright right'.split(' ')
)

const capital = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1)

/**
 * An action as a card says it: "Check the numbers", whoever's it is. A small
 * model often keeps the speaker's own words ("I will check…", "He must…").
 */
function asTask(text: string, owner: string | null): string {
  // The owner's name is letters and spaces by now (ownerOf), safe in a pattern.
  const name = owner && /^[\p{L}\p{N} ]+$/u.test(owner) ? owner : null
  const who = `(?:i|we|he|she|they|you${name ? `|${name}` : ''})`
  const lead = new RegExp(
    `^(?:${who}(?:'ll| will| must| can| should| needs? to| has to| have to| am going to| is going to)(?: try to)?|let me(?! know)|i'm going to)\\s+`,
    'i'
  )
  const stripped = text.replace(lead, '')
  return stripped === text || stripped === '' ? text : capital(stripped)
}

const SMALL_WORDS = new Set(
  (
    'with from that this they them their there then than have will would ' +
    'should could about into over after before been being were what when ' +
    'which while your ours just also only each every some more most very ' +
    'must need needs okay yeah sure fine good'
  ).split(' ')
)

/**
 * The words of a line that say what it is about, cut to their first five
 * letters so "confirms" finds "confirm" and "batches" finds "batch".
 */
const telling = (text: string) =>
  wordsOf(text)
    .filter(
      word => (word.length >= 4 && !SMALL_WORDS.has(word)) || /^\d+$/.test(word)
    )
    .map(word => word.slice(0, 5))

/** The share of `text`'s telling words that `words` holds, 0 to 1. */
function share(text: string, words: ReadonlySet<string>): number {
  const wanted = [...new Set(telling(text))]
  if (wanted.length === 0) return 0
  return wanted.filter(word => words.has(word)).length / wanted.length
}

export interface ReadOptions {
  participants: readonly string[]
  /** The person at this PC, where the meeting says who that is. */
  host?: string
  /** What the map already holds as decisions and actions, for this stretch. */
  noted?: readonly Pick<Card, 'kind' | 'text' | 'owner' | 'due_text'>[]
  /** The last few turns before the stretch: what "it" and "that" refer to. */
  before?: readonly Turn[]
  model?: string
  contextTokens?: number
  signal?: AbortSignal
  /** Given the model's whole reply, before any of it is judged. */
  onReply?: (reply: unknown) => void
}

/** The stretch as the model is shown it, with the alias of each turn. */
export function outcomesMessage(
  turns: readonly Turn[],
  options: ReadOptions
): string {
  const noted = options.noted ?? []
  const row = (card: (typeof noted)[number]) =>
    card.kind === 'action'
      ? `- [action] ${card.owner ?? 'nobody named'}: ${card.text}${card.due_text ? ` (due ${card.due_text})` : ''}`
      : `- [decision] ${card.text}`
  return [
    `PEOPLE: ${options.participants.join(', ') || 'not listed'}`,
    ...(options.before?.length
      ? [
          '',
          'JUST BEFORE THESE LINES (context only, nothing from here)',
          ...options.before.map(turn => `${turn.speaker}: ${turn.text}`),
        ]
      : []),
    '',
    'ALREADY ON THE NOTES',
    ...(noted.length ? noted.map(row) : ['(nothing yet)']),
    '',
    'TRANSCRIPT',
    ...turns.map(
      (turn, index) => `[L${index + 1}] ${turn.speaker}: ${turn.text}`
    ),
  ].join('\n')
}

/**
 * What the model's reply holds, checked against the stretch it was given:
 * a line whose words were not said is dropped, each line is tied to the turn
 * that says it, an owner is a person and a deadline is in the meeting's words.
 */
export function outcomesOf(
  reply: unknown,
  turns: readonly Turn[],
  participants: readonly string[],
  host?: string
): Outcomes {
  const parsed = replySchema.safeParse(reply)
  if (!parsed.success) return { decisions: [], actions: [] }

  const byAlias = new Map(turns.map((turn, index) => [`L${index + 1}`, turn]))
  const wordsIn = new Map(
    turns.map(turn => [turn.id, new Set(telling(turn.text))])
  )
  const all = new Set(turns.flatMap(turn => telling(turn.text)))
  const said: Said = {
    participants,
    // A speaker the meeting's facts name is a person an action can go to.
    words: new Set(
      turns.flatMap(turn => [...wordsOf(turn.text), ...wordsOf(turn.speaker)])
    ),
  }

  /**
   * The turn that says it: the one the model named when the words it quoted
   * are there, otherwise the turn that holds most of them. Null when the
   * quote was not said, or the line is about things nobody mentioned.
   */
  const turnFor = (alias: string, quote: string, text: string): Turn | null => {
    // A line put in other words is still the meeting's, when the words the
    // model quoted for it are there to be read: then it need share less.
    const quoted =
      new Set(telling(quote)).size >= MIN_TELLING &&
      turns.some(
        turn => share(quote, wordsIn.get(turn.id) ?? new Set()) >= QUOTED_SHARE
      )
    if (share(text, all) < (quoted ? REWORDED_SHARE : SAID_SHARE)) return null
    const proof = telling(quote).length > 0 ? quote : text
    let best: Turn | null = null
    let bestShare = 0
    for (const turn of turns) {
      const found = share(proof, wordsIn.get(turn.id) ?? new Set())
      // The later of two equal lines: a thing is settled where it is last said.
      if (found >= bestShare && found > 0) {
        best = turn
        bestShare = found
      }
    }
    if (bestShare < SAID_SHARE) return null
    const named = byAlias.get(alias)
    if (!named) return best
    const own = share(proof, wordsIn.get(named.id) ?? new Set())
    return own >= bestShare * LINE_SHARE ? named : best
  }
  const usable = (text: string) =>
    !saysNothing(text) && wordsOf(text).length <= MAX_TEXT_WORDS

  /**
   * With nobody listed, a name is taken from the transcript, and speech
   * recognition writes names that nobody said: "okay, can" comes out as
   * "Okay, Ken". A name heard only straight after a word of agreement is that.
   */
  const spoken = turns.flatMap(turn => wordsOf(turn.text))
  const heardAsName = (owner: string | null | undefined): boolean => {
    if (participants.length > 0) return false
    // "Kabs (by Friday)": a name with a remark in it is not a name.
    if (owner && !/^[\p{L}'’.-]+( [\p{L}'’.-]+){0,2}$/u.test(owner.trim())) {
      return true
    }
    const [name, ...rest] = wordsOf(owner ?? '')
    if (!name || rest.length > 0) return false
    const at = spoken.flatMap((word, index) => (word === name ? [index] : []))
    return (
      at.length > 0 && at.every(index => AGREEING.has(spoken[index - 1] ?? ''))
    )
  }

  const decisions: FoundDecision[] = []
  const actions: FoundAction[] = []
  for (const row of parsed.data.points) {
    if (row.type !== 'decision' && row.type !== 'action') continue
    const text = tidy(row.text)
    const turn = usable(text)
      ? turnFor(row.line, tidy(row.said ?? ''), text)
      : null
    if (!turn) continue

    if (row.type === 'decision') {
      const about = new Set(telling(text))
      // "We ship on the fifth" and, a line later, "so the fifth it is":
      // people settle a thing and say it again. Once is enough.
      const again = decisions.some(
        other =>
          sameLine(other.text, text) ||
          (Math.abs(turns.indexOf(other.turn) - turns.indexOf(turn)) <=
            NEAR_TURNS &&
            telling(other.text).some(word => about.has(word)))
      )
      if (about.size >= MIN_TELLING && !again) decisions.push({ turn, text })
      continue
    }
    const named = heardAsName(row.owner) ? null : ownerOf(row.owner, said)
    // The person at this PC owns only what the line itself gives them.
    const isHost =
      host !== undefined && named?.toLowerCase() === host.toLowerCase()
    const owner = !isHost ? named : givenToHost([turn], host) ? host : null
    // "Matt will check it" loses its lead even when Matt is not given it.
    const task = asTask(text, isHost ? host : owner)
    const what = new Set(telling(task))
    // "I can ring the printer", "you ring them then": one task, said twice.
    const again = actions.some(
      other =>
        (other.owner === owner || !other.owner || !owner) &&
        (sameLine(other.text, task) ||
          (Math.abs(turns.indexOf(other.turn) - turns.indexOf(turn)) <=
            NEAR_TURNS &&
            telling(other.text).some(word => what.has(word))))
    )
    if (again) continue
    const due = tidy(row.due ?? '')
    const dueWords = wordsOf(due)
    actions.push({
      turn,
      owner,
      text: task,
      // Only in words the meeting used: a small model likes to make dates up.
      due:
        dueWords.length > 0 && dueWords.every(word => said.words.has(word))
          ? due
          : null,
    })
  }
  return { decisions, actions }
}

/** Asks the model about one stretch. Rejects when it does not answer. */
export async function readOutcomes(
  transport: OllamaTransport,
  turns: readonly Turn[],
  options: ReadOptions
): Promise<Outcomes> {
  if (turns.length === 0) return { decisions: [], actions: [] }
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const reply = await transport(
    JSON.stringify({
      model: options.model ?? OLLAMA_MODEL,
      stream: false,
      think: false,
      format: replyFormat(
        turns.map((_, index) => `L${index + 1}`),
        options.participants
      ),
      options: {
        // The note-taker's own size, so Ollama does not reload the model.
        num_ctx: options.contextTokens ?? OLLAMA_CONTEXT_TOKENS,
        num_predict: REPLY_TOKENS,
        temperature: 0,
      },
      messages: [
        { role: 'system', content: OUTCOMES_PROMPT },
        { role: 'user', content: outcomesMessage(turns, options) },
      ],
    }),
    options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  )
  const body = JSON.parse(reply) as { message?: { content?: string } }
  const json = looseJson(body.message?.content ?? '')
  if (json === undefined) throw new Error('the model returned no JSON')
  options.onReply?.(json)
  return outcomesOf(json, turns, options.participants, options.host)
}

export interface AppliedOutcomes {
  /** Decision and action cards added. */
  added: LogEntry[]
  /** Actions that had nobody named and now have an owner. */
  owned: LogEntry[]
  /** Found, and already on the map. */
  skipped: number
}

const live = (card: Card) => card.status !== 'dismissed'
const cites = (card: Card, ids: readonly string[]) =>
  card.segment_ids.some(id => ids.includes(id))

/**
 * The topic a finding belongs under: where the notes of its own lines are,
 * otherwise where the meeting was at that moment.
 */
function topicFor(state: MapState, turn: Turn): string | null {
  const cards = Object.values(state.cards).filter(
    card => live(card) && state.topics[card.topic_id]?.kind === 'topic'
  )
  const counts = new Map<string, number>()
  for (const card of cards) {
    if (cites(card, turn.covers)) {
      counts.set(card.topic_id, (counts.get(card.topic_id) ?? 0) + 1)
    }
  }
  const [cited] = [...counts].sort((a, b) => b[1] - a[1])
  if (cited) return cited[0]

  // The last card written before it; failing that, the first one after.
  const before = cards
    .filter(card => card.source === 'engine' && card.created_t_ms <= turn.t1)
    .sort((a, b) => b.created_t_ms - a.created_t_ms)[0]
  if (before) return before.topic_id
  const after = cards.sort((a, b) => a.created_t_ms - b.created_t_ms)[0]
  return after?.topic_id ?? null
}

/** A place in the topic just after the notes of the moment it was said. */
function orderIn(state: MapState, topicId: string, turn: Turn): number {
  const cards = cardsIn(state, topicId)
  let at = -1
  cards.forEach((card, index) => {
    if (card.created_t_ms <= turn.t1) at = index
  })
  const here = cards[at]
  const next = cards[at + 1]
  if (!here) return next ? next.order_key - 1 : 0
  return next ? (here.order_key + next.order_key) / 2 : here.order_key + 1
}

/** Puts what a reading found on the map. Adds, and fills in owners. */
export function applyOutcomes(
  store: MapStore,
  found: Outcomes,
  tMs: number = store.now
): AppliedOutcomes {
  const result: AppliedOutcomes = { added: [], owned: [], skipped: 0 }
  const state = () => store.getState()
  const cardsOf = (kind: Card['kind']) =>
    Object.values(state().cards).filter(
      card => live(card) && card.kind === kind
    )

  const add = (
    turn: Turn,
    fields: Pick<Card, 'kind' | 'text' | 'owner' | 'due_text'>
  ) => {
    const topicId = topicFor(state(), turn)
    if (!topicId) {
      result.skipped++
      return
    }
    const card: Card = {
      id: store.ids('c'),
      meeting_id: state().meeting.id,
      topic_id: topicId,
      ...fields,
      segment_ids: [...turn.covers],
      status: 'accepted',
      source: 'engine',
      created_t_ms: turn.t0,
      confirmed: false,
      done_at_ms: null,
      open_kind: null,
      settled_t_ms: null,
      order_key: orderIn(state(), topicId, turn),
    }
    const entry = store.commit(
      'add_card',
      'engine',
      [{ entity: 'card', id: card.id, before: null, after: card }],
      tMs
    )
    if (entry) result.added.push(entry)
  }

  for (const decision of found.decisions) {
    // People say what was decided again when they sum up: once is enough.
    const held = cardsOf('decision').some(
      card =>
        cites(card, decision.turn.covers) || sameLine(card.text, decision.text)
    )
    if (held) result.skipped++
    else {
      add(decision.turn, {
        kind: 'decision',
        text: decision.text,
        owner: null,
        due_text: null,
      })
    }
  }

  for (const action of found.actions) {
    const same = cardsOf('action').filter(
      card =>
        sameLine(card.text, action.text) ||
        // Two people can each owe something from one sentence.
        (cites(card, action.turn.covers) &&
          (card.owner === null ||
            action.owner === null ||
            card.owner === action.owner))
    )
    if (same.length === 0) {
      add(action.turn, {
        kind: 'action',
        text: action.text,
        owner: action.owner,
        due_text: action.due,
      })
      continue
    }
    // The note-taker's own action that nobody was given: now it has a name.
    // A card a person wrote or changed the owner of is theirs to keep.
    const unowned = same.find(
      card => card.owner === null && card.source === 'engine'
    )
    if (!action.owner || !unowned || same.some(card => card.owner !== null)) {
      result.skipped++
      continue
    }
    const after: Partial<Card> = {
      owner: action.owner,
      ...(unowned.due_text === null && action.due
        ? { due_text: action.due }
        : {}),
    }
    const entry = store.commit(
      'edit_card',
      'engine',
      [
        {
          entity: 'card',
          id: unowned.id,
          before: {
            owner: null,
            ...('due_text' in after ? { due_text: null } : {}),
          },
          after,
        },
      ],
      tMs
    )
    if (entry) result.owned.push(entry)
  }
  return result
}

export interface ReadingRecord {
  index: number
  /** Lines of transcript read. */
  lines: number
  decisions: number
  actions: number
  owned: number
  /** The model that answered. */
  model?: string
  error?: string
}

export interface MeetingReadOptions {
  store: MapStore
  transport: OllamaTransport
  /** Every line of the meeting, with its speaker named where known. */
  segments: readonly SegmentFinal[]
  /**
   * Tried in this order; the first that answers reads the rest of the
   * meeting. The larger model first, then the one the notes use.
   */
  models?: readonly string[]
  /** Words of transcript in one reading. */
  words?: number
  signal?: AbortSignal
  /** Never given transcript or card text. */
  log?: (message: string, context: Record<string, unknown>) => void
  /** Readings finished, of how many. */
  onProgress?: (done: number, of: number) => void
}

/**
 * Reads a finished meeting from its first line to its last, a few minutes at
 * a time, and puts what each reading finds on the map. A reading no model
 * answers ends it: the notes are all still there, and it can be asked again.
 */
export async function readMeeting(
  options: MeetingReadOptions
): Promise<ReadingRecord[]> {
  const { store, transport, signal } = options
  const models = options.models?.length ? options.models : OUTCOME_MODELS
  const turns = toTurns(
    options.segments.map(segment => ({
      id: segment.id,
      t0: segment.t0_ms,
      t1: segment.t1_ms,
      speaker: segment.speaker_label,
      source: segment.source,
      text: segment.text,
    }))
  )
  const stretches = stretchesOf(turns, options.words ?? READING_WORDS)
  const records: ReadingRecord[] = []
  // The model that answered last: one that is not pulled is asked once.
  let at = 0
  options.onProgress?.(0, stretches.length)

  for (const [index, stretch] of stretches.entries()) {
    if (signal?.aborted) break
    const first = stretch[0]
    const last = stretch.at(-1)
    if (!first || !last) continue
    const ids = stretch.flatMap(turn => turn.covers)
    const state = store.getState()
    const noted = Object.values(state.cards)
      .filter(
        card =>
          live(card) &&
          (card.kind === 'decision' || card.kind === 'action') &&
          // Of this stretch, and whatever near it is still without an owner.
          (cites(card, ids) ||
            (card.kind === 'action' &&
              card.owner === null &&
              card.created_t_ms >= first.t0 - 120_000 &&
              card.created_t_ms <= last.t1))
      )
      .sort((a, b) => a.created_t_ms - b.created_t_ms)
    const record: ReadingRecord = {
      index,
      lines: ids.length,
      decisions: 0,
      actions: 0,
      owned: 0,
    }
    records.push(record)

    let failure: unknown = new Error('no model to ask')
    for (let model = at; model < models.length; model++) {
      try {
        const found = await readOutcomes(transport, stretch, {
          participants: listedOf(state.meeting),
          host: state.meeting.host,
          noted,
          before: stretches[index - 1]?.slice(-3),
          model: models[model],
          signal,
        })
        const applied = applyOutcomes(
          store,
          found,
          Math.max(store.now, last.t1)
        )
        record.decisions = applied.added.filter(entry =>
          entry.changes.some(
            change =>
              change.entity === 'card' && change.after?.kind === 'decision'
          )
        ).length
        record.actions = applied.added.length - record.decisions
        record.owned = applied.owned.length
        record.model = models[model]
        at = model
        failure = undefined
        break
      } catch (error) {
        failure = error ?? new Error('the reading failed')
        if (signal?.aborted) break
      }
    }
    if (failure !== undefined) {
      record.error =
        failure instanceof Error ? failure.message : String(failure)
      if (!signal?.aborted) {
        options.log?.('outcome reading failed', {
          reading: index,
          of: stretches.length,
          error: record.error,
        })
      }
      // Nothing on this PC answers: the next stretch would wait as long.
      break
    }
    options.onProgress?.(index + 1, stretches.length)
  }
  return records
}

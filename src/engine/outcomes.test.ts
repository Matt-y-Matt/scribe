// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { SegmentFinal } from '../ipc'
import { addCard } from './actions'
import { applyOps } from './apply'
import { cardsIn, topicsUnder, type Card } from './model'
import {
  applyOutcomes,
  outcomesMessage,
  outcomesOf,
  readMeeting,
  type Outcomes,
} from './outcomes'
import type { OllamaTransport } from './providers/ollama'
import { headerNamed, testSegments, testStore } from './testing'
import type { Turn } from './turns'

const id = (index: number) => `s${String(index + 1).padStart(3, '0')}`

const turn = (index: number, speaker: string, text: string): Turn => ({
  id: id(index),
  covers: [id(index)],
  t0: index * 10_000,
  t1: index * 10_000 + 5_000,
  speaker,
  text,
})

const TURNS = [
  turn(0, 'Dana', 'The print shop on Marsh Road quoted sixty for the banner.'),
  turn(1, 'Lee', 'Sixty is fine. Go with the Marsh Road shop for the banner.'),
  turn(2, 'Dana', "I'll send the banner file to the shop tonight."),
  turn(3, 'Lee', 'Do we still want the second colour?'),
  turn(4, 'Dana', 'Okay, Ken we look at the hoodie samples next.'),
]
const PEOPLE = ['Dana', 'Lee']

const point = (
  line: string,
  type: string,
  said: string,
  text: string,
  extra: { owner?: string | null; due?: string | null } = {}
) => ({ line, said, type, owner: null, due: null, text, ...extra })

const DECISION = point(
  'L2',
  'decision',
  'Go with the Marsh Road shop',
  'Print the banner at the Marsh Road shop for sixty.'
)
const ACTION = point(
  'L3',
  'action',
  "I'll send the banner file",
  "I'll send the banner file to the shop tonight.",
  { owner: 'Dana', due: 'tonight' }
)

describe('outcomesMessage', () => {
  it('shows the stretch one numbered line each, and what the notes hold', () => {
    const message = outcomesMessage(TURNS, {
      participants: PEOPLE,
      before: [turn(0, 'Lee', 'On to the banner.')],
      noted: [
        { kind: 'action', text: 'Call Ross', owner: null, due_text: 'Friday' },
        {
          kind: 'decision',
          text: 'Ship on the fifth',
          owner: null,
          due_text: null,
        },
      ],
    })
    expect(message).toContain('PEOPLE: Dana, Lee')
    expect(message).toContain('Lee: On to the banner.')
    expect(message).toContain('- [action] nobody named: Call Ross (due Friday)')
    expect(message).toContain('- [decision] Ship on the fifth')
    expect(message).toContain('[L1] Dana: The print shop on Marsh Road')
    expect(message).toContain('[L4] Lee: Do we still want the second colour?')
  })

  it('says so when nobody is listed and nothing is noted', () => {
    const message = outcomesMessage(TURNS, { participants: [] })
    expect(message).toContain('PEOPLE: not listed')
    expect(message).toContain('(nothing yet)')
  })
})

describe('outcomesOf', () => {
  it('keeps a decision and an action, each tied to the line that says it', () => {
    const found = outcomesOf({ points: [DECISION, ACTION] }, TURNS, PEOPLE)
    expect(found.decisions).toEqual([
      {
        turn: TURNS[1],
        text: 'Print the banner at the Marsh Road shop for sixty.',
      },
    ])
    expect(found.actions).toEqual([
      {
        turn: TURNS[2],
        owner: 'Dana',
        // A card says the task, not who is speaking.
        text: 'Send the banner file to the shop tonight.',
        due: 'tonight',
      },
    ])
  })

  it('leaves ideas, questions and facts off the map', () => {
    const found = outcomesOf(
      {
        about: 'They talked about the banner.',
        points: [
          point('L1', 'fact', 'quoted sixty', 'The shop quoted sixty.'),
          point('L4', 'question', 'second colour', 'Decide the second colour.'),
          point('L5', 'idea', 'hoodie samples', 'Look at hoodie samples.'),
        ],
      },
      TURNS,
      PEOPLE
    )
    expect(found).toEqual({ decisions: [], actions: [] })
  })

  it('drops a line about things nobody said', () => {
    const found = outcomesOf(
      {
        points: [
          point(
            'L1',
            'decision',
            'hire a designer in March',
            'Hire a designer in March for the website.'
          ),
          // Its words are the meeting's, the quote behind it is not.
          point(
            'L2',
            'decision',
            'we signed the contract yesterday',
            'The banner shop on Marsh Road is signed.'
          ),
        ],
      },
      TURNS,
      PEOPLE
    )
    expect(found.decisions).toEqual([])
  })

  it('drops a decision that only says it was agreed', () => {
    const found = outcomesOf(
      { points: [point('L2', 'decision', 'Sixty is fine', 'Sixty is fine.')] },
      TURNS,
      PEOPLE
    )
    expect(found.decisions).toEqual([])
  })

  it('moves a point to the line its quote is in', () => {
    const found = outcomesOf(
      { points: [{ ...ACTION, line: 'L1' }] },
      TURNS,
      PEOPLE
    )
    expect(found.actions[0]?.turn).toBe(TURNS[2])
  })

  it('keeps one of a thing said twice', () => {
    const found = outcomesOf(
      {
        points: [
          DECISION,
          point(
            'L1',
            'decision',
            'print shop on Marsh Road quoted sixty',
            'The Marsh Road print shop does the banner.'
          ),
          ACTION,
          point(
            'L3',
            'action',
            'send the banner file',
            'Mail the banner file.',
            {
              owner: 'Dana',
            }
          ),
        ],
      },
      TURNS,
      PEOPLE
    )
    expect(found.decisions).toHaveLength(1)
    expect(found.actions).toHaveLength(1)
  })

  it('takes an owner only from the people listed', () => {
    const found = outcomesOf(
      { points: [{ ...ACTION, owner: 'Ross' }] },
      TURNS,
      PEOPLE
    )
    expect(found.actions[0]?.owner).toBeNull()
  })

  it('takes a deadline only in words the meeting used', () => {
    const found = outcomesOf(
      { points: [{ ...ACTION, due: 'by Friday' }] },
      TURNS,
      PEOPLE
    )
    expect(found.actions[0]?.due).toBeNull()
  })

  describe('with nobody listed', () => {
    const turns = [
      ...TURNS,
      turn(5, 'Room', 'Kabs, can you call Ross about the hoodie samples?'),
    ]
    const call = (owner: string) =>
      point(
        'L6',
        'action',
        'can you call Ross about the hoodie samples',
        'Call Ross about the hoodie samples.',
        { owner }
      )

    it('takes a name that was said', () => {
      const found = outcomesOf({ points: [call('Kabs')] }, turns, [])
      expect(found.actions[0]?.owner).toBe('Kabs')
    })

    it('takes the speaker, when the meeting says who that is', () => {
      // The microphone on a call, named by "Your name" in Settings.
      const spoken = [
        ...TURNS,
        turn(5, 'Matt', 'I will call Ross about the hoodie samples.'),
      ]
      const found = outcomesOf({ points: [call('Matt')] }, spoken, [])
      expect(found.actions[0]?.owner).toBe('Matt')
    })

    it('gives the person at this PC only what the line gives them', () => {
      const read = (text: string) =>
        outcomesOf(
          { points: [call('matt')] },
          [...TURNS, turn(5, 'Matt', text)],
          [],
          'Matt'
        ).actions[0]?.owner
      expect(read('I will call Ross about the hoodie samples.')).toBe('Matt')
      // They say it; it is somebody else's to do.
      expect(read('He has to call Ross about the hoodie samples.')).toBeNull()
    })

    it('does not leave their name in a task that is not theirs', () => {
      const found = outcomesOf(
        {
          points: [
            point(
              'L6',
              'action',
              'has to call Ross about the hoodie samples',
              'Matt will call Ross about the hoodie samples.',
              { owner: 'Matt' }
            ),
          ],
        },
        [...TURNS, turn(5, 'Matt', 'He has to call Ross about the samples.')],
        [],
        'Matt'
      )
      expect(found.actions[0]).toMatchObject({
        owner: null,
        text: 'Call Ross about the hoodie samples.',
      })
    })

    it('never a microphone, and never a name nobody said', () => {
      for (const owner of ['Room', 'System audio', 'Priya', 'Kabs (now)']) {
        const found = outcomesOf({ points: [call(owner)] }, turns, [])
        expect(found.actions[0]?.owner).toBeNull()
      }
    })

    it('not a "can" heard as "Ken"', () => {
      // "Okay, Ken": the only place the name is heard is after a yes.
      const found = outcomesOf({ points: [call('Ken')] }, turns, [])
      expect(found.actions[0]?.owner).toBeNull()
    })
  })

  it('makes nothing of a reply that is not the shape asked for', () => {
    expect(outcomesOf({ decisions: [] }, TURNS, PEOPLE)).toEqual({
      decisions: [],
      actions: [],
    })
  })
})

/** A map with two topics, each holding the notes of some lines. */
function board() {
  const store = testStore()
  const header = headerNamed(store, 'CLA quote')
  const topic = (key: string, title: string, lines: number[]) => [
    {
      op: 'add_topic',
      tmp_key: key,
      title,
      parent_id: header.id,
      off_agenda: false,
      segment_ids: [id(lines[0] ?? 0)],
    },
    ...lines.map(line => ({
      op: 'add_card',
      kind: 'note',
      topic_id: key,
      text: `Note on line ${line + 1} of ${title}`,
      segment_ids: [id(line)],
    })),
  ]
  applyOps(
    store,
    [...topic('banner', 'Banner', [0, 3]), ...topic('hoodies', 'Hoodies', [4])],
    { tMs: 60_000, segments: testSegments(20) }
  )
  const [banner, hoodies] = topicsUnder(store.getState(), header.id)
  if (!banner || !hoodies) throw new Error('no topics')
  return { store, banner, hoodies }
}

const cardsOf = (store: ReturnType<typeof testStore>, kind: Card['kind']) =>
  Object.values(store.getState().cards).filter(card => card.kind === kind)

const FOUND: Outcomes = {
  decisions: [
    {
      turn: TURNS[1] as Turn,
      text: 'Print the banner at the Marsh Road shop.',
    },
  ],
  actions: [
    {
      turn: TURNS[2] as Turn,
      owner: 'Dana',
      text: 'Send the banner file to the shop.',
      due: 'tonight',
    },
  ],
}

describe('applyOutcomes', () => {
  it('adds what it found beside the notes of that moment', () => {
    const { store, banner } = board()
    const applied = applyOutcomes(store, FOUND)

    expect(applied.added).toHaveLength(2)
    const [decision] = cardsOf(store, 'decision')
    expect(decision).toMatchObject({
      topic_id: banner.id,
      text: 'Print the banner at the Marsh Road shop.',
      segment_ids: [id(1)],
      source: 'engine',
      status: 'accepted',
      confirmed: false,
      created_t_ms: 10_000,
    })
    expect(cardsOf(store, 'action')[0]).toMatchObject({
      topic_id: banner.id,
      owner: 'Dana',
      due_text: 'tonight',
      segment_ids: [id(2)],
    })
    // Between the note of the first line and the note of the fourth.
    expect(cardsIn(store.getState(), banner.id).map(card => card.kind)).toEqual(
      ['note', 'decision', 'action', 'note']
    )
  })

  it('only adds: every note is still there, as it was', () => {
    const { store } = board()
    const before = cardsOf(store, 'note')
    applyOutcomes(store, FOUND)
    expect(cardsOf(store, 'note')).toEqual(before)
    // The host's Ctrl+Z is for what the host did.
    expect(store.canUndo).toBe(false)
  })

  it('does not write down twice what the map already holds', () => {
    const { store } = board()
    applyOutcomes(store, FOUND)
    const again = applyOutcomes(store, FOUND)
    expect(again).toMatchObject({ added: [], owned: [], skipped: 2 })
    expect(cardsOf(store, 'decision')).toHaveLength(1)
    expect(cardsOf(store, 'action')).toHaveLength(1)
  })

  it("gives the note-taker's action the owner it lacked", () => {
    const { store } = board()
    applyOps(
      store,
      [
        {
          op: 'add_card',
          kind: 'action',
          topic_id: cardsOf(store, 'note')[0]?.topic_id,
          text: 'Send the banner file',
          segment_ids: [id(2)],
        },
      ],
      { tMs: 60_000, segments: testSegments(20) }
    )
    const applied = applyOutcomes(store, {
      decisions: [],
      actions: FOUND.actions,
    })

    expect(applied.added).toHaveLength(0)
    expect(applied.owned).toHaveLength(1)
    const actions = cardsOf(store, 'action')
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({
      text: 'Send the banner file',
      owner: 'Dana',
      due_text: 'tonight',
    })
  })

  it('leaves a card a person wrote alone', () => {
    const { store, banner } = board()
    const mine = addCard(store, banner.id, {
      kind: 'action',
      text: 'Send the banner file',
      segment_ids: [id(2)],
    })
    const applied = applyOutcomes(store, {
      decisions: [],
      actions: FOUND.actions,
    })
    expect(applied).toMatchObject({ added: [], owned: [], skipped: 1 })
    expect(store.getState().cards[mine?.id ?? '']?.owner).toBeNull()
  })

  it('adds nothing to a map with no topic yet', () => {
    const store = testStore()
    expect(applyOutcomes(store, FOUND)).toMatchObject({ added: [], skipped: 2 })
  })
})

const WORDS =
  'we went through the supplier list and the delivery dates for the autumn range'

const line = (index: number, text = WORDS): SegmentFinal => ({
  id: id(index),
  meeting_id: 'm_test',
  t0_ms: index * 10_000,
  t1_ms: index * 10_000 + 5_000,
  // Two voices, so each line is a turn of its own.
  speaker_label: index % 2 === 0 ? 'Matt' : 'Zach',
  source: index % 2 === 0 ? 'laptop' : 'system',
  text: `${text} ${index}`,
  confidence: 0.9,
})
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => line(index))

const NOTHING = { about: 'Nothing was settled.', points: [] }

/** A model on this PC: asked by name, it answers or it is not there. */
function ollama(answer: (model: string, asked: number) => unknown) {
  const requests: { model: string; user: string }[] = []
  const transport: OllamaTransport = async body => {
    const sent = JSON.parse(body) as {
      model: string
      messages: { content: string }[]
    }
    requests.push({ model: sent.model, user: sent.messages[1]?.content ?? '' })
    const reply = answer(sent.model, requests.length)
    if (reply instanceof Error) throw reply
    return JSON.stringify({ message: { content: JSON.stringify(reply) } })
  }
  return { transport, requests }
}

describe('readMeeting', () => {
  it('reads the whole meeting a few minutes at a time', async () => {
    const { store } = board()
    const { transport, requests } = ollama(() => NOTHING)
    const progress: [number, number][] = []
    const records = await readMeeting({
      store,
      transport,
      segments: lines(18),
      words: 100,
      onProgress: (done, of) => progress.push([done, of]),
    })

    const parts = records.length
    expect(parts).toBeGreaterThan(1)
    expect(requests).toHaveLength(parts)
    // Every line once, in order, and each part told what came just before.
    expect(records.reduce((sum, record) => sum + record.lines, 0)).toBe(18)
    expect(requests[0]?.user).toContain('[L1] Matt: we went through')
    expect(requests[0]?.user).not.toContain('JUST BEFORE THESE LINES')
    expect(requests[1]?.user).toContain('JUST BEFORE THESE LINES')
    expect(progress[0]).toEqual([0, parts])
    expect(progress.at(-1)).toEqual([parts, parts])
    expect(records.every(record => record.error === undefined)).toBe(true)
  })

  it('asks the larger model, as the written summary does', async () => {
    const { store } = board()
    const { transport, requests } = ollama(() => NOTHING)
    const records = await readMeeting({ store, transport, segments: lines(6) })
    expect(requests.map(request => request.model)).toEqual(['qwen3.5:9b'])
    expect(records[0]?.model).toBe('qwen3.5:9b')
  })

  it('asks a model that is not there once, then the next for the rest', async () => {
    const { store } = board()
    const { transport, requests } = ollama(model =>
      model === 'large' ? new Error('model not found') : NOTHING
    )
    const records = await readMeeting({
      store,
      transport,
      segments: lines(18),
      words: 100,
      models: ['large', 'small'],
    })
    expect(requests.map(request => request.model)).toEqual([
      'large',
      ...records.map(() => 'small'),
    ])
    expect(records.every(record => record.model === 'small')).toBe(true)
    expect(records.every(record => record.error === undefined)).toBe(true)
  })

  it('stops when nothing on this PC answers', async () => {
    const { store } = board()
    const { transport, requests } = ollama(
      () => new Error('ollama is not running')
    )
    const logged: Record<string, unknown>[] = []
    const cards = Object.keys(store.getState().cards).length
    const records = await readMeeting({
      store,
      transport,
      segments: lines(18),
      words: 100,
      models: ['large', 'small'],
      log: (_message, context) => logged.push(context),
    })

    // One part, each model once: the rest would only wait as long.
    expect(requests).toHaveLength(2)
    expect(records).toHaveLength(1)
    expect(records[0]?.error).toBe('ollama is not running')
    expect(logged).toEqual([
      { reading: 0, of: expect.any(Number), error: 'ollama is not running' },
    ])
    expect(Object.keys(store.getState().cards)).toHaveLength(cards)
  })

  it('puts what it finds on the map', async () => {
    const { store, banner } = board()
    const said = 'go with the marsh road shop for the banner at sixty'
    const { transport } = ollama(() => ({
      about: 'The banner.',
      points: [
        point(
          'L2',
          'decision',
          'go with the marsh road shop',
          'Print the banner at the Marsh Road shop for sixty.'
        ),
      ],
    }))
    const records = await readMeeting({
      store,
      transport,
      segments: [line(0), line(1, said), line(2), line(3), line(4)],
    })

    expect(records).toMatchObject([{ decisions: 1, actions: 0, owned: 0 }])
    expect(cardsOf(store, 'decision')[0]).toMatchObject({
      topic_id: banner.id,
      segment_ids: [id(1)],
    })
  })

  it('reads no further once the host has left', async () => {
    const { store } = board()
    const gone = new AbortController()
    const { transport, requests } = ollama(() => {
      gone.abort()
      return NOTHING
    })
    const records = await readMeeting({
      store,
      transport,
      segments: lines(18),
      words: 100,
      signal: gone.signal,
    })
    expect(requests).toHaveLength(1)
    expect(records).toHaveLength(1)
  })
})

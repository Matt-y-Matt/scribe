// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { SegmentFinal } from '../ipc'
import {
  givenToHost,
  hostOf,
  listedOf,
  named,
  ownersOf,
  speakerNames,
} from './speakers'

const segment = (source: string, label: string): SegmentFinal => ({
  id: 's1',
  meeting_id: 'm',
  t0_ms: 0,
  t1_ms: 1_000,
  speaker_label: label,
  source,
  text: 'I will send it tonight.',
  confidence: 1,
})

describe('speakerNames', () => {
  it('names both sides of a call between two people', () => {
    expect(speakerNames(['Matt', 'Zach'], true)).toEqual({
      laptop: 'Matt',
      system: 'Zach',
    })
  })

  it('names only this PC when the call has more people on the other side', () => {
    expect(speakerNames(['Matt', 'Zach', 'Ant'], true)).toEqual({
      laptop: 'Matt',
    })
    expect(speakerNames(['Matt'], true)).toEqual({ laptop: 'Matt' })
  })

  it('names the room only when one person is in it', () => {
    expect(speakerNames(['Matt'], false)).toEqual({ laptop: 'Matt' })
    expect(speakerNames(['Matt', 'Zach'], false)).toEqual({})
    expect(speakerNames([], true)).toEqual({})
  })
})

describe('with "Your name" from Settings', () => {
  it('names this PC on a call, whoever is listed', () => {
    expect(speakerNames([], true, 'Matt')).toEqual({ laptop: 'Matt' })
    // People list who they are meeting, not themselves.
    expect(speakerNames(['Zach'], true, 'Matt')).toEqual({
      laptop: 'Matt',
      system: 'Zach',
    })
    expect(speakerNames(['Zach', 'Ant'], true, ' Matt ')).toEqual({
      laptop: 'Matt',
    })
  })

  it('finds the host on the list, wherever and however they are written', () => {
    expect(speakerNames(['Zach', 'Matt'], true, 'matt')).toEqual({
      laptop: 'Matt',
      system: 'Zach',
    })
    expect(speakerNames(['Matthew', 'Zach'], true, 'Matt')).toEqual({
      laptop: 'Matthew',
      system: 'Zach',
    })
  })

  it('leaves a room alone: more than one person is behind that microphone', () => {
    expect(speakerNames([], false, 'Matt')).toEqual({})
    expect(speakerNames(['Zach', 'Ant'], false, 'Matt')).toEqual({})
  })

  it('knows the host only on a call, and only when a name was given', () => {
    expect(hostOf([], true, 'Matt')).toBe('Matt')
    expect(hostOf(['Matthew', 'Zach'], true, 'Matt')).toBe('Matthew')
    expect(hostOf([], false, 'Matt')).toBeUndefined()
    expect(hostOf(['Matt', 'Zach'], true, '  ')).toBeUndefined()
  })

  it('lets the host own an action without being listed', () => {
    expect(ownersOf({ participants: [], host: 'Matt' })).toEqual(['Matt'])
    expect(ownersOf({ participants: ['Zach'], host: 'Matt' })).toEqual([
      'Zach',
      'Matt',
    ])
    expect(ownersOf({ participants: ['Matt', 'Zach'], host: 'Matt' })).toEqual([
      'Matt',
      'Zach',
    ])
    expect(ownersOf({ participants: ['Zach'] })).toEqual(['Zach'])
  })

  it('does not make a list of one out of the host alone', () => {
    // A reader that takes names from the talk must keep doing so.
    expect(listedOf({ participants: [], host: 'Matt' })).toEqual([])
    expect(listedOf({ participants: ['Zach'], host: 'Matt' })).toEqual([
      'Zach',
      'Matt',
    ])
  })
})

describe('givenToHost', () => {
  const says = (speaker: string, text: string) => [{ speaker, text }]

  it('takes the host at their word', () => {
    expect(
      givenToHost(says('Matt', 'Okay, I\u2019ll send it tonight.'), 'Matt')
    ).toBe(true)
    expect(
      givenToHost(says('Matt', 'Let me check with the shop.'), 'Matt')
    ).toBe(true)
  })

  it('does not hand the host what they only talk about', () => {
    for (const text of [
      'You sort the colours out with them first.',
      'What we should send them is a sample.',
      'I think she needs to chase the printer.',
    ]) {
      expect(givenToHost(says('Matt', text), 'Matt')).toBe(false)
    }
  })

  it('takes it from someone else who asks them, or names them', () => {
    expect(
      givenToHost(says('System audio', 'Can you ring the printer?'), 'Matt')
    ).toBe(true)
    expect(
      givenToHost(says('System audio', 'Matt sends the file then.'), 'Matt')
    ).toBe(true)
    expect(
      givenToHost(
        says('System audio', 'So, you know, he will sort it.'),
        'Matt'
      )
    ).toBe(false)
    expect(givenToHost(says('System audio', 'I will sort it.'), 'Matt')).toBe(
      false
    )
  })
})

describe('named', () => {
  const names = speakerNames(['Matt', 'Zach'], true)

  it('puts the name in place of the label the core gave', () => {
    expect(named(segment('laptop', 'Room'), names).speaker_label).toBe('Matt')
    expect(named(segment('system', 'System audio'), names).speaker_label).toBe(
      'Zach'
    )
  })

  it('leaves a line alone when nothing says who spoke', () => {
    const room = segment('laptop', 'Room')
    expect(named(room, {})).toBe(room)
    const phone = segment('phone-2', 'Phone 2')
    expect(named(phone, names)).toBe(phone)
  })
})

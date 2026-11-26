// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { SegmentFinal } from '@/ipc'
import { fileNameOf, transcriptText } from './meeting-files'

const line = (
  id: string,
  t0: number,
  source: string,
  text: string
): SegmentFinal => ({
  id,
  meeting_id: 'm_1',
  t0_ms: t0,
  t1_ms: t0 + 2_000,
  speaker_label: source === 'laptop' ? 'Room' : 'System audio',
  source,
  text,
  confidence: 1,
})

describe('transcriptText', () => {
  const meta = { title: 'Kang KPIs', date: 'Nov 26, 2026', participants: [] }

  it('writes every line in meeting order, with its time and speaker', () => {
    const text = transcriptText(
      meta,
      [
        line('s_2', 65_000, 'system', 'Yeah.'),
        line('s_1', 3_000, 'laptop', ' Can you hear me? '),
        line('s_3', 3_725_000, 'laptop', 'Bye.'),
      ],
      true
    )
    expect(text).toBe(
      [
        'Kang KPIs',
        'Nov 26, 2026',
        '',
        '[00:03] Room: Can you hear me?',
        // Filler is kept: this is the transcript, not the notes.
        '[01:05] System audio: Yeah.',
        '[1:02:05] Room: Bye.',
        '',
      ].join('\r\n')
    )
  })

  it('names the speakers where the meeting says who they are', () => {
    const text = transcriptText(
      { ...meta, participants: ['Matt', 'Kang'] },
      [line('s_1', 0, 'laptop', 'Hi.'), line('s_2', 1_000, 'system', 'Hey.')],
      true
    )
    expect(text).toContain('Nov 26, 2026 · Matt, Kang')
    expect(text).toContain('[00:00] Matt: Hi.')
    expect(text).toContain('[00:01] Kang: Hey.')
  })
})

describe('fileNameOf', () => {
  it('makes a name Windows accepts', () => {
    expect(
      fileNameOf(
        { title: 'Q4: plan / review?', date: 'Nov 26, 2026', participants: [] },
        'transcript',
        'txt'
      )
    ).toBe('Q4 plan review , Nov 26, 2026 - transcript.txt')
  })
})

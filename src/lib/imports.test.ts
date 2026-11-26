// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Backend } from './backend'
import { fixtureBackend } from './fixture-backend'
import { importRecording, onImportEvent } from './imports'
import { jobs, summaryUnderWay } from './jobs'

/** A model that writes a one-topic summary. */
const model = vi.fn(async (body: string) => {
  const system = (JSON.parse(body) as { messages: { content: string }[] })
    .messages[0]?.content
  const reply = system?.startsWith('You take notes')
    ? {
        subject: 'Stock',
        points: ['The shelf is short.'],
        decisions: [],
        actions: [],
        open: [],
      }
    : {
        topics: [{ title: 'Stock', points: ['The shelf is short.'] }],
        open: [],
        key_points: ['The shelf is short.'],
        gist: 'They talked about stock.',
      }
  return JSON.stringify({ message: { content: JSON.stringify(reply) } })
})

function backend(): Backend {
  const fake = fixtureBackend()
  return { ...fake, ollamaChat: model }
}

describe('importing a recording file', () => {
  it('shows the import as under way from the moment the meeting exists', async () => {
    const fake = backend()
    const meeting = await importRecording(
      fake,
      'C:\\Users\\you\\Voice memo 12.m4a',
      'parakeet'
    )
    expect(meeting?.title).toBe('Voice memo 12')
    expect(jobs.getState().importing[meeting?.id ?? '']).toMatchObject({
      stage: 'reading',
    })
  })

  it('follows the core, then writes the summary once it is transcribed', async () => {
    const fake = backend()
    const meeting = await importRecording(fake, 'C:\\a.mp3', 'parakeet')
    const id = meeting?.id ?? ''
    onImportEvent(fake, {
      meeting_id: id,
      stage: 'transcribing',
      done: 60,
      total: 600,
      finished: false,
      error: null,
    })
    expect(jobs.getState().importing[id]).toMatchObject({
      stage: 'transcribing',
      done: 60,
      of: 600,
    })

    // The core marks it recorded and saves its lines, then says so.
    vi.spyOn(fake, 'getSegments').mockResolvedValue([
      {
        id: 's1',
        meeting_id: id,
        t0_ms: 0,
        t1_ms: 4_000,
        speaker_label: 'Room',
        source: 'laptop',
        text: 'The top shelf is short again, we need twelve more.',
        confidence: 1,
      },
    ])
    onImportEvent(fake, {
      meeting_id: id,
      stage: 'transcribing',
      done: 0,
      total: 0,
      finished: true,
      error: null,
    })
    expect(jobs.getState().importing[id]).toBeUndefined()
    await vi.waitFor(async () =>
      expect((await fake.getSummary(id)).markdown).toContain(
        'The shelf is short.'
      )
    )
  })

  it('says why a file could not be imported, and writes nothing', async () => {
    const fake = backend()
    const meeting = await importRecording(fake, 'C:\\b.mp3', 'parakeet')
    const id = meeting?.id ?? ''
    onImportEvent(fake, {
      meeting_id: id,
      stage: 'reading',
      done: 0,
      total: 0,
      finished: true,
      error: 'this is not an audio file Scribe can read',
    })
    expect(jobs.getState().importing[id]).toBeUndefined()
    expect(jobs.getState().importFailed).toBe(
      'this is not an audio file Scribe can read'
    )
    expect(summaryUnderWay(id)).toBeNull()

    // The next import starts with a clean slate.
    await importRecording(fake, 'C:\\c.mp3', 'parakeet')
    expect(jobs.getState().importFailed).toBeNull()
  })
})

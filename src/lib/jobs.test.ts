// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Turn } from '@/engine/turns'
import type { Backend } from './backend'
import { fixtureBackend } from './fixture-backend'
import {
  cancelSummary,
  jobs,
  summaryEstimate,
  summaryUnderWay,
  writeSummaryInBackground,
} from './jobs'

const TURNS: Turn[] = [
  {
    id: 'l0',
    covers: ['l0'],
    t0: 0,
    t1: 5_000,
    speaker: 'Dana',
    text: 'We print the banner at Marsh Road. Lee, send me the file tonight.',
  },
]

/** A model that takes notes, then writes, after `release()` if held. */
function model(held?: Promise<void>) {
  return vi.fn(async (body: string) => {
    await held
    const system = (JSON.parse(body) as { messages: { content: string }[] })
      .messages[0]?.content
    const reply = system?.startsWith('You take notes')
      ? {
          subject: 'Banner',
          points: ['Marsh Road prints the banner.'],
          decisions: ['Print at Marsh Road.'],
          actions: [],
          open: [],
        }
      : {
          topics: [{ title: 'Banner', points: ['Marsh Road prints it.'] }],
          open: [],
          key_points: ['Marsh Road prints the banner.'],
          gist: 'They chose where to print the banner.',
        }
    return JSON.stringify({ message: { content: JSON.stringify(reply) } })
  })
}

const request = (meetingId: string) => ({
  meetingId,
  turns: TURNS,
  meta: { title: 'Launch', participants: ['Dana', 'Lee'] },
  agenda: [],
  noted: () => ({ decisions: [], actions: [] }),
})

describe('writeSummaryInBackground', () => {
  it('saves the summary itself, with no screen waiting for it', async () => {
    const saveSummary = vi.fn<Backend['saveSummary']>(async () => undefined)
    const backend = {
      ...fixtureBackend(),
      ollamaChat: model(),
      saveSummary,
    }
    const written = writeSummaryInBackground(backend, request('m_a'))
    // A second ask while it runs is the same job.
    expect(writeSummaryInBackground(backend, request('m_a'))).toBe(written)
    expect(summaryUnderWay('m_a')).toBe(written)
    expect(jobs.getState().summaries.m_a).toBeDefined()

    const markdown = await written
    expect(markdown).toContain('## Key points\n- Marsh Road prints the banner.')
    expect(saveSummary).toHaveBeenCalledWith('m_a', {
      markdown,
      layout: 'written',
    })
    await vi.waitFor(() =>
      expect(jobs.getState().summaries.m_a).toBeUndefined()
    )
    expect(summaryUnderWay('m_a')).toBeNull()
  })

  it('saves nothing once the host has written their own', async () => {
    let release: () => void = () => undefined
    const held = new Promise<void>(done => {
      release = done
    })
    const saveSummary = vi.fn<Backend['saveSummary']>(async () => undefined)
    const backend = {
      ...fixtureBackend(),
      ollamaChat: model(held),
      saveSummary,
    }
    const written = writeSummaryInBackground(backend, request('m_b'))
    cancelSummary('m_b')
    release()
    await expect(written).rejects.toThrow()
    expect(saveSummary).not.toHaveBeenCalled()
  })
})

describe('summaryEstimate', () => {
  const progress = {
    step: 3,
    of: 5,
    startedAtMs: 0,
    stepAtMs: 20_000,
    stepMs: [10_000, 10_000],
  }

  it('goes by how long the finished requests took', () => {
    // Two done, the third half way: 2.5 of 5.
    expect(summaryEstimate(progress, 25_000)).toEqual({
      share: 0.5,
      leftMs: 25_000,
    })
  })

  it('never fills a request before the model is done with it', () => {
    const late = summaryEstimate(progress, 90_000)
    expect(late.share).toBeCloseTo(2.9 / 5)
    expect(late.leftMs).toBeGreaterThan(0)
  })
})

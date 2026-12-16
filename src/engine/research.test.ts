import { describe, expect, it, vi } from 'vitest'
import {
  answerFromSources,
  citedIn,
  hostOf,
  researchMessage,
  researchRequest,
  tidyAnswer,
  type WebSource,
} from './research'

const PAGES: WebSource[] = [
  {
    title: 'Licensing for fund managers',
    url: 'https://www.mas.gov.sg/regulation/fund-management',
    content: 'A fund management company must hold a licence or be registered.',
  },
  {
    title: 'Guide',
    url: 'https://example.com/guide',
    content: 'Registration is capped at S$250 million of assets.',
  },
]

const reply = (content: string) =>
  JSON.stringify({ message: { content }, done_reason: 'stop' })

describe('researchRequest', () => {
  it('takes the words after the verb as the question', () => {
    expect(researchRequest('research MAS licence rules')).toEqual({
      query: 'MAS licence rules',
      asked: true,
    })
    expect(researchRequest('Check that a fund needs a licence')).toEqual({
      query: 'a fund needs a licence',
      asked: true,
    })
    expect(researchRequest('look up:  Guangzhou   polo lead times')).toEqual({
      query: 'Guangzhou polo lead times',
      asked: true,
    })
    expect(researchRequest('fact-check 28 day lead time')).toEqual({
      query: '28 day lead time',
      asked: true,
    })
  })

  it('leaves other words as they are', () => {
    expect(researchRequest('  pricing  ')).toEqual({
      query: 'pricing',
      asked: false,
    })
    // "checkout" is not "check".
    expect(researchRequest('checkout flow')).toEqual({
      query: 'checkout flow',
      asked: false,
    })
    // A verb with nothing after it is just a word to find.
    expect(researchRequest('research')).toEqual({
      query: 'research',
      asked: false,
    })
  })
})

describe('the answer as shown', () => {
  it('drops marks that point at no page and tidies the spaces', () => {
    expect(
      tidyAnswer('Yes [1] .\nCapped at 250m [2][7] , they say [0].', 2)
    ).toBe('Yes [1]. Capped at 250m [2], they say.')
  })

  it('lists the pages an answer names, once each, in order', () => {
    expect(citedIn('A [2]. B [1][2]. C [2].')).toEqual([1, 2])
    expect(citedIn('Nothing cited.')).toEqual([])
  })

  it('shows a page by its site', () => {
    expect(hostOf('https://www.mas.gov.sg/a/b?c=1')).toBe('mas.gov.sg')
    expect(hostOf('not a url')).toBe('not a url')
  })
})

describe('answerFromSources', () => {
  it('sends the question and the pages, and nothing else, to the model', async () => {
    const chat = vi.fn(async (_body: string) =>
      reply(
        '{"found": true, "answer": "A licence or registration is needed [1]."}'
      )
    )
    const finding = await answerFromSources(chat, {
      question: 'Does a fund manager need a licence?',
      about: 'Fund setup',
      sources: PAGES,
    })
    expect(finding).toEqual({
      found: true,
      answer: 'A licence or registration is needed [1].',
    })

    const body = JSON.parse(chat.mock.calls[0]?.[0] ?? '{}') as {
      model: string
      think: boolean
      options: { num_ctx: number; temperature: number }
      messages: { role: string; content: string }[]
    }
    expect(body.model).toBe('qwen3.5:4b')
    expect(body.think).toBe(false)
    expect(body.options).toEqual({ num_ctx: 16_384, temperature: 0 })
    expect(body.messages[1]?.content).toBe(
      researchMessage(
        'Does a fund manager need a licence?',
        'Fund setup',
        PAGES
      )
    )
    expect(body.messages[1]?.content).toContain(
      '[1] Licensing for fund managers (mas.gov.sg)'
    )
    expect(body.messages[1]?.content).toContain('IT CAME UP UNDER: Fund setup')
  })

  it('asks nothing of the model when the search found no page', async () => {
    const chat = vi.fn(async () => reply('{}'))
    await expect(
      answerFromSources(chat, { question: 'q', sources: [] })
    ).resolves.toEqual({ answer: '', found: false })
    expect(chat).not.toHaveBeenCalled()
  })

  it('keeps "the pages do not say" as an answer', async () => {
    const chat = async () =>
      reply(
        '```json\n{"found": false, "answer": "The pages cover licensing, not fees [1]."}\n```'
      )
    await expect(
      answerFromSources(chat, { question: 'What is the fee?', sources: PAGES })
    ).resolves.toEqual({
      found: false,
      answer: 'The pages cover licensing, not fees [1].',
    })
  })

  it('rejects when the model writes nothing usable', async () => {
    for (const content of [
      '',
      'I think so.',
      '{"found": true}',
      '{"found": true, "answer": " "}',
    ]) {
      await expect(
        answerFromSources(async () => reply(content), {
          question: 'q',
          sources: PAGES,
        })
      ).rejects.toThrow('the model wrote no answer')
    }
  })
})

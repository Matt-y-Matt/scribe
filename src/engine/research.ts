import { z } from 'zod'
import { looseJson } from './providers/ai-sdk'
import { OLLAMA_CONTEXT_TOKENS, OLLAMA_MODEL } from './providers/ollama'

// Research, PRD F7: the host asks for something to be checked, a search
// finds pages (the Rust core, `research.rs`), and the model on this PC
// writes a short answer from what those pages say, naming the page each
// fact came from. The meeting's own words never go into this: the model
// gets the question, the title of the topic it was asked under, and the
// pages.

/** A page the search found, with the extract the answer is written from. */
export interface WebSource {
  title: string
  url: string
  content: string
}

export interface Finding {
  /** A few sentences, each fact followed by `[n]`: the n-th page. */
  answer: string
  /** False when the pages do not answer the question. */
  found: boolean
}

/** One chat request to the model on this PC; both sides are Ollama's JSON. */
export type Chat = (body: string) => Promise<string>

const findingSchema = z.object({
  found: z.boolean(),
  answer: z.string(),
})

export const RESEARCH_PROMPT = `You check a question for people who are in a meeting. You get the question and numbered extracts from web pages a search found for it.

Reply with one JSON object: {"found": true or false, "answer": "..."}.

- Write the answer in two to five short sentences, in plain words, using only what the extracts say. Start with the answer itself.
- After each fact put the number of the extract it came from, like [2]. A fact two extracts give gets both, like [1][3].
- Give figures, names and dates exactly as the extracts give them. Do not work out new figures.
- When the extracts disagree, say that they disagree and what each says.
- When the extracts do not answer the question, set "found" to false and say in one sentence what they do cover. Never answer from what you know yourself.`

/** The model's request: the question, where it came up, and the pages. */
export function researchMessage(
  question: string,
  about: string | null,
  sources: readonly WebSource[]
): string {
  const lines = [`QUESTION: ${question}`]
  if (about) lines.push(`IT CAME UP UNDER: ${about}`)
  lines.push('', 'EXTRACTS')
  sources.forEach((source, index) => {
    lines.push(`[${index + 1}] ${source.title} (${hostOf(source.url)})`)
    lines.push(source.content.trim(), '')
  })
  return lines.join('\n').trimEnd()
}

/** `www.mas.gov.sg/a/b` is shown as `mas.gov.sg`. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * The answer as it is shown: one paragraph, and no `[n]` that points at a
 * page that is not there.
 */
export function tidyAnswer(answer: string, sources: number): string {
  return answer
    .replace(/\[(\d+)\]/g, (mark, digits: string) => {
      const n = Number(digits)
      return n >= 1 && n <= sources ? mark : ''
    })
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim()
}

/** The pages an answer names, as their numbers from 1, in order. */
export function citedIn(answer: string): number[] {
  const cited = new Set<number>()
  for (const match of answer.matchAll(/\[(\d+)\]/g)) cited.add(Number(match[1]))
  return [...cited].sort((a, b) => a - b)
}

export interface AnswerOptions {
  question: string
  /** The title of the topic the question was asked under, if any. */
  about?: string | null
  sources: readonly WebSource[]
  model?: string
}

/**
 * Has the model on this PC answer `question` from `sources`. With no pages
 * there is nothing to read and no request is made. Rejects when the model
 * does not answer or writes something that is not an answer.
 */
export async function answerFromSources(
  chat: Chat,
  options: AnswerOptions
): Promise<Finding> {
  const { question, sources } = options
  if (sources.length === 0) return { answer: '', found: false }
  const text = await chat(
    JSON.stringify({
      model: options.model ?? OLLAMA_MODEL,
      stream: false,
      think: false,
      format: z.toJSONSchema(findingSchema),
      // The same context size as the note-taker asks for: Ollama loads a
      // model again when the size changes, and a meeting cannot wait for it.
      options: { num_ctx: OLLAMA_CONTEXT_TOKENS, temperature: 0 },
      messages: [
        { role: 'system', content: RESEARCH_PROMPT },
        {
          role: 'user',
          content: researchMessage(question, options.about ?? null, sources),
        },
      ],
    })
  )
  const body = JSON.parse(text) as { message?: { content?: string } }
  const reply = findingSchema.safeParse(looseJson(body.message?.content ?? ''))
  if (!reply.success) throw new Error('the model wrote no answer')
  const answer = tidyAnswer(reply.data.answer, sources.length)
  if (answer === '') throw new Error('the model wrote no answer')
  return { answer, found: reply.data.found }
}

const ASKS =
  /^(?:please\s+)?(?:research|look\s+up|look\s+into|fact[-\s]?check|check|verify|find\s+out|search(?:\s+for)?|google)\b[\s:,-]*(?:(?:that|whether|if|about)\s+)?(.*)$/i

/**
 * What to look up, from what was typed. "research MAS licence rules" and
 * "check that a fund needs a licence" ask for research in so many words
 * (PRD F7.1); the words after the verb are the question.
 */
export function researchRequest(typed: string): {
  query: string
  /** The words asked for research; they were not just something to find. */
  asked: boolean
} {
  const text = typed.trim().replace(/\s+/g, ' ')
  const match = ASKS.exec(text)
  const rest = match?.[1]?.trim() ?? ''
  if (match && rest !== '') return { query: rest, asked: true }
  return { query: text, asked: false }
}

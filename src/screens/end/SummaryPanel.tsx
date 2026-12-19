import { useEffect, useRef, useState } from 'react'
import { CleanupProgressBar, SummaryProgressBar } from '@/components/Progress'
import { Button } from '@/components/ui/button'
import type { MapState } from '@/engine/model'
import {
  PRESET_LABEL,
  renderSummary,
  SUMMARY_PRESETS,
  writeSummary,
  type SummaryMeta,
  type SummaryPreset,
} from '@/engine/summary'
import type { Turn } from '@/engine/turns'
import type { Summary } from '@/ipc'
import type { Backend } from '@/lib/backend'
import {
  cancelSummary,
  summaryUnderWay,
  useSummaryProgress,
  WRITTEN,
  writeSummaryInBackground,
} from '@/lib/jobs'
import { agendaOf, fileNameOf, notedOfState } from '@/lib/meeting-files'
import { cn } from '@/lib/utils'
import { CopyButton } from './CopyButton'
import { SaveButton } from './SaveButton'

// The summary, UI_SPEC §3.3. The three presets are written from the ticked
// rows the moment they change, with no model: they list what was decided
// and who owes what, and nothing else. "Written" has the model on this PC
// read the whole transcript and say what the meeting was about; it is what
// a meeting gets the first time it is wrapped up, and the preset stands
// until it is done. Typing a layout of one's own and pressing Write asks the
// model to lay the notes out that way. Any of them can then be edited by
// hand; what is on screen is what is saved.

const SAVE_AFTER_MS = 500
export { WRITTEN }
type Mode = 'preset' | 'written' | 'custom'

const isPreset = (value: string | null): value is SummaryPreset =>
  SUMMARY_PRESETS.includes(value as SummaryPreset)

export function SummaryPanel({
  meetingId,
  backend,
  state,
  meta,
  initial,
  onSave,
  ask,
  saveAs,
  transcript = [],
  cleaning = null,
  reading = null,
}: {
  meetingId: string
  /** The core: the written summary runs on it, past this screen. */
  backend: Backend
  state: MapState
  meta: SummaryMeta
  /** What was saved for this meeting; both null the first time. */
  initial: Summary
  onSave: (summary: Summary) => void
  /** One request to the model on this PC (the core's relay to Ollama). */
  ask: (body: string) => Promise<string>
  /** Writes a file where the person says; null when they close the dialog. */
  saveAs: (fileName: string, text: string) => Promise<string | null>
  /** What was said, as turns; the written summary is read from it. */
  transcript?: readonly Turn[]
  /**
   * The transcript is being cleaned up: lines heard again so far. The
   * written summary waits for the cleaner text.
   */
  cleaning?: { done: number; of: number; startedAtMs?: number } | null
  /**
   * The meeting is being read for decisions and who owes what (readings
   * done, of how many; 0 of 0 while it waits). The summary waits for it too:
   * what it finds leads the summary's lists.
   */
  reading?: { done: number; of: number } | null
}) {
  const progress = useSummaryProgress(meetingId)
  const [preset, setPreset] = useState<SummaryPreset>(
    isPreset(initial.layout) ? initial.layout : 'decisions-actions'
  )
  const [layout, setLayout] = useState(
    isPreset(initial.layout) || initial.layout === WRITTEN
      ? ''
      : (initial.layout ?? '')
  )
  const [mode, setMode] = useState<Mode>(
    initial.layout === WRITTEN
      ? 'written'
      : isPreset(initial.layout) || initial.layout === null
        ? 'preset'
        : 'custom'
  )
  const preview = renderSummary(state, preset, meta)
  // Text that is not the preset's: typed by the host, or written by the
  // model. `from` is the preset text it replaced, so a change to the lists
  // since then can be pointed out instead of written over.
  const [own, setOwn] = useState<{ text: string; from: string } | null>(() =>
    initial.markdown !== null && initial.markdown !== preview
      ? { text: initial.markdown, from: preview }
      : null
  )
  // A small local model can get a detail wrong; say so while its text stands.
  const [byModel, setByModel] = useState(false)
  const [writing, setWriting] = useState(
    () => summaryUnderWay(meetingId) !== null
  )
  const [failed, setFailed] = useState(false)
  /** The first wrap-up's own attempt got no answer: the preset stands. */
  const [unread, setUnread] = useState(false)
  /** Where the file went, or that it could not be written. */
  const [file, setFile] = useState<{ path: string } | { failed: true } | null>(
    null
  )

  const shown = own?.text ?? preview
  const stale = own !== null && own.from !== preview
  const custom = layout.trim()

  // Save what is on screen, a moment after it stops changing, and at once
  // when the screen is left.
  const saved = useRef(initial.markdown)
  const savedLayout = mode === 'written' ? WRITTEN : custom || preset
  const latest = useRef({ shown, layout: savedLayout, onSave, preview, state })
  useEffect(() => {
    latest.current = { shown, layout: savedLayout, onSave, preview, state }
  })
  useEffect(() => {
    const save = () => {
      const now = latest.current
      if (saved.current === now.shown) return
      saved.current = now.shown
      now.onSave({ markdown: now.shown, layout: now.layout })
    }
    const timer = setTimeout(save, SAVE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [shown, savedLayout])
  useEffect(
    () => () => {
      const now = latest.current
      if (saved.current !== now.shown) {
        now.onSave({ markdown: now.shown, layout: now.layout })
      }
    },
    []
  )

  const write = async () => {
    setWriting(true)
    setFailed(false)
    try {
      const text = await writeSummary(
        ask,
        custom,
        renderSummary(state, 'minutes', meta)
      )
      setOwn({ text, from: preview })
      setByModel(true)
      setMode('custom')
    } catch {
      setFailed(true)
    } finally {
      setWriting(false)
    }
  }

  // What the host typed while the model was reading is theirs to keep: the
  // reading is called off.
  const typed = useRef(false)
  const takeOver = () => {
    typed.current = true
    cancelSummary(meetingId)
  }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /** Waits for the summary being written and shows it when it is done. */
  const follow = async (written: Promise<string>, unasked: boolean) => {
    setWriting(true)
    setFailed(false)
    setUnread(false)
    typed.current = false
    try {
      const text = await written
      if (typed.current || !mounted.current) return
      setOwn({ text, from: latest.current.preview })
      setByModel(true)
      setMode('written')
    } catch {
      if (typed.current || !mounted.current) return
      // Unasked, a model that is not there is no error: the preset stands.
      if (unasked) setUnread(true)
      else setFailed(true)
    } finally {
      if (mounted.current) setWriting(false)
    }
  }

  /**
   * Has the model read the transcript and write the summary from it. It
   * goes on if the host leaves this screen, and is saved when it is done.
   */
  const readMeeting = (unasked: boolean) =>
    follow(
      writeSummaryInBackground(backend, {
        meetingId,
        turns: transcript,
        meta,
        agenda: agendaOf(state),
        // What the host has left ticked by the time the reading is done
        // leads the lists, worded as it stands.
        noted: () => notedOfState(latest.current.state),
      }),
      unasked
    )

  // Back on this screen while its summary is still being written: wait for
  // it. (`writing` starts true then.)
  useEffect(() => {
    const under = summaryUnderWay(meetingId)
    if (!under) return
    let gone = false
    under
      .then(
        text => {
          if (gone || typed.current) return
          setOwn({ text, from: latest.current.preview })
          setByModel(true)
          setMode('written')
        },
        () => undefined
      )
      .finally(() => {
        if (!gone) setWriting(false)
      })
    return () => {
      gone = true
    }
  }, [meetingId])

  // The first time a meeting is wrapped up, read it without being asked.
  const began = useRef(false)
  const waiting = cleaning !== null || reading !== null
  const readFirst = useRef(readMeeting)
  useEffect(() => {
    readFirst.current = readMeeting
  })
  useEffect(() => {
    if (
      began.current ||
      initial.markdown !== null ||
      transcript.length === 0 ||
      waiting ||
      summaryUnderWay(meetingId)
    ) {
      return
    }
    began.current = true
    void readFirst.current(true)
  }, [initial.markdown, transcript.length, waiting, meetingId])

  return (
    <section
      aria-label="Summary"
      className="flex min-h-0 flex-1 flex-col gap-2 p-4"
    >
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-meta font-semibold text-text-muted">
          SUMMARY
        </h2>
        <CopyButton text={shown} />
        <SaveButton
          label="Download"
          title="Save the summary as a Markdown file"
          save={() => saveAs(fileNameOf(meta, 'summary', 'md'), shown)}
          onSaved={setFile}
        />
      </div>

      <div
        role="radiogroup"
        aria-label="Layout"
        className="flex flex-wrap gap-1"
      >
        <button
          type="button"
          role="radio"
          aria-checked={own !== null && mode === 'written'}
          disabled={writing || transcript.length === 0}
          title={
            transcript.length === 0
              ? 'This meeting has no transcript to read'
              : 'The model on this PC reads the whole transcript'
          }
          className={cn(
            'h-6 rounded-md border px-2 text-secondary transition-opacity duration-150 ease-out disabled:opacity-50',
            own !== null && mode === 'written'
              ? 'border-accent bg-accent-soft font-semibold'
              : 'hover:bg-surface-2'
          )}
          onClick={() => void readMeeting(false)}
        >
          Written
        </button>
        {SUMMARY_PRESETS.map(option => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={own === null && preset === option}
            className={cn(
              'h-6 rounded-md border px-2 text-secondary transition-opacity duration-150 ease-out',
              own === null && preset === option
                ? 'border-accent bg-accent-soft font-semibold'
                : 'hover:bg-surface-2'
            )}
            onClick={() => {
              setPreset(option)
              setOwn(null)
              setByModel(false)
              setFailed(false)
              setUnread(false)
              setMode('preset')
              // A reading still under way must not write over this choice.
              takeOver()
            }}
          >
            {PRESET_LABEL[option]}
          </button>
        ))}
      </div>

      <form
        className="flex gap-1.5"
        onSubmit={event => {
          event.preventDefault()
          if (custom !== '' && !writing) void write()
        }}
      >
        <input
          aria-label="Your own layout"
          placeholder="Or describe it: “one page, plain words, actions first”"
          value={layout}
          onChange={event => setLayout(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded-md border bg-surface px-2 text-body outline-none placeholder:text-text-muted focus:border-accent"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={custom === '' || writing}
        >
          {writing ? 'Writing…' : 'Write'}
        </Button>
      </form>

      {writing && progress === null && (
        <p role="status" className="text-secondary text-text-muted">
          The model on this PC is writing. This can take a minute; the text
          below stays until it is done.
        </p>
      )}
      {progress !== null && (
        <div className="flex flex-col gap-1">
          <SummaryProgressBar progress={progress} />
          <p className="text-meta text-text-muted">
            The text below stays until it is done. You can leave this screen:
            the summary is saved when it is ready, and Home shows how far it is.
          </p>
        </div>
      )}
      {cleaning && (
        <div className="flex flex-col gap-1">
          <CleanupProgressBar progress={cleaning} />
          <p className="text-meta text-text-muted">
            The written summary starts once it is done.
          </p>
        </div>
      )}
      {reading && !cleaning && (
        <p role="status" className="text-meta text-text-muted">
          Looking for decisions and who owes what
          {reading.of > 0
            ? `: part ${Math.min(reading.done + 1, reading.of)} of ${reading.of}`
            : ''}
          . The written summary starts once it is done.
        </p>
      )}
      {unread && !writing && (
        <p role="status" className="text-secondary text-text-muted">
          The model on this PC did not answer, so this is the list of what is
          ticked and nothing more. With Ollama running, Written reads the whole
          meeting.
        </p>
      )}
      {failed && (
        <p role="alert" className="text-secondary">
          The model on this PC did not answer, so nothing was changed. Is Ollama
          running?
        </p>
      )}
      {stale && !writing && (
        <p role="status" className="flex items-center gap-2 text-secondary">
          <span className="min-w-0 flex-1">
            The lists changed after this was written.
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setOwn(null)
              setByModel(false)
              setMode('preset')
            }}
          >
            Write it again
          </Button>
        </p>
      )}

      {byModel && own !== null && !writing && mode !== 'written' && (
        <p role="status" className="text-secondary text-text-muted">
          Written by the model on this PC. Read it against the lists: a small
          model can get a number or a condition wrong.
        </p>
      )}
      {byModel && own !== null && !writing && mode === 'written' && (
        <p role="status" className="text-secondary text-text-muted">
          Written by the model on this PC from the transcript. Check names,
          numbers and dates before you pass it on: a small model gets some
          wrong, and so does speech recognition.
        </p>
      )}

      <textarea
        aria-label="Summary text"
        spellCheck={false}
        value={shown}
        onChange={event => {
          takeOver()
          setOwn({ text: event.target.value, from: own?.from ?? preview })
        }}
        className="min-h-40 flex-1 resize-none rounded-md border bg-surface p-3 font-mono text-secondary outline-none focus:border-accent"
      />
      {file && 'path' in file && (
        <p role="status" className="text-secondary break-words">
          Saved to {file.path}
        </p>
      )}
      {file && 'failed' in file && (
        <p role="alert" className="text-secondary">
          The file could not be written there. Try another folder.
        </p>
      )}
      <p className="text-meta text-text-muted">
        Markdown. Edit it freely; it is saved on this PC as you type.
      </p>
    </section>
  )
}

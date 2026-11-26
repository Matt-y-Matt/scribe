import { useEffect, useState } from 'react'
import {
  summaryEstimate,
  type CleanupProgress,
  type ImportJob,
  type SummaryProgress,
} from '@/lib/jobs'
import { cn } from '@/lib/utils'

/** A thin bar, 0–1 full. */
export function ProgressBar({
  share,
  label,
  className,
}: {
  share: number
  label: string
  className?: string
}) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className={cn(
        'h-1.5 overflow-hidden rounded-full bg-surface-2',
        className
      )}
    >
      <div
        className="h-full rounded-full bg-accent"
        style={{ width: `${percent}%` }}
      />
    </div>
  )
}

/** The time now, once a second while something is being waited for. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** "about 4 min left", "under a minute left". */
function timeLeft(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  return minutes < 1 ? 'under a minute left' : `about ${minutes} min left`
}

/** The written summary under way: a bar, the share and the time left. */
export function SummaryProgressBar({
  progress,
  compact = false,
}: {
  progress: SummaryProgress
  /** One short line, for a row in a list. */
  compact?: boolean
}) {
  const now = useNow()
  const { share, leftMs } = summaryEstimate(progress, now)
  const percent = Math.round(share * 100)
  return (
    <div className="flex flex-col gap-1">
      <p
        role="status"
        className={cn(
          'flex gap-2 text-text-muted',
          compact ? 'text-meta' : 'text-secondary'
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {compact
            ? 'Writing the summary'
            : `The model on this PC is reading the meeting, part ${progress.step} of ${progress.of}.`}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {percent}% · {timeLeft(leftMs)}
        </span>
      </p>
      <ProgressBar share={share} label="Writing the summary" />
    </div>
  )
}

/** A recording file being read and transcribed into a meeting. */
export function ImportProgressBar({
  progress,
  compact = false,
}: {
  progress: ImportJob
  compact?: boolean
}) {
  const now = useNow()
  const reading = progress.stage === 'reading'
  // Reading is quick next to transcribing: it is the first tenth of the bar.
  const inStage = progress.of > 0 ? Math.min(1, progress.done / progress.of) : 0
  const share = reading ? inStage * 0.1 : 0.1 + inStage * 0.9
  const elapsed = now - progress.startedAtMs
  const leftMs =
    !reading && inStage > 0.02 ? (elapsed / share) * (1 - share) : null
  const what = reading ? 'Reading the recording' : 'Transcribing the recording'
  return (
    <div className="flex flex-col gap-1">
      <p
        role="status"
        className={cn(
          'flex gap-2 text-text-muted',
          compact ? 'text-meta' : 'text-secondary'
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {compact || progress.of === 0
            ? what
            : `${what}: ${Math.floor(progress.done / 60)} of ${Math.ceil(progress.of / 60)} min.`}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {Math.round(share * 100)}%
          {leftMs !== null && ` · ${timeLeft(leftMs)}`}
        </span>
      </p>
      <ProgressBar share={share} label={what} />
    </div>
  )
}

/** The transcript clean-up under way. */
export function CleanupProgressBar({
  progress,
  compact = false,
}: {
  /** Without a start time, no time left is shown. */
  progress: Omit<CleanupProgress, 'startedAtMs'> & { startedAtMs?: number }
  compact?: boolean
}) {
  const now = useNow()
  const share = progress.of > 0 ? progress.done / progress.of : 0
  // Lines take about the same time each: what is left goes as what is done.
  const leftMs =
    progress.done > 0 && progress.startedAtMs !== undefined
      ? ((now - progress.startedAtMs) / progress.done) *
        (progress.of - progress.done)
      : null
  return (
    <div className="flex flex-col gap-1">
      <p
        role="status"
        className={cn(
          'flex gap-2 text-text-muted',
          compact ? 'text-meta' : 'text-secondary'
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {compact
            ? 'Cleaning the transcript'
            : `Cleaning the transcript with the second speech model: line ${progress.done} of ${progress.of}.`}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {Math.round(share * 100)}%
          {leftMs !== null && ` · ${timeLeft(leftMs)}`}
        </span>
      </p>
      <ProgressBar share={share} label="Cleaning the transcript" />
    </div>
  )
}

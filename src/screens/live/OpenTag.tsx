import { Check, CircleQuestionMark, OctagonX } from 'lucide-react'
import type { Card, OpenKind } from '@/engine/model'
import { cn } from '@/lib/utils'
import { OPEN_LABEL } from './kinds'

// What marks a card as something to come back to. Never colour alone
// (UI_SPEC §4.7): each has an icon and its name in words.

const OPEN_ICON = {
  question: CircleQuestionMark,
  blocker: OctagonX,
} as const

/** The icon of an open card's kind, named for screen readers. */
export function OpenIcon({
  kind,
  size = 12,
  className,
  decorative = false,
}: {
  kind: OpenKind
  size?: number
  className?: string
  /** Beside its name in words: screen readers skip it. */
  decorative?: boolean
}) {
  const Icon = OPEN_ICON[kind]
  return (
    <Icon
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : OPEN_LABEL[kind]}
      aria-hidden={decorative || undefined}
      size={size}
      strokeWidth={2}
      className={cn(
        'shrink-0',
        kind === 'blocker' ? 'text-action' : 'text-text',
        className
      )}
    />
  )
}

/** The tag under an open card's text: what it is, or that it was settled. */
export function OpenTag({ card }: { card: Card }) {
  if (card.open_kind == null) return null
  const settled = card.settled_t_ms != null
  const Icon = settled ? Check : OPEN_ICON[card.open_kind]
  return (
    <span
      data-open={settled ? 'settled' : card.open_kind}
      className={cn(
        'inline-flex h-4 items-center gap-1 rounded-md border px-1 text-meta whitespace-nowrap',
        settled
          ? 'text-text-muted'
          : card.open_kind === 'blocker'
            ? 'border-action font-semibold text-action'
            : 'border-text-muted font-semibold'
      )}
    >
      <Icon size={10} aria-hidden strokeWidth={2} />
      {OPEN_LABEL[card.open_kind]}
      {settled && ', settled'}
    </span>
  )
}

import { useDraggable, useDroppable } from '@dnd-kit/core'
import {
  Check,
  CircleQuestionMark,
  Hourglass,
  Pencil,
  Search,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useStore } from 'zustand'
import { markOpen, settleCard } from '@/engine/actions'
import type { Card } from '@/engine/model'
import { dueNote, lateText } from '@/lib/due'
import { cn } from '@/lib/utils'
import { CardEditor } from './CardEditor'
import { clock, initials } from './format'
import { KindIcon } from './KindIcon'
import { KIND_BLOCK } from './kinds'
import { useLive } from './live-context'
import { OpenTag } from './OpenTag'
import { OwnerPicker } from './OwnerPicker'
import { researchStatus, type Research } from './research'

/** What a card or a topic tells the drag handler when something lands on it. */
export type DropTarget =
  | { type: 'card'; cardId: string; topicId: string }
  | { type: 'topic'; topicId: string }

/** Owner chip: initials in the action colour's outline (UI_SPEC §2.2). */
export function OwnerChip({ name }: { name: string }) {
  return (
    <span
      title={name}
      className="shrink-0 rounded-md border border-action px-1 font-mono text-meta text-action"
    >
      {initials(name)}
    </span>
  )
}

/** The card as it looks, with no behaviour: also what follows the pointer. */
export function CardFace({
  card,
  chip,
}: {
  card: Card
  /** Stands in for the owner chip: on the map it is a control. */
  chip?: ReactNode
}) {
  const { saidOnMs, nowMs } = useLive()
  const done = card.done_at_ms !== null
  const due = done ? null : dueNote(card.due_text, saidOnMs, nowMs)
  // Who and by when: the line under an action. The time a card was made
  // is on its corner when it is pointed at, not on every row.
  const meta = [card.owner, done ? 'done' : due?.label].filter(Boolean)
  const late = due?.lateDays ?? 0
  return (
    <>
      <KindIcon kind={card.kind} className="mt-[3px]" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <p
            className={cn(
              'min-w-0 flex-1 text-body',
              card.kind === 'decision' && 'font-semibold',
              done && 'text-text-muted line-through'
            )}
          >
            {card.text}
          </p>
          {chip ??
            (card.kind === 'action' && card.owner && (
              <OwnerChip name={card.owner} />
            ))}
        </div>
        {(meta.length > 0 || late > 0) && (
          // Two pieces that wrap as wholes: no dot left hanging on a line.
          <p className="flex flex-wrap gap-x-2 text-secondary text-text-muted">
            <span>{meta.join(' · ')}</span>
            {late > 0 && (
              <span className="font-semibold whitespace-nowrap text-action">
                {lateText(late)}
              </span>
            )}
          </p>
        )}
        {card.open_kind != null && (
          <p className="mt-0.5 flex">
            <OpenTag card={card} />
          </p>
        )}
      </div>
    </>
  )
}

/**
 * One card: a row inside its topic. Drag it by pointer to another topic, or
 * onto a card to go in front of it. `nodrag` keeps React Flow from dragging
 * the topic instead. A click plays what the card was made from, and the card
 * is outlined while that plays (UI_SPEC §2.5). The pencil, or Enter on the
 * card, opens it for editing in place (PRD F4.6).
 */
/** A card with nothing cited still plays a little from where it points. */
const UNCITED_MS = 8_000

export function CardRow({ card }: { card: Card }) {
  const { session } = useLive()
  // A card that stands for something being looked up on the web.
  const research = useStore(session, state =>
    card.kind === 'research' ? state.research[card.id] : undefined
  )
  return research ? (
    <ResearchRow card={card} research={research} />
  ) : (
    <NoteRow card={card} />
  )
}

/**
 * A research card: the question, and how far the answer is. A click opens
 * it in the Research rail, where the answer and its pages are; it has no
 * moment of the recording to play.
 */
function ResearchRow({ card, research }: { card: Card; research: Research }) {
  const { showResearch, researchOpenId } = useLive()
  const open = researchOpenId === card.id
  return (
    <li
      data-card-id={card.id}
      data-kind={card.kind}
      data-research={research.status}
      className={cn(
        'nodrag nopan fade-in relative rounded-md',
        KIND_BLOCK[card.kind],
        open && 'outline outline-1 -outline-offset-1 outline-research'
      )}
    >
      <button
        type="button"
        aria-label={`Research: ${card.text}`}
        className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left"
        onClick={event => {
          event.stopPropagation()
          showResearch(card.id)
        }}
      >
        <KindIcon kind={card.kind} className="mt-[3px]" />
        <span className="min-w-0 flex-1">
          <span className="block text-body">{card.text}</span>
          <span className="flex items-center gap-1.5 text-secondary text-text-muted">
            {research.status === 'running' && (
              <Hourglass size={10} aria-hidden className="shrink-0" />
            )}
            {researchStatus(research)}
            {research.unread && (
              <span className="rounded-md bg-research px-1 text-meta font-semibold text-surface">
                new
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  )
}

function NoteRow({ card }: { card: Card }) {
  const { store, session, actions, editingId, setEditingId, notify } = useLive()
  const editing = editingId === card.id
  // Still to come back to: marked open, and nobody has settled it.
  const open = card.open_kind != null && card.settled_t_ms == null
  // The span the card was made from: its first cited segment to its last.
  const endMs = useStore(session, state => {
    let end = 0
    for (const segment of state.segments) {
      if (card.segment_ids.includes(segment.id))
        end = Math.max(end, segment.t1_ms)
    }
    return end > card.created_t_ms ? end : card.created_t_ms + UNCITED_MS
  })
  const playing = useStore(
    session,
    state =>
      state.playback.playing &&
      state.playback.tMs >= card.created_t_ms &&
      state.playback.tMs < endMs
  )
  const drag = useDraggable({ id: card.id, disabled: editing })
  const target: DropTarget = {
    type: 'card',
    cardId: card.id,
    topicId: card.topic_id,
  }
  const {
    setNodeRef: setDropRef,
    isOver,
    active,
  } = useDroppable({ id: `card:${card.id}`, data: target })
  const setRef = (element: HTMLLIElement | null) => {
    drag.setNodeRef(element)
    setDropRef(element)
  }
  // dnd-kit would make the row a button; it is a list item that can be dragged.
  const { role: _role, ...attributes } = drag.attributes
  const insertHere = isOver && active?.id !== card.id

  if (editing) {
    return (
      <li
        ref={setDropRef}
        data-card-id={card.id}
        data-kind={card.kind}
        className={cn(
          'nodrag nopan relative flex items-start gap-2 rounded-md border border-accent bg-surface px-2'
        )}
      >
        <CardEditor
          card={card}
          topicId={card.topic_id}
          onDone={() => setEditingId(null)}
        />
      </li>
    )
  }

  return (
    <li
      ref={setRef}
      data-card-id={card.id}
      data-kind={card.kind}
      className={cn(
        'group nodrag nopan fade-in relative flex cursor-grab items-start gap-2 rounded-md px-2 py-1.5',
        KIND_BLOCK[card.kind],
        drag.isDragging && 'opacity-40',
        playing && 'outline outline-1 -outline-offset-1 outline-accent'
      )}
      {...attributes}
      {...drag.listeners}
      onClick={() => actions.playSpan(card.created_t_ms, endMs)}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.target !== event.currentTarget) {
          return
        }
        event.stopPropagation()
        setEditingId(card.id)
      }}
    >
      {insertHere && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-accent"
        />
      )}
      <CardFace
        card={card}
        chip={card.kind === 'action' ? <OwnerPicker card={card} /> : undefined}
      />
      {/* When it was said, and the pencil: out of the way until the card is
          pointed at or focused. A click anywhere on the card plays it. */}
      <span className="absolute right-1 bottom-1 flex h-5 items-center gap-1 rounded-md border bg-surface pl-1.5 opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100">
        <span className="font-mono text-meta text-text-muted">
          {clock(card.created_t_ms)}
        </span>
        {open ? (
          <button
            type="button"
            aria-label="Settled"
            className="flex size-5 items-center justify-center rounded-md text-text-muted hover:bg-surface-2"
            onPointerDown={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation()
              settleCard(store, card.id)
              notify('Settled. It is off the Open list.')
            }}
          >
            <Check size={11} aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Flag as open"
            className="flex size-5 items-center justify-center rounded-md text-text-muted hover:bg-surface-2"
            onPointerDown={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation()
              // What was settled and comes up again keeps what it was.
              markOpen(store, card.id, card.open_kind ?? 'question')
              notify('Marked open. It is on the Open list until it is settled.')
            }}
          >
            <CircleQuestionMark size={11} aria-hidden />
          </button>
        )}
        <button
          type="button"
          aria-label="Research this"
          className="flex size-5 items-center justify-center rounded-md text-text-muted hover:bg-surface-2"
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            actions.research(card.text, card.topic_id)
            notify('Looking it up. The answer comes under Research.')
          }}
        >
          <Search size={11} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Edit card"
          className="flex size-5 items-center justify-center rounded-md text-text-muted hover:bg-surface-2"
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            setEditingId(card.id)
          }}
        >
          <Pencil size={11} aria-hidden />
        </button>
      </span>
    </li>
  )
}

import { markOpen, settleCard } from '@/engine/actions'
import type { OpenKind } from '@/engine/model'
import type { MapStore } from '@/engine/store'

// The `?screen=live-open` state: three cards of the fixture meeting marked
// by the host, one a blocker, one an open question, one settled since.

const MARKS: { text: string; open: OpenKind; settled?: boolean }[] = [
  {
    text: 'Dongguan minimum is 300 per colour; UDO needs 4 colours of 80',
    open: 'blocker',
  },
  {
    text: 'Ask UDO about dropping to two colours, without promising',
    open: 'question',
  },
  {
    text: 'Platform is a separate one-time line, not part of the unit price',
    open: 'question',
    settled: true,
  },
]

export function seedOpen(store: MapStore): void {
  for (const mark of MARKS) {
    const card = Object.values(store.getState().cards).find(
      row => row.text === mark.text
    )
    if (!card) continue
    markOpen(store, card.id, mark.open)
    if (mark.settled) settleCard(store, card.id)
  }
}

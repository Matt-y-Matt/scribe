import { Pause, Play, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { clock } from './format'
import type { SessionActions, SessionStore } from './session'

// What is playing, and the one button that stops it, where it cannot be
// missed. Clicking a card, a line or a search result plays it; before this,
// the only way to stop it was the small button at the far left of the
// timeline, and the end screen had none at all. It stays after a pause, so
// the same place starts it again; × puts it away. Escape pauses too.

export function NowPlaying({
  session,
  actions,
  className,
}: {
  session: SessionStore
  actions: SessionActions
  /** Where it sits on its screen. */
  className?: string
}) {
  const playback = useStore(session, state => state.playback)
  const pausedForPlayback = useStore(session, state => state.pausedForPlayback)
  const [open, setOpen] = useState(false)
  // Something started playing: the bar comes up and stays until closed.
  if (playback.playing && !open) setOpen(true)

  useEffect(() => {
    if (!playback.playing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') actions.stopPlayback()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [playback.playing, actions])

  if (!open) return null
  return (
    <div
      role="region"
      aria-label="Playback"
      className={cn(
        'z-40 flex items-center gap-2 rounded-full border border-accent bg-surface py-1 pr-1 pl-3',
        className
      )}
    >
      <span
        className={cn(
          'size-2 shrink-0 rounded-full',
          playback.playing ? 'bg-accent' : 'bg-text-muted'
        )}
        aria-hidden
      />
      <span className="text-secondary">
        {playback.playing ? 'Playing' : 'Paused'}{' '}
        <span className="font-mono tabular-nums">{clock(playback.tMs)}</span>
      </span>
      {pausedForPlayback && (
        <span className="text-meta text-text-muted">
          Recording paused while this plays
        </span>
      )}
      {playback.playing ? (
        <Button
          size="sm"
          title="Pause (Esc)"
          onClick={() => actions.stopPlayback()}
        >
          <Pause size={12} aria-hidden />
          Pause
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          title="Play on from here"
          onClick={() => actions.seekPlay(playback.tMs)}
        >
          <Play size={12} aria-hidden />
          Play
        </Button>
      )}
      <button
        type="button"
        aria-label="Close playback"
        className="flex size-6 items-center justify-center rounded-full text-text-muted hover:bg-surface-2"
        onClick={() => {
          if (playback.playing) actions.stopPlayback()
          setOpen(false)
        }}
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  )
}

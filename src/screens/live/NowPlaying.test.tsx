import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NowPlaying } from './NowPlaying'
import {
  createSessionStore,
  emptySession,
  idleActions,
  type SessionActions,
} from './session'

function show() {
  const session = createSessionStore(emptySession('m_1', 'Bench'))
  const actions: SessionActions = {
    ...idleActions,
    stopPlayback: vi.fn(),
    seekPlay: vi.fn(),
  }
  render(<NowPlaying session={session} actions={actions} />)
  const play = (playing: boolean, tMs: number) =>
    act(() => session.setState({ playback: { playing, tMs } }))
  return { session, actions, play }
}

describe('NowPlaying', () => {
  it('shows what is playing and pauses it', () => {
    const { actions, play } = show()
    expect(screen.queryByRole('region', { name: 'Playback' })).toBeNull()

    play(true, 65_000)
    expect(screen.getByRole('region', { name: 'Playback' })).toHaveTextContent(
      'Playing 00:01:05'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(actions.stopPlayback).toHaveBeenCalled()
  })

  it('stays after a pause, plays on from there, and Escape pauses', () => {
    const { actions, play } = show()
    play(true, 1_000)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(actions.stopPlayback).toHaveBeenCalledTimes(1)

    play(false, 4_000)
    expect(screen.getByRole('region', { name: 'Playback' })).toHaveTextContent(
      'Paused 00:00:04'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(actions.seekPlay).toHaveBeenCalledWith(4_000)

    fireEvent.click(screen.getByRole('button', { name: 'Close playback' }))
    expect(screen.queryByRole('region', { name: 'Playback' })).toBeNull()
  })

  it('says when the recording waits for it', () => {
    const { session, play } = show()
    act(() => session.setState({ pausedForPlayback: true }))
    play(true, 0)
    expect(screen.getByText('Recording paused while this plays')).toBeVisible()
  })
})

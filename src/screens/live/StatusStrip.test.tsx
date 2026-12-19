import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { headersOf } from '@/engine/model'
import { fixtureStore } from './fixture'
import { fixtureSession, type FixtureMode } from './fixture-session'
import { LiveHarness } from './harness'
import { HOLD_MS, StatusStrip } from './StatusStrip'

function show(mode: FixtureMode = 'recording') {
  const { session, actions } = fixtureSession({ until: 's010', mode })
  const pause = vi.fn(actions.pause)
  const resume = vi.fn(actions.resume)
  const stop = vi.fn()
  const openSettings = vi.fn()
  const focused: string[] = []
  const store = fixtureStore({ until: 's010' })
  render(
    <LiveHarness
      store={store}
      session={session}
      actions={{ ...actions, pause, resume, stop, openSettings }}
      onFocusHeader={id => focused.push(id)}
    >
      <StatusStrip />
    </LiveHarness>
  )
  return { session, store, pause, resume, stop, openSettings, focused }
}

const indicator = () => screen.getByTestId('indicator')

describe('StatusStrip', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('adds an agenda header from the "+", and shows it on the map', () => {
    const { store, focused } = show()
    const agenda = screen.getByRole('navigation', { name: 'Agenda' })
    const chips = agenda.querySelectorAll('button').length

    fireEvent.click(
      screen.getByRole('button', { name: 'Add an agenda header' })
    )
    const box = screen.getByRole('textbox', { name: 'New agenda header' })
    expect(box).toHaveFocus()
    fireEvent.change(box, { target: { value: 'Any other business' } })
    fireEvent.submit(box)

    const added = headersOf(store.getState()).find(
      header => header.title === 'Any other business'
    )
    expect(added).toMatchObject({ off_agenda: false })
    expect(focused).toEqual([added?.id])
    expect(agenda).toHaveTextContent('Any other business')
    // The box is gone, the "+" is back, and there is one more chip.
    expect(
      screen.queryByRole('textbox', { name: 'New agenda header' })
    ).toBeNull()
    expect(agenda.querySelectorAll('button')).toHaveLength(chips + 1)
    // It is the host's doing: undo takes it back.
    act(() => void store.undo())
    expect(agenda).not.toHaveTextContent('Any other business')
  })

  it('adds no header on Escape, or from an empty box', () => {
    const { store, focused } = show()
    const count = headersOf(store.getState()).length
    const open = () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Add an agenda header' })
      )
      return screen.getByRole('textbox', { name: 'New agenda header' })
    }
    let box = open()
    fireEvent.change(box, { target: { value: 'Not this' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(
      screen.queryByRole('textbox', { name: 'New agenda header' })
    ).toBeNull()

    box = open()
    fireEvent.blur(box)
    expect(
      screen.queryByRole('textbox', { name: 'New agenda header' })
    ).toBeNull()

    expect(headersOf(store.getState())).toHaveLength(count)
    expect(focused).toEqual([])
  })

  it('shows REC and the meeting clock while recording', () => {
    show()
    expect(indicator()).toHaveTextContent('REC')
    expect(indicator()).toHaveTextContent('00:01:21')
    expect(indicator()).toHaveAccessibleName('Recording. Hold to pause.')
  })

  it('pauses only after the indicator has been held for 300 ms', () => {
    const { pause } = show()
    fireEvent.pointerDown(indicator())
    act(() => vi.advanceTimersByTime(HOLD_MS - 1))
    expect(pause).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(pause).toHaveBeenCalledTimes(1)
    expect(indicator()).toHaveTextContent('PAUSED')
  })

  it('stays paused when the hold is let go', () => {
    const { resume } = show()
    fireEvent.pointerDown(indicator())
    act(() => vi.advanceTimersByTime(HOLD_MS))
    // Letting go of the button ends in a click, on a meeting now paused.
    fireEvent.pointerUp(indicator())
    fireEvent.click(indicator(), { detail: 1 })
    expect(resume).not.toHaveBeenCalled()
    expect(indicator()).toHaveTextContent('PAUSED')
    // The next click is a new one, and resumes.
    fireEvent.pointerDown(indicator())
    fireEvent.pointerUp(indicator())
    fireEvent.click(indicator(), { detail: 1 })
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('does not pause on a click or a short press', () => {
    const { pause } = show()
    fireEvent.pointerDown(indicator())
    act(() => vi.advanceTimersByTime(120))
    fireEvent.pointerUp(indicator())
    fireEvent.click(indicator(), { detail: 1 })
    act(() => vi.advanceTimersByTime(1_000))
    expect(pause).not.toHaveBeenCalled()
    expect(indicator()).toHaveTextContent('REC')
  })

  it('pauses from the keyboard, which is as deliberate as a hold', () => {
    const { pause } = show()
    // Enter or Space on a focused button arrives as a click with no pointer.
    fireEvent.click(indicator(), { detail: 0 })
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('resumes with one click when paused', () => {
    const { resume } = show('paused')
    expect(indicator()).toHaveTextContent('PAUSED')
    fireEvent.click(indicator(), { detail: 1 })
    expect(resume).toHaveBeenCalledTimes(1)
    expect(indicator()).toHaveTextContent('REC')
  })

  it('offers Stop while a meeting runs and Home once it is over', () => {
    const { stop } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(stop).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Home' })).toBeNull()
  })

  it('reads REVIEW for a finished meeting, with no pause control', () => {
    show('review')
    expect(indicator()).toHaveTextContent('REVIEW')
    expect(indicator().tagName).not.toBe('BUTTON')
    expect(screen.getByRole('button', { name: 'Home' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  })

  it('offers to find the decisions of a finished meeting, and says how far it is', () => {
    const findOutcomes = vi.fn()
    const { session, actions } = fixtureSession({
      until: 's010',
      mode: 'review',
    })
    render(
      <LiveHarness
        store={fixtureStore({ until: 's010' })}
        session={session}
        actions={{ ...actions, findOutcomes }}
        onFocusHeader={() => undefined}
      >
        <StatusStrip />
      </LiveHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Find decisions' }))
    expect(findOutcomes).toHaveBeenCalledTimes(1)

    // Waiting its turn behind the transcript clean-up, then under way.
    act(() => session.setState({ reading: { done: 0, of: 0 } }))
    expect(screen.getByText('Looking for decisions next')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Find decisions' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Rebuild notes' })).toBeDisabled()
    act(() => session.setState({ reading: { done: 2, of: 7 } }))
    expect(screen.getByText('Looking for decisions: part 3 of 7')).toBeVisible()
  })

  it('does not offer it while a meeting is running', () => {
    show()
    expect(screen.queryByRole('button', { name: 'Find decisions' })).toBeNull()
  })

  it('says NOT RECORDING when there is no microphone', () => {
    show('no-mic')
    expect(indicator()).toHaveTextContent('NOT RECORDING')
  })

  it('has a chip per agenda header that asks the map to show it', () => {
    const { focused } = show()
    const agenda = screen.getByRole('navigation', { name: 'Agenda' })
    expect(agenda).toHaveTextContent('CLA quoteSupplier delaysDesigner hire')
    fireEvent.click(screen.getByRole('button', { name: 'Supplier delays' }))
    expect(focused).toHaveLength(1)
  })

  it('always shows where the audio goes, and opens Settings', () => {
    const { openSettings } = show()
    expect(screen.getByText('local')).toBeVisible()
    expect(screen.getByRole('meter', { name: 'Room level' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(openSettings).toHaveBeenCalledWith('audio')
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelDownload } from '@/ipc'
import { BackendContext, BackendError, type Backend } from '@/lib/backend'
import {
  fixtureBackend,
  FIXTURE_ASSISTANT,
  FIXTURE_MODELS,
  type FixtureData,
} from '@/lib/fixture-backend'
import { DEFAULT_PREFS, usePrefs } from '@/lib/prefs'
import { useTheme } from '@/lib/theme'
import { Settings } from './Settings'

afterEach(() => usePrefs.setState(DEFAULT_PREFS))

function show(
  tab: 'audio' | 'speech' | 'research' | 'assistant' | 'appearance',
  data: Partial<FixtureData> = {},
  patch: Partial<Backend> = {}
) {
  const backend = { ...fixtureBackend(data), ...patch }
  const onClose = vi.fn()
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <BackendContext value={backend}>
        <Settings tab={tab} onTab={() => undefined} onClose={onClose} />
      </BackendContext>
    </QueryClientProvider>
  )
  return { onClose }
}

describe('Settings, Audio', () => {
  it('lists the microphones and remembers the one chosen', async () => {
    show('audio')
    const select = await screen.findByRole('combobox')
    expect(select).toHaveTextContent('Default (Microphone (USB Audio Device))')
    fireEvent.change(select, { target: { value: 'Headset (Jabra Evolve2)' } })
    expect(usePrefs.getState().microphone).toBe('Headset (Jabra Evolve2)')
    fireEvent.change(select, { target: { value: '' } })
    expect(usePrefs.getState().microphone).toBeNull()
  })

  it('turns system audio on and off', async () => {
    show('audio')
    const box = await screen.findByRole('checkbox', {
      name: /Also record what this PC plays/,
    })
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    expect(usePrefs.getState().loopback).toBe(true)
  })

  it('keeps the name the host gives, for the microphone on a call', async () => {
    show('audio')
    const field = await screen.findByRole('textbox', { name: /Your name/ })
    expect(field).toHaveValue('')
    fireEvent.change(field, { target: { value: 'Matt' } })
    expect(usePrefs.getState().myName).toBe('Matt')
  })

  it('leaves the second reading off until it is asked for', async () => {
    show('audio')
    const box = await screen.findByRole('checkbox', {
      name: /Look for decisions and who owes what/,
    })
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    expect(usePrefs.getState().secondReading).toBe(true)
  })

  it('says so when the PC has no microphone', async () => {
    show('audio', {
      devices: { microphones: [], default_microphone: null },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No microphone found.'
    )
  })

  it('closes on Escape', async () => {
    const { onClose } = show('audio')
    await screen.findByRole('combobox')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Settings, Appearance', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme')
    useTheme.setState({ preference: 'system' })
  })

  it('follows Windows until told otherwise, and changes at once', () => {
    show('appearance')
    expect(screen.getByRole('radio', { name: /Same as Windows/ })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: /^Dark/ }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(screen.getByRole('radio', { name: /^Dark/ })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: /^Light/ }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')

    fireEvent.click(screen.getByRole('radio', { name: /Same as Windows/ }))
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('shows the choice that was saved', () => {
    useTheme.setState({ preference: 'light' })
    show('appearance')
    expect(screen.getByRole('radio', { name: /^Light/ })).toBeChecked()
  })
})

describe('Settings, Research', () => {
  it('says what leaves the PC and where a key comes from', async () => {
    show('research')
    expect(
      await screen.findByRole('region', { name: 'What leaves this PC' })
    ).toHaveTextContent(
      'The question, as you typed it or as the card reads, and only when you ask.'
    )
    expect(screen.getByLabelText('Where to make a key')).toHaveTextContent(
      'https://ollama.com/settings/keys'
    )
    expect(screen.getByRole('button', { name: 'Save key' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Try a search' })).toBeNull()
  })

  it('saves a pasted key, never shows it again, and can remove it', async () => {
    const setSearchKey = vi.fn(async (key: string | null) => ({
      has_key: key !== null,
    }))
    show('research', {}, { setSearchKey })
    const box = await screen.findByPlaceholderText('Paste the key')
    expect(box).toHaveAttribute('type', 'password')
    fireEvent.change(box, { target: { value: '  abc.def  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))

    expect(await screen.findByText('A key is saved on this PC.')).toBeVisible()
    expect(setSearchKey).toHaveBeenCalledWith('abc.def')
    expect(screen.queryByPlaceholderText('Paste the key')).toBeNull()
    expect(document.body).not.toHaveTextContent('abc.def')

    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
    expect(await screen.findByPlaceholderText('Paste the key')).toHaveValue('')
    expect(setSearchKey).toHaveBeenLastCalledWith(null)
  })

  it('tries a search with words that are not the user’s', async () => {
    const webSearch = vi.fn(async () => [
      { title: 'A', url: 'https://a.example', content: 'a' },
      { title: 'B', url: 'https://b.example', content: 'b' },
    ])
    show('research', { searchKey: true }, { webSearch })
    fireEvent.click(await screen.findByRole('button', { name: 'Try a search' }))
    expect(await screen.findByText(/It works/)).toHaveTextContent(
      'came back with 2 pages'
    )
    expect(webSearch).toHaveBeenCalledWith('what day is it today')
  })

  it('says why a search did not work', async () => {
    show(
      'research',
      { searchKey: true },
      {
        webSearch: async () => {
          throw new BackendError({ kind: 'search_refused' })
        },
      }
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Try a search' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ollama refused the key. Copy it again from ollama.com/settings/keys.'
    )
  })
})

describe('Settings, Assistant', () => {
  it('shows nothing to set up until the switch is on, then how to connect', async () => {
    show('assistant')
    const box = await screen.findByRole('checkbox', {
      name: /Let my assistant read my meetings and add tasks/,
    })
    expect(box).not.toBeChecked()
    expect(screen.getByText(/leave this PC/)).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Claude Desktop' })).toBeNull()

    fireEvent.click(box)
    const claude = await screen.findByRole('region', { name: 'Claude Desktop' })
    expect(box).toBeChecked()
    expect(screen.getByLabelText('Command for Claude Code')).toHaveTextContent(
      'claude mcp add --scope user scribe -- "C:\\Program Files\\Scribe\\scribe-mcp.exe"'
    )
    expect(screen.getByLabelText('The program to start')).toHaveTextContent(
      'C:\\Program Files\\Scribe\\scribe-mcp.exe'
    )

    fireEvent.click(
      within(claude).getByRole('button', { name: 'Add Scribe to Claude' })
    )
    expect(await within(claude).findByRole('status')).toHaveTextContent(
      'Quit Claude completely'
    )
    expect(within(claude).queryByRole('button')).toBeNull()
  })

  it('shuts the assistant out again', async () => {
    const setAssistantAccess = vi.fn(async (enabled: boolean) => ({
      ...FIXTURE_ASSISTANT,
      enabled,
    }))
    show(
      'assistant',
      { assistant: { ...FIXTURE_ASSISTANT, enabled: true } },
      { setAssistantAccess }
    )
    const box = await screen.findByRole('checkbox')
    expect(box).toBeChecked()
    fireEvent.click(box)
    await vi.waitFor(() => expect(box).not.toBeChecked())
    expect(setAssistantAccess).toHaveBeenCalledWith(false)
    expect(screen.queryByRole('region', { name: 'Claude Code' })).toBeNull()
  })

  it('says so when Claude Desktop is not on this PC, or its file is not ours to read', async () => {
    show('assistant', {
      assistant: {
        ...FIXTURE_ASSISTANT,
        enabled: true,
        claude_desktop: 'not_installed',
      },
    })
    const claude = await screen.findByRole('region', { name: 'Claude Desktop' })
    expect(claude).toHaveTextContent('Claude Desktop was not found on this PC.')
    expect(within(claude).queryByRole('button')).toBeNull()
  })

  it('leaves Claude’s settings alone when they cannot be changed', async () => {
    show(
      'assistant',
      { assistant: { ...FIXTURE_ASSISTANT, enabled: true } },
      {
        addToClaudeDesktop: async () => {
          throw new BackendError({ kind: 'storage', detail: 'not valid JSON' })
        },
      }
    )
    const claude = await screen.findByRole('region', { name: 'Claude Desktop' })
    fireEvent.click(
      within(claude).getByRole('button', { name: 'Add Scribe to Claude' })
    )
    expect(await within(claude).findByRole('alert')).toHaveTextContent(
      'It was left as it is.'
    )
  })

  it('says so when the program for assistants is missing', async () => {
    show('assistant', {
      assistant: { ...FIXTURE_ASSISTANT, enabled: true, server_path: null },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('scribe-mcp.exe')
    expect(screen.queryByRole('region', { name: 'Claude Desktop' })).toBeNull()
  })
})

describe('Settings, Speech', () => {
  it('shows each model with its size and licence, and which are installed', async () => {
    show('speech')
    const live = await screen.findByRole('list', { name: 'Live transcription' })
    const rows = within(live).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Parakeet-TDT 0.6B v3')
    expect(rows[0]).toHaveTextContent('671 MB · CC-BY-4.0')
    expect(rows[0]).toHaveTextContent('Installed')
    expect(rows[1]).toHaveTextContent('1037 MB · MIT')
    // A model that is not on disk cannot be chosen.
    expect(
      screen.getByRole('radio', { name: 'Use Whisper large-v3-turbo' })
    ).toBeDisabled()
  })

  it('offers the clean-up model on its own, not as a live choice', async () => {
    show('speech')
    const cleanup = await screen.findByRole('list', { name: 'Clean-up' })
    expect(within(cleanup).getByRole('listitem')).toHaveTextContent(
      'Qwen3-ASR 0.6B'
    )
    expect(within(cleanup).queryByRole('radio')).toBeNull()
    expect(
      within(cleanup).getByRole('button', { name: 'Download' })
    ).toBeVisible()
  })

  it('starts a download, shows its progress, and can cancel it', async () => {
    let announce: (event: ModelDownload) => void = () => undefined
    const downloadModel = vi.fn(async () => undefined)
    const cancelDownload = vi.fn(async () => undefined)
    show(
      'speech',
      {},
      {
        downloadModel,
        cancelDownload,
        onModelDownload: listener => {
          announce = listener
          return () => undefined
        },
      }
    )
    const live = await screen.findByRole('list', { name: 'Live transcription' })
    fireEvent.click(within(live).getByRole('button', { name: 'Download' }))
    expect(downloadModel).toHaveBeenCalledWith('whisper-large-v3-turbo-int8')

    const event = {
      model_id: 'whisper-large-v3-turbo-int8',
      bytes: 518_306_895,
      total: 1_036_613_791,
      done: false,
      error: null,
    }
    act(() => announce(event))
    const bar = await screen.findByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '50')
    expect(screen.getByText('518 MB / 1037 MB')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(cancelDownload).toHaveBeenCalledWith('whisper-large-v3-turbo-int8')

    // Cancelled: what arrived is kept, and the button offers to carry on.
    act(() =>
      announce({ ...event, done: true, error: 'the download was cancelled' })
    )
    expect(
      await screen.findByRole('button', { name: 'Try again' })
    ).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('What arrived is kept')
  })

  it('says a meeting is still recorded when no model is installed', async () => {
    show('speech', {
      models: FIXTURE_MODELS.map(model => ({ ...model, installed: false })),
    })
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Without a model a meeting is still recorded, with no transcript.'
    )
  })
})

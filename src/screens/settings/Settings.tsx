import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Sheet } from '@/components/Sheet'
import { Button } from '@/components/ui/button'
import type { AssistantAccess, ModelDownload, ModelInfo } from '@/ipc'
import type { SettingsTab } from '@/lib/app-state'
import { reasonOf, useBackend } from '@/lib/backend'
import { logger } from '@/lib/logger'
import { usePrefs } from '@/lib/prefs'
import { setThemePreference, useTheme, type ThemePreference } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { CopyButton } from '../end/CopyButton'

// Settings, UI_SPEC §3.5, with the two tabs M2 needs, Audio and Speech,
// Research for the web search key (PRD F7, DECISIONS 2026-12-16), Assistant for letting Claude and the like read the meetings (the MCP
// server, DECISIONS 2026-11-27), and Appearance for the light/dark switch of
// §1. The other tabs (AI, Scribe, Sending, Privacy, About) arrive with what
// they set.

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'audio', label: 'Audio' },
  { id: 'speech', label: 'Speech' },
  { id: 'research', label: 'Research' },
  { id: 'assistant', label: 'Assistant' },
  { id: 'appearance', label: 'Appearance' },
]

const THEMES: { id: ThemePreference; label: string; note: string }[] = [
  {
    id: 'system',
    label: 'Same as Windows',
    note: 'Follows the light or dark mode Windows is in.',
  },
  { id: 'light', label: 'Light', note: 'Always light.' },
  { id: 'dark', label: 'Dark', note: 'Always dark.' },
]

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`

function Audio() {
  const backend = useBackend()
  const microphone = usePrefs(prefs => prefs.microphone)
  const loopback = usePrefs(prefs => prefs.loopback)
  const secondReading = usePrefs(prefs => prefs.secondReading)
  const myName = usePrefs(prefs => prefs.myName)
  const change = usePrefs(prefs => prefs.change)
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => backend.listDevices(),
    staleTime: 0,
  })

  if (devices.isPending) {
    return <p className="text-body text-text-muted">Looking for microphones…</p>
  }
  if (devices.isError) {
    return (
      <p role="alert" className="text-body">
        The audio devices could not be listed.
      </p>
    )
  }
  const { microphones, default_microphone } = devices.data
  // A saved microphone that is unplugged falls back to the default.
  const chosen =
    microphone !== null && microphones.includes(microphone) ? microphone : ''

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1">
        <span className="text-secondary font-semibold">Microphone</span>
        {microphones.length === 0 ? (
          <span role="alert" className="text-body">
            No microphone found. Plug one in and open this tab again.
          </span>
        ) : (
          <select
            value={chosen}
            onChange={event =>
              change({ microphone: event.target.value || null })
            }
            className="h-7 rounded-md border bg-surface px-2 text-body outline-none focus:border-accent"
          >
            <option value="">
              Default{default_microphone ? ` (${default_microphone})` : ''}
            </option>
            {microphones.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
      </label>

      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={loopback}
          onChange={event => change({ loopback: event.target.checked })}
          className="mt-0.5 size-3.5 accent-accent"
        />
        <span>
          <span className="block text-body">
            Also record what this PC plays
          </span>
          <span className="block text-meta text-text-muted">
            For online calls: the other side is transcribed as “System audio”.
            Use headphones if you can: from speakers, some of the call can reach
            the microphone and show up a second time as “Room”.
          </span>
        </span>
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-secondary font-semibold">Your name</span>
        <input
          type="text"
          value={myName}
          autoComplete="off"
          spellCheck={false}
          maxLength={40}
          onChange={event => change({ myName: event.target.value })}
          className="h-7 rounded-md border bg-surface px-2 text-body outline-none focus:border-accent"
        />
        <span className="text-meta text-text-muted">
          On a call, what the microphone hears is taken to be you, so a task you
          take on gets your name even when the meeting lists nobody. Write it
          the way you are called in your meetings. In a room it changes nothing:
          more than one person is behind that microphone.
        </span>
      </label>

      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={secondReading}
          onChange={event => change({ secondReading: event.target.checked })}
          className="mt-0.5 size-3.5 accent-accent"
        />
        <span>
          <span className="block text-body">
            Look for decisions and who owes what
          </span>
          <span className="block text-meta text-text-muted">
            A trial. After Stop, the larger model on this PC reads the whole
            meeting again and adds decision and action cards to the map, with an
            owner where one was named. It takes a few minutes and the written
            summary waits for it. Check its cards: it gets some wrong. In a
            finished meeting, &ldquo;Find decisions&rdquo; does the same.
          </span>
        </span>
      </label>
      <p className="text-meta text-text-muted">
        Changes apply to the next meeting you start.
      </p>
    </div>
  )
}

function ModelRow({
  model,
  download,
  selected,
  onSelect,
}: {
  model: ModelInfo
  download: ModelDownload | undefined
  selected: boolean
  /** Null for a model that is not chosen: it is used whenever installed. */
  onSelect: (() => void) | null
}) {
  const backend = useBackend()
  const running = (download && !download.done) || model.downloading
  const share =
    download && download.total > 0 ? download.bytes / download.total : 0

  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-start gap-3">
        {onSelect && (
          <input
            type="radio"
            name="speech-model"
            aria-label={`Use ${model.title}`}
            checked={selected}
            disabled={!model.installed}
            onChange={onSelect}
            className="mt-1 size-3.5 accent-accent"
          />
        )}
        <div className="min-w-0 flex-1">
          <h3 className="text-body font-semibold">{model.title}</h3>
          <p className="text-secondary text-text-muted">{model.languages}</p>
          <p className="font-mono text-meta text-text-muted">
            {megabytes(model.bytes)} · {model.licence}
          </p>
        </div>
        {model.installed ? (
          <span className="text-secondary text-text-muted">Installed</span>
        ) : running ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void backend.cancelDownload(model.id)}
          >
            Cancel
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void backend.downloadModel(model.id)}
          >
            {download?.error ? 'Try again' : 'Download'}
          </Button>
        )}
      </div>
      {running && (
        <div className="flex items-center gap-2">
          <div
            role="progressbar"
            aria-label={`Downloading ${model.title}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            className="h-1 flex-1 overflow-hidden rounded-full bg-surface-2"
          >
            <div
              className="h-full bg-accent"
              style={{ width: `${share * 100}%` }}
            />
          </div>
          <span className="font-mono text-meta text-text-muted">
            {megabytes(download?.bytes ?? 0)} / {megabytes(model.bytes)}
          </span>
        </div>
      )}
      {!running && download?.error && (
        <p role="alert" className="text-secondary">
          The download stopped. What arrived is kept; Try again carries on from
          there.
        </p>
      )}
    </li>
  )
}

function Speech() {
  const backend = useBackend()
  const queryClient = useQueryClient()
  const modelId = usePrefs(prefs => prefs.modelId)
  const change = usePrefs(prefs => prefs.change)
  const models = useQuery({
    queryKey: ['models'],
    queryFn: () => backend.listModels(),
    staleTime: 0,
  })
  const [downloads, setDownloads] = useState<Record<string, ModelDownload>>({})

  useEffect(
    () =>
      backend.onModelDownload(event => {
        setDownloads(known => ({ ...known, [event.model_id]: event }))
        // Installed, cancelled or failed: ask what is on disk now.
        if (event.done) {
          void queryClient.invalidateQueries({ queryKey: ['models'] })
        }
      }),
    [backend, queryClient]
  )

  if (models.isPending) {
    return <p className="text-body text-text-muted">Looking for models…</p>
  }
  if (models.isError) {
    return (
      <p role="alert" className="text-body">
        The speech models could not be listed.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-body">
        Speech is transcribed on this PC. A model is downloaded once from
        Hugging Face and checked before it is used.
      </p>
      <ul aria-label="Live transcription" className="flex flex-col gap-2">
        {models.data
          .filter(model => model.live)
          .map(model => (
            <ModelRow
              key={model.id}
              model={model}
              download={downloads[model.id]}
              selected={model.id === modelId}
              onSelect={() => change({ modelId: model.id })}
            />
          ))}
      </ul>
      {models.data.some(model => !model.live) && (
        <>
          <h3 className="text-secondary font-semibold">
            Clean-up after the meeting
          </h3>
          <p className="text-secondary text-text-muted">
            Too slow to keep up live, but it hears whole sentences better. Once
            installed, it goes over every meeting&rsquo;s transcript after Stop,
            which takes several minutes; the live text is kept where it does
            better.
          </p>
          <ul aria-label="Clean-up" className="flex flex-col gap-2">
            {models.data
              .filter(model => !model.live)
              .map(model => (
                <ModelRow
                  key={model.id}
                  model={model}
                  download={downloads[model.id]}
                  selected={false}
                  onSelect={null}
                />
              ))}
          </ul>
        </>
      )}
      {models.data
        .filter(model => model.live)
        .every(model => !model.installed) && (
        <p role="status" className="text-secondary text-text-muted">
          Without a model a meeting is still recorded, with no transcript.
        </p>
      )}
    </div>
  )
}

const ASK =
  'Use Scribe. Read my last meeting with Sam. Prepare what I need to say to Sam next and what the KPI should be, then add the tasks.'

/** A line to copy: a command, a path, a question. */
function Copyable({ text, label }: { text: string; label: string }) {
  return (
    <div className="flex items-start gap-2">
      <code
        aria-label={label}
        className="min-w-0 flex-1 rounded-md border bg-surface-2 px-2 py-1 font-mono text-meta break-all select-all"
      >
        {text}
      </code>
      <CopyButton text={text} />
    </div>
  )
}

function Assistant() {
  const backend = useBackend()
  const queryClient = useQueryClient()
  const access = useQuery({
    queryKey: ['assistant-access'],
    queryFn: () => backend.assistantAccess(),
    staleTime: 0,
  })
  const keep = (next: AssistantAccess) =>
    queryClient.setQueryData(['assistant-access'], next)
  const allow = useMutation({
    mutationFn: (enabled: boolean) => backend.setAssistantAccess(enabled),
    onSuccess: keep,
    retry: false,
  })
  const add = useMutation({
    mutationFn: () => backend.addToClaudeDesktop(),
    onSuccess: keep,
    retry: false,
  })

  if (access.isPending) {
    return <p className="text-body text-text-muted">Looking…</p>
  }
  if (access.isError) {
    return (
      <p role="alert" className="text-body">
        Scribe could not check its assistant settings.
      </p>
    )
  }
  const { enabled, server_path, claude_desktop } = access.data

  return (
    <div className="flex flex-col gap-4">
      <p className="text-body">
        Ask an AI assistant you already use about your meetings: what to say to
        someone next, what a number should be, which tasks to add. It runs in
        the assistant&rsquo;s own app, on your subscription; Scribe hands it the
        meetings it asks for and keeps the tasks it adds.
      </p>

      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={enabled}
          disabled={allow.isPending}
          onChange={event => allow.mutate(event.target.checked)}
          className="mt-0.5 size-3.5 accent-accent"
        />
        <span>
          <span className="block text-body">
            Let my assistant read my meetings and add tasks
          </span>
          <span className="block text-meta text-text-muted">
            On, the summaries and transcripts it asks for leave this PC and go
            to the company that runs the assistant. Off, Scribe refuses it and
            nothing leaves.
          </span>
        </span>
      </label>
      {allow.isError && (
        <p role="alert" className="text-secondary">
          That could not be saved. Try again.
        </p>
      )}

      {enabled && server_path === null && (
        <p role="alert" className="text-body">
          The program an assistant talks to (scribe-mcp.exe) is not beside
          Scribe. Install Scribe again to put it back.
        </p>
      )}

      {enabled && server_path !== null && (
        <>
          <section
            aria-label="Claude Desktop"
            className="flex flex-col gap-2 rounded-md border p-3"
          >
            <h3 className="text-body font-semibold">Claude Desktop</h3>
            {claude_desktop === 'not_installed' ? (
              <p className="text-secondary text-text-muted">
                Claude Desktop was not found on this PC.
              </p>
            ) : claude_desktop === 'added' ? (
              <p role="status" className="text-secondary">
                Scribe is in Claude&rsquo;s settings. Quit Claude completely
                (right-click its icon by the clock, Quit) and open it again;
                Scribe is then among its tools.
              </p>
            ) : (
              <div className="flex items-center gap-3">
                <Button
                  variant="outline"
                  disabled={add.isPending}
                  onClick={() => add.mutate()}
                >
                  Add Scribe to Claude
                </Button>
                <span className="text-meta text-text-muted">
                  Adds one entry to Claude&rsquo;s settings file and changes
                  nothing else in it.
                </span>
              </div>
            )}
            {add.isError && (
              <p role="alert" className="text-secondary">
                {reasonOf(add.error) === 'storage'
                  ? 'Claude’s settings file could not be changed. It was left as it is.'
                  : 'Scribe could not be added to Claude.'}
              </p>
            )}
          </section>

          <section
            aria-label="Claude Code"
            className="flex flex-col gap-2 rounded-md border p-3"
          >
            <h3 className="text-body font-semibold">Claude Code</h3>
            <p className="text-secondary text-text-muted">
              Run this once in a terminal.
            </p>
            <Copyable
              label="Command for Claude Code"
              text={`claude mcp add --scope user scribe -- "${server_path}"`}
            />
          </section>

          <section
            aria-label="Other assistants"
            className="flex flex-col gap-2 rounded-md border p-3"
          >
            <h3 className="text-body font-semibold">Other assistants</h3>
            <p className="text-secondary text-text-muted">
              Codex, Cursor and others that can start an MCP server on this PC:
              give them this program as the command, with no arguments. The
              ChatGPT app cannot start a program here, so it cannot use Scribe
              yet.
            </p>
            <Copyable label="The program to start" text={server_path} />
          </section>

          <section aria-label="Then ask" className="flex flex-col gap-2">
            <h3 className="text-secondary font-semibold">Then ask, for one</h3>
            <Copyable label="A question to try" text={ASK} />
            <p className="text-meta text-text-muted">
              Tasks the assistant adds show on Home under what is owed, and on
              the meeting under &ldquo;Follow-up&rdquo;.
            </p>
          </section>
        </>
      )}
    </div>
  )
}

const SEARCH_FAILED: Record<string, string> = {
  no_search_key: 'No key is saved.',
  search_refused:
    'Ollama refused the key. Copy it again from ollama.com/settings/keys.',
  search_limit:
    'Ollama says this key has used up its searches for now. Try again later.',
  search_offline: 'Ollama could not be reached. Check the internet connection.',
}

/** The words the test search sends: nothing of the user's. */
const TEST_QUERY = 'what day is it today'

function Research() {
  const backend = useBackend()
  const queryClient = useQueryClient()
  const [typed, setTyped] = useState('')
  const settings = useQuery({
    queryKey: ['research-settings'],
    queryFn: () => backend.researchSettings(),
    staleTime: 0,
  })
  const test = useMutation({
    mutationFn: () => backend.webSearch(TEST_QUERY),
    retry: false,
  })
  const save = useMutation({
    mutationFn: (key: string | null) => backend.setSearchKey(key),
    onSuccess: next => {
      queryClient.setQueryData(['research-settings'], next)
      setTyped('')
      test.reset()
    },
    retry: false,
  })

  if (settings.isPending) {
    return <p className="text-body text-text-muted">Looking…</p>
  }
  if (settings.isError) {
    return (
      <p role="alert" className="text-body">
        Scribe could not check its research settings.
      </p>
    )
  }
  const { has_key } = settings.data

  return (
    <div className="flex flex-col gap-4">
      <p className="text-body">
        Have something checked without stopping the meeting. Type the question
        under Research on the meeting screen, or press the magnifier on a card.
        A card marks where it came up, the meeting carries on, and the answer
        arrives beside the transcript with the pages it came from.
      </p>

      <section
        aria-label="What leaves this PC"
        className="flex flex-col gap-1 rounded-md border p-3"
      >
        <h3 className="text-body font-semibold">What leaves this PC</h3>
        <p className="text-secondary text-text-muted">
          The question, as you typed it or as the card reads, and only when you
          ask. It goes to Ollama&rsquo;s web search. The pages it finds come
          back here and the model on this PC writes the answer. No transcript
          and no audio is sent.
        </p>
      </section>

      <section
        aria-label="Web search key"
        className="flex flex-col gap-2 rounded-md border p-3"
      >
        <h3 className="text-body font-semibold">Web search key</h3>
        {has_key ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="min-w-0 flex-1 text-secondary">
              A key is saved on this PC.
            </p>
            <Button
              variant="outline"
              disabled={test.isPending}
              onClick={() => test.mutate()}
            >
              {test.isPending ? 'Searching…' : 'Try a search'}
            </Button>
            <Button
              variant="outline"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              Remove key
            </Button>
          </div>
        ) : (
          <>
            <p className="text-secondary text-text-muted">
              Sign in at ollama.com, open Settings, then Keys, and make a key.
              Ollama says a free account includes searches; it does not publish
              how many.
            </p>
            <Copyable
              label="Where to make a key"
              text="https://ollama.com/settings/keys"
            />
            <form
              className="flex items-center gap-2"
              onSubmit={event => {
                event.preventDefault()
                if (typed.trim() !== '') save.mutate(typed.trim())
              }}
            >
              <input
                type="password"
                aria-label="Web search key"
                placeholder="Paste the key"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={event => setTyped(event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border bg-surface px-2 font-mono text-secondary"
              />
              <Button
                type="submit"
                disabled={typed.trim() === '' || save.isPending}
              >
                Save key
              </Button>
            </form>
          </>
        )}
        {save.isError && (
          <p role="alert" className="text-secondary">
            That could not be saved. Try again.
          </p>
        )}
        {has_key && test.isSuccess && (
          <p role="status" className="text-secondary">
            It works: the search for &ldquo;{TEST_QUERY}&rdquo; came back with{' '}
            {test.data.length} {test.data.length === 1 ? 'page' : 'pages'}.
          </p>
        )}
        {has_key && test.isError && (
          <p role="alert" className="text-secondary">
            {SEARCH_FAILED[reasonOf(test.error) ?? ''] ??
              'The search failed. Try again in a moment.'}
          </p>
        )}
        <p className="text-meta text-text-muted">
          The key is kept in Scribe&rsquo;s database on this PC and is sent to
          Ollama with each search, nowhere else.
        </p>
      </section>
    </div>
  )
}

function Appearance() {
  const preference = useTheme(theme => theme.preference)
  const choose = (next: ThemePreference) => {
    setThemePreference(next).catch((error: unknown) =>
      logger.warn('The theme was changed but could not be saved', {
        error: String(error),
      })
    )
  }

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-secondary font-semibold">Theme</legend>
      {THEMES.map(({ id, label, note }) => (
        <label key={id} className="flex items-start gap-2">
          <input
            type="radio"
            name="theme"
            checked={preference === id}
            onChange={() => choose(id)}
            className="mt-0.5 size-3.5 accent-accent"
          />
          <span>
            <span className="block text-body">{label}</span>
            <span className="block text-meta text-text-muted">{note}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

export function Settings({
  tab,
  onTab,
  onClose,
}: {
  tab: SettingsTab
  onTab: (tab: SettingsTab) => void
  onClose: () => void
}) {
  return (
    <Sheet title="Settings" onClose={onClose}>
      <div
        role="tablist"
        aria-label="Settings"
        className="flex gap-1 border-b px-3 pt-2"
      >
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cn(
              '-mb-px h-8 border-b-2 px-2 text-body',
              tab === id
                ? 'border-accent font-semibold'
                : 'border-transparent text-text-muted'
            )}
            onClick={() => onTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="p-4">
        {tab === 'audio' ? (
          <Audio />
        ) : tab === 'speech' ? (
          <Speech />
        ) : tab === 'research' ? (
          <Research />
        ) : tab === 'assistant' ? (
          <Assistant />
        ) : (
          <Appearance />
        )}
      </div>
    </Sheet>
  )
}

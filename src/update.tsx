// A newer scheda, on screen: the settings' section about it, the mark in the
// status bar, and the dialog that says what it brings and puts it in place.
//
// The screens are the line's - dowel's UpdateStatus, UpdateChannel,
// ChannelDialog and UpdateDialog, with their words and their rules - written in
// scheda's own CSS, as every other part of the window is (ADR 0010).
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  bringUpdate,
  installUpdate,
  onUpdateProgress,
  updateOffer,
  type Channel,
  type UpdateOffer,
  type UpdateProgress,
  type UpdateStanding,
} from './core'
import { ReleaseNotes } from './release-notes'
import { said, updates } from './updates'

// In the language the window is in, whatever the system's.
const TIME = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const DAY = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long' })
const DAY_OF_A_YEAR = new Intl.DateTimeFormat('en', { dateStyle: 'long' })

/** When the releases last answered: `today at 09:12`. */
export function when(answered: number, now: Date = new Date()): string {
  const at = new Date(answered * 1000)
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  // Rounded, because a day the clocks change in has 23 hours or 25.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000)
  if (days === 0) return `today at ${TIME.format(at)}`
  if (days === 1) return `yesterday at ${TIME.format(at)}`
  const day = (at.getFullYear() === now.getFullYear() ? DAY : DAY_OF_A_YEAR).format(at)
  return `on ${day} at ${TIME.format(at)}`
}

/** The day a version came out, `2027-01-14`, as it is read. The changelog says
 *  a day and not a moment, so it is the same day everywhere. */
function dayOf(released: string): string {
  const at = new Date(`${released}T00:00:00`)
  return Number.isNaN(at.getTime()) ? released : DAY_OF_A_YEAR.format(at)
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

function useUpdates() {
  return useSyncExternalStore(updates.subscribe, updates.current)
}

/** Keeps the keyboard in a window over the text for as long as it is there.
 *
 *  It takes the focus itself, not its first button: an `Enter` that was on its
 *  way into the note must not be the one that answers. `Escape` is heard before
 *  the window under it hears it. */
function useOverText(panel: RefObject<HTMLDivElement | null>, onEscape: () => void) {
  const escape = useRef(onEscape)
  useEffect(() => {
    escape.current = onEscape
  })
  useEffect(() => {
    const before = document.activeElement
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        escape.current()
        return
      }
      if (event.key !== 'Tab' || !panel.current) return
      const stops = [...panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')]
      const at = stops.indexOf(document.activeElement as HTMLElement)
      const next = at === -1 ? (event.shiftKey ? stops.length - 1 : 0) : at + (event.shiftKey ? -1 : 1)
      event.preventDefault()
      stops[(next + stops.length) % stops.length]?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [panel])
}

// -------------------------------------------------------------- the mark --

/** In the status bar, once a newer version is known of: its number, and the way
 *  to what it brings. Nothing blinks and nothing is over the text. */
export function UpdateMark({ onOpen }: { onOpen: () => void }) {
  const newer = useUpdates().standing?.newer
  if (newer == null) return null
  return (
    <button type="button" className="status-update" title={`What is new in scheda ${newer}`} onClick={onOpen}>
      ↑ {newer}
    </button>
  )
}

// --------------------------------------------------------- the settings --

type State = 'checking' | 'latest' | 'newer' | 'unknown'

const SIGNS: Record<State, ReactNode> = {
  checking: <path d="M12 6v6l4 2" />,
  latest: <path d="m9 12 2 2 4-4" />,
  newer: <path d="m16 12-4-4-4 4M12 16V8" />,
  unknown: <path d="M12 8v4M12 16h.01" />,
}

function Sign({ state }: { state: State }) {
  return (
    <svg className={`update-sign update-sign--${state}`} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      {SIGNS[state]}
    </svg>
  )
}

/** Where this version stands. A look that got no answer is not "this is the
 *  latest": said to somebody three versions behind, it tells them to stop
 *  looking. */
function stateOf(standing: UpdateStanding, asking: boolean, problem: string | null): [State, ReactNode] {
  if (asking) return ['checking', 'Asking what is out…']
  if (problem !== null) return ['unknown', problem]
  if (standing.newer !== null) {
    return [
      'newer',
      <>
        Version <span className="update-number">{standing.newer}</span> is out.
      </>,
    ]
  }
  if (standing.answered === null) return ['unknown', 'Not checked yet.']
  return ['latest', 'This is the latest version.']
}

const CHANNELS: { value: Channel; title: string; hint: string }[] = [
  { value: 'stable', title: 'Stable', hint: 'Finished versions only.' },
  {
    value: 'alpha',
    title: 'Alpha',
    hint: 'Early builds of the next major version, and finished ones when they are newer. Rough at times.',
  },
]

export function UpdatesSection({ asked, onOpen }: { asked: boolean; onOpen: () => void }) {
  const { standing, asking, problem } = useUpdates()
  const [question, setQuestion] = useState(false)
  const section = useRef<HTMLElement>(null)

  useEffect(() => {
    void updates.load().catch(() => {})
    // Opened to be asked: by the command, or by whoever looks for the answer.
    if (!asked) return
    section.current?.scrollIntoView?.({ block: 'start' })
    void updates.look()
  }, [asked])

  if (standing === null) return null
  const [state, words] = stateOf(standing, asking, problem)

  return (
    <section className="settings-section" ref={section}>
      <h3>Updates</h3>
      <div className="update-standing">
        <p className="update-version">
          scheda <span>{standing.version}</span>
        </p>
        <p className="update-state" role="status">
          <Sign state={state} />
          <span>{words}</span>
        </p>
        {standing.answered !== null && (
          <p className="settings-hint">
            {problem === null ? 'Checked' : 'Last answered'} {when(standing.answered)}.
          </p>
        )}
        <div className="update-buttons">
          {standing.newer !== null && (
            <button type="button" className="settings-button update-go" onClick={onOpen}>
              What is new in {standing.newer}
            </button>
          )}
          <button type="button" className="settings-button" disabled={asking} onClick={() => void updates.look()}>
            Check for updates
          </button>
        </div>
      </div>
      <div className="update-channels" role="radiogroup" aria-label="Update channel">
        {CHANNELS.map(({ value, title, hint }) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={standing.channel === value}
            className={'update-channel' + (standing.channel === value ? ' update-channel--on' : '')}
            onClick={() => {
              if (standing.channel === value) return
              if (value === 'alpha') setQuestion(true)
              else void updates.follow(value).catch(() => {})
            }}
          >
            <span>{title}</span>
            <span className="settings-hint">{hint}</span>
          </button>
        ))}
      </div>
      {standing.early && standing.channel === 'stable' && (
        <p className="settings-note">
          This is an early build. The first finished version after it will be offered here; to go back to the one before,
          install it with the command from the documentation.
        </p>
      )}
      <div className="settings-row">
        <div className="settings-label">
          <span>Look for a new version once a day</span>
          <span className="settings-hint">
            Asks github.com for the number of the newest release. Nothing is sent about you or your notes.
          </span>
        </div>
        <div className="settings-control">
          <button
            type="button"
            role="switch"
            aria-checked={standing.daily}
            aria-label="Look for a new version once a day"
            className={'settings-switch' + (standing.daily ? ' settings-switch--on' : '')}
            onClick={() => void updates.daily(!standing.daily).catch(() => {})}
          >
            <span className="settings-switch-knob" />
          </button>
        </div>
      </div>
      <p className="settings-note">A new version is put in only when you press the button.</p>
      {question && (
        <AlphaQuestion
          onClose={() => setQuestion(false)}
          onGo={() => {
            setQuestion(false)
            void updates.follow('alpha').catch(() => {})
          }}
        />
      )}
    </section>
  )
}

/** Asked before the first early build is offered: what comes of it. */
function AlphaQuestion({ onClose, onGo }: { onClose: () => void; onGo: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  useOverText(panel, onClose)
  return (
    <div className="update-backdrop" onPointerDown={onClose}>
      <div
        ref={panel}
        className="update-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Move to the alpha channel?"
        tabIndex={-1}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <h2>Move to the alpha channel?</h2>
        <ul className="update-points">
          <li>An alpha comes out early: something in it may not work, or change without a warning.</li>
          <li>
            Before the first one is put in, scheda copies its settings, the session and your drafts into a folder of their
            own. That copy is the way back.
          </li>
          <li>Your notes are read and written byte for byte, as ever.</li>
        </ul>
        <p className="settings-note">
          Nothing is installed by itself: the channel says which versions you are offered.
        </p>
        <div className="update-actions">
          <button type="button" className="settings-button" onClick={onClose}>
            Stay on stable
          </button>
          <button type="button" className="settings-button update-go" onClick={onGo}>
            Move to alpha
          </button>
        </div>
      </div>
    </div>
  )
}

// ----------------------------------------------------------- the dialog --

/** What an update is at. */
type Stage =
  | { at: 'offered' }
  | { at: 'bringing'; progress: UpdateProgress | null }
  | { at: 'saving' }
  | { at: 'restarting' }

/** What the newer version brings, and the press that puts it in this one's
 *  place.
 *
 *  One window from the offer to the restart. Once pressed it cannot be shut:
 *  that would hide the restart, not prevent it. A failure is said here and
 *  stays, with the button there to press again. */
export function UpdateDialog({
  unsaved,
  putAway,
  onClose,
}: {
  /** The files with unsaved changes, by name. */
  unsaved: readonly string[]
  /** Puts everything the window holds on disk. Answers the names of the files
   *  it could not save. */
  putAway: () => Promise<readonly string[]>
  onClose: () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const newer = useUpdates().standing?.newer
  const [offer, setOffer] = useState<UpdateOffer | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage>({ at: 'offered' })
  const going = stage.at !== 'offered'
  const close = () => {
    if (!going) onClose()
  }
  useOverText(panel, close)

  useEffect(() => {
    let live = true
    updateOffer().then(
      (offer) => live && setOffer(offer),
      (error: unknown) => live && setProblem(said(error)),
    )
    return () => {
      live = false
    }
  }, [])

  const update = async () => {
    setProblem(null)
    setStage({ at: 'bringing', progress: null })
    const stop = await onUpdateProgress((progress) => setStage({ at: 'bringing', progress }))
    try {
      await bringUpdate()
      stop()
      setStage({ at: 'saving' })
      const left = await putAway()
      if (left.length > 0) {
        setProblem(
          `scheda was not updated: ${left.join(', ')} could not be saved. ` +
            `The file was changed or deleted by another program - save it yourself and try again.`,
        )
        setStage({ at: 'offered' })
        return
      }
      setStage({ at: 'restarting' })
      await installUpdate()
    } catch (error) {
      stop()
      setProblem(said(error))
      setStage({ at: 'offered' })
    }
  }

  const title = `scheda ${offer?.version ?? newer ?? ''}`
  return (
    <div className="update-backdrop" onPointerDown={close}>
      <div
        ref={panel}
        className="update-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <h2 className="update-number">{title}</h2>
        {offer !== null && (
          <p className="settings-note">
            {offer.byHand === null
              ? 'scheda closes, is replaced by the new version and opens again with everything you have open.'
              : 'This copy of scheda does not replace itself. The command that installed it brings the new version; your settings and drafts stay.'}
          </p>
        )}
        <div className="update-notes" tabIndex={0} aria-label="What is new" role="region">
          {offer === null && problem === null && <p>Reading what is new…</p>}
          {offer?.sections.map((section) => (
            <section key={section.version} aria-label={section.version}>
              <h3>
                <span className="update-number">{section.version}</span>
                {section.released !== null && <span className="settings-hint">{dayOf(section.released)}</span>}
              </h3>
              <ReleaseNotes notes={section.notes} />
            </section>
          ))}
        </div>
        {offer?.byHand != null && <Command text={offer.byHand} />}
        {offer?.byHand === null && !going && unsaved.length > 0 && (
          <p className="update-warning">
            {unsaved.length === 1
              ? `${unsaved[0]} has unsaved changes. They are saved first.`
              : `${unsaved.length} files have unsaved changes: ${unsaved.join(', ')}. They are saved first.`}
          </p>
        )}
        {problem !== null && (
          <p className="update-warning" role="alert">
            {problem}
          </p>
        )}
        <div className="update-progress" role="status">
          {stage.at === 'bringing' && 'Bringing the new version down…'}
          {stage.at === 'saving' && 'Putting your text away…'}
          {stage.at === 'restarting' && 'Restarting…'}
        </div>
        {going && <Bar stage={stage} />}
        <div className="update-actions">
          {!going && (
            <button type="button" className="settings-button" onClick={onClose}>
              {offer?.byHand != null ? 'Close' : 'Cancel'}
            </button>
          )}
          {offer !== null && offer.byHand !== null && (
            <button type="button" className="settings-button update-go" onClick={() => void openUrl(offer.page)}>
              Open the release page
            </button>
          )}
          {offer?.byHand === null && (
            <button type="button" className="settings-button update-go" disabled={going} onClick={() => void update()}>
              {going ? 'Updating…' : unsaved.length > 0 ? 'Save, update and restart' : 'Update and restart'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** How much is down. The amount is drawn and not read out at every change. */
function Bar({ stage }: { stage: Stage }) {
  const progress = stage.at === 'bringing' ? stage.progress : null
  const part = stage.at !== 'bringing' ? 1 : progress?.whole ? progress.done / progress.whole : 0
  return (
    <div className="update-bar">
      <div className="update-bar-track">
        <div className="update-bar-fill" style={{ width: `${Math.round(part * 100)}%` }} />
      </div>
      {progress !== null && (
        <span aria-hidden="true">
          {megabytes(progress.done)}
          {progress.whole !== null && ` of ${megabytes(progress.whole)}`}
        </span>
      )}
    </div>
  )
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="update-command">
      <code>{text}</code>
      <button
        type="button"
        className="settings-button"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => {},
          )
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

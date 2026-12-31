// What the window knows of a newer scheda, and the looks it takes.
//
// The core asks and remembers (`updates.rs`); the window decides when, because
// it is the one that knows the text is on screen. Nothing here installs
// anything: that is a press in the dialog (`update.tsx`).
import { lookForUpdate, setDailyLook, setUpdateChannel, updateStanding, type Channel, type UpdateStanding } from './core'

/** How long after the window is put together the first look may be. Long past
 *  the first frame, the session and the vault's index: none of them waits on a
 *  question to the network, and the question can wait on all of them. */
const FIRST_LOOK_MS = 15_000

/** How often a window that stays open for days asks whether a day has passed.
 *  The core holds the day, so most of these ask nobody anything. */
const NEXT_LOOK_MS = 60 * 60 * 1000

export interface Updates {
  /** Null until the core has said what is known. */
  standing: UpdateStanding | null
  /** A look somebody asked for is on its way. */
  asking: boolean
  /** Why the last one got no answer. */
  problem: string | null
}

let current: Updates = { standing: null, asking: false, problem: null }
const listeners = new Set<() => void>()

function publish(next: Partial<Updates>) {
  current = { ...current, ...next }
  for (const listener of listeners) listener()
}

/** What the core said, in the words it said it. */
export function said(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message)
  return String(error)
}

export const updates = {
  current: (): Updates => current,

  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },

  /** What is known already. */
  async load(): Promise<void> {
    if (current.standing !== null) return
    publish({ standing: await updateStanding() })
  },

  /** Asks now, because somebody pressed the button. */
  async look(): Promise<void> {
    if (current.asking) return
    publish({ asking: true, problem: null })
    try {
      publish({ standing: await lookForUpdate(true), asking: false })
    } catch (error) {
      publish({ asking: false, problem: said(error) })
    }
  },

  /** Follows the other channel, and asks what it offers. */
  async follow(channel: Channel): Promise<void> {
    publish({ standing: await setUpdateChannel(channel), problem: null })
    await updates.look()
  },

  async daily(on: boolean): Promise<void> {
    publish({ standing: await setDailyLook(on) })
  },

  /** Says what is known already, and looks once a day for as long as the window
   *  is open. Gives back the way to stop. */
  keepLooking(): () => void {
    void updates.load().catch(() => {})
    const look = () => {
      void lookForUpdate(false)
        .then((standing) => publish({ standing }))
        .catch(() => {
          // The daily look has nobody to answer to.
        })
    }
    let next: ReturnType<typeof setInterval> | undefined
    const first = setTimeout(() => {
      look()
      next = setInterval(look, NEXT_LOOK_MS)
    }, FIRST_LOOK_MS)
    return () => {
      clearTimeout(first)
      clearInterval(next)
    }
  },
}

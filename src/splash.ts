// What the window shows while there is nothing to show, and when it stops.
//
// Every desktop product of the line answers a blank window the same way: the
// mark, the name, the promise, the version and a bar that sweeps. scheda's
// answer is the same picture and the opposite timing, and the difference is the
// product itself.
//
// A splash exists because a window that stays blank for a second reads as a
// crash. scheda's whole promise is that it is never blank for a second: the
// core has the file before the window exists, `main.tsx` puts it into an editor
// before React is loaded, and the shell mounts after the first character is on
// screen (ADR 0001). A full-window splash over that text would cover the one
// thing the ordering exists to deliver.
//
// So it is for a cold start with *nothing to open*, and two things follow:
//
//  - it never appears when a file opens. Not "appears briefly": a flash of a
//    logo over a note that was already readable is worse than no splash at all.
//    The core knows before the window exists, and says so in the address:
//    `index.html` holds the picture and shows it to `#bare` alone. This module
//    then takes it out of the page altogether;
//  - it appears late. Opening is usually faster than the eye, and a splash that
//    flashes for 80ms is a flicker, not a comfort. The wait is the stylesheet's
//    too (`splash-raise`), because the slow start it is there for may be the
//    scripts themselves.
//
// The picture is one piece of markup for as long as it stands (ADR 0024). The
// line's pattern has two halves, a static one and a component that takes over
// from it; one half that lasts has no seam. The geometry is dowel's `splash` in
// scheda's own CSS, for the reason given in `src/titlebar.tsx`.

/** The element in `index.html`, and the end of the address that shows it. */
const SPLASH = 'bare'

/** Takes the opening screen down, for good: nothing can raise what is not in
 *  the page. Safe to call when it has gone already. */
export function lowerSplash(): void {
  document.getElementById(SPLASH)?.remove()
}

/** Leaves the opening screen up until everything it stands for is settled.
 *
 *  Settled rather than resolved: a draft folder that cannot be read is a window
 *  that opens empty, not a window that shows a sweeping bar for ever. */
export function lowerSplashAfter(work: Promise<unknown>[]): Promise<void> {
  return Promise.allSettled(work).then(lowerSplash)
}

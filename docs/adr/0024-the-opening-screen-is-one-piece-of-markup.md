# 0024 — The opening screen is one piece of markup

Accepted, 2026-12-30.

## Context

Every desktop product of the line shows its mark while it comes up, and the
line's pattern has two halves: markup in `index.html`, painted before the bundle
arrives, and a component that takes over from it once React runs. ADR 0010
refused the first half here: filling the gap before the bundle with anything but
the text is what scheda exists not to do.

That refusal was too wide. It is right for a launch with a file, where the text
is the next thing on the screen. On a launch with nothing to open there is no
text to wait for, and the gap the static half covers — a cold disk, a scanner
reading the bundle for the first time — is the longest one there is. The
component could not cover it: it was in the shell, which is loaded last.

What stood in the way is that the page could not tell the two launches apart
before its scripts ran. The core can. It has read the file, or found that there
is none, before the window exists (ADR 0001).

## Decision

**One picture, in `index.html`, from first to last.** There is no component to
take over from it, so there is no seam between two halves to line up: the same
element stands until the window has its state back, and then `src/splash.ts`
removes it.

**The core says which launch it is, in the address.** The window is made in code
(`open_main_window`) rather than by the configuration, and one with nothing to
open is given `index.html#bare`. A line of script beside the markup reads that
while the page is parsed. A launch with a file has no such address, so nothing in
its page can raise the picture, and `main.tsx` takes it out before it draws the
text.

`:target` would have said the same without a script, and it was tried. A browser
looks for its target when the page's own scripts have run — after the moment the
picture is for.

**It is still late.** The quarter of a second is a CSS animation's delay now,
counted from the page rather than from a component's mount, because the scripts
themselves may be what is slow.

**The window prefers the chosen theme from the start.** The page learns the
setting after the text is up (`src/appearance.ts`), and a picture drawn in the
system's theme and then in the chosen one is a jump of its own. Since the core
makes the window, it passes the theme along, and again when the setting changes.

## Consequences

- The page of a launch with a file carries a kilobyte of markup it never shows.
  The startup log says what that costs, and the entry chunk still carries none of
  the chrome.
- `tools/check-layout.mjs` holds the scripts of the built page back and looks at
  it both ways: raised after 250ms and centred at the one address, not displayed
  at the other, gone from both once the shell is up.
- The mark is written twice, here and in `src/titlebar.tsx`; a test holds the two
  to one drawing. Their gradients must not share a name: ids belong to the
  document, and one defined in an element that is not displayed would leave the
  mark in the title bar unpainted.
- The part of ADR 0010 about the static half no longer stands. The rest does.

# 0025 — An update is offered, and never made by itself

Accepted, 2026-12-31.

## Context

scheda was updated by the command that installed it, and nothing told anybody
that there was a reason to run it. The line's pattern for its desktop products
is an update by a press, two channels, and a signature the program checks; what
is particular to scheda is that it holds text, that other programs wait on it
(`scheda --wait`), and that its first rule is that nothing runs before the text
is on the screen.

## Decision

**A press installs, and nothing else does.** Once a day, fifteen seconds after
the window is put together, scheda asks which release is the newest. The answer
is a number at the end of the status line. What it brings, and the button, are
behind it. The daily question can be turned off, and then only the button in the
settings asks.

**The question is two files of a release.** `latest.json` says what a release
brings and where its bundles are; the address of the latest stable one never
changes. `channels.json`, which the line's release engine keeps on the page of
the latest stable release, says which version the alpha channel offers, and that
version has a `latest.json` of its own. GitHub's API would answer the same and
counts sixty questions an hour from everybody behind one address. Nothing about
the person, the machine or the notes is in the question.

**An early build is only ever chosen.** The channel is stable until somebody
says otherwise, and what comes of the alpha is said before the choice. Before
the first early build is put in, the settings, the session and the drafts are
copied to `before-alpha-<version>`; if they cannot be, there is no update.

**The feed is read by us, the bundle by Tauri's updater.** The updater takes one
address that answers with one release; which release is a question it has no
words for. So the core asks, and hands the updater the answer it chose. The
updater brings the bundle down, checks it and puts it in place on all three
systems. It is given a release as text and holds that to more than one it has
fetched itself: the version is part of what is signed, so an old installer with
a true signature does not pass for a new one.

**A scheda with no key offers and does not install.** The public key is in
`tauri.conf.json`, the private one in the secrets of the repository, and only
the last job of a release sees it. Until the key exists the feed goes out
unsigned and the dialog shows the install command. The same goes for a copy the
installer did not put where it is: on Windows it is known by the uninstaller
beside it, because the archive of a release carries the very bytes the setup
installs, mark of the bundle included, and the setup would update the scheda in
the usual place instead of the copy.

**The window puts everything away before it goes.** The files are saved, the
drafts and the session written, and only then is the installer started. Closing
the window asks about unsaved files, and nobody is there to ask now; so the
dialog says beforehand which will be saved, and each is written only over the
file it last saw. One that another program wrote meanwhile stops the update.

**Whoever waits is let go.** The installer ends every scheda, and one of them
may be git's editor: ended, it says that editing failed, and the message is
thrown away. Every waiter is released first, as when its tab is closed, and
finds the file as it was just saved.

**The new scheda starts with nothing but itself.** The updater would start it
with the arguments of the old one, and those name a file that may have been
closed hours ago, by a path relative to a folder the new one is not in. The
session knows what was open.

**What is remembered is a file of its own**, `updates.json`, in the local
directory: the channel, whether to look, when it was asked and what was
answered. Which scheda is installed is a fact about one machine, and the
settings travel with a roaming profile.

## Consequences

- The program grows by the updater and its TLS. rustls comes with *ring*, the
  updater's own choice, and the question is asked through the same.
- The rehearsal in `update.yml` builds two schedas with a key made for the
  occasion and updates one to the other through the window. It is the only check
  of the installer's half, and it runs on Windows. On macOS and Linux the bundle
  is put in place by the updater, which has tests of its own, and the restart
  after it is ours and has never been rehearsed there.
- Every release has to carry `latest.json`: one without it is a release nobody
  hears of. The page's list in `release.toml` names it, so the release engine
  refuses to call such a release finished.
- Losing the key means that no installed scheda can be updated from inside, only
  by the command. The command is therefore always in the guide, and in the dialog
  of a copy that cannot replace itself.

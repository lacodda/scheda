---
title: Update, or go back a version
description: Move to the newest scheda, install a particular release, and return to an older one without losing your settings.
sidebar:
  order: 9
---

scheda says when a newer version is out, and it is installed only when you say
so. The command that installed scheda updates it too, and with a version in front
of it installs that version instead.

## See what is out

Once a day scheda asks which version is the newest. When there is a newer one,
its number stands at the right end of the status line: `↑ 0.23.0`. Click it, and
you see what every version since yours brought.

To ask now, press *Check for updates* in the settings (`Ctrl+,`, *Updates*), or
run *Update: Look for a newer version* from the command palette.

## Update from inside

Where the dialog has *Update and restart*, press it. scheda brings the new
version down, checks that it is signed by scheda, saves what is open, and closes;
the new version opens with the same tabs, panes and drafts.

- Files with unsaved changes are saved first. The dialog names them, so cancel
  if there is one you would rather not save.
- A file that another program changed under your edits is not written over. The
  update stops and says which file it is; save it yourself, or take the other
  version, and press again.
- A program waiting on `scheda --wait` goes on with the file as it was saved.

Where the dialog shows a command instead, that copy does not replace itself: it
was unpacked by hand, or built without the key updates are signed with. Run the
command.

## Update with the command

Run the install command again.

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/lacodda/scheda/main/tools/install.ps1 | iex
```

A scheda window that is open stays open, with whatever is unsaved in it, and goes
on as the version it was; the next launch after you close it is the new one.

On macOS or Linux, close scheda first - the installer refuses to replace a program
that has unsaved text open in it:

```sh
curl -fsSL https://raw.githubusercontent.com/lacodda/scheda/main/tools/install.sh | sh
```

It ends by naming the version it installed. What changed between versions is in
the [changelog](https://github.com/lacodda/scheda/blob/main/CHANGELOG.md).

## Try early builds

The settings have two channels under *Updates*. *Stable* offers finished versions
only. *Alpha* offers the early builds of the next major version, and finished
versions when they are newer. Something in an early build may not work.

Before the first early build is put in, scheda copies its settings, the session
and your drafts to `before-alpha-X.Y.Z` in its
[configuration directory](/scheda/reference/what-scheda-keeps/), named by the
version you had. If the copy cannot be made, there is no update.

To go back, choose *Stable*. The first finished version newer than the build you
are on is then offered as usual. To go back at once, install the version you had
with the command below, and if its settings look wrong, close scheda and copy the
files from `before-alpha-X.Y.Z` over the ones beside it.

## Turn the daily question off

Turn off *Look for a new version once a day* in the settings. scheda then asks
only when you press the button.

The question is a request for one or two files on github.com, the ones any
browser would fetch from the page of a release. Nothing about you, your machine
or your notes is in it, beyond what any request to a website carries.

## Install a particular release

Set `SCHEDA_VERSION` to its tag:

```powershell
$env:SCHEDA_VERSION = 'vX.Y.Z'; irm https://raw.githubusercontent.com/lacodda/scheda/main/tools/install.ps1 | iex
```

```sh
curl -fsSL https://raw.githubusercontent.com/lacodda/scheda/main/tools/install.sh | SCHEDA_VERSION=vX.Y.Z sh
```

The same works in both directions: newer or older than what is installed.

## Try a copy apart

`SCHEDA_INSTALL_DIR` puts the program in a directory of your choice and nothing
anywhere else: no entry in **Open with** or in your applications, and the scheda
you use stays what it was. `SCHEDA_NO_PATH=1` leaves `PATH` out of it as well. With
[`SCHEDA_HOME`](/scheda/reference/what-scheda-keeps/) it keeps its own settings too.

## What happens to your settings

A newer scheda reads the settings, the session and each vault's index written by
an older one and brings them up to date. The first time it writes one in its own
format, it leaves a copy of the file as it was beside it - `settings.1.json`,
named by the old format's number.

An older scheda finds files in a format it does not know. It uses what it
understands and never writes over them: a change you make on the settings
screen applies to the window but is not saved, and the screen says so at the
top. Back on the newer release, every file is as you left it.

If something did go wrong in a step, closing scheda and renaming the copy back
to `settings.json` is the way out. Where these files live, and what each format
changed, is on [What scheda keeps](/scheda/reference/what-scheda-keeps/).

//! The core. The webview never touches the disk: every read, write and path
//! question is a command here (ADR 0001).

#[cfg(windows)]
pub mod associations;
pub mod attachments;
pub mod document;
#[cfg(windows)]
mod document_icon;
pub mod export;
pub mod files;
pub mod frontmatter;
pub mod handover;
pub mod history;
pub mod home;
pub mod inbox;
pub mod index;
pub mod links;
pub mod network;
pub mod notes;
pub mod obsidian;
pub mod quick;
mod quicknote;
pub mod rename;
pub mod replace;
pub mod root;
pub mod scratch;
pub mod search;
mod session;
mod settings;
pub mod startup;
pub mod stored;
pub mod tags;
pub mod tree;
mod updates;
pub mod vault;
pub mod wait;
pub mod watch;

use document::{Document, DocumentShape};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

/// A file the core has already read, waiting for the webview to ask for it.
///
/// The point of reading before the window exists is that the first frame can
/// carry text instead of waiting on a disk round trip after it. This is where
/// that text sits in between.
#[derive(Default)]
struct Preloaded(Mutex<Option<OpenFile>>);

/// A file as the editor sees it: the text, the shape to save it back with, and
/// where it came from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFile {
    pub path: String,
    pub text: String,
    pub shape: DocumentShape,
    /// True when the bytes could not be decoded as UTF-8. Such a file is shown
    /// but never written back (ADR 0002).
    pub read_only: bool,
    /// True when a process is blocked on this file, because it was opened by
    /// `scheda --wait`. The tab carries the flag and lets the waiter go when it
    /// closes; a tab without it is an ordinary tab.
    pub awaited: bool,
    /// The line the command line asked for, counted from 1: `scheda note.md:12`.
    /// Said once, for the tab to go to as it opens.
    pub line: Option<u32>,
}

impl OpenFile {
    fn new(path: PathBuf, doc: Document) -> Self {
        Self {
            path: path.to_string_lossy().into_owned(),
            text: doc.text,
            shape: doc.shape,
            read_only: false,
            awaited: false,
            line: None,
        }
    }
}

/// A command failure the frontend can show. Anything the user can trigger by
/// pointing at the wrong file has to arrive as a message, not a panic.
#[derive(Debug, Serialize)]
pub struct CommandError {
    message: String,
    /// Set when the file is readable but not writable by us — the frontend
    /// opens it read-only rather than refusing it.
    read_only: bool,
}

impl From<document::DocumentError> for CommandError {
    fn from(error: document::DocumentError) -> Self {
        let read_only = matches!(error, document::DocumentError::NotUtf8);
        Self {
            message: error.to_string(),
            read_only,
        }
    }
}

/// Hands over the file the core read before the window opened, if there was
/// one. The frontend asks for this first and paints whatever comes back.
#[tauri::command]
fn take_preloaded(state: tauri::State<'_, Preloaded>) -> Option<OpenFile> {
    state.0.lock().expect("preload lock").take()
}

/// What a path from outside the window becomes — a launch with a folder, a
/// second launch, something dropped on it: a folder opened, a file the core
/// read, or why it could not be either.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Handed {
    File { file: OpenFile },
    Folder { folder: Folder },
    Failed { message: String },
}

/// A folder the window has open, as the window is told about it.
#[derive(Debug, Clone, Serialize)]
pub struct Folder {
    root: String,
    /// The folder's own name, which is what the window calls it — or the
    /// whole path for a drive, which has no name of its own.
    name: String,
}

impl Folder {
    fn of(root: &Path) -> Self {
        let root_text = root.to_string_lossy().into_owned();
        Self {
            name: root
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| root_text.clone()),
            root: root_text,
        }
    }
}

/// Takes a path from outside the window: opens it as the window's folder when
/// it is one, reads it when it is a file.
///
/// One door for every way a path arrives, so a folder dropped on the window,
/// named on the command line and handed over by a second launch is the same
/// folder opened the same way.
fn receive(kept: &session::Kept, path: &Path, line: Option<u32>) -> Handed {
    if path.is_dir() {
        // A session that cannot be written loses the folder at the next
        // launch, not now: the core holds it either way.
        let _ = kept.open_folder(path);
        return Handed::Folder {
            folder: Folder::of(path),
        };
    }
    // The core reads it, the way it reads the first one — the webview is
    // handed text, never a path to open for itself (ADR 0001).
    match document::read(path) {
        Ok(doc) => {
            let mut file = OpenFile::new(path.to_path_buf(), doc);
            // The sentinel, not the command line: whoever is waiting started
            // this launch without the flag.
            file.awaited = wait::is_awaited(path);
            file.line = line;
            Handed::File { file }
        }
        Err(error) => {
            // Unreadable. Anybody blocked on it is let go now rather than left
            // waiting for a tab that will never exist.
            let _ = wait::release(path);
            Handed::Failed {
                message: error.to_string(),
            }
        }
    }
}

/// Opens a folder chosen in the window's own dialog.
#[tauri::command]
fn open_folder(
    kept: tauri::State<'_, session::Kept>,
    path: String,
) -> Result<Folder, CommandError> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err(CommandError {
            message: format!("“{}” is not a folder", path.display()),
            read_only: false,
        });
    }
    let _ = kept.open_folder(&path);
    Ok(Folder::of(&path))
}

/// Closes the window's folder. The tabs from it stay open, and keep it as
/// their root until they close (`session::Session::take_window`).
#[tauri::command]
fn close_folder(kept: tauri::State<'_, session::Kept>) {
    let _ = kept.close_folder();
}

/// Takes something dropped on the window: a folder opens as the window's, a
/// file opens in a tab.
#[tauri::command]
fn open_dropped(kept: tauri::State<'_, session::Kept>, path: String) -> Handed {
    receive(&kept, Path::new(&path), None)
}

/// The window listens for handovers from now on, and takes those that came
/// before it did - see `handover` for why they wait.
#[tauri::command]
fn take_handovers(mailbox: tauri::State<'_, handover::Mailbox<Handed>>) -> Vec<Handed> {
    mailbox.listening()
}

/// Sends a handover to the window, or keeps it until the window listens.
fn deliver(app: &tauri::AppHandle, handed: Handed) {
    // The mailbox is managed before the app runs, and a second launch can only
    // reach a running app; were it missing, sending at once is what was done
    // before there was one.
    let handed = match app.try_state::<handover::Mailbox<Handed>>() {
        Some(mailbox) => mailbox.offer(handed),
        None => Some(handed),
    };
    if let Some(handed) = handed {
        let _ = app.emit(HANDED_EVENT, handed);
    }
}

/// Reads a file the user chose while the app was already running.
#[tauri::command]
fn open_file(path: String) -> Result<OpenFile, CommandError> {
    let path = PathBuf::from(path);
    let doc = document::read(&path)?;
    Ok(OpenFile::new(path, doc))
}

/// Writes edited text back in the shape the file was read with.
///
/// With `expected`, only while the file still holds that text: a save nobody
/// asked for — autosave — must never be the thing that overwrites what another
/// program wrote a moment ago. The answer is then false, nothing is written,
/// and the external change reaches the window the ordinary way, where a
/// conflict is put to the person rather than settled by a timer (ADR 0007).
/// Without it, the person pressed `Ctrl+S` and the text on screen is what
/// they asked for.
#[tauri::command]
fn save_file(
    notes: tauri::State<'_, index::NoteIndex>,
    path: String,
    text: String,
    shape: DocumentShape,
    expected: Option<String>,
    source: Option<String>,
) -> Result<bool, CommandError> {
    let path = PathBuf::from(path);
    if let Some(expected) = expected {
        match document::read(&path) {
            Ok(on_disk) if on_disk.text == expected => {}
            // Gone, changed or undecodable: in every case not the file the tab
            // last saw, and not ours to write to without asking.
            _ => return Ok(false),
        }
    }
    let source = source.map_or_else(|| path.clone(), PathBuf::from);
    document::save(&path, &source, &text, &shape)?;
    // Told now rather than left to the watcher, so a panel asked the moment the
    // save returns is not answered from the note as it was before it.
    notes.changed(&[path]);
    Ok(true)
}

/// Turns a link written in a document into a URL the webview may load.
///
/// The webview never resolves a path itself and never learns one it has not
/// been given (ADR 0004). This is the only door: the core finds the document's
/// root, checks the link stays inside it, opens the asset scope to that root,
/// and hands back a URL. A link that climbs out, points at an absolute path or
/// names something remote comes back as `None` — the picture simply does not
/// appear, which is the honest outcome for a link that does not point at the
/// vault.
///
/// Opening the scope here rather than at startup means it is opened for a root
/// the user actually opened a file in, and only then.
#[tauri::command]
fn resolve_asset(
    app: tauri::AppHandle,
    kept: tauri::State<'_, session::Kept>,
    document: String,
    link: String,
) -> Option<String> {
    use tauri::Manager as _;
    let document = PathBuf::from(document);
    let root = kept.root_for(&document);
    let target = root::resolve_link(&root, &document, &link).ok()?;

    // Allowing the root, not the file: a vault of notes referring to a shared
    // `assets/` folder would otherwise need one call per picture, and the
    // scope would grow a entry for every image ever displayed.
    if app
        .asset_protocol_scope()
        .allow_directory(&root, true)
        .is_err()
    {
        return None;
    }
    // The path, not a URL: turning it into one is `convertFileSrc` on the other
    // side, which knows the protocol's host for the platform it is running on.
    // What matters is that this path has already been checked.
    Some(target.to_string_lossy().into_owned())
}

/// The vault the window is looking at, and the files in it — or nothing.
///
/// The vault of the note in front, or the window's folder when that note is in
/// none (`session::Kept::in_front`). "Nothing" is the answer for a note in no
/// vault with no folder open, and it is a deliberate one (decision
/// 2026-09-05): a note on the Desktop opens as a notepad, without a tree of the
/// Desktop beside it. A vault is a folder opened explicitly or one holding
/// `.obsidian/`, the same rule the whole product hangs on (ADR 0003).
#[tauri::command]
fn read_tree(kept: tauri::State<'_, session::Kept>, document: Option<String>) -> Option<Vault> {
    let root = kept.in_front(document.as_deref().map(Path::new))?;
    Some(Vault {
        root: root.to_string_lossy().into_owned(),
        name: root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        entries: tree::read(&root),
    })
}

/// A root and what is in it.
#[derive(Debug, Serialize)]
pub struct Vault {
    root: String,
    /// The folder's own name, which is what the panel calls the vault.
    name: String,
    entries: Vec<tree::Entry>,
}

impl From<files::FileError> for CommandError {
    fn from(error: files::FileError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

impl From<scratch::ScratchError> for CommandError {
    fn from(error: scratch::ScratchError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

/// Creates an empty note in a folder of the tree, and hands back its path.
#[tauri::command]
fn create_file(parent: String, name: String) -> Result<String, CommandError> {
    let path = files::create_file(Path::new(&parent), &name)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Creates a folder in the tree.
#[tauri::command]
fn create_folder(parent: String, name: String) -> Result<String, CommandError> {
    let path = files::create_folder(Path::new(&parent), &name)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Renames a file or folder, returning where it now is.
///
/// The frontend needs the answer rather than assuming it: a rename that only
/// changes case, or one the filesystem adjusted, would otherwise leave a tab
/// pointing at a path that no longer names anything.
#[tauri::command]
fn rename_entry(path: String, name: String) -> Result<files::Moved, CommandError> {
    let from = PathBuf::from(&path);
    let to = files::rename(&from, &name)?;
    // A renamed document's pictures were resolved against its old path; the
    // frontend clears its own cache, and this is the moment it learns to.
    Ok(files::Moved {
        from: path,
        to: to.to_string_lossy().into_owned(),
    })
}

/// Moves a file or folder to the recycle bin.
#[tauri::command]
fn delete_entry(path: String) -> Result<(), CommandError> {
    files::delete(Path::new(&path))?;
    Ok(())
}

/// Writes a pasted picture into the vault's attachment folder and returns the
/// link to put in the document.
///
/// The bytes arrive from the webview — the clipboard is the one thing the core
/// cannot read for itself, since it belongs to the window rather than to the
/// process — but everything after that is the core's: where the folder is, what
/// the file is called, and creating it. The frontend receives a link, not a
/// path (ADR 0001).
#[tauri::command]
fn paste_image(
    kept: tauri::State<'_, session::Kept>,
    document: Option<String>,
    extension: String,
    bytes: Vec<u8>,
) -> Result<PastedImage, CommandError> {
    // A picture pasted into an unsaved draft has nothing to be relative to. The
    // honest refusal is to say so rather than to invent a folder: the draft is
    // saved in a moment, and then the paste works.
    let Some(document) = document.map(PathBuf::from) else {
        return Err(CommandError {
            message: "save this draft to a file before pasting a picture into it".into(),
            read_only: false,
        });
    };

    let root = kept.root_for(&document);
    let folder = vault::config_for(&root)
        .attachment_folder
        .resolve(&root, &document);
    std::fs::create_dir_all(&folder).map_err(|error| CommandError {
        message: format!(
            "the attachment folder “{}” could not be created: {error}",
            folder.display()
        ),
        read_only: false,
    })?;

    // The name Obsidian uses, so a vault read by both does not grow two
    // conventions: `Pasted image` plus the moment, and a counter when two
    // pastes land in the same second.
    let stem = format!("Pasted image {}", stamp());
    let target = files::free_name(&folder, &stem, &extension);
    std::fs::write(&target, &bytes).map_err(|error| CommandError {
        message: format!("the picture could not be written: {error}"),
        read_only: false,
    })?;

    Ok(PastedImage {
        link: attachments::link_from(&document, &target),
        path: target.to_string_lossy().into_owned(),
    })
}

/// A picture that landed in the vault: where it went, and how the document
/// should refer to it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastedImage {
    link: String,
    path: String,
}

/// `YYYYMMDDHHMMSS` in local time, the way Obsidian stamps a pasted picture.
///
/// Computed by hand rather than with a date crate: this is the only place a
/// calendar is needed, and a dependency for one format string is the trade the
/// line does not make.
fn stamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (days, seconds) = (now / 86_400, now % 86_400);
    let (year, month, day) = civil_from_days(days as i64);
    format!(
        "{year:04}{month:02}{day:02}{:02}{:02}{:02}",
        seconds / 3600,
        (seconds % 3600) / 60,
        seconds % 60
    )
}

/// Days since the epoch as a calendar date (Howard Hinnant's `civil_from_days`).
///
/// UTC, not local time: a timezone needs the platform's database, and the stamp
/// is a name for a file rather than a record of when anything happened. A
/// picture named an hour off is still the picture you just pasted.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * shifted_month + 2) / 5 + 1) as u32;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

/// A picture a note shows, as a data URL for a page written out of it.
///
/// Through the same root check as `resolve_asset`: a link that leaves the
/// note's root is not read, and the page shows the picture's text instead.
#[tauri::command]
fn inline_picture(
    kept: tauri::State<'_, session::Kept>,
    document: String,
    link: String,
) -> Option<String> {
    export::inline_picture(&PathBuf::from(document), &link, &kept.opened())
}

/// Writes a page rendered from a note to the path chosen in the save dialog.
#[tauri::command]
fn export_page(path: String, html: String) -> Result<(), CommandError> {
    export::write_page(&PathBuf::from(path), &html).map_err(|error| CommandError {
        message: error.to_string(),
        read_only: false,
    })
}

/// Keeps an unsaved draft where it will survive a restart.
#[tauri::command]
fn keep_draft(key: Option<String>, text: String) -> Result<Option<String>, CommandError> {
    Ok(scratch::keep(key, &text)?)
}

/// Forgets a draft — it was saved to a file, or closed on purpose.
#[tauri::command]
fn discard_draft(key: String) -> Result<(), CommandError> {
    scratch::discard(&key)?;
    Ok(())
}

/// The drafts left over from a previous run.
#[tauri::command]
fn restore_drafts() -> Result<Vec<scratch::Draft>, CommandError> {
    Ok(scratch::restore()?)
}

/// Records that the frontend has painted the first character.
#[tauri::command]
fn report_first_paint() {
    startup::log("first paint", startup::elapsed_ms());
}

impl From<settings::SettingsError> for CommandError {
    fn from(error: settings::SettingsError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

/// Everything scheda remembers between runs.
#[tauri::command]
fn load_settings() -> Result<settings::Settings, CommandError> {
    Ok(settings::load()?)
}

/// Where the settings file is, and whether a newer scheda wrote it — in which
/// case changes reach the window and not the file.
#[tauri::command]
fn settings_status() -> Result<settings::FileStatus, CommandError> {
    Ok(settings::status()?)
}

/// Changes some of the settings and answers with all of them.
///
/// The read-modify-write is here for the reason the recent list's is: the file
/// is also written by every file that opens, and a window writing back a whole
/// copy would undo those. A changed quick-note key is taken from the system at
/// once — "applied without a restart" includes the key that is not the
/// window's.
#[tauri::command]
fn update_settings(
    app: tauri::AppHandle,
    patch: settings::SettingsPatch,
) -> Result<settings::Settings, CommandError> {
    let key_changed = patch.quick_note_key.is_some();
    let theme_changed = patch.theme.is_some();
    let updated = settings::modify(|current| current.apply(patch))?;
    // The window was made preferring the old one, and "follow the system" is
    // whatever the window prefers. Not worth refusing the change over: the page
    // draws the theme it was told either way.
    if theme_changed && let Some(window) = app.get_webview_window("main") {
        let _ = window.set_theme(updated.theme.of_window());
    }
    if key_changed {
        quicknote::register(&app, &updated.quick_note_key);
    }
    Ok(updated)
}

/// What the window had open when it was last seen, with the folders.
#[tauri::command]
fn load_session(kept: tauri::State<'_, session::Kept>) -> session::Session {
    kept.session()
}

/// Keeps what the window has open, for the next launch: the window's half,
/// its tabs. The folders are the core's and stay as they are.
#[tauri::command]
fn save_session(
    kept: tauri::State<'_, session::Kept>,
    session: session::Session,
) -> Result<(), CommandError> {
    kept.save_window(session).map_err(|error| CommandError {
        message: error.to_string(),
        read_only: false,
    })
}

/// Brings up the quick-note window, as the system-wide key does.
///
/// Async so the window is built off the thread that answers commands: making a
/// webview from a synchronous command blocks the loop that has to create it.
#[tauri::command]
async fn show_quick_note(app: tauri::AppHandle) -> Result<(), CommandError> {
    quicknote::show(&app).map_err(|error| CommandError {
        message: error.to_string(),
        read_only: false,
    })
}

/// Puts the quick-note window away. Its text stays in it for next time.
#[tauri::command]
fn hide_quick_note(app: tauri::AppHandle) {
    quicknote::hide(&app);
}

/// Whether the quick-note key is held, and why not when it is not.
#[tauri::command]
fn quick_note_status(app: tauri::AppHandle) -> quicknote::Status {
    quicknote::status(&app)
}

/// The file quick notes go to, with the name the small window shows for it.
#[derive(Serialize)]
struct QuickNoteTarget {
    path: Option<String>,
    name: Option<String>,
}

#[tauri::command]
fn quick_note_target() -> Result<QuickNoteTarget, CommandError> {
    let path = settings::load()?.quick_note_file;
    let name = path.as_deref().map(|path| {
        Path::new(path)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string())
    });
    Ok(QuickNoteTarget { path, name })
}

/// Asks where quick notes should go, with the system's own save dialog so a
/// file that does not exist yet can be named. Answers with the path chosen, or
/// nothing when the dialog was closed.
///
/// Asked from the core so the small window needs no dialog permission of its
/// own: it calls scheda's commands and nothing else.
#[tauri::command]
async fn choose_quick_note_file(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    use tauri_plugin_dialog::DialogExt as _;
    let chosen = app
        .dialog()
        .file()
        .set_title("Where should quick notes go?")
        .set_file_name("Inbox.md")
        .add_filter("Markdown", &["md", "markdown", "txt"])
        .blocking_save_file();
    let Some(path) = chosen.and_then(|chosen| chosen.into_path().ok()) else {
        return Ok(None);
    };
    let path = path.to_string_lossy().into_owned();
    settings::modify(|current| {
        current.apply(settings::SettingsPatch {
            quick_note_file: Some(Some(path.clone())),
            ..Default::default()
        })
    })?;
    Ok(Some(path))
}

/// Adds a quick note to the end of the chosen file.
///
/// The stamp comes from the window because the window knows the local time and
/// the core, without a timezone database, does not. The main window is told
/// the file was written, so a tab showing it takes the new line — the watcher
/// would only say so for a file inside the vault it is watching.
#[tauri::command]
fn append_quick_note(
    app: tauri::AppHandle,
    notes: tauri::State<'_, index::NoteIndex>,
    text: String,
    stamp: String,
) -> Result<bool, CommandError> {
    let Some(path) = settings::load()?.quick_note_file else {
        return Err(CommandError {
            message: "choose a file for quick notes first".into(),
            read_only: false,
        });
    };
    let path = PathBuf::from(path);
    let written = inbox::append(&path, &text, &stamp)?;
    if written {
        notes.changed(std::slice::from_ref(&path));
        let _ = app.emit_to(
            "main",
            FILE_WRITTEN_EVENT,
            path.to_string_lossy().into_owned(),
        );
    }
    Ok(written)
}

/// Records a file as most recently opened.
///
/// Kept in the core rather than done by the frontend reading and writing the
/// whole settings object: two tabs opening at once would otherwise each write
/// back a list that does not know about the other.
#[tauri::command]
fn remember_recent(path: String) -> Result<Vec<String>, CommandError> {
    Ok(settings::modify(|current| current.remember(&path))?.recent)
}

/// Drops a path from the recent list — for a file that has gone.
#[tauri::command]
fn forget_recent(path: String) -> Result<Vec<String>, CommandError> {
    Ok(settings::modify(|current| current.forget(&path))?.recent)
}

/// Points the folder watcher at the vault the window is looking at, so edits
/// made somewhere else reach the window.
///
/// Called by the window as tabs change rather than once at startup: the watch
/// follows what is on screen — the vault of the note in front, or the window's
/// folder — and a window showing a lone note with no folder open watches
/// nothing at all. Starting it here rather than in `run` also keeps the promise
/// about ordering — nothing that is not the text happens before the text is on
/// screen (ADR 0001).
#[tauri::command]
fn watch_vault(
    app: tauri::AppHandle,
    state: tauri::State<'_, watch::Watch>,
    kept: tauri::State<'_, session::Kept>,
    document: Option<String>,
) -> Result<(), CommandError> {
    let Some(root) = kept.in_front(document.as_deref().map(Path::new)) else {
        // No vault, nothing to watch. Stopping rather than leaving the previous
        // watch running: a tab switched to a lone note, with no folder open,
        // should not go on reporting changes in a folder the window is no
        // longer showing.
        state.stop();
        return Ok(());
    };

    // The index is built behind the text, and this is the moment the text is
    // known to be on screen: the window points the watch only after its first
    // paint (ADR 0001).
    app.state::<index::NoteIndex>().open(&root);

    state
        .point_at(&root, move |changes| {
            // The core's own lists first, then the window. A panel that hears
            // "the vault changed" and asks straight away must be answered from
            // lists that already know it.
            let paths: Vec<PathBuf> = changes
                .changed
                .iter()
                .chain(&changes.added)
                .chain(&changes.removed)
                .map(PathBuf::from)
                .collect();
            app.state::<index::NoteIndex>().changed(&paths);
            *app.state::<VaultIndex>().0.lock().expect("index lock") = None;
            let _ = app.emit(watch::CHANGED_EVENT, changes);
        })
        .map_err(|error| CommandError {
            message: format!("this folder cannot be watched for changes: {error}"),
            read_only: false,
        })
}

/// Re-reads a file that changed under an open tab.
///
/// A plain read, but through its own name so the window's intent is legible and
/// so the shape comes back with it: a file rewritten by a sync client may have
/// arrived with different line endings, and saving it back with the shape it
/// had *before* would rewrite every line of somebody else's file.
#[tauri::command]
fn reread_file(path: String) -> Result<OpenFile, CommandError> {
    open_file(path)
}

/// Whether the file at `path` still holds the text the tab was last in step
/// with.
///
/// Asked before the window says a word about an external change. A file
/// rewritten with identical bytes — which is what a sync client does constantly,
/// and what saving in another editor without typing does — is not a change
/// anybody wants to be told about, and an editor that asks "reload?" when
/// nothing differs teaches people to dismiss the question without reading it.
#[tauri::command]
fn file_differs(path: String, text: String) -> Result<bool, CommandError> {
    match document::read(Path::new(&path)) {
        Ok(doc) => Ok(doc.text != text),
        // Unreadable now means it differs from anything we are holding; the
        // window finds out what actually happened when it tries to re-read.
        Err(_) => Ok(true),
    }
}

/// The files of the vault the window is looking at that match `query`, best
/// first.
///
/// The whole list is read once rather than a query per keystroke: the matching
/// is the core's (`quick`), and the paths never cross the boundary to be
/// filtered on the other side.
#[tauri::command]
fn find_files(
    state: tauri::State<'_, VaultIndex>,
    kept: tauri::State<'_, session::Kept>,
    document: Option<String>,
    query: String,
) -> Vec<quick::Hit> {
    let Some(root) = kept.in_front(document.as_deref().map(Path::new)) else {
        return Vec::new();
    };
    with_index(&state, root, |index| quick::search(&index.picker, &query))
}

/// The vault's files, flattened the two ways they are asked about.
///
/// One cache, not two. The picker and the wikilinks both want "every file in
/// this vault", and reading the tree twice for the two of them would mean two
/// directory walks, two moments of staleness and two things for the watcher to
/// remember to invalidate.
#[derive(Default)]
struct VaultIndex(Mutex<Option<Index>>);

struct Index {
    root: PathBuf,
    /// The vault's own settings, read with the tree. They live in a file the
    /// user edits in Obsidian rather than here, so they are dropped and re-read
    /// whenever the list is — which the watcher already does on any change under
    /// the root, `.obsidian/` included.
    config: vault::VaultConfig,
    picker: Vec<quick::Candidate>,
    links: Vec<links::Candidate>,
}

/// Runs `job` against the index of the vault at `root`, reading the vault if
/// this is the first question about it.
///
/// The caller finds the root: the vault of a note for what is about the note
/// (its links), the vault in front for what is about the window (going to a
/// file). A lone note on the Desktop has neither, and asks nothing here
/// (decision 2026-09-05).
fn with_index<T>(
    state: &tauri::State<'_, VaultIndex>,
    root: PathBuf,
    job: impl FnOnce(&Index) -> T,
) -> T {
    let mut held = state.0.lock().expect("index lock");

    // Read once per root and kept: a vault of a few thousand notes is a
    // directory walk, and doing one per keystroke or per link would make the
    // feature slower the more there is to find.
    let fresh = !matches!(held.as_ref(), Some(index) if index.root == root);
    if fresh {
        let entries = tree::read(&root);
        *held = Some(Index {
            config: vault::config_for(&root),
            picker: quick::candidates(&root, &entries),
            links: links::candidates(&root, &entries),
            root,
        });
    }
    job(held.as_ref().expect("just filled"))
}

/// What a wikilink points at.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    /// The file it resolves to, or null when the vault holds no such note.
    path: Option<String>,
    /// What to write in the document for a link to this file — filled only when
    /// the target resolved, and used by the completion rather than by the click.
    target: Option<String>,
}

/// Where a wikilink written in `document` leads.
///
/// The target arrives as written — `folder/note`, with the alias and the heading
/// already taken off by the window, which is the only part of a wikilink that is
/// the window's business. What comes back is a path or nothing; the rules that
/// decide which are Obsidian's and live in `links`.
#[tauri::command]
fn resolve_wikilink(
    state: tauri::State<'_, VaultIndex>,
    kept: tauri::State<'_, session::Kept>,
    document: String,
    target: String,
) -> LinkTarget {
    let document = PathBuf::from(document);
    let Some(root) = kept.vault_for(&document) else {
        return LinkTarget {
            path: None,
            target: None,
        };
    };
    with_index(&state, root, |index| {
        let path = links::resolve(&index.links, &target);
        LinkTarget {
            target: path.as_ref().map(|found| {
                links::target_for(&index.config, &index.links, &index.root, &document, found)
            }),
            path: path.map(|found| found.to_string_lossy().into_owned()),
        }
    })
}

/// Resolves several wikilinks in one call.
///
/// One round trip for a note rather than one per link. A note of a hundred
/// wikilinks is ordinary in a vault, and a hundred calls to answer a question the
/// core answers from one list is the round-trip-per-item shape this product keeps
/// refusing (the same reason `quick` matches in the core).
#[tauri::command]
fn resolve_wikilinks(
    state: tauri::State<'_, VaultIndex>,
    kept: tauri::State<'_, session::Kept>,
    document: String,
    targets: Vec<String>,
) -> Vec<LinkTarget> {
    let document = PathBuf::from(document);
    let Some(root) = kept.vault_for(&document) else {
        return targets
            .iter()
            .map(|_| LinkTarget {
                path: None,
                target: None,
            })
            .collect();
    };
    with_index(&state, root, |index| {
        targets
            .iter()
            .map(|target| {
                let path = links::resolve(&index.links, target);
                LinkTarget {
                    target: None,
                    path: path.map(|found| found.to_string_lossy().into_owned()),
                }
            })
            .collect()
    })
}

/// Creates the note a wikilink points at, and answers with its path.
///
/// Called when somebody follows a link to a note that is not there yet — which
/// is how notes get written in a vault, not an error. Where the file goes is the
/// vault's answer (`newFileLocation`) unless the link itself named a folder, in
/// which case the person already said where.
#[tauri::command]
fn create_from_wikilink(
    state: tauri::State<'_, VaultIndex>,
    notes: tauri::State<'_, index::NoteIndex>,
    kept: tauri::State<'_, session::Kept>,
    document: String,
    target: String,
) -> Result<String, CommandError> {
    let document = PathBuf::from(document);
    let refusal = || CommandError {
        message: format!("“{target}” is not a name this vault can hold"),
        read_only: false,
    };

    let root = kept.vault_for(&document).ok_or_else(|| CommandError {
        message: "this note is not in a vault, so there is nowhere to put a new one".into(),
        read_only: false,
    })?;
    let path = with_index(&state, root, |index| {
        links::file_for_missing(&index.config, &index.root, &document, &target)
    })
    .ok_or_else(refusal)?;

    // The folders the target named, if any. `create_dir_all` rather than a
    // refusal: `[[projects/2027/plan]]` in a vault with no `2027` yet is a
    // person saying where the note goes, not a mistake.
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| CommandError {
            message: format!("“{}” could not be created: {error}", parent.display()),
            read_only: false,
        })?;
    }

    // Only if it is not there. The resolver said the vault holds no such note,
    // but a note may have appeared since — from a sync client, or from the
    // person creating it in Obsidian — and truncating it would cost writing.
    if !path.is_file() {
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| CommandError {
                message: format!("“{}” could not be created: {error}", path.display()),
                read_only: false,
            })?;
    }

    // The list the resolver reads is now a file out of date. Dropped rather than
    // amended: the watcher is about to say the same thing, and one way of going
    // stale is easier to reason about than two.
    *state.0.lock().expect("index lock") = None;
    notes.changed(std::slice::from_ref(&path));

    Ok(path.to_string_lossy().into_owned())
}

/// What points at this note, and what it points at in vain.
///
/// Answered from the vault's index (`index.rs`), waiting for it if it is still
/// being built — on a thread of the pool rather than the window's, which is why
/// this is `async`: a synchronous command runs on the main thread, and the
/// first ask after opening a vault would freeze the window for the build.
/// Empty when the document is not in a vault: a lone note on the Desktop has
/// no vault whose links could point at it, which is the same answer the picker
/// and the wikilinks give (decision 2026-09-05).
#[tauri::command]
async fn read_network(app: tauri::AppHandle, document: String) -> network::Network {
    tauri::async_runtime::spawn_blocking(move || {
        let document = PathBuf::from(document);
        let root = app.state::<session::Kept>().vault_for(&document)?;
        app.state::<index::NoteIndex>().with(&root, |snapshot| {
            with_index(&app.state::<VaultIndex>(), root.clone(), |files| {
                network::around(&files.root, &files.links, snapshot, &document)
            })
        })
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

/// Every tag in the vault the window is looking at, most-used first, with the
/// notes carrying each.
///
/// From the index, on the same terms as the network. Empty for a lone note
/// with no folder open (decision 2026-09-05).
#[tauri::command]
async fn read_tags(app: tauri::AppHandle, document: Option<String>) -> Vec<tags::Tag> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .state::<session::Kept>()
            .in_front(document.as_deref().map(Path::new))?;
        app.state::<index::NoteIndex>()
            .with(&root, |snapshot| tags::read(&root, snapshot))
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

/// The search the window asked for last. Each search takes the next number and
/// stops when it is no longer the newest: the window searches as the person
/// types, and a search for "sch" is not worth finishing once "scheda" has been
/// typed.
#[derive(Default)]
struct Searches(std::sync::Arc<std::sync::atomic::AtomicU64>);

impl From<history::HistoryError> for CommandError {
    fn from(error: history::HistoryError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

/// Runs a question about a note's history where it cannot hold up the window:
/// walking commits is the core's slowest kind of reading.
async fn asking_git<T: Send + 'static>(
    ask: impl FnOnce() -> Result<T, history::HistoryError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(ask)
        .await
        .map_err(|error| CommandError {
            message: error.to_string(),
            read_only: false,
        })?
        .map_err(CommandError::from)
}

/// The commits that changed a note, newest first. `None` when it is in no
/// repository, which is an answer rather than a failure (ADR 0023).
#[tauri::command]
async fn read_history(document: String) -> Result<Option<history::History>, CommandError> {
    asking_git(move || history::of(Path::new(&document))).await
}

/// What one of those commits did to the note, which was at `path` then.
#[tauri::command]
async fn read_change(
    document: String,
    commit: String,
    path: String,
) -> Result<history::Change, CommandError> {
    asking_git(move || history::change(Path::new(&document), &commit, &path)).await
}

/// The note's text in one of those commits, where it was at `path`.
#[tauri::command]
async fn read_revision(
    document: String,
    commit: String,
    path: String,
) -> Result<String, CommandError> {
    asking_git(move || history::text_at(Path::new(&document), &commit, &path)).await
}

impl From<search::SearchError> for CommandError {
    fn from(error: search::SearchError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

impl From<replace::ReplaceError> for CommandError {
    fn from(error: replace::ReplaceError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

fn not_in_a_vault() -> CommandError {
    CommandError {
        message: "there is no vault or folder open to search".into(),
        read_only: false,
    }
}

/// A background job that did not come back — it panicked, which is a defect,
/// said in words rather than as a closed promise.
fn stopped(what: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError {
        message: format!("the {what} stopped: {error}"),
        read_only: false,
    }
}

/// Searches the text of every note in the vault the window is looking at.
///
/// `null` when a newer search overtook this one — the window drops the answer
/// rather than showing results for what was typed a keystroke ago.
#[tauri::command]
async fn search_vault(
    app: tauri::AppHandle,
    document: Option<String>,
    query: search::Query,
) -> Result<Option<search::Found>, CommandError> {
    let counter = app.state::<Searches>().0.clone();
    let mine = counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .state::<session::Kept>()
            .in_front(document.as_deref().map(Path::new))
            .ok_or_else(not_in_a_vault)?;
        let matcher = search::matcher(&query)?;
        let keys = app
            .state::<index::NoteIndex>()
            .with(&root, |snapshot| search::notes_for(snapshot, &query))
            .unwrap_or_default();
        let cancelled = || counter.load(std::sync::atomic::Ordering::SeqCst) != mine;
        Ok(search::run(&root, &keys, matcher.as_ref(), &cancelled))
    })
    .await
    .map_err(|error| stopped("search", error))?
}

/// What replacing every match of a search would change, without changing any
/// of it.
#[tauri::command]
async fn plan_replace(
    app: tauri::AppHandle,
    document: Option<String>,
    query: search::Query,
    replacement: String,
) -> Result<replace::Plan, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .state::<session::Kept>()
            .in_front(document.as_deref().map(Path::new))
            .ok_or_else(not_in_a_vault)?;
        let Some(matcher) = search::matcher(&query)? else {
            return Ok(replace::Plan::default());
        };
        let keys = app
            .state::<index::NoteIndex>()
            .with(&root, |snapshot| search::notes_for(snapshot, &query))
            .unwrap_or_default();
        Ok(replace::plan(
            &root,
            &keys,
            &matcher,
            &replacement,
            query.regex,
        )?)
    })
    .await
    .map_err(|error| stopped("preview", error))?
}

/// Performs the changes the plan still holds — the window has taken out the
/// ones the person unticked.
#[tauri::command]
async fn apply_replace(
    app: tauri::AppHandle,
    plan: replace::Plan,
) -> Result<replace::Applied, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (applied, error) = replace::apply(&plan);
        let touched: Vec<PathBuf> = applied.paths.iter().map(PathBuf::from).collect();
        app.state::<index::NoteIndex>().changed(&touched);
        // Kept for the undo even when a later note failed: the notes written
        // before it are real, and forgetting them would leave no way back.
        *LAST_REPLACE.lock().expect("replace lock") = Some(applied.clone());
        match error {
            Some(error) => Err(error.into()),
            None => Ok(applied),
        }
    })
    .await
    .map_err(|error| stopped("replacement", error))?
}

/// Puts back the last replacement, note by note, except where a note has been
/// written since. Answers the notes it left alone for that reason.
#[tauri::command]
fn undo_replace(notes: tauri::State<'_, index::NoteIndex>) -> Result<Vec<String>, CommandError> {
    let Some(applied) = LAST_REPLACE.lock().expect("replace lock").take() else {
        return Ok(Vec::new());
    };
    let (kept, error) = replace::undo(&applied);
    let touched: Vec<PathBuf> = applied
        .restore
        .iter()
        .map(|file| file.path.clone())
        .collect();
    notes.changed(&touched);
    match error {
        Some(error) => Err(error.into()),
        None => Ok(kept),
    }
}

/// The replacement that may still be undone — one, like the rename's, for the
/// same reason: the bytes to put back are only the right bytes while nothing
/// else has been written over them.
static LAST_REPLACE: std::sync::Mutex<Option<replace::Applied>> = std::sync::Mutex::new(None);

/// What renaming a file would change, without changing any of it.
///
/// The dry run. Nothing on disk is touched by this call — it reads the vault's
/// notes, works out which links would break, and answers with the list. The
/// window shows it, and only a second call performs it.
#[tauri::command]
fn plan_rename(
    state: tauri::State<'_, VaultIndex>,
    kept: tauri::State<'_, session::Kept>,
    path: String,
    name: String,
) -> Result<rename::Plan, CommandError> {
    let from = PathBuf::from(&path);
    // The name is checked here rather than at the write: a plan for a name the
    // filesystem will refuse is a plan the person would approve and then watch
    // fail.
    files::check_name(&name)?;
    let parent = from.parent().ok_or_else(|| CommandError {
        message: "that file has nowhere to be renamed in".into(),
        read_only: false,
    })?;
    let to = parent.join(name.trim());

    let root = kept.vault_for(&from).ok_or_else(|| CommandError {
        message: "this file is not in a vault, so there are no links to follow".into(),
        read_only: false,
    })?;
    Ok(with_index(&state, root, |index| {
        rename::plan(&index.config, &index.links, &index.root, &from, &to)
    }))
}

/// Performs a plan: moves the file, then rewrites the links.
///
/// The plan comes back from the window rather than being recomputed here, so
/// what is performed is what was shown. It is recomputed against each file's
/// text at the moment of writing all the same — a note that changed between the
/// showing and the doing is skipped rather than spliced at offsets that no
/// longer mean anything.
#[tauri::command]
fn apply_rename(
    state: tauri::State<'_, VaultIndex>,
    notes: tauri::State<'_, index::NoteIndex>,
    plan: rename::Plan,
) -> Result<rename::Applied, CommandError> {
    let applied = rename::apply(&plan)?;
    notes.changed(&renamed_paths(&applied));
    // The vault's file list now names a file that has moved, and every link
    // answer in it was computed against the old name.
    *state.0.lock().expect("index lock") = None;
    // Held so the window can undo it with a word rather than a second plan.
    *LAST_RENAME.lock().expect("rename lock") = Some(applied.clone());
    Ok(applied)
}

/// Puts back the last rename: the files' exact bytes, then the name.
///
/// The window offers this while the tab is alive, which is what "undo" means
/// for something that touched other people's files: an offer with a horizon,
/// not a stack. What is put back is the bytes that were read before the write,
/// so the undo is a restore rather than a second rewrite that has to be right
/// about a vault that has moved on.
#[tauri::command]
fn undo_rename(
    state: tauri::State<'_, VaultIndex>,
    notes: tauri::State<'_, index::NoteIndex>,
) -> Result<Option<rename::Applied>, CommandError> {
    let held = LAST_RENAME.lock().expect("rename lock").take();
    let Some(applied) = held else {
        return Ok(None);
    };
    rename::undo(&applied)?;
    notes.changed(&renamed_paths(&applied));
    *state.0.lock().expect("index lock") = None;
    Ok(Some(applied))
}

/// Every path a rename touched: both names of the file, and each note whose
/// links it rewrote.
fn renamed_paths(applied: &rename::Applied) -> Vec<PathBuf> {
    [PathBuf::from(&applied.from), PathBuf::from(&applied.to)]
        .into_iter()
        .chain(applied.restore.iter().map(|file| file.path.clone()))
        .collect()
}

/// The rename that may still be undone.
///
/// One, not a stack. Undoing a rename means putting back the bytes that were
/// read before it, and those are only the right bytes while nothing else has
/// been written over them — which a second rename may well have done. A single
/// slot says exactly what is true: the last one, until something else happens.
static LAST_RENAME: std::sync::Mutex<Option<rename::Applied>> = std::sync::Mutex::new(None);

impl From<rename::RenameError> for CommandError {
    fn from(error: rename::RenameError) -> Self {
        Self {
            message: error.to_string(),
            read_only: false,
        }
    }
}

/// The notes a wikilink could be completed to, for what has been typed so far.
///
/// Ranked by the picker's own scorer, because the question is the same one:
/// "which file did you mean by these letters". A separate ranking here would be
/// a second answer to it, and the two would drift.
#[tauri::command]
fn complete_wikilink(
    state: tauri::State<'_, VaultIndex>,
    kept: tauri::State<'_, session::Kept>,
    document: String,
    query: String,
) -> Vec<WikilinkCompletion> {
    let document = PathBuf::from(document);
    let Some(root) = kept.vault_for(&document) else {
        return Vec::new();
    };
    with_index(&state, root, |index| {
        quick::search(&index.picker, &query)
            .into_iter()
            .filter_map(|hit| {
                let path = PathBuf::from(&hit.path);
                // A note links to itself with `[[#heading]]`, not by name, and
                // offering the open note as a completion of its own link is an
                // offer nobody takes.
                if path == document {
                    return None;
                }
                Some(WikilinkCompletion {
                    target: links::target_for(
                        &index.config,
                        &index.links,
                        &index.root,
                        &document,
                        &path,
                    ),
                    name: hit.name,
                    folder: hit.folder,
                    path: hit.path,
                })
            })
            .collect()
    })
}

/// One note offered while a wikilink is being typed.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikilinkCompletion {
    /// What to put between the brackets: the vault's own link format.
    target: String,
    /// The file's name, which is what the row leads with.
    name: String,
    /// The folders above it — the dimmer half of the row.
    folder: String,
    path: String,
}

/// The headings of a note, for completing `[[note#` and for following a link
/// into one.
#[tauri::command]
fn read_headings(path: String) -> Vec<String> {
    let Ok(doc) = document::read(Path::new(&path)) else {
        return Vec::new();
    };
    notes::headings_in(&doc.text)
}

/// The first lines of a note, for the card that appears when a link is hovered.
///
/// Short on purpose: the card is a glance at where a link goes, and a card
/// holding a whole note is the note, read in a box that cannot be scrolled. Front
/// matter comes off — it is the note's machinery, not its opening.
#[tauri::command]
fn peek_note(path: String) -> Option<NotePeek> {
    let doc = document::read(Path::new(&path)).ok()?;
    Some(NotePeek {
        text: notes::opening_of(&doc.text),
        name: Path::new(&path)
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default(),
    })
}

/// The opening of a note: what the card shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePeek {
    name: String,
    text: String,
}

/// The URL that opens a document in Obsidian, or nothing when it is not in a
/// vault and Obsidian would have no vault to open it in.
#[tauri::command]
fn obsidian_url(document: String) -> Option<String> {
    let document = PathBuf::from(document);
    // Obsidian's own vaults only: a folder opened here is not one it knows.
    let root = root::for_obsidian(&document)?;
    obsidian::open_url(&root, &document)
}

/// Lets every process waiting on this file go.
///
/// Called when a tab opened by `scheda --wait` closes. The path is the tab's
/// own, and `wait::release` turns it into a name in scheda's own directory —
/// nothing from here becomes a path to delete.
impl From<updates::Problem> for CommandError {
    fn from(problem: updates::Problem) -> Self {
        Self {
            message: problem.to_string(),
            read_only: false,
        }
    }
}

/// What is known of a newer scheda, without asking anybody.
#[tauri::command]
fn update_standing(app: tauri::AppHandle) -> updates::Standing {
    updates::standing(&app)
}

/// Looks for a newer scheda. `asked` is a person pressing the button; without
/// it the look is the daily one, which happens when a day has passed and says
/// nothing of a failure.
#[tauri::command]
async fn look_for_update(
    app: tauri::AppHandle,
    asked: bool,
) -> Result<updates::Standing, CommandError> {
    Ok(updates::look(&app, asked).await?)
}

#[tauri::command]
fn set_update_channel(app: tauri::AppHandle, channel: updates::Channel) -> updates::Standing {
    updates::follow(&app, channel)
}

#[tauri::command]
fn set_daily_look(app: tauri::AppHandle, daily: bool) -> updates::Standing {
    updates::look_daily(&app, daily)
}

/// What the newer scheda brings.
#[tauri::command]
async fn update_offer(app: tauri::AppHandle) -> Result<updates::Offer, CommandError> {
    Ok(updates::offer(&app).await?)
}

/// Brings the newer scheda down. The window goes on; putting it in this one's
/// place is `install_update`, when the window has put its text away.
#[tauri::command]
async fn bring_update(app: tauri::AppHandle) -> Result<(), CommandError> {
    Ok(updates::bring(&app).await?)
}

/// Puts the scheda brought down in this one's place and starts it.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), CommandError> {
    Ok(updates::install(&app).await?)
}

#[tauri::command]
fn release_waiter(path: String) -> Result<(), CommandError> {
    wait::release(Path::new(&path)).map_err(|error| CommandError {
        message: error.to_string(),
        read_only: false,
    })?;
    Ok(())
}

pub fn run() {
    // What a release is proven by (`release.toml`): the program saying what it
    // is, from the program itself. It opens nothing, and costs a launch nothing.
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("scheda {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    startup::mark_process_start();

    // The installer calls these; they do their work and exit without ever
    // creating a window. Checked before anything else so a registration run
    // costs nothing beyond the registry writes.
    #[cfg(windows)]
    if let Some(code) = handle_registration_flags() {
        std::process::exit(code);
    }

    let invocation = wait::parse(std::env::args().skip(1));
    // Resolved before anything is derived from it: the caller may have typed a
    // relative path, and the window compares paths with the tree's.
    let asked = invocation.file.as_deref().map(|argument| {
        let cwd = std::env::current_dir().unwrap_or_default();
        wait::Place::of(argument, &cwd)
    });

    // `--wait` puts this process in a different job entirely: it starts a
    // scheda that is not waiting, and then does nothing but watch for the tab
    // to close. It never builds a window of its own — see `wait` for why that
    // separation is the only arrangement that survives being the second launch.
    if invocation.wait {
        let code = match &asked {
            // A folder has no tab to close, so whoever waited on it would wait
            // until the waiter gave up on its own.
            Some(place) if place.path.is_dir() => {
                eprintln!(
                    "scheda --wait waits for a file, and {} is a folder",
                    place.path.display()
                );
                1
            }
            Some(place) => wait::run_as_waiter(place),
            // Nothing to wait for. Opening a window would be reasonable, but
            // the caller is blocked on this process and would stay blocked
            // until somebody closed it — for a file they never named.
            None => {
                eprintln!("scheda --wait needs a file to wait for");
                1
            }
        };
        std::process::exit(code);
    }

    // Read the file before anything else exists. A window that opens with the
    // text already in hand is the whole point of the ordering (ADR 0001); a
    // window that opens and then asks for a file has already lost the frame.
    //
    // A launch with no file puts back the one that was in front when the window
    // last closed, read here for the same reason: the restored window should
    // show its text in the first frame, not a blank one that fills a moment
    // later. The rest of the session waits until after that frame.
    //
    // A launch with a folder reads nothing here: there is no text to show
    // first, and what is in front is the folder (`setup` below).
    let (front, folder, line) = match asked {
        Some(place) if place.path.is_dir() => (None, Some(place.path), None),
        Some(place) => (Some(place.path), None, place.line),
        None => (session::load().front_file(), None, None),
    };
    let preloaded = front
        .as_deref()
        .filter(|path| path.is_file())
        .and_then(|path| match document::read(path) {
            Ok(doc) => {
                let mut file = OpenFile::new(path.to_path_buf(), doc);
                // Asked of the disk rather than of the command line: the
                // process that is waiting started this one *without* the flag,
                // so the sentinel is the only evidence a promise was made.
                file.awaited = wait::is_awaited(path);
                file.line = line;
                Some(file)
            }
            // A file we cannot decode still opens — read-only, with its bytes
            // shown as best we can — rather than starting to an empty window.
            Err(document::DocumentError::NotUtf8) => None,
            Err(_) => None,
        });
    startup::log("file read", startup::elapsed_ms());
    let bare = preloaded.is_none();

    tauri::Builder::default()
        // First, before anything else registers: a second launch has to hand
        // its file to the running window and get out of the way, not build a
        // second one. Everything below this line belongs to the first instance.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let handover = wait::parse(argv.iter().skip(1).cloned());

            // Relative to where the second launch was typed, not to where
            // this one was.
            let place = handover
                .file
                .map(|argument| wait::Place::of(&argument, Path::new(&cwd)))
                .filter(|place| place.path.exists());
            let Some(place) = place else {
                // A bare second launch means "show me the window I have".
                focus_main_window(app);
                return;
            };
            let handed = receive(&app.state::<session::Kept>(), &place.path, place.line);
            deliver(app, handed);
            focus_main_window(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    // Pressed, not released: the window should be there by the
                    // time the fingers leave the keys.
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        let _ = quicknote::show(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        // The dialog only ever returns a path; reading and writing it stays in
        // the core, so the webview still never touches the disk.
        .plugin(tauri_plugin_dialog::init())
        // Asks nobody anything by itself: the window does, after the text is
        // up (`updates`).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Preloaded(Mutex::new(preloaded)))
        .manage(handover::Mailbox::<Handed>::default())
        .manage(watch::Watch::default())
        .manage(VaultIndex::default())
        .manage(index::NoteIndex::new(index::directory()))
        .manage(Searches::default())
        .manage(quicknote::Held::default())
        .manage(session::Kept::new())
        .manage(updates::Held::default())
        .setup(move |app| {
            open_main_window(app.handle(), bare)?;
            // The folder the launch named waits with the second launches'
            // handovers until the window listens: the shell that shows it
            // loads after the first frame.
            if let Some(folder) = folder.as_deref() {
                let handed = receive(&app.state::<session::Kept>(), folder, None);
                deliver(app.handle(), handed);
            }
            // After the window, like everything that is not the text. A key
            // another program holds is not a reason to fail a launch; the
            // settings screen says what happened.
            let key = settings::load()
                .map(|settings| settings.quick_note_key)
                .unwrap_or_else(|_| settings::DEFAULT_QUICK_NOTE_KEY.to_string());
            quicknote::register(app.handle(), &key);
            Ok(())
        })
        .on_window_event(|window, event| {
            // The main window going is scheda quitting. The quick-note window,
            // hidden rather than closed between uses, would otherwise keep the
            // process alive with nothing on screen.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            take_preloaded,
            take_handovers,
            open_folder,
            close_folder,
            open_dropped,
            open_file,
            save_file,
            reread_file,
            file_differs,
            watch_vault,
            find_files,
            read_network,
            read_history,
            read_change,
            read_revision,
            plan_rename,
            apply_rename,
            undo_rename,
            resolve_wikilink,
            resolve_wikilinks,
            create_from_wikilink,
            complete_wikilink,
            read_headings,
            peek_note,
            obsidian_url,
            release_waiter,
            resolve_asset,
            read_tree,
            create_file,
            create_folder,
            rename_entry,
            delete_entry,
            paste_image,
            keep_draft,
            inline_picture,
            export_page,
            discard_draft,
            restore_drafts,
            report_first_paint,
            read_tags,
            search_vault,
            plan_replace,
            apply_replace,
            undo_replace,
            load_settings,
            settings_status,
            update_settings,
            load_session,
            save_session,
            show_quick_note,
            hide_quick_note,
            quick_note_status,
            quick_note_target,
            choose_quick_note_file,
            append_quick_note,
            remember_recent,
            forget_recent,
            update_standing,
            look_for_update,
            set_update_channel,
            set_daily_look,
            update_offer,
            bring_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("scheda failed to start");
}

/// Makes the window the configuration describes.
///
/// Made here for what the configuration cannot know and the page has to be told
/// before its first line runs. Whether there is a text on its way: a window
/// with nothing to open is given the address that shows the opening screen, and
/// a window with a file has no address that could (ADR 0024). And the theme
/// somebody chose, which the page itself learns only after the text is up: the
/// webview prefers it from the start, so nothing is drawn in the other one.
fn open_main_window(app: &tauri::AppHandle, bare: bool) -> tauri::Result<()> {
    let mut window = app.config().app.windows[0].clone();
    if bare {
        window.url = tauri::WebviewUrl::App("index.html#bare".into());
    }
    window.theme = settings::load()
        .ok()
        .and_then(|settings| settings.theme.of_window());
    tauri::WebviewWindowBuilder::from_config(app, &window)?.build()?;
    Ok(())
}

/// The event a second launch uses to hand its file or folder to the running
/// window — one event for every kind, so a window that listens to it cannot
/// be listening to one kind and not another.
const HANDED_EVENT: &str = "scheda://handed";

/// The event for a file the core wrote on the window's behalf from somewhere
/// else — a quick note — so a tab showing it can catch up.
const FILE_WRITTEN_EVENT: &str = "scheda://file-written";

/// Brings the running window forward, since the user just asked for it by
/// launching the application again.
fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Handles `--register` and `--unregister`, returning the exit code when one of
/// them was asked for.
///
/// These exist for the installer, which is why they are flags rather than a
/// visible feature: a notepad has no business showing the user a registry
/// screen, and the shell registration has to happen at install and uninstall
/// time regardless of whether the app is ever launched.
#[cfg(windows)]
fn handle_registration_flags() -> Option<i32> {
    let flag = std::env::args().nth(1)?;
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => {
            eprintln!("cannot locate the running executable: {error}");
            return Some(1);
        }
    };

    let result = match flag.as_str() {
        "--register" => associations::register(&exe),
        "--unregister" => associations::unregister(),
        _ => return None,
    };

    match result {
        Ok(()) => Some(0),
        Err(error) => {
            eprintln!("{error}");
            Some(1)
        }
    }
}

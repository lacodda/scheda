//! A newer scheda: whether there is one, what it brings, and putting it in this
//! one's place.
//!
//! Nothing is installed unasked. Once a day, after the text is on screen, the
//! newest release says its number; a press brings it down, holds it to its
//! signature and installs it (ADR 0025).
//!
//! There are two channels. The stable one is what everybody gets. The alpha is
//! early builds of the next major version, `2.0.0-alpha.3`, for whoever chose
//! it, and a finished version when that is newer. Which version each offers now
//! is said by `channels.json`, a file on the page of the latest stable release:
//! one address for as long as there is one, and none of GitHub's questions
//! counted by the hour from everybody behind one address.
//!
//! What a release brings is its `latest.json`: the versions it follows, in the
//! changelog's own words, and each installer with its signature.

use crate::stored::{self, Found, Kind};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error as Cause, Update, UpdaterExt};

/// The project's releases, as a person sees them.
const PLACE: &str = "https://github.com/lacodda/scheda/releases";
/// Names another place that answers as they do: a mirror, or a rehearsal. What
/// it offers is held to the same signature.
const PLACE_VARIABLE: &str = "SCHEDA_RELEASES";
/// The file of a release that says what it brings.
const FEED: &str = "latest.json";
/// The file of the latest stable release that says what each channel offers.
const CHANNELS: &str = "channels.json";
/// The event a download says how far it is on.
const PROGRESS_EVENT: &str = "scheda://update-progress";
/// How often it says so.
const SAY_EVERY: Duration = Duration::from_millis(150);
/// How long an answer about the newest release is waited for.
const PATIENCE: Duration = Duration::from_secs(15);
/// How long between looks nobody asked for.
const DAY: u64 = 24 * 60 * 60;

/// The file's formats. It appeared with scheda 0.22, numbered from the start.
pub const FORMAT: Kind = Kind {
    name: "updates",
    first: 1,
    current: 1,
    steps: &[],
    pretty: true,
};

/// Which releases this machine is offered.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Alpha,
}

/// What this machine follows, and what was heard last.
///
/// In the local directory, not the one that roams: which scheda is installed
/// is a fact about one machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Updates {
    /// The channel somebody chose; none until they did.
    pub channel: Option<Channel>,
    /// Whether to look by itself, once a day.
    pub daily: bool,
    /// When the releases were last asked, in seconds since 1970, whether or not
    /// they answered: a machine that is offline asks again tomorrow.
    pub tried: Option<u64>,
    /// When they last answered.
    pub answered: Option<u64>,
    /// The version they said was the newest.
    pub newest: Option<String>,
}

impl Default for Updates {
    fn default() -> Self {
        Self {
            channel: None,
            daily: true,
            tried: None,
            answered: None,
            newest: None,
        }
    }
}

impl Updates {
    /// The channel followed. An early build on a machine where nobody chose
    /// came from the alpha, and goes on with it.
    fn followed(&self, current: &str) -> Channel {
        self.channel.unwrap_or(if is_early(current) {
            Channel::Alpha
        } else {
            Channel::Stable
        })
    }

    /// Whether it is time to look without being asked. A clock set back would
    /// put the last look in the future, and that is no reason never to look.
    fn is_due(&self, now: u64) -> bool {
        self.daily
            && self
                .tried
                .is_none_or(|tried| now < tried || now - tried >= DAY)
    }
}

fn file_path() -> Option<PathBuf> {
    crate::home::local().map(|directory| directory.join("updates.json"))
}

fn load_from(path: &Path) -> Updates {
    match stored::read(path, &FORMAT) {
        Ok(Found::Read(updates)) => updates,
        Ok(Found::Newer { value, .. }) => value.unwrap_or_default(),
        Ok(Found::Missing) | Err(_) => Updates::default(),
    }
}

/// The file, and what it could not be told.
///
/// A file written by a newer scheda is left as it is, and a disk may be full.
/// Neither is a reason to say nothing about updates, so what was not written
/// holds for as long as this process runs.
///
/// One at a time: a look writes what it heard, a press what was chosen.
struct Kept(Mutex<Option<Updates>>);

static KEPT: Kept = Kept(Mutex::new(None));

impl Kept {
    fn read(&self, path: Option<&Path>) -> Updates {
        let unwritten = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        unwritten
            .clone()
            .or_else(|| path.map(load_from))
            .unwrap_or_default()
    }

    fn change(&self, path: Option<&Path>, edit: impl FnOnce(&mut Updates)) -> Updates {
        let mut unwritten = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let mut updates = unwritten
            .take()
            .or_else(|| path.map(load_from))
            .unwrap_or_default();
        edit(&mut updates);
        if path.is_none_or(|path| stored::write(path, &FORMAT, &updates).is_err()) {
            *unwritten = Some(updates.clone());
        }
        updates
    }
}

fn load() -> Updates {
    KEPT.read(file_path().as_deref())
}

/// Changes what is kept, and gives it as it is then.
fn change(edit: impl FnOnce(&mut Updates)) -> Updates {
    KEPT.change(file_path().as_deref(), edit)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Whether `latest` is a later version than `current`: `2.0.0` after
/// `2.0.0-alpha.3`, and that after every `1.x`.
fn is_newer(latest: &str, current: &str) -> bool {
    match (Version::parse(latest), Version::parse(current)) {
        (Ok(latest), Ok(current)) => latest > current,
        _ => false,
    }
}

fn is_early(version: &str) -> bool {
    Version::parse(version).is_ok_and(|version| !version.pre.is_empty())
}

/// Why there is no update, in words for a person.
#[derive(Debug, thiserror::Error)]
pub enum Problem {
    #[error("The releases could not be read: {0}")]
    NoAnswer(String),
    #[error("The update is not signed by scheda, so it was not installed.")]
    NotSigned,
    #[error("scheda was not updated: {0}")]
    NotPutInPlace(String),
    #[error("There is no newer version to install.")]
    NothingNewer,
    #[error("This copy of scheda does not replace itself.")]
    ByHand,
    #[error("scheda was not updated: its settings and drafts could not be copied first: {0}")]
    NotCopied(std::io::Error),
}

impl From<Cause> for Problem {
    fn from(cause: Cause) -> Self {
        match cause {
            Cause::Reqwest(cause) => Self::NoAnswer(innermost(&cause)),
            Cause::Network(cause) => Self::NoAnswer(cause),
            Cause::ReleaseNotFound => Self::NoAnswer(cause.to_string()),
            Cause::Minisign(_)
            | Cause::Base64(_)
            | Cause::SignatureUtf8(_)
            | Cause::MissingSignedVersion
            | Cause::SignedVersionMismatch { .. } => Self::NotSigned,
            _ => Self::NotPutInPlace(cause.to_string()),
        }
    }
}

/// What a network error comes down to. The outermost one repeats the address;
/// the one at the bottom says that the name was not found, or nobody answered.
fn innermost(error: &dyn std::error::Error) -> String {
    let mut error = error;
    while let Some(source) = error.source() {
        error = source;
    }
    error.to_string()
}

/// A release, as its [`FEED`] says it.
#[derive(Debug, Clone)]
pub struct Release {
    version: String,
    notes: String,
    /// The whole file: the installer is taken from it.
    raw: Value,
}

impl Release {
    fn read(text: &str) -> Option<Self> {
        let raw: Value = serde_json::from_str(text).ok()?;
        let version = raw.get("version")?.as_str()?.trim_start_matches('v');
        Version::parse(version).ok()?;
        Some(Self {
            version: version.to_owned(),
            notes: raw
                .get("notes")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            raw,
        })
    }

    /// Whether it was built for `system`. An early build may be out for some
    /// systems only.
    fn comes_to(&self, system: &str) -> bool {
        self.raw
            .get("platforms")
            .is_some_and(|platforms| platforms.get(system).is_some())
    }
}

/// One version of the changelog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Section {
    pub version: String,
    /// The day it came out, as written: `2027-01-14`.
    pub released: Option<String>,
    /// What it brings, in markdown.
    pub notes: String,
}

/// A version's heading in the changelog, `## [x.y.z] - 2027-01-14`: the version
/// and the day.
fn heading(line: &str) -> Option<(&str, Option<&str>)> {
    let (version, rest) = line.strip_prefix("## [")?.split_once(']')?;
    let day = rest.trim().trim_start_matches('-').trim();
    Some((version, (!day.is_empty()).then_some(day)))
}

/// What came out after `current`, in the changelog's order.
///
/// After, and not above in number: the changelog is written newest first, so
/// what is new is what stands over this version's own section. Two lines come
/// out side by side - 1.2.0 after 2.0.0-alpha.3 - and the numbers would hide
/// the one. They decide only where this version has no section: it lies further
/// back than the notes reach, or was never released.
fn since(changelog: &str, current: &str) -> Vec<Section> {
    let mut sections: Vec<Section> = Vec::new();
    for line in changelog.lines() {
        if let Some((version, day)) = heading(line) {
            sections.push(Section {
                version: version.to_owned(),
                released: day.map(str::to_owned),
                notes: String::new(),
            });
        } else if let Some(section) = sections.last_mut() {
            section.notes.push_str(line);
            section.notes.push('\n');
        }
    }
    match sections
        .iter()
        .position(|section| section.version == current)
    {
        Some(own) => sections.truncate(own),
        None => sections.retain(|section| is_newer(&section.version, current)),
    }
    for section in &mut sections {
        section.notes = section.notes.trim().to_owned();
    }
    sections
}

/// The place the releases are at.
fn place() -> String {
    std::env::var(PLACE_VARIABLE)
        .ok()
        .filter(|place| !place.is_empty())
        .map_or_else(
            || PLACE.to_owned(),
            |place| place.trim_end_matches('/').to_owned(),
        )
}

fn client() -> Result<reqwest::Client, Problem> {
    // rustls comes without a provider, and one is chosen for the whole program:
    // this is the updater's own choice, made earlier. An error means that it is
    // made already.
    #[expect(
        deprecated,
        reason = "the one the updater brings; another would be a second TLS in the program"
    )]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .user_agent("scheda")
        .timeout(PATIENCE)
        .build()
        .map_err(|cause| Problem::NoAnswer(innermost(&cause)))
}

/// The text at `address`; none when nothing is there.
async fn read(client: &reqwest::Client, address: &str) -> Result<Option<String>, Problem> {
    let no_answer = |cause: reqwest::Error| Problem::NoAnswer(innermost(&cause));
    let answer = client.get(address).send().await.map_err(no_answer)?;
    if answer.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let answer = answer.error_for_status().map_err(no_answer)?;
    answer.text().await.map(Some).map_err(no_answer)
}

/// The version the alpha channel offers, by the list of channels.
fn offered_to_alpha(channels: &str) -> Option<String> {
    let channels: Value = serde_json::from_str(channels).ok()?;
    let version = channels.get("channels")?.get("alpha")?.get("version")?;
    // Held to being a number before it becomes part of an address.
    Version::parse(version.as_str()?)
        .ok()
        .map(|version| version.to_string())
}

/// The newest release `channel` offers `system`, whether or not it is newer
/// than this one.
async fn newest(
    place: &str,
    channel: Channel,
    system: Option<&str>,
) -> Result<Option<Release>, Problem> {
    let client = client()?;
    let comes = |release: &Release| system.is_none_or(|system| release.comes_to(system));

    if channel == Channel::Alpha {
        let list = read(&client, &format!("{place}/latest/download/{CHANNELS}")).await?;
        if let Some(version) = list.as_deref().and_then(offered_to_alpha) {
            let feed = read(&client, &format!("{place}/download/v{version}/{FEED}")).await?;
            if let Some(release) = feed.as_deref().and_then(Release::read).filter(&comes) {
                return Ok(Some(release));
            }
        }
    }
    let Some(feed) = read(&client, &format!("{place}/latest/download/{FEED}")).await? else {
        return Err(Problem::NoAnswer(
            "the latest release does not say what it brings".into(),
        ));
    };
    Release::read(&feed)
        .map(|release| Some(release).filter(comes))
        .ok_or_else(|| Problem::NoAnswer("the answer was not understood".into()))
}

/// What the window knows of updates.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub version: String,
    pub channel: Channel,
    pub daily: bool,
    /// When the releases last answered, in seconds since 1970.
    pub answered: Option<u64>,
    /// The version that is out, when it is newer than this one.
    pub newer: Option<String>,
    /// This is an early build of the next major version.
    pub early: bool,
}

impl Standing {
    fn of(updates: &Updates, current: &str) -> Self {
        Self {
            version: current.to_owned(),
            channel: updates.followed(current),
            daily: updates.daily,
            answered: updates.answered,
            newer: updates
                .newest
                .clone()
                .filter(|newest| is_newer(newest, current)),
            early: is_early(current),
        }
    }
}

/// What is offered: every version on the way, and how it gets here.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub version: String,
    pub sections: Vec<Section>,
    /// The page of the release.
    pub page: String,
    /// The command that updates a copy that does not replace itself.
    pub by_hand: Option<&'static str>,
}

/// The release last heard of, and the one brought down.
#[derive(Default)]
pub struct Held {
    heard: Mutex<Option<Release>>,
    brought: Mutex<Option<Brought>>,
    /// One question at a time: the daily look and a press on the button may
    /// come together.
    asking: tauri::async_runtime::Mutex<()>,
}

struct Brought {
    update: Update,
    bytes: Vec<u8>,
}

fn version_of(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Whether an update can be told from a file somebody else made. A scheda
/// trusts the key it was built with, and one built without a key has nothing to
/// hold an update to.
fn knows_the_key(plugins: &tauri::utils::config::PluginConfig) -> bool {
    plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

/// Whether the installer put this copy where it is, and so can put another in
/// its place.
///
/// The bundle's own word is not enough on Windows: the archive of a release
/// carries the very bytes the setup installs, so a copy unpacked apart says it
/// came from the setup - and the setup would update the one in its usual
/// place instead. Where the setup put it, its uninstaller stands beside it.
fn put_by_installer() -> bool {
    use tauri::utils::config::BundleType;
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::Nsis) => std::env::current_exe()
            .ok()
            .and_then(|program| Some(program.parent()?.join("uninstall.exe").is_file()))
            .unwrap_or(false),
        Some(BundleType::AppImage) => std::env::var_os("APPIMAGE").is_some(),
        Some(BundleType::App) => true,
        _ => false,
    }
}

fn replaces_itself(app: &AppHandle) -> bool {
    knows_the_key(&app.config().plugins) && put_by_installer()
}

/// The command that installs the newest scheda, the README's.
const COMMAND: &str = if cfg!(windows) {
    "irm https://raw.githubusercontent.com/lacodda/scheda/main/tools/install.ps1 | iex"
} else {
    "curl -fsSL https://raw.githubusercontent.com/lacodda/scheda/main/tools/install.sh | sh"
};

/// Asks for the newest release and writes down what was heard.
async fn ask(app: &AppHandle) -> Result<(Updates, Option<Release>), Problem> {
    let held = app.state::<Held>();
    let _one = held.asking.lock().await;
    let current = version_of(app);
    let channel = load().followed(&current);
    let answer = newest(&place(), channel, tauri_plugin_updater::target().as_deref()).await;
    let at = now();
    let release = match answer {
        Ok(release) => release,
        Err(problem) => {
            change(|updates| updates.tried = Some(at));
            return Err(problem);
        }
    };
    let updates = change(|updates| {
        updates.tried = Some(at);
        // Somebody chose the other channel while this was being asked: what was
        // heard is the answer to the question before.
        if updates.followed(&current) == channel {
            updates.answered = Some(at);
            updates.newest = release.as_ref().map(|release| release.version.clone());
        }
    });
    held.heard
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone_from(&release);
    Ok((updates, release))
}

/// The newer release: the one heard of already, or the answer to asking now.
async fn newer(app: &AppHandle) -> Result<Release, Problem> {
    let current = version_of(app);
    let known = app
        .state::<Held>()
        .heard
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let release = match known {
        Some(release) => Some(release),
        None => ask(app).await?.1,
    };
    release
        .filter(|release| is_newer(&release.version, &current))
        .ok_or(Problem::NothingNewer)
}

/// What is known, without asking anybody.
pub fn standing(app: &AppHandle) -> Standing {
    Standing::of(&load(), &version_of(app))
}

/// Looks for a newer release: when asked to, and otherwise once a day.
pub async fn look(app: &AppHandle, asked: bool) -> Result<Standing, Problem> {
    if !asked && !load().is_due(now()) {
        return Ok(standing(app));
    }
    match ask(app).await {
        Ok((updates, _)) => Ok(Standing::of(&updates, &version_of(app))),
        Err(problem) if asked => Err(problem),
        Err(_) => Ok(standing(app)),
    }
}

/// Follows `channel` from now on. What was heard on the other one is no news
/// here, so it is forgotten and the next look is due.
pub fn follow(app: &AppHandle, channel: Channel) -> Standing {
    let current = version_of(app);
    let updates = change(|updates| turn_to(updates, channel, &current));
    if updates.newest.is_none() {
        *app.state::<Held>()
            .heard
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }
    Standing::of(&updates, &current)
}

fn turn_to(updates: &mut Updates, channel: Channel, current: &str) {
    if updates.followed(current) != channel {
        updates.newest = None;
        updates.tried = None;
        updates.answered = None;
    }
    updates.channel = Some(channel);
}

pub fn look_daily(app: &AppHandle, daily: bool) -> Standing {
    let updates = change(|updates| updates.daily = daily);
    Standing::of(&updates, &version_of(app))
}

/// What the newer release brings.
pub async fn offer(app: &AppHandle) -> Result<Offer, Problem> {
    let release = newer(app).await?;
    let mut sections = since(&release.notes, &version_of(app));
    if sections.is_empty() {
        // Words that are no changelog are shown as they are.
        sections.push(Section {
            version: release.version.clone(),
            released: None,
            notes: release.notes.trim().to_owned(),
        });
    }
    Ok(Offer {
        page: format!("{}/tag/v{}", place(), release.version),
        by_hand: (!replaces_itself(app)).then_some(COMMAND),
        version: release.version,
        sections,
    })
}

/// How far a download is on.
#[derive(Clone, Serialize)]
struct Progress {
    done: u64,
    whole: Option<u64>,
}

/// Brings the newer release down and holds it to its signature. Nothing of this
/// scheda has changed when it returns, and nobody has been asked to stop.
pub async fn bring(app: &AppHandle) -> Result<(), Problem> {
    if !replaces_itself(app) {
        return Err(Problem::ByHand);
    }
    let release = newer(app).await?;
    let leaving = move || {
        // The installer ends every scheda, and one of them may be a program's
        // editor: whoever waits for it goes on with the file as it was saved,
        // as when its tab is closed.
        if crate::wait::release_all() > 0 {
            std::thread::sleep(crate::wait::TO_NOTICE);
        }
    };
    let update = app
        .updater_builder()
        // Restarted without what this one was started with. It would hand the
        // new one a file closed since, by a path from a folder it is not in;
        // the session knows better what was open.
        .restart_after_install(false)
        .installer_arg("/R")
        .on_before_exit(leaving)
        .build()?
        // The signature is held to the version the release says it is: an old
        // installer, truly signed, does not pass for a new one.
        .restore_update(release.raw)?
        .ok_or(Problem::NothingNewer)?;

    let mut done = 0;
    let mut said: Option<Instant> = None;
    let telling = app.clone();
    let on_chunk = |count: usize, whole: Option<u64>| {
        done += count as u64;
        if said.is_none_or(|said| said.elapsed() >= SAY_EVERY) || Some(done) == whole {
            said = Some(Instant::now());
            let _ = telling.emit(PROGRESS_EVENT, Progress { done, whole });
        }
    };
    let bytes = update.download(on_chunk, || {}).await?;
    *app.state::<Held>()
        .brought
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(Brought { update, bytes });
    Ok(())
}

/// Puts what was brought down in this scheda's place. On Windows the installer
/// takes over and this process is gone before it returns.
pub async fn install(app: &AppHandle) -> Result<(), Problem> {
    let brought = app
        .state::<Held>()
        .brought
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
        .ok_or(Problem::NothingNewer)?;
    let current = version_of(app);
    if is_early(&brought.update.version) && !is_early(&current) {
        copy_before_alpha(&current).map_err(Problem::NotCopied)?;
    }
    tauri::async_runtime::spawn_blocking(move || brought.update.install(brought.bytes))
        .await
        .map_err(|cause| Problem::NotPutInPlace(cause.to_string()))??;
    restart(app);
}

/// Starts the scheda that was just put in this one's place, without what this
/// one was started with.
fn restart(app: &AppHandle) -> ! {
    if crate::wait::release_all() > 0 {
        std::thread::sleep(crate::wait::TO_NOTICE);
    }
    let mut env = app.env();
    env.args_os.truncate(1);
    app.cleanup_before_exit();
    // Let go of first: the new one would find a scheda open, hand over to it
    // and end, and then this one would end as well.
    tauri_plugin_single_instance::destroy(app);
    tauri::process::restart(&env)
}

/// Copies what a stable scheda keeps before the first early build reads it: the
/// settings, the session and the drafts. The way back from an alpha is this
/// copy; without it there is no update.
fn copy_before_alpha(current: &str) -> std::io::Result<()> {
    let Some(config) = crate::home::config() else {
        return Ok(());
    };
    copy_kept(&config, &config.join(format!("before-alpha-{current}")))
}

fn copy_kept(from: &Path, to: &Path) -> std::io::Result<()> {
    for name in ["settings.json", "session.json"] {
        copy_file(&from.join(name), &to.join(name))?;
    }
    let drafts = match std::fs::read_dir(from.join("drafts")) {
        Ok(drafts) => drafts,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for draft in drafts {
        let draft = draft?;
        copy_file(&draft.path(), &to.join("drafts").join(draft.file_name()))?;
    }
    Ok(())
}

/// Copies a file into a directory made for it; one that is not there needs no
/// copy.
fn copy_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_file() {
        return Ok(());
    }
    if let Some(directory) = to.parent() {
        std::fs::create_dir_all(directory)?;
    }
    std::fs::copy(from, to).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::io::{BufRead as _, BufReader, Write as _};
    use std::net::TcpListener;
    use std::sync::Arc;

    /// Answers as the releases do: a file for a path, and 404 for any other.
    /// Gives back its address and what it was asked.
    fn releases(files: &[(&str, String)]) -> (String, Arc<Mutex<Vec<String>>>) {
        let files: BTreeMap<String, String> = files
            .iter()
            .map(|(path, text)| ((*path).to_owned(), text.clone()))
            .collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let place = format!("http://{}/releases", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let request = lines.next().unwrap().unwrap();
                while lines
                    .next()
                    .is_some_and(|line| line.is_ok_and(|line| !line.is_empty()))
                {}
                let path = request.split(' ').nth(1).unwrap();
                let path = path.strip_prefix("/releases/").unwrap_or(path).to_owned();
                let (status, body) = match files.get(&path) {
                    Some(text) => ("200 OK", text.as_str()),
                    None => ("404 Not Found", ""),
                };
                log.lock().unwrap().push(path);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (place, asked)
    }

    fn feed(version: &str, systems: &[&str]) -> String {
        let platforms: serde_json::Map<String, Value> = systems
            .iter()
            .map(|system| ((*system).to_owned(), serde_json::json!({ "url": "…" })))
            .collect();
        serde_json::json!({ "version": version, "notes": "", "platforms": platforms }).to_string()
    }

    fn channels(alpha: &str) -> String {
        serde_json::json!({
            "format": 1,
            "channels": { "stable": { "version": "1.4.0" }, "alpha": { "version": alpha } }
        })
        .to_string()
    }

    fn found(place: &str, channel: Channel) -> Result<Option<String>, String> {
        tauri::async_runtime::block_on(newest(place, channel, Some("windows-x86_64")))
            .map(|release| release.map(|release| release.version))
            .map_err(|problem| problem.to_string())
    }

    const HERE: &[&str] = &["windows-x86_64"];

    #[test]
    fn the_stable_channel_asks_one_address() {
        let (place, asked) = releases(&[
            ("latest/download/latest.json", feed("1.4.0", HERE)),
            ("latest/download/channels.json", channels("2.0.0-alpha.3")),
        ]);
        assert_eq!(
            found(&place, Channel::Stable).unwrap().as_deref(),
            Some("1.4.0")
        );
        assert_eq!(*asked.lock().unwrap(), ["latest/download/latest.json"]);
    }

    #[test]
    fn the_alpha_channel_is_offered_what_the_list_says() {
        let (place, _) = releases(&[
            ("latest/download/latest.json", feed("1.4.0", HERE)),
            ("latest/download/channels.json", channels("2.0.0-alpha.3")),
            (
                "download/v2.0.0-alpha.3/latest.json",
                feed("2.0.0-alpha.3", HERE),
            ),
        ]);
        assert_eq!(
            found(&place, Channel::Alpha).unwrap().as_deref(),
            Some("2.0.0-alpha.3")
        );
    }

    #[test]
    fn an_alpha_that_is_not_there_for_this_system_leaves_the_stable_one() {
        // Built for another system, promised and not yet up, and no list at
        // all: a project with no early builds has none.
        for files in [
            vec![
                ("latest/download/channels.json", channels("2.0.0-alpha.3")),
                (
                    "download/v2.0.0-alpha.3/latest.json",
                    feed("2.0.0-alpha.3", &["darwin-aarch64"]),
                ),
            ],
            vec![("latest/download/channels.json", channels("2.0.0-alpha.3"))],
            // Not a number, and so not an address either.
            vec![("latest/download/channels.json", channels("../../other"))],
            vec![],
        ] {
            let mut files = files;
            files.push(("latest/download/latest.json", feed("1.4.0", HERE)));
            let (place, asked) = releases(&files);
            assert_eq!(
                found(&place, Channel::Alpha).unwrap().as_deref(),
                Some("1.4.0")
            );
            assert!(!asked.lock().unwrap().iter().any(|path| path.contains("..")));
        }
    }

    #[test]
    fn a_release_that_is_not_for_this_system_is_no_release_here() {
        let (place, _) = releases(&[(
            "latest/download/latest.json",
            feed("1.4.0", &["linux-x86_64"]),
        )]);
        assert_eq!(found(&place, Channel::Stable), Ok(None));
    }

    #[test]
    fn no_answer_is_not_the_newest_version() {
        // Nothing listens there, nothing is there, and what is there is not
        // what was asked for: none of them says that this is the newest.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let nobody = format!("http://{}/releases", listener.local_addr().unwrap());
        drop(listener);
        let (empty, _) = releases(&[]);
        let (other, _) = releases(&[("latest/download/latest.json", "<html>".into())]);
        for place in [nobody, empty, other] {
            let said = found(&place, Channel::Stable).unwrap_err();
            assert!(
                said.starts_with("The releases could not be read: "),
                "{said}"
            );
            assert!(!said.contains("http"), "the address is no use here: {said}");
        }
    }

    #[test]
    fn an_early_build_stands_between_two_majors() {
        let order = ["1.99.0", "2.0.0-alpha.2", "2.0.0-alpha.10", "2.0.0"];
        for pair in order.windows(2) {
            assert!(is_newer(pair[1], pair[0]), "{pair:?}");
            assert!(!is_newer(pair[0], pair[1]), "{pair:?}");
        }
        assert!(!is_newer("2.0.0", "2.0.0") && !is_newer("nightly", "2.0.0"));
        assert!(is_early("2.0.0-alpha.1") && !is_early("2.0.0"));
    }

    const CHANGELOG: &str = "# Changelog\n\nWords of its own.\n\n\
        ## [2.0.0-alpha.4] - 2027-02-03\n\n### Features\n- Four\n\n\
        ## [1.40.0] - 2027-02-02\n- Forty\n\n\
        ## [2.0.0-alpha.3] - 2027-02-01\n- Three\n\n\
        ## [1.39.0]\n- Known\n";

    fn versions(sections: &[Section]) -> Vec<&str> {
        sections
            .iter()
            .map(|section| section.version.as_str())
            .collect()
    }

    #[test]
    fn what_is_new_is_every_version_since_this_one_in_the_order_they_came() {
        let new = since(CHANGELOG, "2.0.0-alpha.3");
        // A finished version that came out in between, though its number is
        // the smaller.
        assert_eq!(versions(&new), ["2.0.0-alpha.4", "1.40.0"]);
        assert_eq!(new[0].released.as_deref(), Some("2027-02-03"));
        assert_eq!(new[0].notes, "### Features\n- Four");
        assert_eq!(new[1].notes, "- Forty");
        // No day written, no day said.
        assert_eq!(since(CHANGELOG, "1.0.0")[3].released, None);
    }

    #[test]
    fn a_version_the_changelog_does_not_know_goes_by_its_number() {
        assert_eq!(
            versions(&since(CHANGELOG, "1.39.5")),
            ["2.0.0-alpha.4", "1.40.0", "2.0.0-alpha.3"]
        );
        assert!(since(CHANGELOG, "3.0.0").is_empty());
        assert!(since("Mended.", "1.0.0").is_empty());
    }

    #[test]
    fn the_daily_look_is_once_a_day_and_can_be_turned_off() {
        let at = |tried| Updates {
            tried,
            ..Updates::default()
        };
        assert!(at(None).is_due(DAY));
        assert!(!at(Some(DAY)).is_due(2 * DAY - 1));
        assert!(at(Some(DAY)).is_due(2 * DAY));
        // The clock was set back.
        assert!(at(Some(9 * DAY)).is_due(DAY));
        let off = Updates {
            daily: false,
            ..Updates::default()
        };
        assert!(!off.is_due(DAY));
    }

    #[test]
    fn a_machine_that_never_chose_goes_on_with_the_line_it_came_from() {
        let mut updates = Updates::default();
        assert_eq!(updates.followed("1.0.0"), Channel::Stable);
        assert_eq!(updates.followed("2.0.0-alpha.1"), Channel::Alpha);
        for chosen in [Channel::Stable, Channel::Alpha] {
            updates.channel = Some(chosen);
            assert_eq!(updates.followed("1.0.0"), chosen);
            assert_eq!(updates.followed("2.0.0-alpha.1"), chosen);
        }
    }

    #[test]
    fn what_was_heard_on_the_other_channel_is_forgotten() {
        let heard = Updates {
            tried: Some(5),
            answered: Some(5),
            newest: Some("2.0.0-alpha.3".into()),
            ..Updates::default()
        };
        // Chosen again, it is the same answer.
        let mut same = heard.clone();
        turn_to(&mut same, Channel::Stable, "1.0.0");
        assert_eq!(same.newest, heard.newest);
        let mut other = heard;
        turn_to(&mut other, Channel::Alpha, "1.0.0");
        assert_eq!((other.newest.clone(), other.answered), (None, None));
        assert!(other.is_due(6));
    }

    #[test]
    fn a_choice_that_cannot_be_written_down_holds_while_the_window_is_open() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("updates.json");
        let kept = Kept(Mutex::new(None));
        kept.change(Some(&path), |updates| updates.daily = false);
        assert!(!load_from(&path).daily);
        // From now on the file is a newer scheda's.
        let theirs = r#"{"format":99,"daily":false,"other":1}"#;
        std::fs::write(&path, theirs).unwrap();
        kept.change(Some(&path), |updates| {
            updates.channel = Some(Channel::Alpha);
        });
        kept.change(Some(&path), |updates| updates.tried = Some(5));
        let held = kept.read(Some(&path));
        assert_eq!(
            (held.channel, held.daily, held.tried),
            (Some(Channel::Alpha), false, Some(5))
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), theirs);
    }

    #[test]
    fn only_a_later_version_is_said_to_be_out() {
        let said = |newest: &str| {
            let updates = Updates {
                newest: Some(newest.into()),
                ..Updates::default()
            };
            Standing::of(&updates, "1.4.0").newer
        };
        assert_eq!(said("1.5.0").as_deref(), Some("1.5.0"));
        // Written down before the update that brought this very version.
        assert_eq!(said("1.4.0"), None);
        assert_eq!(said("1.3.0"), None);
    }

    #[test]
    fn a_scheda_built_without_a_key_installs_nothing_by_itself() {
        let with = |updater: Value| {
            let plugins = serde_json::json!({ "updater": updater });
            serde_json::from_value::<tauri::utils::config::PluginConfig>(plugins).unwrap()
        };
        assert!(knows_the_key(&with(
            serde_json::json!({ "pubkey": "dW50" })
        )));
        assert!(!knows_the_key(&with(serde_json::json!({ "pubkey": " " }))));
        assert!(!knows_the_key(&with(serde_json::json!({}))));
    }

    #[test]
    fn the_command_by_hand_is_the_readmes() {
        let readme = include_str!("../../README.md");
        assert!(readme.contains(COMMAND), "{COMMAND}");
    }

    #[test]
    fn the_way_back_from_an_alpha_holds_the_settings_the_session_and_the_drafts() {
        let home = tempfile::tempdir().unwrap();
        let from = home.path();
        std::fs::create_dir(from.join("drafts")).unwrap();
        std::fs::write(from.join("settings.json"), "{}").unwrap();
        std::fs::write(from.join("drafts").join("1.md"), "typed").unwrap();
        // A folder of an older copy is none of it, and a session that was never
        // written is no failure.
        std::fs::create_dir(from.join("before-alpha-1.0.0")).unwrap();
        let to = from.join("before-alpha-1.4.0");
        copy_kept(from, &to).unwrap();
        assert_eq!(
            std::fs::read_to_string(to.join("settings.json")).unwrap(),
            "{}"
        );
        assert_eq!(
            std::fs::read_to_string(to.join("drafts").join("1.md")).unwrap(),
            "typed"
        );
        assert!(!to.join("session.json").exists());
    }
}

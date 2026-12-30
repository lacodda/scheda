//! The byte-for-byte gate.
//!
//! Opening a file and saving it without an edit must produce the same bytes. It
//! is the promise scheda cannot break without quietly rewriting the files of
//! anyone who opens one to read it, so it is a test that runs on every build
//! rather than a habit of being careful. Every defect found in the wild gets a
//! file in the corpus, and the corpus only grows.

use scheda_lib::document;
use std::path::{Path, PathBuf};

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus")
}

fn corpus_files() -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(corpus_dir())
        .expect("the corpus directory is missing")
        .map(|entry| entry.expect("unreadable corpus entry").path())
        .filter(|path| path.is_file())
        .collect();
    files.sort();
    assert!(!files.is_empty(), "the corpus is empty");
    files
}

/// Decode then encode, with no edit in between, reproduces the original bytes.
#[test]
fn corpus_round_trips_byte_for_byte() {
    for path in corpus_files() {
        let original = std::fs::read(&path).expect("unreadable corpus file");
        let doc = document::decode(&original)
            .unwrap_or_else(|e| panic!("{} failed to decode: {e}", path.display()));
        let rewritten = document::encode(&doc.text, &doc.shape);

        assert_eq!(
            rewritten,
            original,
            "{} did not round-trip byte for byte",
            path.display()
        );
    }
}

/// The same round trip through the disk, so a bug in the file layer cannot hide
/// behind a green in-memory test.
#[test]
fn corpus_round_trips_through_the_disk() {
    let scratch = tempfile::tempdir().expect("no temp dir");

    for path in corpus_files() {
        let original = std::fs::read(&path).expect("unreadable corpus file");
        let copy = scratch.path().join(path.file_name().expect("no file name"));
        std::fs::write(&copy, &original).expect("cannot write the copy");

        let doc = document::read(&copy).expect("cannot read the copy");
        document::write(&copy, &doc.text, &doc.shape).expect("cannot write back");

        assert_eq!(
            std::fs::read(&copy).expect("cannot re-read the copy"),
            original,
            "{} did not survive a disk round trip",
            path.display()
        );
    }
}

/// A line put in anywhere changes nothing about the lines that were there: not
/// their text and not one of their endings, whatever mixture the file holds.
/// And a second save of the same tab, whose shape is as old as the opening,
/// does no worse than the first.
#[test]
fn a_line_typed_anywhere_leaves_every_other_line_its_bytes() {
    let scratch = tempfile::tempdir().expect("no temp dir");
    let copy = scratch.path().join("note.md");

    for path in corpus_files() {
        let original = std::fs::read(&path).expect("unreadable corpus file");
        let opened = document::decode(&original).expect("cannot decode");
        let lines = original.split_inclusive(|byte| *byte == b'\n').count();
        for at in 0..=lines {
            std::fs::write(&copy, &original).expect("cannot write the copy");
            let mut text: Vec<String> = opened.text.split('\n').map(str::to_owned).collect();
            for typed in ["typed once", "typed again"] {
                text.insert(at.min(text.len()), typed.to_owned());
                document::save(&copy, &copy, &text.join("\n"), &opened.shape).expect("cannot save");
            }

            // The mark is the file's own, whichever line comes first now.
            let written = std::fs::read(&copy).expect("cannot re-read the copy");
            let marked = written.strip_prefix(b"\xEF\xBB\xBF");
            let mut kept = Vec::from(&written[..written.len() - marked.unwrap_or(&written).len()]);
            for line in marked
                .unwrap_or(&written)
                .split_inclusive(|byte| *byte == b'\n')
            {
                if !line.starts_with(b"typed ") {
                    kept.extend_from_slice(line);
                }
            }
            // A line typed after the last one gives that one a break it did
            // not have.
            assert!(
                kept == original
                    || kept.strip_suffix(b"\n").is_some_and(|k| {
                        k == original || k.strip_suffix(b"\r") == Some(&original[..])
                    }),
                "{}: a line typed at {at} changed another",
                path.display()
            );
        }
    }
}

/// The one line with another ending is taken out and saved, and the file has one
/// ending from then on. What the tab remembers of the old mixture is over.
#[test]
fn a_file_no_longer_mixed_stays_so() {
    let scratch = tempfile::tempdir().expect("no temp dir");
    let note = scratch.path().join("note.md");
    std::fs::write(&note, b"one\r\ntwo\nthree\r\nfour\r\n").expect("cannot write");
    let opened = document::read(&note).expect("cannot read");

    for text in ["one\nthree\nfour\n", "one\nthree\nfour, typed\n"] {
        document::save(&note, &note, text, &opened.shape).expect("cannot save");
        assert_eq!(
            std::fs::read(&note).expect("cannot read back"),
            text.replace('\n', "\r\n").as_bytes()
        );
    }
}

/// Saved under another name, a mixed file goes by the file it was read from:
/// there is nothing at the new path to go by.
#[test]
fn a_mixed_file_keeps_its_endings_under_a_new_name() {
    let scratch = tempfile::tempdir().expect("no temp dir");
    let (old, new) = (scratch.path().join("old.md"), scratch.path().join("new.md"));
    std::fs::write(&old, b"one\r\ntwo\nthree\r\nfour\n").expect("cannot write");
    let opened = document::read(&old).expect("cannot read");

    let text = opened.text.replace("two", "typed\ntwo");
    document::save(&new, &old, &text, &opened.shape).expect("cannot save");
    assert_eq!(
        std::fs::read(&new).expect("cannot read back"),
        b"one\r\ntyped\r\ntwo\nthree\r\nfour\n"
    );
}

/// An edit in the middle of a file changes that text and nothing else: the
/// endings, the BOM and the trailing newline all come back as they were.
#[test]
fn an_edit_preserves_the_shape_around_it() {
    for path in corpus_files() {
        let original = std::fs::read(&path).expect("unreadable corpus file");
        let doc = document::decode(&original).expect("cannot decode");

        // Appending a line exercises the ending replay: a mixed file has to
        // pick something for the new break, and the shape has to survive it.
        let edited = format!("{}appended line\n", doc.text);
        let bytes = document::encode(&edited, &doc.shape);

        assert_eq!(
            bytes.starts_with(&[0xEF, 0xBB, 0xBF]),
            doc.shape.bom,
            "{} lost or gained a BOM on edit",
            path.display()
        );

        let back = document::decode(&bytes).expect("the edited file must decode");
        assert_eq!(
            back.text,
            edited,
            "{} did not survive decode after an edit",
            path.display()
        );
    }
}

/// A file that is not UTF-8 is refused rather than guessed at. Saving a guess
/// back would write a different file than the one that was opened.
#[test]
fn invalid_utf8_is_refused() {
    // A lone 0x80 continuation byte is valid in Latin-1 and impossible in UTF-8.
    let bytes = b"# heading\ninvalid: \x80\n";
    assert!(matches!(
        document::decode(bytes),
        Err(document::DocumentError::NotUtf8)
    ));
}

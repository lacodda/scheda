//! The number the markdown file's icon goes by inside `scheda.exe`.
//!
//! Read by `build.rs`, which puts `icons/markdown.ico` there under it, and by
//! the registration, which tells Windows to draw it. Nothing else belongs here:
//! the build compiles this file by itself.

/// Above 32512, which is the number Tauri gives the program's own icon: Windows
/// takes the lowest of them for the program, and below it a shortcut to scheda
/// would be drawn as a document.
pub const DOCUMENT_ICON: u16 = 33001;

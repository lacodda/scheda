//! What Windows is told to draw for a markdown file is inside the program, and
//! the program itself still looks like scheda.
//!
//! The registry names the icon by a number, and nothing complains about a
//! number that is not there: the file is drawn as a blank page. Read from the
//! built program rather than from the build script, which would only be
//! agreeing with itself.
#![cfg(windows)]
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn LoadLibraryExW(name: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
    fn FindResourceW(module: *mut c_void, name: *const u16, kind: *const u16) -> *mut c_void;
    fn LoadResource(module: *mut c_void, found: *mut c_void) -> *mut c_void;
    fn LockResource(loaded: *mut c_void) -> *const u8;
    fn SizeofResource(module: *mut c_void, found: *mut c_void) -> u32;
    fn EnumResourceNamesW(
        module: *mut c_void,
        kind: *const u16,
        each: unsafe extern "system" fn(*mut c_void, *const u16, *const u16, isize) -> i32,
        given: isize,
    ) -> i32;
}

const AS_DATA: u32 = 0x2;
const ICON: usize = 3;
const GROUP: usize = 14;

fn resource(module: *mut c_void, kind: usize, number: usize) -> Vec<u8> {
    // A number in place of a name is how Windows takes one. The bytes stay
    // mapped for as long as the module does, and are copied.
    unsafe {
        let found = FindResourceW(module, number as *const u16, kind as *const u16);
        assert!(!found.is_null(), "no resource {number} of kind {kind}");
        let size = SizeofResource(module, found) as usize;
        let at = LockResource(LoadResource(module, found));
        std::slice::from_raw_parts(at, size).to_vec()
    }
}

unsafe extern "system" fn collect(
    _: *mut c_void,
    _: *const u16,
    name: *const u16,
    into: isize,
) -> i32 {
    // SAFETY: the list handed over below, for the length of the call.
    unsafe { (*(into as *mut Vec<usize>)).push(name as usize) };
    1
}

fn word(bytes: &[u8], at: usize) -> usize {
    u16::from_le_bytes([bytes[at], bytes[at + 1]]).into()
}

fn long(bytes: &[u8], at: usize) -> usize {
    word(bytes, at) | word(bytes, at + 2) << 16
}

/// Every picture of an `.ico`, held against the group of that number.
fn same_pictures(module: *mut c_void, number: usize, ico: &Path) {
    let file = std::fs::read(ico).expect("the icon");
    let group = resource(module, GROUP, number);
    assert_eq!(word(&group, 4), word(&file, 4), "{}", ico.display());
    for index in 0..word(&file, 4) {
        // Sixteen bytes an entry in the file, with an address at the end;
        // fourteen in the program, with a number there instead.
        let entry = 6 + index * 16;
        let (size, at) = (long(&file, entry + 8), long(&file, entry + 12));
        let inside = resource(module, ICON, word(&group, 6 + index * 14 + 12));
        assert!(
            inside.starts_with(&file[at..at + size]),
            "picture {index} of {} is another one",
            ico.display()
        );
    }
}

#[test]
fn a_markdown_file_and_the_program_have_an_icon_each() {
    let program = Path::new(env!("CARGO_BIN_EXE_scheda"));
    let wide: Vec<u16> = program.as_os_str().encode_wide().chain([0]).collect();
    // Mapped as data, so nothing of it runs.
    let module = unsafe { LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), AS_DATA) };
    assert!(!module.is_null(), "{} did not open", program.display());

    let mut groups: Vec<usize> = Vec::new();
    let into: *mut Vec<usize> = &mut groups;
    unsafe { EnumResourceNamesW(module, GROUP as *const u16, collect, into as isize) };
    groups.sort_unstable();
    // The lowest number is the one Windows draws for the program.
    assert_eq!(groups, [32512, 33001]);

    let icons = Path::new(env!("CARGO_MANIFEST_DIR")).join("icons");
    same_pictures(module, 32512, &icons.join("icon.ico"));
    same_pictures(module, 33001, &icons.join("markdown.ico"));
}

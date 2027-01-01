#[path = "src/document_icon.rs"]
mod document_icon;

fn main() {
    println!("cargo:rerun-if-changed=src/document_icon.rs");
    println!("cargo:rerun-if-changed=icons/markdown.ico");
    // What Explorer draws for a markdown file scheda opens, beside the
    // program's own icon. Whole path and doubled backslashes, because the
    // resource compiler reads it from a directory of its own and as a C string.
    let directory = std::env::var("CARGO_MANIFEST_DIR").expect("cargo says where the package is");
    let icon = std::path::Path::new(&directory)
        .join("icons")
        .join("markdown.ico")
        .display()
        .to_string()
        .replace('\\', r"\\");
    let windows = tauri_build::WindowsAttributes::new().append_rc_content(format!(
        "{} ICON \"{icon}\"\n",
        document_icon::DOCUMENT_ICON
    ));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("tauri's part of the build failed");
}

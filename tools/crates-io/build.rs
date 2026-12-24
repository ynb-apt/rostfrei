// Tauri legt beim Bauen Schemas im Ordner `gen` neben Cargo.toml ab. In einem Paket von crates.io
// ist das der Quelltext, und den darf ein Build-Skript nicht ändern. Tauri arbeitet hier deshalb in
// einem eigenen Ordner unter OUT_DIR und liest nur tauri.conf.json und die Icons aus dem Paket.

use std::{env, fs, path::PathBuf, process};

fn main() {
    let source = env::current_dir().expect("Ordner des Pakets");
    let work = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR")).join("tauri");
    fs::create_dir_all(work.join("capabilities")).expect("Arbeitsordner anlegen");
    for file in ["Cargo.toml", "capabilities/default.json"] {
        println!("cargo:rerun-if-changed={file}");
        fs::write(work.join(file), fs::read(file).expect(file)).expect("in OUT_DIR schreiben");
    }
    env::set_current_dir(&work).expect("in den Arbeitsordner wechseln");
    let attributes = tauri_build::Attributes::new().config_path(source.join("tauri.conf.json"));
    if let Err(e) = tauri_build::try_build(attributes) {
        eprintln!("{e:#}");
        process::exit(1);
    }
}

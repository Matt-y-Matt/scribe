//! `scribe-mcp`: Scribe's meetings for an AI assistant, over the Model
//! Context Protocol on stdin and stdout (`scribe_lib::mcp` is the server).
//!
//! The assistant starts this program and stops it by closing stdin. It opens
//! the same database as the app, which may or may not be running, and reads
//! the host's name from the app's settings file. Nothing is printed but
//! protocol messages: stdout belongs to the protocol, and what a message
//! holds must not reach a log.

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use scribe_lib::mcp;
use scribe_lib::speakers;
use scribe_lib::store::Store;
use serde_json::{json, Value};

/// Where the app keeps its data: `%LOCALAPPDATA%\co.custore.scribe`, the
/// folder Tauri gives the app for its identifier. `SCRIBE_DATA_DIR` names
/// another, for tests.
fn data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("SCRIBE_DATA_DIR") {
        return Some(dir.into());
    }
    std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("co.custore.scribe"))
}

/// Where the app's window keeps the host's choices: `settings.json` in
/// `%APPDATA%\co.custore.scribe`, the folder tauri-plugin-store writes to
/// (the roaming one, not the database's). With `SCRIBE_DATA_DIR` set it is
/// looked for in that folder, so a test never reads the real one.
fn settings_file() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("SCRIBE_DATA_DIR") {
        return Some(PathBuf::from(dir).join("settings.json"));
    }
    std::env::var_os("APPDATA").map(|base| {
        PathBuf::from(base)
            .join("co.custore.scribe")
            .join("settings.json")
    })
}

/// "Your name" from Settings as it is now; empty when none was given. Read
/// for every message: the user can change it while the assistant is open.
fn my_name(settings: Option<&PathBuf>) -> String {
    settings
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|text| speakers::name_in(&text))
        .unwrap_or_default()
}

/// The database, once the app has made it. Opening must not create it: an
/// empty one here would be mistaken for the user's.
async fn open(database: Option<&PathBuf>) -> Option<Store> {
    let path = database.filter(|path| path.is_file())?;
    Store::open(path).await.ok()
}

async fn answer(store: Option<&Store>, me: &str, line: &str) -> Option<Value> {
    let Ok(message) = serde_json::from_str::<Value>(line) else {
        return Some(json!({
            "jsonrpc": "2.0",
            "id": null,
            "error": { "code": -32700, "message": "Parse error" },
        }));
    };
    match &message {
        // A batch, as the first revisions of the protocol allowed.
        Value::Array(messages) => {
            let mut replies = Vec::new();
            for message in messages {
                if let Some(reply) = mcp::handle(store, me, message).await {
                    replies.push(reply);
                }
            }
            (!replies.is_empty()).then_some(Value::Array(replies))
        }
        message => mcp::handle(store, me, message).await,
    }
}

fn main() -> ExitCode {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        eprintln!("scribe-mcp could not start");
        return ExitCode::FAILURE;
    };
    let database = data_dir().map(|dir| dir.join("scribe.db"));
    let settings = settings_file();
    let mut store: Option<Store> = None;
    let mut stdout = std::io::stdout().lock();

    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        if store.is_none() {
            store = runtime.block_on(open(database.as_ref()));
        }
        let me = my_name(settings.as_ref());
        let Some(reply) = runtime.block_on(answer(store.as_ref(), &me, &line)) else {
            continue;
        };
        if writeln!(stdout, "{reply}")
            .and_then(|()| stdout.flush())
            .is_err()
        {
            break;
        }
    }
    ExitCode::SUCCESS
}

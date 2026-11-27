//! Pointing an AI assistant on this PC at Scribe's MCP server
//! (`scribe-mcp.exe`, `crate::mcp`).
//!
//! Claude Desktop reads the servers it may start from
//! `claude_desktop_config.json` in its settings folder. Scribe adds itself
//! there when the user presses the button for it, and touches nothing else
//! in that file. Other assistants are given the command to copy.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;

const CONFIG_FILE: &str = "claude_desktop_config.json";
/// The name Claude shows the server under.
const SERVER_NAME: &str = "scribe";

/// Whether Claude Desktop is on this PC, and whether it knows Scribe.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ClaudeDesktop {
    NotInstalled,
    NotAdded,
    Added,
}

/// The MCP server program, which is installed beside the app. `None` when
/// it is not there: a development build that has not built it.
pub fn server_path() -> Option<PathBuf> {
    let beside = std::env::current_exe()
        .ok()?
        .parent()?
        .join("scribe-mcp.exe");
    beside.is_file().then_some(beside)
}

/// Claude Desktop's settings folders on this PC. The installer from
/// claude.ai keeps them in `%APPDATA%\Claude`; the Microsoft Store package
/// is shown that path but really reads a copy inside its own package
/// folder. Either or both can exist, so both are looked after.
pub fn claude_folders() -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let packages = PathBuf::from(local).join("Packages");
        for entry in std::fs::read_dir(packages).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            let folder = entry
                .path()
                .join("LocalCache")
                .join("Roaming")
                .join("Claude");
            if name.contains("claude") && folder.is_dir() {
                folders.push(folder);
            }
        }
    }
    if let Some(roaming) = std::env::var_os("APPDATA") {
        let folder = PathBuf::from(roaming).join("Claude");
        if folder.is_dir() {
            folders.push(folder);
        }
    }
    folders
}

fn parse(text: &str) -> Result<Value, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(text)
        .map_err(|error| format!("Claude's settings file is not valid JSON ({error})"))
}

/// The program Claude would start for Scribe according to one settings file.
fn command_in(config: &Value) -> Option<&str> {
    config
        .get("mcpServers")?
        .get(SERVER_NAME)?
        .get("command")?
        .as_str()
}

/// A settings file's text with Scribe's server in it, everything else as it
/// was.
fn with_scribe(existing: Option<&str>, server: &Path) -> Result<String, String> {
    let mut config = parse(existing.unwrap_or(""))?;
    let not_settings = || "Claude's settings file is not in the shape Scribe expects".to_string();
    let servers = config
        .as_object_mut()
        .ok_or_else(not_settings)?
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(not_settings)?;
    servers.insert(
        SERVER_NAME.to_string(),
        json!({ "command": server.to_string_lossy(), "args": [] }),
    );
    serde_json::to_string_pretty(&config).map_err(|error| error.to_string())
}

fn same_program(a: &str, b: &Path) -> bool {
    a.eq_ignore_ascii_case(&b.to_string_lossy())
}

/// `Added` only when every Claude on this PC would start this very program:
/// after the app moved (a new install folder), the button is offered again.
pub fn status(folders: &[PathBuf], server: Option<&Path>) -> ClaudeDesktop {
    if folders.is_empty() {
        return ClaudeDesktop::NotInstalled;
    }
    let Some(server) = server else {
        return ClaudeDesktop::NotAdded;
    };
    let knows = |folder: &PathBuf| {
        std::fs::read_to_string(folder.join(CONFIG_FILE))
            .ok()
            .and_then(|text| parse(&text).ok())
            .is_some_and(|config| {
                command_in(&config).is_some_and(|command| same_program(command, server))
            })
    };
    if folders.iter().all(knows) {
        ClaudeDesktop::Added
    } else {
        ClaudeDesktop::NotAdded
    }
}

/// Adds Scribe's server to every Claude settings folder given. A file that
/// cannot be read as settings is left exactly as it is, and the reason
/// returned. The new text is written beside the file and moved over it, so
/// a crash cannot leave half a file.
pub fn add(folders: &[PathBuf], server: &Path) -> Result<(), String> {
    for folder in folders {
        let path = folder.join(CONFIG_FILE);
        let existing = match std::fs::read_to_string(&path) {
            Ok(text) => Some(text),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => {
                return Err(format!(
                    "Claude's settings file could not be read ({error})"
                ))
            }
        };
        let text = with_scribe(existing.as_deref(), server)?;
        let written = |error: std::io::Error| {
            format!("Claude's settings file could not be written ({error})")
        };
        let draft = folder.join(format!("{CONFIG_FILE}.scribe-tmp"));
        std::fs::write(&draft, text).map_err(written)?;
        std::fs::rename(&draft, &path).map_err(written)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("scribe-assistants-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn scribe_is_added_beside_what_claude_already_has() {
        let server = Path::new(r"C:\Program Files\Scribe\scribe-mcp.exe");
        let existing = r#"{
            "globalShortcut": "Ctrl+Space",
            "mcpServers": { "files": { "command": "npx", "args": ["-y", "files"] } }
        }"#;
        let config: Value =
            serde_json::from_str(&with_scribe(Some(existing), server).unwrap()).unwrap();
        assert_eq!(config["globalShortcut"], "Ctrl+Space");
        assert_eq!(config["mcpServers"]["files"]["command"], "npx");
        assert_eq!(
            config["mcpServers"]["scribe"]["command"],
            r"C:\Program Files\Scribe\scribe-mcp.exe"
        );

        // No file yet, an empty one, and one saved with a byte-order mark.
        for nothing in [None, Some("  "), Some("\u{feff}{}")] {
            let config: Value =
                serde_json::from_str(&with_scribe(nothing, server).unwrap()).unwrap();
            assert!(config["mcpServers"]["scribe"]["args"]
                .as_array()
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn a_settings_file_scribe_cannot_read_is_left_alone() {
        let server = Path::new(r"C:\Scribe\scribe-mcp.exe");
        assert!(with_scribe(Some("{ not json"), server).is_err());
        assert!(with_scribe(Some("[]"), server).is_err());
        assert!(with_scribe(Some(r#"{ "mcpServers": [] }"#), server).is_err());

        let claude = folder("broken");
        std::fs::write(claude.join(CONFIG_FILE), "{ not json").unwrap();
        assert!(add(std::slice::from_ref(&claude), server).is_err());
        assert_eq!(
            std::fs::read_to_string(claude.join(CONFIG_FILE)).unwrap(),
            "{ not json"
        );
        let _ = std::fs::remove_dir_all(claude);
    }

    #[test]
    fn status_follows_the_files() {
        let server = Path::new(r"C:\Scribe\scribe-mcp.exe");
        assert_eq!(status(&[], Some(server)), ClaudeDesktop::NotInstalled);

        let (store_app, installer) = (folder("store"), folder("installer"));
        let both = [store_app.clone(), installer.clone()];
        assert_eq!(status(&both, Some(server)), ClaudeDesktop::NotAdded);
        assert_eq!(status(&both, None), ClaudeDesktop::NotAdded);

        add(std::slice::from_ref(&store_app), server).unwrap();
        assert_eq!(status(&both, Some(server)), ClaudeDesktop::NotAdded);
        add(&both, server).unwrap();
        assert_eq!(status(&both, Some(server)), ClaudeDesktop::Added);
        assert!(!store_app.join(format!("{CONFIG_FILE}.scribe-tmp")).exists());

        // The app was installed somewhere else since: offer the button again.
        let moved = Path::new(r"D:\Apps\Scribe\scribe-mcp.exe");
        assert_eq!(status(&both, Some(moved)), ClaudeDesktop::NotAdded);
        // Windows paths do not care about case.
        let shouted = Path::new(r"C:\SCRIBE\scribe-mcp.exe");
        assert_eq!(status(&both, Some(shouted)), ClaudeDesktop::Added);

        for folder in both {
            let _ = std::fs::remove_dir_all(folder);
        }
    }
}

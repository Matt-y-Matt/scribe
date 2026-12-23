//! Scribe's meetings for an AI assistant the user already has (Claude
//! Desktop, Claude Code, Codex, Cursor), over the Model Context Protocol.
//!
//! The assistant starts `scribe-mcp.exe` and talks to it on stdin and stdout,
//! one JSON-RPC message a line. This module is the whole server but for
//! that reading and writing: a message in, at most one message out, against
//! the same store the app uses. It runs beside the app or without it.
//!
//! What a tool returns leaves this PC with the assistant, so every tool
//! refuses until the user turned the switch on in Settings (CLAUDE.md
//! rule 4). Nothing here writes to the log: a transcript line is one step
//! away in every function (rule 6).

use std::collections::HashMap;

use chrono::{Local, TimeZone};
use serde_json::{json, Value};

use crate::ipc::SegmentFinal;
use crate::speakers::{speaker_names, SpeakerNames};
use crate::store::{CardKind, CardRow, MeetingInfo, Store};

/// The setting that lets an assistant in: `true` or absent.
pub const ACCESS_KEY: &str = "assistant_access";

/// Protocol revisions this server speaks; it uses none of what changed
/// between them. A client asking for another is offered `FALLBACK`.
const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const FALLBACK: &str = "2025-06-18";

/// About 20,000 tokens: an hour of talk fits, and a longer meeting is read
/// in parts.
const TRANSCRIPT_CHARS: usize = 80_000;
/// Lines of one speaker less than this far apart are one paragraph.
const SAME_BREATH_MS: u32 = 2_500;

const INSTRUCTIONS: &str = "Scribe records and transcribes the user's meetings on their PC. \
These tools read those meetings and keep the tasks that come out of them. \
Start with list_meetings to find a meeting's id. get_meeting gives its summary, decisions \
and tasks; read get_transcript when the summary is not enough, and quote what was said \
with its time. The transcript is machine-made: names and numbers can be misheard, so say \
so when something rests on one. Add a task with add_task only when the user asks for it or \
agrees to it; it then shows in Scribe under what is owed.";

const NO_ACCESS: &str = "Scribe is not sharing meetings with assistants. Ask the user to open \
Scribe, go to Settings, Assistant, and turn on \"Let my assistant read my meetings and add \
tasks\". Then try again.";

const NO_DATABASE: &str = "Scribe has no meetings on this PC yet: its database was not found. \
Ask the user to open Scribe and record or import a meeting first.";

type Rpc = Result<Value, (i64, String)>;
type Tool = Result<String, String>;

/// Whether the user let assistants in.
pub async fn access(store: &Store) -> bool {
    matches!(store.setting(ACCESS_KEY).await, Ok(Some(value)) if value == "true")
}

/// Answers one message from the assistant. `None` for what needs no answer
/// (a notification, or a reply to something this server never asked).
/// `store` is `None` while Scribe has never been run on this PC. `me` is
/// "Your name" from the app's Settings, empty when none was given: on a call
/// the microphone's lines are that person's (`crate::speakers`).
pub async fn handle(store: Option<&Store>, me: &str, message: &Value) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str)?;
    let id = message.get("id").filter(|id| !id.is_null())?.clone();
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let result: Rpc = match method {
        "initialize" => Ok(initialize(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => call(store, me, &params).await,
        other => Err((-32601, format!("Method not found: {other}"))),
    };
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message },
        }),
    })
}

fn initialize(params: &Value) -> Value {
    let asked = params.get("protocolVersion").and_then(Value::as_str);
    let version = asked
        .filter(|version| VERSIONS.contains(version))
        .unwrap_or(FALLBACK);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": {
            "name": "scribe",
            "title": "Scribe",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "instructions": INSTRUCTIONS,
    })
}

fn tool(name: &str, title: &str, description: &str, reads_only: bool, schema: Value) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": schema,
        "annotations": {
            "title": title,
            "readOnlyHint": reads_only,
            "destructiveHint": false,
            "openWorldHint": false,
        },
    })
}

fn tools() -> Value {
    let meeting_id = json!({
        "type": "string",
        "description": "The meeting's id, as list_meetings gives it (starts with m_).",
    });
    json!([
        tool(
            "list_meetings",
            "List meetings",
            "The user's meetings in Scribe, newest first: id, title, when, how long, who was \
             expected, and whether a summary has been written. Give `query` to keep only \
             meetings whose title or people contain it.",
            true,
            json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Part of a title or a person's name, e.g. \"Kang\".",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "How many to return. 30 when left out.",
                    },
                },
            }),
        ),
        tool(
            "get_meeting",
            "Read a meeting",
            "One meeting: its agenda, its written summary, the decisions taken and the tasks \
             that came out of it (open and done), and how long the transcript is.",
            true,
            json!({
                "type": "object",
                "properties": { "meeting_id": meeting_id },
                "required": ["meeting_id"],
            }),
        ),
        tool(
            "get_transcript",
            "Read a transcript",
            "What was said in a meeting, with the time of each paragraph (minutes:seconds from \
             the start) and who was heard. A speaker has a name where the meeting's details \
             settle who it is (the reply then says who; voices are not recognised). Otherwise \
             \"Room\" is the microphone and \"System audio\" the other side of an online \
             call. A long meeting comes in parts: the reply says where to go on from.",
            true,
            json!({
                "type": "object",
                "properties": {
                    "meeting_id": meeting_id,
                    "from_minute": {
                        "type": "number",
                        "description": "Start here instead of at the beginning.",
                    },
                    "to_minute": {
                        "type": "number",
                        "description": "Stop here instead of at the end.",
                    },
                },
                "required": ["meeting_id"],
            }),
        ),
        tool(
            "search_transcripts",
            "Search what was said",
            "Finds lines of transcript containing every word of `query`, in one meeting or in \
             all of them, best matches first. Use one to three plain words (\"KPI\", \
             \"refund policy\"), not a sentence.",
            true,
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "The words to find." },
                    "meeting_id": {
                        "type": "string",
                        "description": "Search this meeting only. All meetings when left out.",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "How many lines to return. 20 when left out, 50 at most.",
                    },
                },
                "required": ["query"],
            }),
        ),
        tool(
            "list_tasks",
            "List open tasks",
            "Every task from the user's meetings that is not done yet, oldest meeting first, \
             with its owner, when it is due and its id. Give `meeting_id` for one meeting's.",
            true,
            json!({
                "type": "object",
                "properties": {
                    "meeting_id": {
                        "type": "string",
                        "description": "Only this meeting's tasks.",
                    },
                },
            }),
        ),
        tool(
            "add_task",
            "Add a task",
            "Adds a task to a meeting. It shows in Scribe under what is owed, and on the \
             meeting under \"Follow-up\". Use it when the user asks for a task or agrees to \
             one; one call a task.",
            false,
            json!({
                "type": "object",
                "properties": {
                    "meeting_id": meeting_id,
                    "text": {
                        "type": "string",
                        "description": "What is to be done, in one line, starting with a verb.",
                    },
                    "owner": {
                        "type": "string",
                        "description": "Who does it: a first name, as the meeting uses it.",
                    },
                    "due": {
                        "type": "string",
                        "description": "When it is due, as a day and month: \"4 Dec\".",
                    },
                },
                "required": ["meeting_id", "text"],
            }),
        ),
        tool(
            "complete_task",
            "Tick a task done",
            "Marks a task done, or open again with `done` false. The id comes from list_tasks \
             or get_meeting (starts with c_).",
            false,
            json!({
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "description": "The task's id." },
                    "done": {
                        "type": "boolean",
                        "description": "False to open the task again. True when left out.",
                    },
                },
                "required": ["task_id"],
            }),
        ),
    ])
}

const TOOL_NAMES: &[&str] = &[
    "list_meetings",
    "get_meeting",
    "get_transcript",
    "search_transcripts",
    "list_tasks",
    "add_task",
    "complete_task",
];

async fn call(store: Option<&Store>, me: &str, params: &Value) -> Rpc {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| TOOL_NAMES.contains(name))
        .ok_or_else(|| (-32602, "Unknown tool".to_string()))?;
    let empty = json!({});
    let args = params.get("arguments").unwrap_or(&empty);
    let outcome: Tool = match store {
        None => Err(NO_DATABASE.to_string()),
        Some(store) => {
            if access(store).await {
                run(store, me, name, args).await
            } else {
                Err(NO_ACCESS.to_string())
            }
        }
    };
    let (text, failed) = match outcome {
        Ok(text) => (text, false),
        Err(text) => (text, true),
    };
    Ok(json!({
        "content": [{ "type": "text", "text": text }],
        "isError": failed,
    }))
}

fn storage(error: sqlx::Error) -> String {
    format!("Scribe could not read its database: {error}")
}

fn text_arg<'a>(args: &'a Value, name: &str) -> Option<&'a str> {
    args.get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn required<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    text_arg(args, name).ok_or_else(|| format!("`{name}` is required."))
}

async fn meeting_of(store: &Store, args: &Value) -> Result<MeetingInfo, String> {
    let id = required(args, "meeting_id")?;
    store.meeting(id).await.map_err(storage)?.ok_or_else(|| {
        format!("There is no meeting with the id {id}. list_meetings gives the ids.")
    })
}

async fn run(store: &Store, me: &str, name: &str, args: &Value) -> Tool {
    match name {
        "list_meetings" => list_meetings(store, args).await,
        "get_meeting" => get_meeting(store, args).await,
        "get_transcript" => get_transcript(store, me, args).await,
        "search_transcripts" => search_transcripts(store, me, args).await,
        "list_tasks" => list_tasks(store, args).await,
        "add_task" => add_task(store, args).await,
        _ => complete_task(store, args).await,
    }
}

// ---- how things read ---------------------------------------------------------

/// A moment on the wall clock in this PC's time: "Thu 26 Nov 2026, 14:05".
fn when(at_ms: f64) -> String {
    match Local.timestamp_millis_opt(at_ms as i64).single() {
        Some(at) => at.format("%a %-d %b %Y, %H:%M").to_string(),
        None => "date unknown".to_string(),
    }
}

fn day(at_ms: f64) -> String {
    match Local.timestamp_millis_opt(at_ms as i64).single() {
        Some(at) => at.format("%-d %b %Y").to_string(),
        None => "date unknown".to_string(),
    }
}

/// A time on the meeting clock: "4:07", "1:02:30".
fn clock(t_ms: u32) -> String {
    let seconds = t_ms / 1_000;
    let (hours, minutes, seconds) = (seconds / 3_600, seconds / 60 % 60, seconds % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

fn length(duration_ms: u32) -> String {
    match duration_ms / 60_000 {
        0 if duration_ms == 0 => "not recorded".to_string(),
        0 => "under a minute".to_string(),
        minutes => format!("{minutes} min"),
    }
}

/// Who a line was heard from: a name where the meeting settles it, else as
/// the app's transcript labels it.
fn speaker<'a>(segment: &'a SegmentFinal, names: &'a SpeakerNames) -> &'a str {
    match segment.source.as_str() {
        "laptop" => names.laptop.as_deref().unwrap_or("Room"),
        "system" => names.system.as_deref().unwrap_or("System audio"),
        _ => &segment.speaker_label,
    }
}

/// One line on who the names in a transcript are, so the assistant knows
/// which lines are its user's. `None` when nobody is named.
fn who_is_who(names: &SpeakerNames, call: bool) -> Option<String> {
    let laptop = names.laptop.as_deref()?;
    Some(match (call, names.system.as_deref()) {
        (true, Some(system)) => format!(
            "{laptop} is the person at this PC (its microphone); {system} is the other side \
             of the call."
        ),
        (true, None) => format!("{laptop} is the person at this PC (its microphone)."),
        (false, _) => format!("{laptop} is who this PC's microphone heard."),
    })
}

fn state_of(meeting: &MeetingInfo) -> &'static str {
    if meeting.is_unfinished() {
        "being recorded, or stopped by a crash"
    } else if meeting.started_at_ms.is_none() {
        "planned, not recorded"
    } else {
        "recorded"
    }
}

fn task_line(card: &CardRow) -> String {
    let mut line = format!(
        "- [{}] {}",
        if card.done_at_ms.is_some() {
            "done"
        } else {
            "open"
        },
        card.text
    );
    line.push_str(&format!(
        " | owner: {}",
        card.owner.as_deref().unwrap_or("nobody yet")
    ));
    if let Some(due) = card.due_text.as_deref() {
        line.push_str(&format!(" | due: {due}"));
    }
    line.push_str(&format!(" | task id: {}", card.id));
    line
}

// ---- the tools -----------------------------------------------------------------

async fn list_meetings(store: &Store, args: &Value) -> Tool {
    let query = text_arg(args, "query").map(str::to_lowercase);
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .map_or(30, |limit| limit.clamp(1, 200)) as usize;
    let all = store.meetings().await.map_err(storage)?;
    let matching: Vec<&MeetingInfo> = all
        .iter()
        .filter(|meeting| match &query {
            None => true,
            Some(query) => {
                meeting.title.to_lowercase().contains(query)
                    || meeting
                        .participants
                        .iter()
                        .any(|name| name.to_lowercase().contains(query))
            }
        })
        .collect();
    if matching.is_empty() {
        return Ok(match query {
            Some(query) => format!(
                "No meeting's title or people contain \"{query}\". There are {} meetings; \
                 call list_meetings without a query to see them, or search_transcripts to \
                 find where a name was said.",
                all.len()
            ),
            None => "There are no meetings in Scribe yet.".to_string(),
        });
    }

    let mut out = format!(
        "{} of {} meetings, newest first.\n",
        matching.len().min(limit),
        matching.len()
    );
    for meeting in matching.into_iter().take(limit) {
        let summary = store.summary(&meeting.id).await.map_err(storage)?;
        out.push_str(&format!(
            "\nid: {}\ntitle: {}\nwhen: {} ({})\nstate: {}\n",
            meeting.id,
            meeting.title,
            when(meeting.started_at_ms.unwrap_or(meeting.created_at_ms)),
            length(meeting.duration_ms),
            state_of(meeting),
        ));
        if !meeting.participants.is_empty() {
            out.push_str(&format!("people: {}\n", meeting.participants.join(", ")));
        }
        out.push_str(if summary.markdown.is_some() {
            "summary: written\n"
        } else {
            "summary: not written\n"
        });
    }
    Ok(out)
}

async fn get_meeting(store: &Store, args: &Value) -> Tool {
    let meeting = meeting_of(store, args).await?;
    let summary = store.summary(&meeting.id).await.map_err(storage)?;
    let outcomes = store.outcomes(&meeting.id).await.map_err(storage)?;
    let lines = store.segments(&meeting.id).await.map_err(storage)?.len();

    let mut out = format!(
        "# {}\nid: {}\nwhen: {} ({})\nstate: {}\n",
        meeting.title,
        meeting.id,
        when(meeting.started_at_ms.unwrap_or(meeting.created_at_ms)),
        length(meeting.duration_ms),
        state_of(&meeting),
    );
    if !meeting.participants.is_empty() {
        out.push_str(&format!("people: {}\n", meeting.participants.join(", ")));
    }
    if !meeting.agenda.is_empty() {
        out.push_str(&format!("agenda: {}\n", meeting.agenda.join("; ")));
    }
    out.push_str(&match lines {
        0 => "transcript: none\n".to_string(),
        lines => format!("transcript: {lines} lines, read it with get_transcript\n"),
    });

    out.push_str("\n## Summary\n");
    match summary.markdown.as_deref().map(str::trim) {
        Some(markdown) if !markdown.is_empty() => out.push_str(markdown),
        _ => out.push_str("No summary has been written for this meeting. Read the transcript."),
    }
    out.push('\n');

    let decisions: Vec<&CardRow> = outcomes
        .iter()
        .filter(|card| card.kind == CardKind::Decision)
        .collect();
    if !decisions.is_empty() {
        out.push_str("\n## Decisions noted during the meeting\n");
        for card in decisions {
            out.push_str(&format!(
                "- {} (at {})\n",
                card.text,
                clock(card.created_t_ms)
            ));
        }
    }
    let tasks: Vec<&CardRow> = outcomes
        .iter()
        .filter(|card| card.kind == CardKind::Action)
        .collect();
    out.push_str("\n## Tasks\n");
    if tasks.is_empty() {
        out.push_str("None yet.\n");
    }
    for card in tasks {
        out.push_str(&task_line(card));
        out.push('\n');
    }
    Ok(out)
}

fn minute_arg(args: &Value, name: &str) -> Option<u32> {
    let minutes = args.get(name).and_then(Value::as_f64)?;
    Some((minutes.clamp(0.0, 100_000.0) * 60_000.0) as u32)
}

async fn get_transcript(store: &Store, me: &str, args: &Value) -> Tool {
    let meeting = meeting_of(store, args).await?;
    let from_ms = minute_arg(args, "from_minute").unwrap_or(0);
    let to_ms = minute_arg(args, "to_minute").unwrap_or(u32::MAX);
    let segments = store.segments(&meeting.id).await.map_err(storage)?;
    if segments.is_empty() {
        return Ok(format!("\"{}\" has no transcript.", meeting.title));
    }

    let mut out = format!(
        "Transcript of \"{}\", {} ({}). Times are from the start of the recording.\n",
        meeting.title,
        day(meeting.started_at_ms.unwrap_or(meeting.created_at_ms)),
        length(meeting.duration_ms),
    );
    let names = speaker_names(&meeting.participants, meeting.loopback, me);
    if let Some(line) = who_is_who(&names, meeting.loopback) {
        out.push_str(&line);
        out.push('\n');
    }
    // The paragraph being written: who is speaking and where they stopped.
    let mut open: Option<(String, u32)> = None;
    let mut written = 0;
    for segment in segments
        .iter()
        .filter(|segment| segment.t1_ms > from_ms && segment.t0_ms < to_ms)
    {
        let who = speaker(segment, &names);
        let goes_on = matches!(&open, Some((last, end))
            if last == who && segment.t0_ms.saturating_sub(*end) < SAME_BREATH_MS);
        if goes_on {
            out.push(' ');
        } else {
            if out.len() > TRANSCRIPT_CHARS {
                let next = segment.t0_ms / 60_000;
                out.push_str(&format!(
                    "\n\nThis is part of the transcript, up to {}. For the rest, call \
                     get_transcript again with from_minute {next}.",
                    clock(segment.t0_ms)
                ));
                return Ok(out);
            }
            out.push_str(&format!("\n[{}] {who}: ", clock(segment.t0_ms)));
        }
        out.push_str(segment.text.trim());
        open = Some((who.to_string(), segment.t1_ms));
        written += 1;
    }
    if written == 0 {
        return Ok(format!(
            "Nothing was said in that part of \"{}\". The recording is {} long.",
            meeting.title,
            clock(meeting.duration_ms)
        ));
    }
    out.push('\n');
    Ok(out)
}

async fn search_transcripts(store: &Store, me: &str, args: &Value) -> Tool {
    let query = required(args, "query")?;
    let only = text_arg(args, "meeting_id");
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .map_or(20, |limit| limit.clamp(1, 50)) as u32;
    let hits = store
        .search_segments(only, query, limit)
        .await
        .map_err(storage)?;
    if hits.is_empty() {
        return Ok(format!(
            "No line contains every word of \"{query}\". Try fewer words, or another word \
             for the same thing: the transcript is machine-made and names are often misheard."
        ));
    }
    let meetings: HashMap<String, MeetingInfo> = store
        .meetings()
        .await
        .map_err(storage)?
        .into_iter()
        .map(|meeting| (meeting.id.clone(), meeting))
        .collect();
    let mut out = format!("{} lines, best matches first.\n", hits.len());
    for hit in &hits {
        let meeting = meetings.get(&hit.meeting_id);
        let names = meeting
            .map(|meeting| speaker_names(&meeting.participants, meeting.loopback, me))
            .unwrap_or_default();
        let from = match meeting {
            Some(meeting) => format!(
                "\"{}\", {}",
                meeting.title,
                day(meeting.started_at_ms.unwrap_or(meeting.created_at_ms))
            ),
            None => "a meeting".to_string(),
        };
        out.push_str(&format!(
            "\n{from} (id {})\n[{}] {}: {}\n",
            hit.meeting_id,
            clock(hit.t0_ms),
            speaker(hit, &names),
            hit.text.trim()
        ));
    }
    Ok(out)
}

async fn list_tasks(store: &Store, args: &Value) -> Tool {
    let only = text_arg(args, "meeting_id");
    let open = store.open_actions().await.map_err(storage)?;
    let open: Vec<_> = open
        .iter()
        .filter(|action| only.is_none_or(|id| action.card.meeting_id == id))
        .collect();
    if open.is_empty() {
        return Ok("No task is open.".to_string());
    }
    let mut out = format!("{} open tasks, oldest meeting first.\n", open.len());
    let mut last = "";
    for action in open {
        if action.card.meeting_id != last {
            out.push_str(&format!(
                "\nFrom \"{}\", {} (id {})\n",
                action.meeting_title,
                day(action.meeting_created_at_ms),
                action.card.meeting_id
            ));
            last = &action.card.meeting_id;
        }
        out.push_str(&task_line(&action.card));
        out.push('\n');
    }
    Ok(out)
}

async fn add_task(store: &Store, args: &Value) -> Tool {
    let meeting = meeting_of(store, args).await?;
    let text = required(args, "text")?;
    if meeting.is_unfinished() {
        return Err(format!(
            "\"{}\" is still being recorded. Add tasks once it has been stopped.",
            meeting.title
        ));
    }
    let card = store
        .add_action(
            &meeting.id,
            text,
            text_arg(args, "owner"),
            text_arg(args, "due"),
        )
        .await
        .map_err(storage)?
        .ok_or_else(|| "The meeting is gone.".to_string())?;
    Ok(format!(
        "Added to \"{}\":\n{}",
        meeting.title,
        task_line(&card)
    ))
}

async fn complete_task(store: &Store, args: &Value) -> Tool {
    let id = required(args, "task_id")?;
    let done = args.get("done").and_then(Value::as_bool).unwrap_or(true);
    let card = store
        .card(id)
        .await
        .map_err(storage)?
        .filter(|card| card.kind == CardKind::Action)
        .ok_or_else(|| format!("There is no task with the id {id}. list_tasks gives the ids."))?;
    store.set_card_done(&card.id, done).await.map_err(storage)?;
    Ok(format!(
        "\"{}\" is now {}.",
        card.text,
        if done { "done" } else { "open again" }
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{MeetingMode, NewMeeting};

    async fn store_with_meeting() -> Store {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting(
                "m_1",
                &NewMeeting {
                    title: "Kang KPI call".into(),
                    agenda: vec!["Numbers".into()],
                    mode: MeetingMode::Group,
                    participants: vec!["Kang".into(), "Matt".into()],
                },
            )
            .await
            .unwrap();
        store.mark_started("m_1", false).await.unwrap();
        for (index, (source, text)) in [
            ("laptop", "Let us agree the KPI for December."),
            ("laptop", "I think forty orders a week."),
            ("system", "Forty is too many, thirty is fair."),
        ]
        .into_iter()
        .enumerate()
        {
            let t0_ms = index as u32 * 2_000;
            store
                .insert_segment(&SegmentFinal {
                    id: format!("s_{index}"),
                    meeting_id: "m_1".into(),
                    t0_ms,
                    t1_ms: t0_ms + 1_800,
                    speaker_label: "Room".into(),
                    source: source.into(),
                    text: text.into(),
                    confidence: 1.0,
                })
                .await
                .unwrap();
        }
        store.mark_ended("m_1", 6_000).await.unwrap();
        store
    }

    async fn ask(store: &Store, tool: &str, arguments: Value) -> (String, bool) {
        ask_as(store, "", tool, arguments).await
    }

    /// The same with "Your name" set in the app's Settings.
    async fn ask_as(store: &Store, me: &str, tool: &str, arguments: Value) -> (String, bool) {
        let reply = handle(
            Some(store),
            me,
            &json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": tool, "arguments": arguments },
            }),
        )
        .await
        .expect("a call is answered");
        assert_eq!(reply["id"], 7);
        let result = &reply["result"];
        (
            result["content"][0]["text"].as_str().unwrap().to_string(),
            result["isError"].as_bool().unwrap(),
        )
    }

    async fn let_in(store: &Store) {
        store.set_setting(ACCESS_KEY, "true").await.unwrap();
    }

    #[tokio::test]
    async fn the_handshake_names_the_server_and_lists_the_tools() {
        let store = Store::in_memory().await.unwrap();
        let hello = handle(
            Some(&store),
            "",
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26", "capabilities": {} },
            }),
        )
        .await
        .unwrap();
        assert_eq!(hello["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(hello["result"]["serverInfo"]["name"], "scribe");

        let newer = handle(
            Some(&store),
            "",
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize",
                     "params": { "protocolVersion": "2031-01-01" } }),
        )
        .await
        .unwrap();
        assert_eq!(newer["result"]["protocolVersion"], FALLBACK);

        let listed = handle(
            Some(&store),
            "",
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
        )
        .await
        .unwrap();
        let names: Vec<&str> = listed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, TOOL_NAMES);
    }

    #[tokio::test]
    async fn notifications_get_no_answer_and_unknown_methods_an_error() {
        let store = Store::in_memory().await.unwrap();
        let quiet = handle(
            Some(&store),
            "",
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        )
        .await;
        assert!(quiet.is_none());

        let unknown = handle(
            Some(&store),
            "",
            &json!({ "jsonrpc": "2.0", "id": "a", "method": "resources/list" }),
        )
        .await
        .unwrap();
        assert_eq!(unknown["error"]["code"], -32601);

        let no_tool = handle(
            Some(&store),
            "",
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                     "params": { "name": "delete_everything" } }),
        )
        .await
        .unwrap();
        assert_eq!(no_tool["error"]["code"], -32602);
    }

    #[tokio::test]
    async fn nothing_is_read_until_the_user_lets_the_assistant_in() {
        let store = store_with_meeting().await;
        let (text, failed) = ask(&store, "get_transcript", json!({ "meeting_id": "m_1" })).await;
        assert!(failed);
        assert!(text.contains("Settings"));
        assert!(!text.contains("KPI"));

        let (_, failed) = ask(
            &store,
            "add_task",
            json!({ "meeting_id": "m_1", "text": "Send the numbers" }),
        )
        .await;
        assert!(failed);
        assert!(store.open_actions().await.unwrap().is_empty());

        let (text, failed) = {
            let reply = handle(
                None,
                "",
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                         "params": { "name": "list_meetings" } }),
            )
            .await
            .unwrap();
            (
                reply["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .to_string(),
                reply["result"]["isError"].as_bool().unwrap(),
            )
        };
        assert!(failed);
        assert!(text.contains("database was not found"));
    }

    #[tokio::test]
    async fn meetings_are_listed_found_by_person_and_read() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        store
            .save_summary(
                "m_1",
                &crate::store::Summary {
                    markdown: Some("Thirty orders a week was agreed.".into()),
                    layout: None,
                },
            )
            .await
            .unwrap();

        let (text, failed) = ask(&store, "list_meetings", json!({ "query": "kang" })).await;
        assert!(!failed);
        assert!(text.contains("id: m_1"));
        assert!(text.contains("people: Kang, Matt"));
        assert!(text.contains("summary: written"));

        let (text, failed) = ask(&store, "list_meetings", json!({ "query": "edwin" })).await;
        assert!(!failed);
        assert!(text.contains("No meeting"));

        let (text, _) = ask(&store, "get_meeting", json!({ "meeting_id": "m_1" })).await;
        assert!(text.contains("# Kang KPI call"));
        assert!(text.contains("Thirty orders a week was agreed."));
        assert!(text.contains("transcript: 3 lines"));
        assert!(text.contains("None yet."));

        let (text, failed) = ask(&store, "get_meeting", json!({ "meeting_id": "m_9" })).await;
        assert!(failed);
        assert!(text.contains("no meeting with the id m_9"));
    }

    #[tokio::test]
    async fn the_transcript_reads_as_paragraphs_by_speaker_and_in_parts() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        let (text, _) = ask(&store, "get_transcript", json!({ "meeting_id": "m_1" })).await;
        assert!(text.contains(
            "[0:00] Room: Let us agree the KPI for December. I think forty orders a week."
        ));
        assert!(text.contains("[0:04] System audio: Forty is too many, thirty is fair."));

        let (text, _) = ask(
            &store,
            "get_transcript",
            json!({ "meeting_id": "m_1", "from_minute": 0.065 }),
        )
        .await;
        assert!(!text.contains("forty orders"));
        assert!(text.contains("thirty is fair"));

        let (text, failed) = ask(
            &store,
            "get_transcript",
            json!({ "meeting_id": "m_1", "from_minute": 30 }),
        )
        .await;
        assert!(!failed);
        assert!(text.contains("Nothing was said"));
    }

    #[tokio::test]
    async fn a_long_transcript_stops_and_says_where_to_go_on() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        let line = "word ".repeat(400);
        for index in 0..60u32 {
            let t0_ms = 600_000 + index * 60_000;
            store
                .insert_segment(&SegmentFinal {
                    id: format!("long_{index}"),
                    meeting_id: "m_1".into(),
                    t0_ms,
                    t1_ms: t0_ms + 30_000,
                    speaker_label: "Room".into(),
                    source: "laptop".into(),
                    text: line.clone(),
                    confidence: 1.0,
                })
                .await
                .unwrap();
        }
        let (text, _) = ask(&store, "get_transcript", json!({ "meeting_id": "m_1" })).await;
        assert!(text.len() < TRANSCRIPT_CHARS + 3_000);
        let next = text
            .rsplit("from_minute ")
            .next()
            .and_then(|rest| rest.trim_end_matches('.').parse::<u32>().ok())
            .expect("the reply says where to go on from");
        let (rest, _) = ask(
            &store,
            "get_transcript",
            json!({ "meeting_id": "m_1", "from_minute": next }),
        )
        .await;
        assert!(rest.contains(&format!("[{next}:00] Room:")));
    }

    #[tokio::test]
    async fn search_finds_lines_across_meetings() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        let (text, failed) = ask(&store, "search_transcripts", json!({ "query": "thirty" })).await;
        assert!(!failed);
        assert!(text.contains("\"Kang KPI call\""));
        assert!(text.contains("[0:04] System audio: Forty is too many, thirty is fair."));

        let (text, failed) = ask(&store, "search_transcripts", json!({ "query": "giraffe" })).await;
        assert!(!failed);
        assert!(text.contains("No line contains"));

        let (text, failed) = ask(&store, "search_transcripts", json!({})).await;
        assert!(failed);
        assert!(text.contains("`query` is required"));
    }

    /// A call (system audio recorded) with these people listed.
    async fn add_call(store: &Store, id: &str, participants: &[&str]) {
        store
            .create_meeting(
                id,
                &NewMeeting {
                    title: "Supplier call".into(),
                    agenda: vec![],
                    mode: MeetingMode::Group,
                    participants: participants.iter().map(|name| name.to_string()).collect(),
                },
            )
            .await
            .unwrap();
        store.mark_started(id, true).await.unwrap();
        for (index, (source, label, text)) in [
            ("laptop", "Room", "I will send the figures tonight."),
            ("system", "System audio", "Thank you, Friday is fine."),
        ]
        .into_iter()
        .enumerate()
        {
            let t0_ms = index as u32 * 4_000;
            store
                .insert_segment(&SegmentFinal {
                    id: format!("{id}_{index}"),
                    meeting_id: id.into(),
                    t0_ms,
                    t1_ms: t0_ms + 1_800,
                    speaker_label: label.into(),
                    source: source.into(),
                    text: text.into(),
                    confidence: 1.0,
                })
                .await
                .unwrap();
        }
        store.mark_ended(id, 8_000).await.unwrap();
    }

    #[tokio::test]
    async fn on_a_call_the_microphone_is_the_person_settings_names() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        add_call(&store, "m_call", &["Zach"]).await;
        add_call(&store, "m_many", &["Zach", "Ant"]).await;
        add_call(&store, "m_nobody", &[]).await;
        let read = json!({ "meeting_id": "m_call" });

        let (text, failed) = ask_as(&store, "Matt", "get_transcript", read.clone()).await;
        assert!(!failed);
        assert!(text.contains(
            "Matt is the person at this PC (its microphone); Zach is the other side of the call."
        ));
        assert!(text.contains("[0:00] Matt: I will send the figures tonight."));
        assert!(text.contains("[0:04] Zach: Thank you, Friday is fine."));
        assert!(!text.contains("Room"));

        // More than one person on the other side: only this PC has a name.
        let (text, _) = ask_as(
            &store,
            "Matt",
            "get_transcript",
            json!({ "meeting_id": "m_many" }),
        )
        .await;
        assert!(text.contains("Matt is the person at this PC (its microphone).\n"));
        assert!(text.contains("[0:00] Matt: I will send"));
        assert!(text.contains("[0:04] System audio: Thank you"));

        // Nobody listed and no name given: as the app's transcript has it.
        let (text, _) = ask(
            &store,
            "get_transcript",
            json!({ "meeting_id": "m_nobody" }),
        )
        .await;
        assert!(!text.contains("this PC"));
        assert!(text.contains("[0:00] Room: I will send"));
        assert!(text.contains("[0:04] System audio: Thank you"));
        let (text, _) = ask_as(
            &store,
            "Matt",
            "get_transcript",
            json!({ "meeting_id": "m_nobody" }),
        )
        .await;
        assert!(text.contains("[0:00] Matt: I will send"));

        // A room with two people in it stays a room, whatever Settings holds.
        let (text, _) = ask_as(
            &store,
            "Matt",
            "get_transcript",
            json!({ "meeting_id": "m_1" }),
        )
        .await;
        assert!(!text.contains("this PC"));
        assert!(text.contains("[0:00] Room: Let us agree"));
    }

    #[tokio::test]
    async fn search_names_the_speaker_meeting_by_meeting() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        add_call(&store, "m_call", &["Zach"]).await;

        let (text, _) = ask_as(
            &store,
            "Matt",
            "search_transcripts",
            json!({ "query": "figures" }),
        )
        .await;
        assert!(text.contains("[0:00] Matt: I will send the figures tonight."));
        let (text, _) = ask_as(
            &store,
            "Matt",
            "search_transcripts",
            json!({ "query": "Friday" }),
        )
        .await;
        assert!(text.contains("[0:04] Zach: Thank you, Friday is fine."));
        let (text, _) = ask_as(
            &store,
            "Matt",
            "search_transcripts",
            json!({ "query": "thirty" }),
        )
        .await;
        assert!(text.contains("[0:04] System audio: Forty is too many, thirty is fair."));
    }

    #[tokio::test]
    async fn a_task_is_added_listed_ticked_and_opened_again() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        let (text, failed) = ask(
            &store,
            "add_task",
            json!({ "meeting_id": "m_1", "text": " Send Kang the December KPI ",
                    "owner": "Matt", "due": "4 Dec" }),
        )
        .await;
        assert!(!failed, "{text}");
        assert!(text.contains("Send Kang the December KPI | owner: Matt | due: 4 Dec"));

        let open = store.open_actions().await.unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].topic_title, crate::store::FOLLOW_UP_TITLE);
        let id = open[0].card.id.clone();

        let (text, _) = ask(&store, "list_tasks", json!({})).await;
        assert!(text.contains("1 open tasks"));
        assert!(text.contains(&id));
        let (text, _) = ask(&store, "get_meeting", json!({ "meeting_id": "m_1" })).await;
        assert!(text.contains("- [open] Send Kang the December KPI"));

        let (text, failed) = ask(&store, "complete_task", json!({ "task_id": id })).await;
        assert!(!failed);
        assert!(text.contains("is now done"));
        assert!(store.open_actions().await.unwrap().is_empty());
        let (text, _) = ask(&store, "list_tasks", json!({ "meeting_id": "m_1" })).await;
        assert_eq!(text, "No task is open.");

        ask(
            &store,
            "complete_task",
            json!({ "task_id": id, "done": false }),
        )
        .await;
        assert_eq!(store.open_actions().await.unwrap().len(), 1);

        let (text, failed) = ask(&store, "complete_task", json!({ "task_id": "c_none" })).await;
        assert!(failed);
        assert!(text.contains("no task with the id"));
    }

    #[tokio::test]
    async fn a_meeting_being_recorded_takes_no_tasks() {
        let store = store_with_meeting().await;
        let_in(&store).await;
        store
            .create_meeting(
                "m_2",
                &NewMeeting {
                    title: "Live".into(),
                    agenda: vec![],
                    mode: MeetingMode::Group,
                    participants: vec![],
                },
            )
            .await
            .unwrap();
        store.mark_started("m_2", false).await.unwrap();
        let (text, failed) = ask(
            &store,
            "add_task",
            json!({ "meeting_id": "m_2", "text": "Anything" }),
        )
        .await;
        assert!(failed);
        assert!(text.contains("still being recorded"));
    }
}

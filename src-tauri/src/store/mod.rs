//! Everything that outlives a launch: meetings, the transcript and its
//! full-text index, the map, highlights (ARCHITECTURE §3.1).
//!
//! One SQLite file in the app data folder, opened in WAL mode. The Rust core
//! is the only writer: segments are saved as they are transcribed, and the
//! map engine in the webview saves each of its commits through one command,
//! in one transaction.

mod schema;

use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow, SqliteSynchronous,
};
use sqlx::{ConnectOptions, Row, SqlitePool};

use crate::ipc::SegmentFinal;

pub type Result<T> = std::result::Result<T, sqlx::Error>;

/// An enum stored as text in SQLite and sent as the same text to the UI.
macro_rules! text_enum {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
        pub enum $name {
            $(#[serde(rename = $text)] $variant),+
        }

        impl $name {
            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $text),+ }
            }

            // Not every enum is read back from a column.
            #[allow(dead_code)]
            fn parse(text: &str) -> std::result::Result<Self, sqlx::Error> {
                match text {
                    $($text => Ok(Self::$variant),)+
                    other => Err(sqlx::Error::Decode(
                        format!("{} is not a {}", other, stringify!($name)).into(),
                    )),
                }
            }
        }
    };
}

text_enum!(MeetingMode { Group => "group", Solo => "solo" });
text_enum!(TopicKind { Header => "header", Topic => "topic" });
text_enum!(TopicStatus { Active => "active", Pinned => "pinned", Done => "done" });
text_enum!(CardKind {
    Note => "note",
    Decision => "decision",
    Action => "action",
    Research => "research",
    Quote => "quote",
});
text_enum!(CardStatus { Proposed => "proposed", Accepted => "accepted", Dismissed => "dismissed" });
text_enum!(
    /// Why a card is on the meeting's list of what is still open.
    OpenKind { Question => "question", Blocker => "blocker" }
);
text_enum!(
    /// Who made a change to the map.
    ChangeSource { Engine => "engine", User => "user", Scribe => "scribe" }
);
text_enum!(SuggestionKind { Move => "move", Merge => "merge", Pin => "pin" });
text_enum!(SuggestionStatus { Open => "open", Accepted => "accepted", Dismissed => "dismissed" });
text_enum!(MapEntity { Topic => "topic", Card => "card", Suggestion => "suggestion" });
text_enum!(
    /// How far a background job is.
    JobStatus { Running => "running", Done => "done", Failed => "failed" }
);

/// A background job of a meeting: so far, something the host asked to have
/// looked up on the web (`kind` is `research`). `result_json` is the
/// webview's to write and read (`src/lib/research.ts`): the answer, the
/// pages it came from, whether it has been read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct JobRow {
    pub id: String,
    pub meeting_id: String,
    pub kind: String,
    /// The question, as it was asked.
    pub query: String,
    pub status: JobStatus,
    pub result_json: Option<String>,
    /// The research card on the map that stands for this job.
    pub card_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct NewMeeting {
    pub title: String,
    /// Agenda headers, in order.
    pub agenda: Vec<String>,
    pub mode: MeetingMode,
    /// Names of the people expected, for owner matching.
    pub participants: Vec<String>,
}

/// A meeting as the UI lists it. Wall-clock times are milliseconds since
/// 1970 as `f64`, which holds them exactly and crosses to TypeScript as a
/// number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct MeetingInfo {
    pub id: String,
    pub title: String,
    pub created_at_ms: f64,
    pub started_at_ms: Option<f64>,
    pub ended_at_ms: Option<f64>,
    /// Length of the recording on the meeting clock.
    pub duration_ms: u32,
    pub mode: MeetingMode,
    pub agenda: Vec<String>,
    pub participants: Vec<String>,
    /// Whether system audio was recorded as well as the microphone.
    pub loopback: bool,
    /// The transcript has been cleaned up by the second speech model.
    pub cleaned: bool,
}

/// A meeting's written summary, and the instruction it was written to
/// ("decisions and actions only, one page"). Both are the host's to edit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
pub struct Summary {
    pub markdown: Option<String>,
    pub layout: Option<String>,
}

impl MeetingInfo {
    /// Started and never stopped: a meeting to recover after a crash.
    pub fn is_unfinished(&self) -> bool {
        self.started_at_ms.is_some() && self.ended_at_ms.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct TopicRow {
    pub id: String,
    pub meeting_id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub kind: TopicKind,
    pub order_key: f64,
    pub status: TopicStatus,
    pub off_agenda: bool,
    pub created_t_ms: u32,
    pub pinned_t_ms: Option<u32>,
    pub revisited_t_ms: Option<u32>,
    pub scheduled_t_ms: Option<u32>,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct CardRow {
    pub id: String,
    pub meeting_id: String,
    pub topic_id: String,
    pub kind: CardKind,
    pub text: String,
    pub owner: Option<String>,
    pub due_text: Option<String>,
    pub segment_ids: Vec<String>,
    pub status: CardStatus,
    pub source: ChangeSource,
    pub created_t_ms: u32,
    pub confirmed: bool,
    /// When an action was marked done, on the wall clock; `None` while open.
    pub done_at_ms: Option<f64>,
    /// Set when the host marked the card as something to come back to.
    pub open_kind: Option<OpenKind>,
    /// Meeting clock when an open card was settled; `None` while it is open.
    pub settled_t_ms: Option<u32>,
    pub order_key: f64,
}

/// An action nobody has marked done, with the meeting it came from: what
/// Home lists across meetings and a new meeting shows from the last one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct OpenAction {
    pub card: CardRow,
    pub meeting_title: String,
    pub meeting_created_at_ms: f64,
    pub topic_title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct SuggestionRow {
    pub id: String,
    pub meeting_id: String,
    pub kind: SuggestionKind,
    /// The suggestion's payload as JSON; its shape belongs to the engine.
    pub payload_json: String,
    pub status: SuggestionStatus,
    pub created_t_ms: u32,
}

/// The saved map of one meeting.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
pub struct MapRows {
    pub topics: Vec<TopicRow>,
    pub cards: Vec<CardRow>,
    pub suggestions: Vec<SuggestionRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct DeletedRow {
    pub entity: MapEntity,
    pub id: String,
}

/// One commit of the map engine: the rows as they are now, and the rows that
/// are gone. Saved in one transaction.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
pub struct MapPatch {
    pub topics: Vec<TopicRow>,
    pub cards: Vec<CardRow>,
    pub suggestions: Vec<SuggestionRow>,
    pub deleted: Vec<DeletedRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct Highlight {
    pub id: String,
    pub meeting_id: String,
    pub t0_ms: u32,
    pub t1_ms: u32,
    pub label: String,
}

/// The column for what was not on the agenda, as the map engine names it
/// (`UNPLANNED_TITLE` in src/engine/model.ts).
const UNPLANNED_TITLE: &str = "Unplanned";
/// The topic that holds actions added once the meeting is over.
pub const FOLLOW_UP_TITLE: &str = "Follow-up";

pub fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as f64)
        .unwrap_or(0.0)
}

fn json_list(items: &[String]) -> String {
    serde_json::to_string(items).unwrap_or_else(|_| "[]".to_string())
}

fn list_from(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

fn ms(row: &SqliteRow, column: &str) -> Result<u32> {
    Ok(row.try_get::<i64, _>(column)?.max(0) as u32)
}

fn opt_ms(row: &SqliteRow, column: &str) -> Result<Option<u32>> {
    Ok(row
        .try_get::<Option<i64>, _>(column)?
        .map(|value| value.max(0) as u32))
}

fn job_from(row: &SqliteRow) -> Result<JobRow> {
    Ok(JobRow {
        id: row.try_get("id")?,
        meeting_id: row.try_get("meeting_id")?,
        kind: row.try_get("kind")?,
        query: row.try_get("query")?,
        status: JobStatus::parse(row.try_get("status")?)?,
        result_json: row.try_get("result_json")?,
        card_id: row.try_get("card_id")?,
    })
}

fn card_from(row: &SqliteRow) -> Result<CardRow> {
    Ok(CardRow {
        id: row.try_get("id")?,
        meeting_id: row.try_get("meeting_id")?,
        topic_id: row.try_get("topic_id")?,
        kind: CardKind::parse(row.try_get("kind")?)?,
        text: row.try_get("text")?,
        owner: row.try_get("owner")?,
        due_text: row.try_get("due_text")?,
        segment_ids: list_from(row.try_get("segment_ids_json")?),
        status: CardStatus::parse(row.try_get("status")?)?,
        source: ChangeSource::parse(row.try_get("source")?)?,
        created_t_ms: ms(row, "created_t_ms")?,
        confirmed: row.try_get::<i64, _>("confirmed")? != 0,
        done_at_ms: wall(row, "done_at_ms")?,
        open_kind: row
            .try_get::<Option<&str>, _>("open_kind")?
            .map(OpenKind::parse)
            .transpose()?,
        settled_t_ms: opt_ms(row, "settled_t_ms")?,
        order_key: row.try_get("order_key")?,
    })
}

fn wall(row: &SqliteRow, column: &str) -> Result<Option<f64>> {
    Ok(row
        .try_get::<Option<i64>, _>(column)?
        .map(|value| value as f64))
}

// Queries name their columns. `SELECT *` on a pool connection that was open
// across a migration which added a column read a column the row did not
// have, and sqlx panicked (seen with migration 3, 2026-11-20).
const SEGMENT_COLUMNS: &str =
    "s.id, s.meeting_id, s.t0_ms, s.t1_ms, s.speaker_label, s.source, s.text, s.confidence";
const MEETING_COLUMNS: &str = "id, title, created_at_ms, started_at_ms, ended_at_ms, duration_ms, \
     mode, agenda_json, loopback, cleaned_at_ms";

fn segment_from(row: &SqliteRow) -> Result<SegmentFinal> {
    Ok(SegmentFinal {
        id: row.try_get("id")?,
        meeting_id: row.try_get("meeting_id")?,
        t0_ms: ms(row, "t0_ms")?,
        t1_ms: ms(row, "t1_ms")?,
        speaker_label: row.try_get("speaker_label")?,
        source: row.try_get("source")?,
        text: row.try_get("text")?,
        confidence: row.try_get::<f64, _>("confidence")? as f32,
    })
}

/// Turns what someone typed into an FTS5 query: every word must be there,
/// and the last one may be a prefix. Quoting keeps FTS5's own syntax
/// (`AND`, `-`, `:`, `*`) from being read out of the user's words.
pub fn fts_query(typed: &str) -> Option<String> {
    let words: Vec<String> = typed
        .split_whitespace()
        .map(|word| word.replace('"', ""))
        .filter(|word| word.chars().any(char::is_alphanumeric))
        .collect();
    let (last, rest) = words.split_last()?;
    let mut query: Vec<String> = rest.iter().map(|word| format!("\"{word}\"")).collect();
    query.push(format!("\"{last}\"*"));
    Some(query.join(" "))
}

#[derive(Clone)]
pub struct Store {
    pool: SqlitePool,
}

impl Store {
    /// Opens the database file, creating and migrating it as needed.
    pub async fn open(path: &Path) -> Result<Self> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5))
            // Statements are not logged: the log is for what the app did, and
            // a statement is one step from the text it stores (rule 6).
            .disable_statement_logging();
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        let store = Self { pool };
        store.migrate().await?;
        Ok(store)
    }

    /// A private database in memory, for tests.
    pub async fn in_memory() -> Result<Self> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")?
            .foreign_keys(true)
            .disable_statement_logging();
        // One connection: each connection to `:memory:` is its own database.
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        let store = Self { pool };
        store.migrate().await?;
        Ok(store)
    }

    async fn migrate(&self) -> Result<()> {
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&self.pool)
            .await?;
        for (index, sql) in schema::MIGRATIONS.iter().enumerate().skip(version as usize) {
            let mut tx = self.pool.begin().await?;
            sqlx::raw_sql(sql).execute(&mut *tx).await?;
            sqlx::raw_sql(&format!("PRAGMA user_version = {}", index + 1))
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        Ok(())
    }

    // ---- meetings -------------------------------------------------------

    pub async fn create_meeting(&self, id: &str, new: &NewMeeting) -> Result<MeetingInfo> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO meetings (id, title, created_at_ms, mode, agenda_json) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(&new.title)
        .bind(now_ms() as i64)
        .bind(new.mode.as_str())
        .bind(json_list(&new.agenda))
        .execute(&mut *tx)
        .await?;
        for (index, name) in new.participants.iter().enumerate() {
            sqlx::query("INSERT INTO participants (id, meeting_id, name) VALUES (?, ?, ?)")
                .bind(format!("{id}_p{index}"))
                .bind(id)
                .bind(name)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.meeting(id).await?.ok_or(sqlx::Error::RowNotFound)
    }

    async fn meeting_from(&self, row: &SqliteRow) -> Result<MeetingInfo> {
        let id: String = row.try_get("id")?;
        let participants: Vec<String> =
            sqlx::query_scalar("SELECT name FROM participants WHERE meeting_id = ? ORDER BY id")
                .bind(&id)
                .fetch_all(&self.pool)
                .await?;
        Ok(MeetingInfo {
            title: row.try_get("title")?,
            created_at_ms: row.try_get::<i64, _>("created_at_ms")? as f64,
            started_at_ms: wall(row, "started_at_ms")?,
            ended_at_ms: wall(row, "ended_at_ms")?,
            duration_ms: ms(row, "duration_ms")?,
            mode: MeetingMode::parse(row.try_get("mode")?)?,
            agenda: list_from(row.try_get("agenda_json")?),
            participants,
            loopback: row.try_get::<i64, _>("loopback")? != 0,
            cleaned: row.try_get::<Option<i64>, _>("cleaned_at_ms")?.is_some(),
            id,
        })
    }

    pub async fn meeting(&self, id: &str) -> Result<Option<MeetingInfo>> {
        let row = sqlx::query(&format!(
            "SELECT {MEETING_COLUMNS} FROM meetings WHERE id = ?"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        match row {
            Some(row) => Ok(Some(self.meeting_from(&row).await?)),
            None => Ok(None),
        }
    }

    /// Every meeting, newest first.
    pub async fn meetings(&self) -> Result<Vec<MeetingInfo>> {
        let rows = sqlx::query(&format!(
            "SELECT {MEETING_COLUMNS} FROM meetings ORDER BY created_at_ms DESC, id DESC"
        ))
        .fetch_all(&self.pool)
        .await?;
        let mut meetings = Vec::with_capacity(rows.len());
        for row in &rows {
            meetings.push(self.meeting_from(row).await?);
        }
        Ok(meetings)
    }

    /// Gives a meeting a new title. `None` when there is no such meeting.
    pub async fn rename_meeting(&self, id: &str, title: &str) -> Result<Option<MeetingInfo>> {
        sqlx::query("UPDATE meetings SET title = ? WHERE id = ?")
            .bind(title)
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.meeting(id).await
    }

    /// Removes a meeting and everything kept about it: people, transcript
    /// (and its search index), map, highlights, notes, jobs, consent log.
    /// Its files are the caller's to remove. False when there was none.
    pub async fn delete_meeting(&self, id: &str) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        // The one table that names a meeting without a foreign key.
        sqlx::query("DELETE FROM consent_log WHERE meeting_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let gone = sqlx::query("DELETE FROM meetings WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        tx.commit().await?;
        Ok(gone > 0)
    }

    pub async fn mark_started(&self, id: &str, loopback: bool) -> Result<()> {
        sqlx::query(
            "UPDATE meetings SET started_at_ms = COALESCE(started_at_ms, ?), loopback = ? WHERE id = ?",
        )
        .bind(now_ms() as i64)
        .bind(loopback)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_duration(&self, id: &str, duration_ms: u32) -> Result<()> {
        sqlx::query("UPDATE meetings SET duration_ms = ? WHERE id = ?")
            .bind(duration_ms)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn mark_ended(&self, id: &str, duration_ms: u32) -> Result<()> {
        sqlx::query("UPDATE meetings SET ended_at_ms = ?, duration_ms = ? WHERE id = ?")
            .bind(now_ms() as i64)
            .bind(duration_ms)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The summary of a meeting; empty until one has been written.
    pub async fn summary(&self, meeting_id: &str) -> Result<Summary> {
        let row = sqlx::query("SELECT summary_md, layout_instruction FROM meetings WHERE id = ?")
            .bind(meeting_id)
            .fetch_optional(&self.pool)
            .await?;
        Ok(match row {
            Some(row) => Summary {
                markdown: row.try_get("summary_md")?,
                layout: row.try_get("layout_instruction")?,
            },
            None => Summary::default(),
        })
    }

    pub async fn save_summary(&self, meeting_id: &str, summary: &Summary) -> Result<()> {
        sqlx::query("UPDATE meetings SET summary_md = ?, layout_instruction = ? WHERE id = ?")
            .bind(&summary.markdown)
            .bind(&summary.layout)
            .bind(meeting_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ---- transcript -----------------------------------------------------

    pub async fn insert_segment(&self, segment: &SegmentFinal) -> Result<()> {
        sqlx::query(
            "INSERT INTO segments (id, meeting_id, t0_ms, t1_ms, speaker_label, source, text, confidence) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&segment.id)
        .bind(&segment.meeting_id)
        .bind(segment.t0_ms)
        .bind(segment.t1_ms)
        .bind(&segment.speaker_label)
        .bind(&segment.source)
        .bind(&segment.text)
        .bind(segment.confidence as f64)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// A meeting's transcript in meeting order.
    pub async fn segments(&self, meeting_id: &str) -> Result<Vec<SegmentFinal>> {
        sqlx::query(&format!(
            "SELECT {SEGMENT_COLUMNS} FROM segments s WHERE s.meeting_id = ? ORDER BY s.t0_ms, s.id"
        ))
        .bind(meeting_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(segment_from)
        .collect()
    }

    /// Puts cleaned-up text in place of what the live model heard, keeping
    /// the first text a line had in `live_text`, and marks the meeting
    /// cleaned. All or nothing. Lines of other meetings are not touched.
    pub async fn clean_segments(&self, meeting_id: &str, lines: &[(String, String)]) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        for (id, text) in lines {
            sqlx::query(
                "UPDATE segments SET live_text = COALESCE(live_text, text), text = ? \
                 WHERE id = ? AND meeting_id = ?",
            )
            .bind(text)
            .bind(id)
            .bind(meeting_id)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("UPDATE meetings SET cleaned_at_ms = ? WHERE id = ?")
            .bind(now_ms() as i64)
            .bind(meeting_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Where the transcript ends, or 0 when there is none: of the whole
    /// meeting, or of one source.
    pub async fn last_segment_end(&self, meeting_id: &str, source: Option<&str>) -> Result<u32> {
        let end: Option<i64> = sqlx::query_scalar(
            "SELECT MAX(t1_ms) FROM segments WHERE meeting_id = ?1 AND (?2 IS NULL OR source = ?2)",
        )
        .bind(meeting_id)
        .bind(source)
        .fetch_one(&self.pool)
        .await?;
        Ok(end.unwrap_or(0).max(0) as u32)
    }

    /// Full-text search over the transcript: one meeting, or all of them.
    /// Best matches first.
    pub async fn search_segments(
        &self,
        meeting_id: Option<&str>,
        typed: &str,
        limit: u32,
    ) -> Result<Vec<SegmentFinal>> {
        let Some(query) = fts_query(typed) else {
            return Ok(Vec::new());
        };
        sqlx::query(&format!(
            "SELECT {SEGMENT_COLUMNS} FROM segments_fts f JOIN segments s ON s.rowid = f.rowid \
             WHERE segments_fts MATCH ?1 AND (?2 IS NULL OR s.meeting_id = ?2) \
             ORDER BY f.rank, s.t0_ms LIMIT ?3"
        ))
        .bind(query)
        .bind(meeting_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(segment_from)
        .collect()
    }

    // ---- the map --------------------------------------------------------

    pub async fn map_load(&self, meeting_id: &str) -> Result<MapRows> {
        let topics = sqlx::query("SELECT * FROM topics WHERE meeting_id = ? ORDER BY id")
            .bind(meeting_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|row| {
                Ok(TopicRow {
                    id: row.try_get("id")?,
                    meeting_id: row.try_get("meeting_id")?,
                    parent_id: row.try_get("parent_id")?,
                    title: row.try_get("title")?,
                    kind: TopicKind::parse(row.try_get("kind")?)?,
                    order_key: row.try_get("order_key")?,
                    status: TopicStatus::parse(row.try_get("status")?)?,
                    off_agenda: row.try_get::<i64, _>("off_agenda")? != 0,
                    created_t_ms: ms(row, "created_t_ms")?,
                    pinned_t_ms: opt_ms(row, "pinned_t_ms")?,
                    revisited_t_ms: opt_ms(row, "revisited_t_ms")?,
                    scheduled_t_ms: opt_ms(row, "scheduled_t_ms")?,
                    segment_ids: list_from(row.try_get("segment_ids_json")?),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let cards = sqlx::query("SELECT * FROM cards WHERE meeting_id = ? ORDER BY id")
            .bind(meeting_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(card_from)
            .collect::<Result<Vec<_>>>()?;
        let suggestions = sqlx::query("SELECT * FROM suggestions WHERE meeting_id = ? ORDER BY id")
            .bind(meeting_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|row| {
                Ok(SuggestionRow {
                    id: row.try_get("id")?,
                    meeting_id: row.try_get("meeting_id")?,
                    kind: SuggestionKind::parse(row.try_get("kind")?)?,
                    payload_json: row.try_get("payload_json")?,
                    status: SuggestionStatus::parse(row.try_get("status")?)?,
                    created_t_ms: ms(row, "created_t_ms")?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(MapRows {
            topics,
            cards,
            suggestions,
        })
    }

    /// Saves one commit of the map. All of it lands, or none of it.
    pub async fn map_save(&self, patch: &MapPatch) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        for topic in &patch.topics {
            sqlx::query(
                "INSERT OR REPLACE INTO topics (id, meeting_id, parent_id, title, kind, order_key, status, \
                 off_agenda, created_t_ms, pinned_t_ms, revisited_t_ms, scheduled_t_ms, segment_ids_json) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&topic.id)
            .bind(&topic.meeting_id)
            .bind(&topic.parent_id)
            .bind(&topic.title)
            .bind(topic.kind.as_str())
            .bind(topic.order_key)
            .bind(topic.status.as_str())
            .bind(topic.off_agenda)
            .bind(topic.created_t_ms)
            .bind(topic.pinned_t_ms)
            .bind(topic.revisited_t_ms)
            .bind(topic.scheduled_t_ms)
            .bind(json_list(&topic.segment_ids))
            .execute(&mut *tx)
            .await?;
        }
        for card in &patch.cards {
            sqlx::query(
                "INSERT OR REPLACE INTO cards (id, meeting_id, topic_id, kind, text, owner, due_text, \
                 segment_ids_json, status, source, created_t_ms, confirmed, done_at_ms, open_kind, \
                 settled_t_ms, order_key) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&card.id)
            .bind(&card.meeting_id)
            .bind(&card.topic_id)
            .bind(card.kind.as_str())
            .bind(&card.text)
            .bind(&card.owner)
            .bind(&card.due_text)
            .bind(json_list(&card.segment_ids))
            .bind(card.status.as_str())
            .bind(card.source.as_str())
            .bind(card.created_t_ms)
            .bind(card.confirmed)
            .bind(card.done_at_ms.map(|at| at as i64))
            .bind(card.open_kind.map(OpenKind::as_str))
            .bind(card.settled_t_ms)
            .bind(card.order_key)
            .execute(&mut *tx)
            .await?;
        }
        for suggestion in &patch.suggestions {
            sqlx::query(
                "INSERT OR REPLACE INTO suggestions (id, meeting_id, kind, payload_json, status, created_t_ms) \
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&suggestion.id)
            .bind(&suggestion.meeting_id)
            .bind(suggestion.kind.as_str())
            .bind(&suggestion.payload_json)
            .bind(suggestion.status.as_str())
            .bind(suggestion.created_t_ms)
            .execute(&mut *tx)
            .await?;
        }
        for gone in &patch.deleted {
            let sql = match gone.entity {
                MapEntity::Topic => "DELETE FROM topics WHERE id = ?",
                MapEntity::Card => "DELETE FROM cards WHERE id = ?",
                MapEntity::Suggestion => "DELETE FROM suggestions WHERE id = ?",
            };
            sqlx::query(sql).bind(&gone.id).execute(&mut *tx).await?;
        }
        tx.commit().await
    }

    // ---- actions across meetings -----------------------------------------

    /// Every action not yet done, oldest meeting first. A meeting that has
    /// been wrapped up counts only the actions its host left ticked; one
    /// that never was counts them all.
    pub async fn open_actions(&self) -> Result<Vec<OpenAction>> {
        sqlx::query(
            "SELECT c.*, m.title AS meeting_title, m.created_at_ms AS meeting_created_at_ms, \
                    COALESCE(t.title, '') AS topic_title \
             FROM cards c \
             JOIN meetings m ON m.id = c.meeting_id \
             LEFT JOIN topics t ON t.id = c.topic_id \
             WHERE c.kind = 'action' AND c.status != 'dismissed' AND c.done_at_ms IS NULL \
               AND (c.confirmed = 1 OR NOT EXISTS \
                    (SELECT 1 FROM cards x WHERE x.meeting_id = c.meeting_id AND x.confirmed = 1)) \
             ORDER BY m.created_at_ms, c.created_t_ms, c.id",
        )
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|row| {
            Ok(OpenAction {
                card: card_from(row)?,
                meeting_title: row.try_get("meeting_title")?,
                meeting_created_at_ms: row.try_get::<i64, _>("meeting_created_at_ms")? as f64,
                topic_title: row.try_get("topic_title")?,
            })
        })
        .collect()
    }

    /// Marks an action done now, or open again.
    pub async fn set_card_done(&self, card_id: &str, done: bool) -> Result<()> {
        sqlx::query("UPDATE cards SET done_at_ms = ? WHERE id = ?")
            .bind(done.then(|| now_ms() as i64))
            .bind(card_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// One card of a map, or `None` when no card has that id.
    pub async fn card(&self, card_id: &str) -> Result<Option<CardRow>> {
        sqlx::query("SELECT * FROM cards WHERE id = ?")
            .bind(card_id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(card_from)
            .transpose()
    }

    /// A meeting's decisions and actions that were not dismissed, in the
    /// order they came up.
    pub async fn outcomes(&self, meeting_id: &str) -> Result<Vec<CardRow>> {
        sqlx::query(
            "SELECT * FROM cards WHERE meeting_id = ? AND kind IN ('decision', 'action') \
             AND status != 'dismissed' ORDER BY created_t_ms, order_key, id",
        )
        .bind(meeting_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(card_from)
        .collect()
    }

    /// Adds an action to a meeting that is over, under a "Follow-up" topic
    /// in its Unplanned column, and returns it; `None` when there is no such
    /// meeting. A meeting that never had a map (an imported recording) gets
    /// the headers a new map starts with first, as the engine would seed
    /// them, so the map still opens whole.
    ///
    /// The action counts as ticked on the end screen exactly when the
    /// meeting has been wrapped up, so adding it never hides the others
    /// from the list of what is owed (`open_actions`).
    pub async fn add_action(
        &self,
        meeting_id: &str,
        text: &str,
        owner: Option<&str>,
        due_text: Option<&str>,
    ) -> Result<Option<CardRow>> {
        let mut tx = self.pool.begin().await?;
        let Some(meeting) =
            sqlx::query("SELECT duration_ms, agenda_json FROM meetings WHERE id = ?")
                .bind(meeting_id)
                .fetch_optional(&mut *tx)
                .await?
        else {
            return Ok(None);
        };
        let end_ms = ms(&meeting, "duration_ms")?;
        let new_topic = "INSERT INTO topics (id, meeting_id, parent_id, title, kind, order_key, \
             status, off_agenda, created_t_ms) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)";

        let mapped: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM topics WHERE meeting_id = ?")
            .bind(meeting_id)
            .fetch_one(&mut *tx)
            .await?;
        if mapped == 0 {
            let agenda = list_from(meeting.try_get("agenda_json")?);
            for (index, title) in agenda.iter().enumerate() {
                sqlx::query(new_topic)
                    .bind(crate::session::new_id("t"))
                    .bind(meeting_id)
                    .bind(None::<String>)
                    .bind(title)
                    .bind(TopicKind::Header.as_str())
                    .bind(index as f64)
                    .bind(false)
                    .bind(0)
                    .execute(&mut *tx)
                    .await?;
            }
        }

        let unplanned: Option<String> = sqlx::query_scalar(
            "SELECT id FROM topics WHERE meeting_id = ? AND kind = 'header' AND off_agenda = 1 \
             ORDER BY order_key, id LIMIT 1",
        )
        .bind(meeting_id)
        .fetch_optional(&mut *tx)
        .await?;
        let header = match unplanned {
            Some(id) => id,
            None => {
                let id = crate::session::new_id("t");
                let after: f64 = sqlx::query_scalar(
                    "SELECT COALESCE(MAX(order_key) + 1.0, 0.0) FROM topics \
                     WHERE meeting_id = ? AND kind = 'header'",
                )
                .bind(meeting_id)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(new_topic)
                    .bind(&id)
                    .bind(meeting_id)
                    .bind(None::<String>)
                    .bind(UNPLANNED_TITLE)
                    .bind(TopicKind::Header.as_str())
                    .bind(after)
                    .bind(true)
                    .bind(0)
                    .execute(&mut *tx)
                    .await?;
                id
            }
        };

        let follow_up: Option<String> = sqlx::query_scalar(
            "SELECT id FROM topics WHERE meeting_id = ? AND parent_id = ? AND kind = 'topic' \
             AND title = ? ORDER BY order_key, id LIMIT 1",
        )
        .bind(meeting_id)
        .bind(&header)
        .bind(FOLLOW_UP_TITLE)
        .fetch_optional(&mut *tx)
        .await?;
        let topic = match follow_up {
            Some(id) => id,
            None => {
                let id = crate::session::new_id("t");
                let after: f64 = sqlx::query_scalar(
                    "SELECT COALESCE(MAX(order_key) + 1.0, 0.0) FROM topics WHERE parent_id = ?",
                )
                .bind(&header)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(new_topic)
                    .bind(&id)
                    .bind(meeting_id)
                    .bind(Some(&header))
                    .bind(FOLLOW_UP_TITLE)
                    .bind(TopicKind::Topic.as_str())
                    .bind(after)
                    .bind(true)
                    .bind(end_ms)
                    .execute(&mut *tx)
                    .await?;
                id
            }
        };

        let id = crate::session::new_id("c");
        let after: f64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(order_key) + 1.0, 0.0) FROM cards WHERE topic_id = ?",
        )
        .bind(&topic)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO cards (id, meeting_id, topic_id, kind, text, owner, due_text, status, \
             source, created_t_ms, confirmed, order_key) \
             VALUES (?1, ?2, ?3, 'action', ?4, ?5, ?6, 'accepted', 'scribe', ?7, \
                     EXISTS (SELECT 1 FROM cards WHERE meeting_id = ?2 AND confirmed = 1), ?8)",
        )
        .bind(&id)
        .bind(meeting_id)
        .bind(&topic)
        .bind(text)
        .bind(owner)
        .bind(due_text)
        .bind(end_ms)
        .bind(after)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.card(&id).await
    }

    // ---- settings the core keeps -----------------------------------------

    /// A setting as the JSON it was saved as, or `None` when never set.
    pub async fn setting(&self, key: &str) -> Result<Option<String>> {
        sqlx::query_scalar("SELECT value_json FROM settings WHERE key = ?")
            .bind(key)
            .fetch_optional(&self.pool)
            .await
    }

    pub async fn set_setting(&self, key: &str, value_json: &str) -> Result<()> {
        sqlx::query("INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)")
            .bind(key)
            .bind(value_json)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ---- jobs -----------------------------------------------------------

    /// Saves a job as it now stands: new, or further along.
    pub async fn save_job(&self, job: &JobRow) -> Result<()> {
        sqlx::query(
            "INSERT OR REPLACE INTO jobs (id, meeting_id, kind, query, status, result_json, card_id) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&job.id)
        .bind(&job.meeting_id)
        .bind(&job.kind)
        .bind(&job.query)
        .bind(job.status.as_str())
        .bind(&job.result_json)
        .bind(&job.card_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// A meeting's jobs, oldest first (ids are ULIDs).
    pub async fn jobs(&self, meeting_id: &str) -> Result<Vec<JobRow>> {
        sqlx::query("SELECT * FROM jobs WHERE meeting_id = ? ORDER BY id")
            .bind(meeting_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(job_from)
            .collect()
    }

    pub async fn job(&self, id: &str) -> Result<Option<JobRow>> {
        sqlx::query("SELECT * FROM jobs WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(job_from)
            .transpose()
    }

    // ---- highlights -----------------------------------------------------

    pub async fn save_highlight(&self, highlight: &Highlight) -> Result<()> {
        sqlx::query(
            "INSERT OR REPLACE INTO highlights (id, meeting_id, t0_ms, t1_ms, label) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&highlight.id)
        .bind(&highlight.meeting_id)
        .bind(highlight.t0_ms)
        .bind(highlight.t1_ms)
        .bind(&highlight.label)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_highlight(&self, id: &str) -> Result<()> {
        sqlx::query("DELETE FROM highlights WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn highlights(&self, meeting_id: &str) -> Result<Vec<Highlight>> {
        sqlx::query("SELECT * FROM highlights WHERE meeting_id = ? ORDER BY t0_ms, id")
            .bind(meeting_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|row| {
                Ok(Highlight {
                    id: row.try_get("id")?,
                    meeting_id: row.try_get("meeting_id")?,
                    t0_ms: ms(row, "t0_ms")?,
                    t1_ms: ms(row, "t1_ms")?,
                    label: row.try_get("label")?,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_meeting(title: &str) -> NewMeeting {
        NewMeeting {
            title: title.to_string(),
            agenda: vec!["A".into(), "B".into(), "C".into()],
            mode: MeetingMode::Group,
            participants: vec!["Matt".into(), "Kabs".into()],
        }
    }

    fn segment(id: &str, meeting: &str, t0_ms: u32, text: &str) -> SegmentFinal {
        SegmentFinal {
            id: id.to_string(),
            meeting_id: meeting.to_string(),
            t0_ms,
            t1_ms: t0_ms + 2_000,
            speaker_label: "Room".to_string(),
            source: "laptop".to_string(),
            text: text.to_string(),
            confidence: 1.0,
        }
    }

    fn topic(id: &str, title: &str) -> TopicRow {
        TopicRow {
            id: id.to_string(),
            meeting_id: "m_1".to_string(),
            parent_id: None,
            title: title.to_string(),
            kind: TopicKind::Header,
            order_key: 0.0,
            status: TopicStatus::Active,
            off_agenda: false,
            created_t_ms: 0,
            pinned_t_ms: None,
            revisited_t_ms: None,
            scheduled_t_ms: None,
            segment_ids: vec![],
        }
    }

    fn card(id: &str, topic_id: &str, text: &str) -> CardRow {
        CardRow {
            id: id.to_string(),
            meeting_id: "m_1".to_string(),
            topic_id: topic_id.to_string(),
            kind: CardKind::Action,
            text: text.to_string(),
            owner: Some("Kabs".to_string()),
            due_text: Some("tomorrow".to_string()),
            segment_ids: vec!["s_1".into(), "s_2".into()],
            status: CardStatus::Accepted,
            source: ChangeSource::Engine,
            created_t_ms: 4_200,
            confirmed: false,
            done_at_ms: None,
            open_kind: None,
            settled_t_ms: None,
            order_key: 1.5,
        }
    }

    #[tokio::test]
    async fn a_job_is_saved_moved_along_and_goes_with_its_meeting() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("Weekly"))
            .await
            .unwrap();
        let mut job = JobRow {
            id: "j_2".into(),
            meeting_id: "m_1".into(),
            kind: "research".into(),
            query: "Does a fund manager need a licence?".into(),
            status: JobStatus::Running,
            result_json: None,
            card_id: Some("c_9".into()),
        };
        store.save_job(&job).await.unwrap();
        store
            .save_job(&JobRow {
                id: "j_1".into(),
                ..job.clone()
            })
            .await
            .unwrap();
        assert_eq!(store.job("j_2").await.unwrap(), Some(job.clone()));

        job.status = JobStatus::Done;
        job.result_json = Some(r#"{"answer":"Yes [1]."}"#.into());
        store.save_job(&job).await.unwrap();
        let jobs = store.jobs("m_1").await.unwrap();
        // Oldest first, and the second save replaced the first.
        assert_eq!(
            jobs.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(),
            ["j_1", "j_2"]
        );
        assert_eq!(jobs[1], job);

        assert!(store.delete_meeting("m_1").await.unwrap());
        assert!(store.jobs("m_1").await.unwrap().is_empty());
        assert_eq!(store.job("j_2").await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_database_from_before_the_clean_up_is_upgraded_in_place_and_cleaned() {
        // A file at schema 2, as this PC's database was, written through a
        // pool of several connections like the app's.
        let path = std::env::temp_dir().join(format!("scribe-upgrade-{}.db", std::process::id()));
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
        {
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true);
            let pool = SqlitePoolOptions::new()
                .max_connections(4)
                .connect_with(options)
                .await
                .unwrap();
            for sql in &schema::MIGRATIONS[..2] {
                sqlx::raw_sql(sql).execute(&pool).await.unwrap();
            }
            sqlx::raw_sql("PRAGMA user_version = 2")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO meetings (id, title, created_at_ms, ended_at_ms) VALUES ('m_1', 'Edwin', 1, 2)",
            )
            .execute(&pool)
            .await
            .unwrap();
            for (id, t0, text) in [
                ("s_1", 0, "high cost chin years all"),
                ("s_2", 3_000, "Yeah."),
            ] {
                sqlx::query(
                    "INSERT INTO segments (id, meeting_id, t0_ms, t1_ms, speaker_label, source, text, confidence) \
                     VALUES (?, 'm_1', ?, ?, 'Room', 'laptop', ?, 1.0)",
                )
                .bind(id)
                .bind(t0)
                .bind(t0 + 2_500)
                .bind(text)
                .execute(&pool)
                .await
                .unwrap();
            }
            pool.close().await;
        }

        let store = Store::open(&path).await.unwrap();
        // Every connection of the pool reads the new shape at once.
        for _ in 0..8 {
            assert_eq!(store.segments("m_1").await.unwrap().len(), 2);
            assert!(!store.meeting("m_1").await.unwrap().unwrap().cleaned);
        }

        store
            .clean_segments("m_1", &[("s_1".into(), "Chinese New Year also".into())])
            .await
            .unwrap();
        let segments = store.segments("m_1").await.unwrap();
        assert_eq!(segments[0].id, "s_1");
        assert_eq!(segments[0].text, "Chinese New Year also");
        assert_eq!(segments[1].text, "Yeah.");
        assert!(store.meeting("m_1").await.unwrap().unwrap().cleaned);
        // What the live model heard is kept, and only the first time.
        store
            .clean_segments("m_1", &[("s_1".into(), "Chinese New Year".into())])
            .await
            .unwrap();
        let live: Option<String> =
            sqlx::query_scalar("SELECT live_text FROM segments WHERE id = 's_1'")
                .fetch_one(&store.pool)
                .await
                .unwrap();
        assert_eq!(live.as_deref(), Some("high cost chin years all"));
        // The search index follows the new text and forgets the old.
        assert_eq!(
            store
                .search_segments(Some("m_1"), "chinese", 10)
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(store
            .search_segments(Some("m_1"), "chin years", 10)
            .await
            .unwrap()
            .is_empty());

        store.pool.close().await;
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }

    #[tokio::test]
    async fn a_meeting_is_renamed_and_deleted_with_all_that_was_kept_about_it() {
        let store = Store::in_memory().await.unwrap();
        for id in ["m_1", "m_2"] {
            store.create_meeting(id, &new_meeting(id)).await.unwrap();
            store
                .insert_segment(&segment(&format!("s_{id}"), id, 0, "the landlord"))
                .await
                .unwrap();
        }
        store
            .map_save(&MapPatch {
                topics: vec![topic("t_1", "Pricing")],
                cards: vec![card("c_1", "t_1", "Call Ross")],
                suggestions: vec![],
                deleted: vec![],
            })
            .await
            .unwrap();

        let renamed = store.rename_meeting("m_1", "Weekly").await.unwrap();
        assert_eq!(renamed.unwrap().title, "Weekly");
        assert!(store.rename_meeting("m_9", "x").await.unwrap().is_none());

        assert!(store.delete_meeting("m_1").await.unwrap());
        assert!(!store.delete_meeting("m_1").await.unwrap(), "already gone");
        assert!(store.meeting("m_1").await.unwrap().is_none());
        assert!(store.segments("m_1").await.unwrap().is_empty());
        assert!(store.map_load("m_1").await.unwrap().cards.is_empty());
        assert!(store.open_actions().await.unwrap().is_empty());
        // Its words are out of the search index; the other meeting's are not.
        let found = store.search_segments(None, "landlord", 10).await.unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].meeting_id, "m_2");
    }

    #[tokio::test]
    async fn open_actions_carry_over_until_they_are_done() {
        let store = Store::in_memory().await.unwrap();
        for id in ["m_1", "m_2"] {
            store.create_meeting(id, &new_meeting(id)).await.unwrap();
        }
        let in_meeting = |id: &str, meeting: &str, confirmed: bool| CardRow {
            meeting_id: meeting.to_string(),
            confirmed,
            ..card(id, "t_1", id)
        };
        let note = CardRow {
            kind: CardKind::Note,
            ..in_meeting("c_note", "m_1", true)
        };
        let dismissed = CardRow {
            status: CardStatus::Dismissed,
            ..in_meeting("c_gone", "m_1", true)
        };
        store
            .map_save(&MapPatch {
                topics: vec![topic("t_1", "Pricing")],
                cards: vec![
                    // Wrapped up: the ticked action counts, the unticked one does not.
                    in_meeting("c_kept", "m_1", true),
                    in_meeting("c_unticked", "m_1", false),
                    note,
                    dismissed,
                    // Never wrapped up: every action counts.
                    in_meeting("c_raw", "m_2", false),
                ],
                suggestions: vec![],
                deleted: vec![],
            })
            .await
            .unwrap();

        let open = store.open_actions().await.unwrap();
        let ids: Vec<&str> = open.iter().map(|row| row.card.id.as_str()).collect();
        assert_eq!(ids, ["c_kept", "c_raw"]);
        assert_eq!(open[0].meeting_title, "m_1");
        assert_eq!(open[0].topic_title, "Pricing");

        store.set_card_done("c_kept", true).await.unwrap();
        let open = store.open_actions().await.unwrap();
        assert_eq!(open.len(), 1);
        // Done is kept with the card, and survives the map being loaded.
        let rows = store.map_load("m_1").await.unwrap();
        let kept = rows.cards.iter().find(|row| row.id == "c_kept").unwrap();
        assert!(kept.done_at_ms.is_some());

        store.set_card_done("c_kept", false).await.unwrap();
        assert_eq!(store.open_actions().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_meeting_is_created_started_and_ended() {
        let store = Store::in_memory().await.unwrap();
        let created = store
            .create_meeting("m_1", &new_meeting("Bench 60"))
            .await
            .unwrap();
        assert_eq!(created.title, "Bench 60");
        assert_eq!(created.agenda, ["A", "B", "C"]);
        assert_eq!(created.participants, ["Matt", "Kabs"]);
        assert!(!created.is_unfinished(), "not started yet");

        store.mark_started("m_1", true).await.unwrap();
        let started = store.meeting("m_1").await.unwrap().unwrap();
        assert!(started.is_unfinished());
        assert!(started.loopback);

        store.set_duration("m_1", 10_000).await.unwrap();
        store.mark_ended("m_1", 12_345).await.unwrap();
        let ended = store.meeting("m_1").await.unwrap().unwrap();
        assert!(!ended.is_unfinished());
        assert_eq!(ended.duration_ms, 12_345);
        assert_eq!(store.meeting("m_none").await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_summary_is_kept_with_its_meeting() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("One"))
            .await
            .unwrap();
        assert_eq!(store.summary("m_1").await.unwrap(), Summary::default());

        let written = Summary {
            markdown: Some(
                "# One

- Quote 42 a set"
                    .into(),
            ),
            layout: Some("decisions and actions only".into()),
        };
        store.save_summary("m_1", &written).await.unwrap();
        assert_eq!(store.summary("m_1").await.unwrap(), written);
        // A meeting that is not there has no summary, and saving one is no error.
        assert_eq!(store.summary("m_9").await.unwrap(), Summary::default());
        store.save_summary("m_9", &written).await.unwrap();
    }

    #[tokio::test]
    async fn meetings_are_listed_newest_first() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("First"))
            .await
            .unwrap();
        store
            .create_meeting("m_2", &new_meeting("Second"))
            .await
            .unwrap();
        let titles: Vec<String> = store
            .meetings()
            .await
            .unwrap()
            .into_iter()
            .map(|meeting| meeting.title)
            .collect();
        assert_eq!(titles, ["Second", "First"]);
    }

    #[tokio::test]
    async fn the_transcript_comes_back_in_meeting_order() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("One"))
            .await
            .unwrap();
        store
            .insert_segment(&segment("s_2", "m_1", 5_000, "second"))
            .await
            .unwrap();
        store
            .insert_segment(&segment("s_1", "m_1", 1_000, "first"))
            .await
            .unwrap();
        let texts: Vec<String> = store
            .segments("m_1")
            .await
            .unwrap()
            .into_iter()
            .map(|segment| segment.text)
            .collect();
        assert_eq!(texts, ["first", "second"]);
        assert_eq!(store.last_segment_end("m_1", None).await.unwrap(), 7_000);
        assert_eq!(
            store.last_segment_end("m_1", Some("laptop")).await.unwrap(),
            7_000
        );
        assert_eq!(
            store.last_segment_end("m_1", Some("system")).await.unwrap(),
            0
        );
        assert_eq!(store.last_segment_end("m_none", None).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn full_text_search_finds_words_and_prefixes() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("One"))
            .await
            .unwrap();
        store
            .create_meeting("m_2", &new_meeting("Two"))
            .await
            .unwrap();
        store
            .insert_segment(&segment(
                "s_1",
                "m_1",
                0,
                "The Guangzhou factory pushed the polo lead time",
            ))
            .await
            .unwrap();
        store
            .insert_segment(&segment(
                "s_2",
                "m_1",
                3_000,
                "Caps are fine, still twelve days",
            ))
            .await
            .unwrap();
        store
            .insert_segment(&segment(
                "s_3",
                "m_2",
                0,
                "Lead times from both factories by Friday",
            ))
            .await
            .unwrap();

        let ids = |found: Vec<SegmentFinal>| -> Vec<String> {
            let mut ids: Vec<String> = found.into_iter().map(|segment| segment.id).collect();
            ids.sort();
            ids
        };
        // Every word, any order; the last word may be unfinished.
        assert_eq!(
            ids(store
                .search_segments(Some("m_1"), "lead guang", 20)
                .await
                .unwrap()),
            ["s_1"]
        );
        // Across all meetings.
        assert_eq!(
            ids(store.search_segments(None, "lead", 20).await.unwrap()),
            ["s_1", "s_3"]
        );
        assert_eq!(
            ids(store.search_segments(None, "factor", 20).await.unwrap()),
            ["s_1", "s_3"]
        );
        // FTS syntax in what was typed is text, not a query.
        assert!(store
            .search_segments(None, "caps AND -days\"", 20)
            .await
            .unwrap()
            .is_empty());
        assert!(store
            .search_segments(None, "   ", 20)
            .await
            .unwrap()
            .is_empty());
        assert!(store
            .search_segments(None, "\"*", 20)
            .await
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_typed_search_becomes_a_quoted_prefix_query() {
        assert_eq!(
            fts_query("lead time").as_deref(),
            Some("\"lead\" \"time\"*")
        );
        assert_eq!(fts_query("  UDO ").as_deref(), Some("\"UDO\"*"));
        assert_eq!(fts_query(" - \" "), None);
    }

    #[tokio::test]
    async fn the_map_round_trips_and_a_commit_replaces_and_deletes() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("One"))
            .await
            .unwrap();
        assert_eq!(store.map_load("m_1").await.unwrap(), MapRows::default());

        let first = MapPatch {
            topics: vec![topic("t_1", "CLA quote"), topic("t_2", "Suppliers")],
            cards: vec![card("c_1", "t_1", "Call Ross")],
            suggestions: vec![SuggestionRow {
                id: "g_1".into(),
                meeting_id: "m_1".into(),
                kind: SuggestionKind::Pin,
                payload_json:
                    r#"{"kind":"pin","topic_id":"t_2","title":"Aircon","reason":"off agenda"}"#
                        .into(),
                status: SuggestionStatus::Open,
                created_t_ms: 9_000,
            }],
            deleted: vec![],
        };
        store.map_save(&first).await.unwrap();
        let loaded = store.map_load("m_1").await.unwrap();
        assert_eq!(loaded.topics, first.topics);
        assert_eq!(loaded.cards, first.cards);
        assert_eq!(loaded.suggestions, first.suggestions);

        // A later commit: the card moves and is edited, a topic goes.
        let mut moved = card("c_1", "t_2", "Call Ross tomorrow");
        moved.owner = None;
        // Marked as a blocker, and settled later in the meeting.
        moved.open_kind = Some(OpenKind::Blocker);
        moved.settled_t_ms = Some(61_000);
        store
            .map_save(&MapPatch {
                cards: vec![moved.clone()],
                deleted: vec![DeletedRow {
                    entity: MapEntity::Topic,
                    id: "t_1".into(),
                }],
                ..MapPatch::default()
            })
            .await
            .unwrap();
        let loaded = store.map_load("m_1").await.unwrap();
        assert_eq!(loaded.topics, [topic("t_2", "Suppliers")]);
        assert_eq!(loaded.cards, [moved]);
    }

    #[tokio::test]
    async fn a_commit_that_fails_saves_nothing() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("One"))
            .await
            .unwrap();
        let mut orphan = card("c_2", "t_1", "No such meeting");
        orphan.meeting_id = "m_missing".into();
        let result = store
            .map_save(&MapPatch {
                topics: vec![topic("t_1", "CLA quote")],
                cards: vec![orphan],
                ..MapPatch::default()
            })
            .await;
        assert!(result.is_err());
        assert_eq!(store.map_load("m_1").await.unwrap(), MapRows::default());
    }

    #[tokio::test]
    async fn highlights_are_saved_listed_and_deleted() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("One"))
            .await
            .unwrap();
        let highlight = Highlight {
            id: "h_1".into(),
            meeting_id: "m_1".into(),
            t0_ms: 61_000,
            t1_ms: 66_500,
            label: "The price".into(),
        };
        store.save_highlight(&highlight).await.unwrap();
        assert_eq!(store.highlights("m_1").await.unwrap(), [highlight]);
        store.delete_highlight("h_1").await.unwrap();
        assert!(store.highlights("m_1").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_database_file_survives_a_reopen() {
        let path = std::env::temp_dir().join(format!("scribe-store-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let store = Store::open(&path).await.unwrap();
            store
                .create_meeting("m_1", &new_meeting("Kept"))
                .await
                .unwrap();
            store
                .insert_segment(&segment("s_1", "m_1", 0, "still here"))
                .await
                .unwrap();
            store.pool.close().await;
        }
        let store = Store::open(&path).await.unwrap();
        assert_eq!(store.meetings().await.unwrap().len(), 1);
        assert_eq!(
            store.search_segments(None, "still", 5).await.unwrap().len(),
            1
        );
        store.pool.close().await;
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }

    #[tokio::test]
    async fn an_action_added_to_a_meeting_without_a_map_seeds_one() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("Imported"))
            .await
            .unwrap();
        store.mark_ended("m_1", 90_000).await.unwrap();

        let added = store
            .add_action("m_1", "Send the deck", Some("Matt"), Some("4 Dec"))
            .await
            .unwrap()
            .expect("the meeting exists");
        assert_eq!(added.kind, CardKind::Action);
        assert_eq!(added.status, CardStatus::Accepted);
        assert_eq!(added.source, ChangeSource::Scribe);
        assert_eq!(added.created_t_ms, 90_000);
        assert!(!added.confirmed);

        let map = store.map_load("m_1").await.unwrap();
        let mut headers: Vec<&TopicRow> = map
            .topics
            .iter()
            .filter(|topic| topic.kind == TopicKind::Header)
            .collect();
        headers.sort_by(|a, b| a.order_key.total_cmp(&b.order_key));
        let titles: Vec<&str> = headers.iter().map(|topic| topic.title.as_str()).collect();
        assert_eq!(titles, ["A", "B", "C", UNPLANNED_TITLE]);
        assert!(headers[3].off_agenda && !headers[0].off_agenda);
        let follow_up = map
            .topics
            .iter()
            .find(|topic| topic.id == added.topic_id)
            .unwrap();
        assert_eq!(follow_up.title, FOLLOW_UP_TITLE);
        assert_eq!(follow_up.parent_id.as_deref(), Some(headers[3].id.as_str()));
        assert!(follow_up.off_agenda);

        // A second one joins the first under the same topic, after it.
        let second = store
            .add_action("m_1", "Book the room", None, None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(second.topic_id, added.topic_id);
        assert!(second.order_key > added.order_key);
        assert_eq!(store.map_load("m_1").await.unwrap().topics.len(), 5);

        assert!(store
            .add_action("m_none", "Nothing", None, None)
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn an_added_action_never_hides_the_others_from_what_is_owed() {
        let store = Store::in_memory().await.unwrap();
        store
            .create_meeting("m_1", &new_meeting("Weekly"))
            .await
            .unwrap();
        let mut unplanned = topic("t_u", UNPLANNED_TITLE);
        unplanned.off_agenda = true;
        unplanned.order_key = 1.0;
        store
            .map_save(&MapPatch {
                topics: vec![topic("t_1", "A"), unplanned],
                cards: vec![card("c_1", "t_1", "Call the supplier")],
                ..MapPatch::default()
            })
            .await
            .unwrap();

        // Never wrapped up: nothing is ticked, and everything counts.
        let loose = store
            .add_action("m_1", "Send the deck", None, None)
            .await
            .unwrap()
            .unwrap();
        assert!(!loose.confirmed);
        assert_eq!(store.open_actions().await.unwrap().len(), 2);
        assert_eq!(store.map_load("m_1").await.unwrap().topics.len(), 3);

        // Wrapped up: the host left one ticked, so a new one is ticked too.
        let mut kept = card("c_1", "t_1", "Call the supplier");
        kept.confirmed = true;
        let mut ticked = loose.clone();
        ticked.confirmed = true;
        store
            .map_save(&MapPatch {
                cards: vec![kept, ticked],
                ..MapPatch::default()
            })
            .await
            .unwrap();
        let later = store
            .add_action("m_1", "Book the room", None, None)
            .await
            .unwrap()
            .unwrap();
        assert!(later.confirmed);
        assert_eq!(store.open_actions().await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn a_setting_is_kept_and_replaced() {
        let store = Store::in_memory().await.unwrap();
        assert_eq!(store.setting("assistant_access").await.unwrap(), None);
        store.set_setting("assistant_access", "true").await.unwrap();
        store
            .set_setting("assistant_access", "false")
            .await
            .unwrap();
        assert_eq!(
            store.setting("assistant_access").await.unwrap().as_deref(),
            Some("false")
        );
    }
}

//! Web search for what a host asks to have looked up mid-meeting (PRD F7).
//!
//! This is one of the two network calls CLAUDE.md rule 4 allows without the
//! cloud switch: it is made only when a person asks, and what leaves the PC
//! is the question they typed or the card they pointed at, nothing else. No
//! transcript and no audio goes with it. The pages' extracts come back here
//! and the model on this PC writes the answer from them (`src/engine/research.ts`).
//!
//! The search is Ollama's hosted web search (docs/DECISIONS.md, 2026-12-16):
//! a key from a free account, pasted into Settings. Another service goes in
//! by adding a second `Provider`; nothing outside this file knows which one
//! answered.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::store::Store;

/// The settings row that holds the search key, as a JSON string.
pub const KEY_SETTING: &str = "search_key";

const OLLAMA_SEARCH_URL: &str = "https://ollama.com/api/web_search";
const TIMEOUT: Duration = Duration::from_secs(20);

/// Pages asked for, and kept, per question.
pub const MAX_RESULTS: usize = 5;
/// What is kept of each page's extract: five of these fit the local model's
/// context beside its instructions with room to spare.
pub const MAX_CONTENT_CHARS: usize = 2_000;
/// A question longer than this is not a question for a search engine.
pub const MAX_QUERY_CHARS: usize = 300;

/// One page the search found: its title, its address and an extract.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct WebResult {
    pub title: String,
    pub url: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SearchError {
    #[error("no search key is set")]
    NoKey,
    #[error("the search service refused the key")]
    Refused,
    #[error("the search service's limit was reached")]
    Limit,
    #[error("the search service could not be reached: {0}")]
    Offline(String),
    #[error("the search failed: {0}")]
    Failed(String),
}

/// The search key the user saved, if any.
pub async fn key(store: &Store) -> Option<String> {
    let saved = store.setting(KEY_SETTING).await.ok().flatten()?;
    let key: String = serde_json::from_str(&saved).ok()?;
    let key = key.trim().to_string();
    (!key.is_empty()).then_some(key)
}

/// Saves the search key, or forgets it. The key is never logged and never
/// sent back to the webview.
pub async fn set_key(store: &Store, key: Option<&str>) -> Result<(), sqlx::Error> {
    let value = key.map(str::trim).unwrap_or_default();
    store
        .set_setting(KEY_SETTING, &serde_json::json!(value).to_string())
        .await
}

/// The question as it goes out: one line, no longer than a search takes.
pub fn tidy_query(query: &str) -> String {
    let one_line = query.split_whitespace().collect::<Vec<_>>().join(" ");
    one_line.chars().take(MAX_QUERY_CHARS).collect()
}

#[derive(Deserialize)]
struct OllamaReply {
    #[serde(default)]
    results: Vec<OllamaResult>,
}

#[derive(Deserialize)]
struct OllamaResult {
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    content: String,
}

fn is_web_address(url: &str) -> bool {
    reqwest::Url::parse(url)
        .map(|parsed| matches!(parsed.scheme(), "http" | "https") && parsed.has_host())
        .unwrap_or(false)
}

/// Reads the service's answer: what the status says first, then the pages.
/// Only pages with a web address and something to read are kept, each cut to
/// `MAX_CONTENT_CHARS`.
pub fn read_reply(status: u16, body: &str) -> Result<Vec<WebResult>, SearchError> {
    match status {
        200..=299 => {}
        401 | 403 => return Err(SearchError::Refused),
        429 => return Err(SearchError::Limit),
        other => return Err(SearchError::Failed(format!("the service answered {other}"))),
    }
    let reply: OllamaReply = serde_json::from_str(body)
        .map_err(|_| SearchError::Failed("the service's answer could not be read".into()))?;
    Ok(reply
        .results
        .into_iter()
        .filter(|result| is_web_address(&result.url) && !result.content.trim().is_empty())
        .take(MAX_RESULTS)
        .map(|result| WebResult {
            title: match result.title.trim() {
                "" => result.url.clone(),
                title => title.chars().take(200).collect(),
            },
            url: result.url,
            content: result
                .content
                .trim()
                .chars()
                .take(MAX_CONTENT_CHARS)
                .collect(),
        })
        .collect())
}

/// Searches the web for `query` with the saved key. The address is fixed
/// here, so the webview cannot use this to reach any other host.
pub async fn search(
    http: &reqwest::Client,
    key: &str,
    query: &str,
) -> Result<Vec<WebResult>, SearchError> {
    let query = tidy_query(query);
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let body = serde_json::json!({ "query": query, "max_results": MAX_RESULTS }).to_string();
    let response = http
        .post(OLLAMA_SEARCH_URL)
        .bearer_auth(key)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .timeout(TIMEOUT)
        .body(body)
        .send()
        .await
        .map_err(|error| SearchError::Offline(error.without_url().to_string()))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .await
        .map_err(|error| SearchError::Offline(error.without_url().to_string()))?;
    read_reply(status, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pages_come_back_trimmed_and_capped() {
        let long = "x".repeat(MAX_CONTENT_CHARS + 500);
        let body = serde_json::json!({
            "results": [
                { "title": " MAS licensing ", "url": "https://www.mas.gov.sg/a", "content": "  Fund managers need a licence.  " },
                { "title": "", "url": "https://example.com/b", "content": long },
            ]
        })
        .to_string();
        let pages = read_reply(200, &body).unwrap();
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].title, "MAS licensing");
        assert_eq!(pages[0].content, "Fund managers need a licence.");
        // A page with no title is called by its address.
        assert_eq!(pages[1].title, "https://example.com/b");
        assert_eq!(pages[1].content.chars().count(), MAX_CONTENT_CHARS);
    }

    #[test]
    fn only_web_pages_with_something_to_read_are_kept() {
        let body = serde_json::json!({
            "results": [
                { "title": "A file", "url": "file:///C:/Users/x/secret.txt", "content": "no" },
                { "title": "A script", "url": "javascript:alert(1)", "content": "no" },
                { "title": "Empty", "url": "https://example.com/empty", "content": "   " },
                { "title": "Kept", "url": "http://example.com/kept", "content": "yes" },
            ]
        })
        .to_string();
        let pages = read_reply(200, &body).unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].title, "Kept");
    }

    #[test]
    fn no_more_pages_than_asked_for() {
        let results: Vec<_> = (0..9)
            .map(|n| serde_json::json!({ "title": "t", "url": format!("https://example.com/{n}"), "content": "c" }))
            .collect();
        let body = serde_json::json!({ "results": results }).to_string();
        assert_eq!(read_reply(200, &body).unwrap().len(), MAX_RESULTS);
    }

    #[test]
    fn the_status_says_what_went_wrong() {
        assert_eq!(read_reply(401, ""), Err(SearchError::Refused));
        assert_eq!(read_reply(403, "{}"), Err(SearchError::Refused));
        assert_eq!(read_reply(429, ""), Err(SearchError::Limit));
        assert!(matches!(
            read_reply(500, "oops"),
            Err(SearchError::Failed(_))
        ));
        assert!(matches!(
            read_reply(200, "not json"),
            Err(SearchError::Failed(_))
        ));
        // Nothing found is an answer, not a failure.
        assert_eq!(read_reply(200, "{}"), Ok(vec![]));
    }

    #[test]
    fn a_question_goes_out_as_one_short_line() {
        assert_eq!(
            tidy_query("  MAS licence\n for   a fund? "),
            "MAS licence for a fund?"
        );
        assert_eq!(
            tidy_query(&"a".repeat(1_000)).chars().count(),
            MAX_QUERY_CHARS
        );
        assert_eq!(tidy_query(" \n "), "");
    }

    #[tokio::test]
    async fn the_key_is_kept_and_forgotten() {
        let store = Store::in_memory().await.unwrap();
        assert_eq!(key(&store).await, None);
        set_key(&store, Some("  abc.def  ")).await.unwrap();
        assert_eq!(key(&store).await.as_deref(), Some("abc.def"));
        set_key(&store, None).await.unwrap();
        assert_eq!(key(&store).await, None);
    }
}

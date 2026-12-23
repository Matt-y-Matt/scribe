//! Who is speaking, for a reader outside the app's window (the MCP server).
//!
//! This is `src/engine/speakers.ts` again, which says why: on a call the
//! microphone is the person at this PC, and one other person listed is the
//! system audio. An assistant that reads "Room" cannot tell the user which of
//! the lines are their own. Keep the two files in step: the tests below are
//! that file's.
//!
//! The name comes from the app's settings file, not the database: the
//! window keeps the host's choices there (`src/lib/prefs.ts`).

use serde_json::Value;

/// Below this a name is not the one on the list (`src/engine/owner.ts`).
const SAME_NAME: f64 = 0.8;

/// The names of the two things a meeting is heard from, where the meeting's
/// own facts settle them.
#[derive(Debug, Default, PartialEq)]
pub struct SpeakerNames {
    /// This PC's microphone.
    pub laptop: Option<String>,
    /// What this PC plays: the other side of a call.
    pub system: Option<String>,
}

/// "Your name" as Settings saved it, from the text of the settings file
/// (tauri-plugin-store: one JSON object, the choices under `prefs`). Empty
/// when none was given or the file is not what was expected.
pub fn name_in(settings_json: &str) -> String {
    serde_json::from_str::<Value>(settings_json)
        .ok()
        .and_then(|settings| {
            settings
                .get("prefs")?
                .get("myName")?
                .as_str()
                .map(|name| name.trim().to_string())
        })
        .unwrap_or_default()
}

fn jaro(a: &[char], b: &[char]) -> f64 {
    if a == b {
        return 1.0;
    }
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let reach = (a.len().max(b.len()) / 2).saturating_sub(1);
    let mut a_matched = vec![false; a.len()];
    let mut b_matched = vec![false; b.len()];
    let mut matches = 0usize;
    for (i, letter) in a.iter().enumerate() {
        let end = b.len().min(i + reach + 1);
        for j in i.saturating_sub(reach)..end {
            if b_matched[j] || *letter != b[j] {
                continue;
            }
            a_matched[i] = true;
            b_matched[j] = true;
            matches += 1;
            break;
        }
    }
    if matches == 0 {
        return 0.0;
    }

    // Matched letters that are out of order, counted in pairs.
    let mut out_of_order = 0usize;
    let mut in_b = b
        .iter()
        .zip(&b_matched)
        .filter(|(_, matched)| **matched)
        .map(|(letter, _)| letter);
    for (letter, _) in a.iter().zip(&a_matched).filter(|(_, matched)| **matched) {
        if in_b.next() != Some(letter) {
            out_of_order += 1;
        }
    }
    let matches = matches as f64;
    let transpositions = out_of_order as f64 / 2.0;
    (matches / a.len() as f64 + matches / b.len() as f64 + (matches - transpositions) / matches)
        / 3.0
}

/// Jaro-Winkler similarity, 0 to 1: Jaro plus a bonus for a shared start.
fn jaro_winkler(a: &[char], b: &[char]) -> f64 {
    let base = jaro(a, b);
    let prefix = a
        .iter()
        .zip(b)
        .take(4)
        .take_while(|(one, other)| one == other)
        .count();
    base + prefix as f64 * 0.1 * (1.0 - base)
}

/// A name as it is compared: case and punctuation do not count. (The window
/// also takes the accents off; here "José" keeps his, which still matches
/// "Jose" well above the line.)
fn normalise(name: &str) -> Vec<char> {
    name.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace() || matches!(c, '\'' | '-'))
        .collect::<String>()
        .trim()
        .chars()
        .collect()
}

/// The person on the list `name` refers to; the first best match wins a tie.
fn on_the_list<'a>(name: &str, participants: &'a [String]) -> Option<&'a str> {
    let wanted = normalise(name);
    if wanted.is_empty() {
        return None;
    }
    let mut best: Option<(&str, f64)> = None;
    for participant in participants {
        let score = jaro_winkler(&wanted, &normalise(participant));
        if best.is_none_or(|(_, top)| score > top) {
            best = Some((participant, score));
        }
    }
    best.filter(|(_, score)| *score >= SAME_NAME)
        .map(|(participant, _)| participant)
}

/// Who the microphone and the system audio are in a meeting with these
/// people listed. `loopback`: system audio was recorded, so it was a call.
/// `me`: "Your name" from Settings, empty when not given.
pub fn speaker_names(participants: &[String], loopback: bool, me: &str) -> SpeakerNames {
    if !loopback {
        // A room: named only when one person is behind that microphone.
        return SpeakerNames {
            laptop: match participants {
                [only] => Some(only.clone()),
                _ => None,
            },
            system: None,
        };
    }
    let me = me.trim();
    let laptop = if me.is_empty() {
        participants.first().cloned()
    } else {
        // Spelled the way the meeting's list spells it: "Matthew" there is Matt.
        Some(on_the_list(me, participants).unwrap_or(me).to_string())
    };
    let Some(laptop) = laptop else {
        return SpeakerNames::default();
    };
    let mut others = participants.iter().filter(|name| **name != laptop);
    let system = match (others.next(), others.next()) {
        (Some(other), None) => Some(other.clone()),
        _ => None,
    };
    SpeakerNames {
        laptop: Some(laptop),
        system,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn people(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    fn names(laptop: Option<&str>, system: Option<&str>) -> SpeakerNames {
        SpeakerNames {
            laptop: laptop.map(str::to_string),
            system: system.map(str::to_string),
        }
    }

    #[test]
    fn a_call_between_two_people_names_both_sides() {
        assert_eq!(
            speaker_names(&people(&["Matt", "Zach"]), true, ""),
            names(Some("Matt"), Some("Zach"))
        );
        assert_eq!(
            speaker_names(&people(&["Matt", "Zach", "Ant"]), true, ""),
            names(Some("Matt"), None)
        );
        assert_eq!(
            speaker_names(&people(&["Matt"]), true, ""),
            names(Some("Matt"), None)
        );
        assert_eq!(speaker_names(&[], true, ""), names(None, None));
    }

    #[test]
    fn a_room_is_named_only_when_one_person_is_in_it() {
        assert_eq!(
            speaker_names(&people(&["Matt"]), false, ""),
            names(Some("Matt"), None)
        );
        assert_eq!(
            speaker_names(&people(&["Matt", "Zach"]), false, ""),
            names(None, None)
        );
        assert_eq!(speaker_names(&[], false, "Matt"), names(None, None));
        assert_eq!(
            speaker_names(&people(&["Zach", "Ant"]), false, "Matt"),
            names(None, None)
        );
    }

    #[test]
    fn the_name_from_settings_is_this_pc_on_a_call_whoever_is_listed() {
        assert_eq!(speaker_names(&[], true, "Matt"), names(Some("Matt"), None));
        // People list who they are meeting, not themselves.
        assert_eq!(
            speaker_names(&people(&["Zach"]), true, "Matt"),
            names(Some("Matt"), Some("Zach"))
        );
        assert_eq!(
            speaker_names(&people(&["Zach", "Ant"]), true, " Matt "),
            names(Some("Matt"), None)
        );
    }

    #[test]
    fn the_host_is_found_on_the_list_wherever_and_however_written() {
        assert_eq!(
            speaker_names(&people(&["Zach", "Matt"]), true, "matt"),
            names(Some("Matt"), Some("Zach"))
        );
        assert_eq!(
            speaker_names(&people(&["Matthew", "Zach"]), true, "Matt"),
            names(Some("Matthew"), Some("Zach"))
        );
        // Not close enough to be the same person: both are on the call.
        assert_eq!(
            speaker_names(&people(&["Ross", "Zach"]), true, "Matt"),
            names(Some("Matt"), None)
        );
    }

    #[test]
    fn names_are_compared_as_the_window_compares_them() {
        let score = |a: &str, b: &str| jaro_winkler(&normalise(a), &normalise(b));
        // The numbers `src/engine/owner.ts` gives for the same pairs.
        assert!((score("Kabir", "Kabs") - 0.848).abs() < 0.001);
        assert!((score("martha", "marhta") - 0.961).abs() < 0.001);
        assert!((score("dixon", "dicksonx") - 0.813).abs() < 0.001);
        assert_eq!(score("Matt", "matt."), 1.0);
        assert_eq!(score("Matt", ""), 0.0);
        assert!(score("Ross", "Kabs") < SAME_NAME);
        assert!(score("José", "Jose") >= SAME_NAME);
    }

    #[test]
    fn the_name_is_read_from_the_settings_file() {
        assert_eq!(
            name_in(r#"{"prefs":{"loopback":true,"myName":" Matt "}}"#),
            "Matt"
        );
        assert_eq!(name_in(r#"{"prefs":{"loopback":true}}"#), "");
        assert_eq!(name_in(r#"{"prefs":{"myName":7}}"#), "");
        assert_eq!(name_in("{}"), "");
        assert_eq!(name_in("not json"), "");
    }
}

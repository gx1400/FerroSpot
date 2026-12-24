//! What the web's reflector picker shows for D-Star and M17 (#603): each
//! reflector's listed name, country, description and modules, read from the
//! `DVRef` snapshot the hotspot already has (`reflectors.json`, decision 87).
//!
//! The D-Star list is exactly what [`crate::dstar_hosts`] writes into
//! `DStarGateway`'s host files, so every name here can be linked. The M17
//! details are keyed by the name `M17Hosts.txt` uses (`M17-<designator>`);
//! the caller keeps only the names that file lists.
//!
//! `DVRef` sends M17 descriptions as HTML. Everything here is plain text
//! ([`plain_text`]): tags dropped, entities decoded, one line, capped.

use serde::Deserialize;
use serde_json::Value;

use crate::dstar_hosts;

/// The two lists read here. The rest of the snapshot (about 2 MB, most of
/// it the YSF list) is skipped without being built in memory (NFR-1).
#[derive(Deserialize)]
struct Snapshot {
    #[serde(default)]
    lists: Lists,
}

#[derive(Deserialize, Default)]
struct Lists {
    urf: Option<List>,
    m17: Option<List>,
}

#[derive(Deserialize)]
struct List {
    entries: Option<Vec<Value>>,
}

fn lists(text: &str) -> Result<Lists, String> {
    serde_json::from_str::<Snapshot>(text)
        .map(|s| s.lists)
        .map_err(|e| format!("not a reflector snapshot: {e}"))
}

/// A listed name, at most this many characters (the picker's cap).
const MAX_TITLE: usize = 64;
/// A description, at most this many characters.
const MAX_DESCRIPTION: usize = 240;

/// One module of a reflector.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Module {
    /// `A` to `Z`.
    pub letter: char,
    /// The listed name (`HISPANO`), empty when the list has none.
    pub name: String,
    /// M17 only: the module takes encrypted streams only.
    pub encrypted: bool,
}

/// One reflector the picker lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    /// What link control takes: `XRF757`, `DCS757`, `M17-002`.
    pub name: String,
    /// The listed name, empty when the list has none.
    pub title: String,
    /// ISO 3166-1 alpha-2, empty when the list has none.
    pub country: String,
    pub description: String,
    /// By letter. Empty when the list names none.
    pub modules: Vec<Module>,
}

/// The D-Star reflectors of `reflectors.json`: an `XRF` and a `DCS` entry
/// for each protocol a reflector takes, in the host files' order.
pub fn dstar(text: &str) -> Result<Vec<Target>, String> {
    let entries = lists(text)?
        .urf
        .and_then(|l| l.entries)
        .ok_or("no lists.urf.entries")?;
    let mut out = Vec::new();
    for listed in dstar_hosts::listed(&entries) {
        for (on, prefix) in [(listed.dextra, "XRF"), (listed.dcs, "DCS")] {
            if on {
                out.push(target(
                    format!("{prefix}{}", listed.designator),
                    listed.entry,
                ));
            }
        }
    }
    Ok(out)
}

/// The M17 reflectors of `reflectors.json` (`lists.m17`), named as
/// `M17Hosts.txt` names them. The first entry of a name wins.
pub fn m17(text: &str) -> Result<Vec<Target>, String> {
    let entries = lists(text)?
        .m17
        .and_then(|l| l.entries)
        .ok_or("no lists.m17.entries")?;
    let mut out: Vec<Target> = Vec::new();
    for entry in &entries {
        let Some(name) = entry
            .get("designator")
            .and_then(Value::as_str)
            .map(|d| format!("M17-{d}"))
            .filter(|n| crate::m17::is_reflector_name(n))
        else {
            continue;
        };
        if !out.iter().any(|t| t.name == name) {
            out.push(target(name, entry));
        }
    }
    Ok(out)
}

fn target(name: String, entry: &Value) -> Target {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).unwrap_or("");
    let country = text("country");
    let mut modules: Vec<Module> = Vec::new();
    for m in entry
        .get("modules")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
    {
        let letter = m.get("module").and_then(Value::as_str).unwrap_or("");
        let (Some(letter), true) = (letter.chars().next(), crate::m17::is_module(letter)) else {
            continue;
        };
        if modules.iter().any(|x| x.letter == letter) {
            continue;
        }
        modules.push(Module {
            letter,
            name: plain_text(
                m.get("description").and_then(Value::as_str).unwrap_or(""),
                MAX_TITLE,
            ),
            encrypted: m.get("encrypted").and_then(Value::as_bool) == Some(true),
        });
    }
    modules.sort_by_key(|m| m.letter);
    Target {
        name,
        title: plain_text(text("name"), MAX_TITLE),
        country: if country.len() == 2 && country.bytes().all(|b| b.is_ascii_uppercase()) {
            country.to_owned()
        } else {
            String::new()
        },
        description: plain_text(text("description"), MAX_DESCRIPTION),
        modules,
    }
}

/// HTML's named entities for U+00A0 to U+00FF, in code-point order.
const LATIN1: [&str; 96] = [
    "nbsp", "iexcl", "cent", "pound", "curren", "yen", "brvbar", "sect", "uml", "copy", "ordf",
    "laquo", "not", "shy", "reg", "macr", "deg", "plusmn", "sup2", "sup3", "acute", "micro",
    "para", "middot", "cedil", "sup1", "ordm", "raquo", "frac14", "frac12", "frac34", "iquest",
    "Agrave", "Aacute", "Acirc", "Atilde", "Auml", "Aring", "AElig", "Ccedil", "Egrave", "Eacute",
    "Ecirc", "Euml", "Igrave", "Iacute", "Icirc", "Iuml", "ETH", "Ntilde", "Ograve", "Oacute",
    "Ocirc", "Otilde", "Ouml", "times", "Oslash", "Ugrave", "Uacute", "Ucirc", "Uuml", "Yacute",
    "THORN", "szlig", "agrave", "aacute", "acirc", "atilde", "auml", "aring", "aelig", "ccedil",
    "egrave", "eacute", "ecirc", "euml", "igrave", "iacute", "icirc", "iuml", "eth", "ntilde",
    "ograve", "oacute", "ocirc", "otilde", "ouml", "divide", "oslash", "ugrave", "uacute", "ucirc",
    "uuml", "yacute", "thorn", "yuml",
];

/// The markup characters and the usual punctuation besides.
const ENTITIES: [(&str, char); 15] = [
    ("amp", '&'),
    ("lt", '<'),
    ("gt", '>'),
    ("quot", '"'),
    ("apos", '\''),
    ("ndash", '–'),
    ("mdash", '—'),
    ("lsquo", '‘'),
    ("rsquo", '’'),
    ("ldquo", '“'),
    ("rdquo", '”'),
    ("bull", '•'),
    ("hellip", '…'),
    ("euro", '€'),
    ("trade", '™'),
];

/// `html` as one line of plain text, at most `max` characters (the last one
/// `…` when cut): tags are dropped (each leaves a space, and a `<` that is
/// never closed drops the rest), then entities are decoded, control
/// characters removed and runs of white space folded to one space.
///
/// The result is text, not markup: `&lt;b&gt;` comes out as the characters
/// `<b>`, to be shown as such and never parsed as HTML.
#[must_use]
pub fn plain_text(html: &str, max: usize) -> String {
    let mut stripped = String::with_capacity(html.len());
    let mut in_tag = false;
    for c in html.chars() {
        match (in_tag, c) {
            (false, '<') => {
                in_tag = true;
                stripped.push(' ');
            }
            (false, c) => stripped.push(c),
            (true, '>') => in_tag = false,
            (true, _) => {}
        }
    }
    let mut decoded = String::with_capacity(stripped.len());
    let mut rest = stripped.as_str();
    while let Some(at) = rest.find('&') {
        decoded.push_str(&rest[..at]);
        rest = &rest[at..];
        let entity = rest[1..]
            .find(';')
            .filter(|end| *end <= 8)
            .and_then(|end| Some((entity(&rest[1..=end])?, end + 2)));
        if let Some((c, len)) = entity {
            decoded.push(c);
            rest = &rest[len..];
        } else {
            decoded.push('&');
            rest = &rest[1..];
        }
    }
    decoded.push_str(rest);
    let mut out = String::new();
    for (n, word) in decoded
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .enumerate()
    {
        if n > 0 {
            out.push(' ');
        }
        out.push_str(word);
    }
    if out.chars().count() > max {
        out = out.chars().take(max.saturating_sub(1)).collect();
        out.truncate(out.trim_end().len());
        out.push('…');
    }
    out
}

/// What `&name;` stands for: a named entity ([`ENTITIES`], [`LATIN1`]), or
/// `#65` / `#x41`.
fn entity(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return char::from_u32(code);
    }
    let latin1 = (0xA0u8..=0xFF)
        .zip(LATIN1)
        .find(|(_, n)| *n == name)
        .map(|(code, _)| char::from(code));
    latin1.or_else(|| ENTITIES.iter().find(|(n, _)| *n == name).map(|(_, c)| *c))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SNAPSHOT: &str = r#"{"format": 1, "lists": {
      "urf": {"entries": [
        {"designator": "007", "name": "XRF007 D-STAR SPAIN", "country": "ES", "ipv4": "192.0.2.7",
         "description": "Spain &amp; friends",
         "modules": [
           {"module": "C", "description": "HISPANO", "mode": "D-Star (DExtra)"},
           {"module": "A", "description": "ENG", "mode": "All"},
           {"module": "A", "description": "again"},
           {"module": "AB"}, {"module": "c"}, {"description": "no letter"}],
         "modes": ["D-Star (DExtra)", "D-Star (DCS)", "DMR"]},
        {"designator": "US1", "country": "usa", "ipv4": "192.0.2.8", "modes": ["D-Star (DCS)"]},
        {"designator": "000", "ipv4": "192.0.2.9", "modes": ["YSF"]},
        {"designator": "124", "modes": ["D-Star (DExtra)"]}
      ]},
      "m17": {"entries": [
        {"designator": "002", "name": "CumbriaCQ.com M17", "country": "GB",
         "description": "<p>More info on <a href=\"https://cumbriaCQ.com\">https://cumbriaCQ.com</a><br>M17-002 is bridged&nbsp;</p>",
         "modules": [{"module": "B", "encrypted": true}, {"module": "A", "encrypted": false}]},
        {"designator": "002", "name": "A second 002"},
        {"designator": "m17", "name": "lower case"},
        {"name": "no designator"},
        {"designator": "M17"}
      ]}}}"#;

    fn module(letter: char, name: &str, encrypted: bool) -> Module {
        Module {
            letter,
            name: name.to_owned(),
            encrypted,
        }
    }

    #[test]
    fn dstar_lists_a_name_per_protocol_with_its_modules() {
        let list = dstar(SNAPSHOT).unwrap();
        let names: Vec<&str> = list.iter().map(|t| t.name.as_str()).collect();
        // The names the host files get, and no others.
        assert_eq!(names, ["XRF007", "DCS007", "DCSUS1"]);
        assert_eq!(list[0].title, "XRF007 D-STAR SPAIN");
        assert_eq!(list[0].country, "ES");
        assert_eq!(list[0].description, "Spain & friends");
        assert_eq!(
            list[0].modules,
            [module('A', "ENG", false), module('C', "HISPANO", false)]
        );
        assert_eq!(list[1].modules, list[0].modules);
        let bare = &list[2];
        assert_eq!(
            (
                bare.title.as_str(),
                bare.country.as_str(),
                bare.modules.len()
            ),
            ("", "", 0)
        );
    }

    #[test]
    fn m17_names_follow_the_host_file_and_descriptions_are_plain_text() {
        let list = m17(SNAPSHOT).unwrap();
        let names: Vec<&str> = list.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["M17-002", "M17-M17"]);
        assert_eq!(list[0].title, "CumbriaCQ.com M17");
        assert_eq!(
            list[0].description,
            "More info on https://cumbriaCQ.com M17-002 is bridged"
        );
        assert_eq!(
            list[0].modules,
            [module('A', "", false), module('B', "", true)]
        );
        assert_eq!(list[1].modules, []);
    }

    #[test]
    fn a_file_without_the_list_is_an_error() {
        for parse in [dstar, m17] {
            for broken in ["{", r#"{"lists": {"urf": 1, "m17": []}}"#] {
                let e = parse(broken).unwrap_err();
                assert!(e.starts_with("not a reflector snapshot: "), "{e}");
            }
            assert!(parse("{}").unwrap_err().starts_with("no lists."));
        }
        assert_eq!(
            dstar(r#"{"lists": {}}"#).unwrap_err(),
            "no lists.urf.entries"
        );
        assert_eq!(m17(r#"{"lists": {}}"#).unwrap_err(), "no lists.m17.entries");
    }

    #[test]
    fn plain_text_drops_tags_and_decodes_entities() {
        for (html, want) in [
            ("", ""),
            ("plain", "plain"),
            ("<p>one</p><p>two</p>", "one two"),
            ("a<br/>b\r\n\tc \u{7} d", "a b c d"),
            ("<a href=\"x\" onclick=\"y()\">link</a>", "link"),
            ("<script>alert(1)</script>", "alert(1)"),
            ("cut <b off", "cut"),
            ("1 > 0 & 2 &lt; 3", "1 > 0 & 2 < 3"),
            (
                "&ldquo;Hi&rdquo; &mdash; M&Uuml;NCHEN &ndash; K&Oslash;CKS &bull; &yuml;&iexcl;",
                "“Hi” — MÜNCHEN – KØCKS • ÿ¡",
            ),
            (
                "experi&ecirc;ncia em comunica&ccedil;&atilde;o",
                "experiência em comunicação",
            ),
            ("a&nbsp;&nbsp;b&#160;c", "a b c"),
            ("&#65;&#x42;&#X43; &#10;x&#0;", "ABC x"),
            (
                "&unknown; &amp &#xZZ; &#1114112; &;",
                "&unknown; &amp &#xZZ; &#1114112; &;",
            ),
            // Decoded once, and it stays text.
            ("&amp;lt;b&amp;gt; &lt;b&gt;", "&lt;b&gt; <b>"),
        ] {
            assert_eq!(plain_text(html, 100), want, "{html:?}");
        }
    }

    #[test]
    fn plain_text_is_capped_in_characters() {
        assert_eq!(plain_text("ÄÖÜ ÄÖÜ ÄÖÜ", 11), "ÄÖÜ ÄÖÜ ÄÖÜ");
        assert_eq!(plain_text("ÄÖÜ ÄÖÜ ÄÖÜ", 9), "ÄÖÜ ÄÖÜ…");
        assert_eq!(plain_text("abcdef", 4), "abc…");
        let long = format!("<p>{}</p>", "word ".repeat(100));
        assert_eq!(plain_text(&long, MAX_DESCRIPTION).chars().count(), 240);
    }
}

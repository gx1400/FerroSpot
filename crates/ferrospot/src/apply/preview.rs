//! Preview of an apply (#40, FR-7): validate a candidate config, list the
//! settings that differ from the config on disk, and name the services an
//! apply would restart.
//!
//! It renders exactly as [`super::apply`] does (so it reads the config, the
//! rendered files and the internal broker password) and asks the same
//! [`impact`] functions which services restart, but it writes, removes and
//! restarts nothing.

use ferrospot_config::diagnostic::Diagnostics;
use ferrospot_config::{Changes, Config};
use serde::Serialize;

use super::{ApplyError, Paths, impact};

/// The config on disk the candidate is compared with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Current {
    /// A valid config file: `changes` lists what differs from it.
    Valid,
    /// No config file yet: every setting is added.
    Missing,
    /// The file has mistakes, so it can't be compared: every setting is
    /// listed as added.
    Invalid,
}

/// What an apply of the candidate would do.
#[derive(Debug, Clone, PartialEq)]
pub struct Preview {
    pub current: Current,
    /// Changed settings; secret values left out.
    pub changes: Changes,
    /// Services the apply would restart, in its order.
    pub restarts: Vec<&'static str>,
}

#[derive(Debug)]
pub enum PreviewError {
    /// The candidate has mistakes (#120's diagnostics, with excerpts of the
    /// candidate the caller sent).
    Invalid(Diagnostics),
    /// Reading the files or rendering failed, as it would for the apply.
    Apply(ApplyError),
}

impl From<ApplyError> for PreviewError {
    fn from(e: ApplyError) -> Self {
        Self::Apply(e)
    }
}

/// Preview applying `text`. Touches nothing on disk and restarts nothing.
/// Secret placeholders keep the stored values, as they would in the apply
/// (decision 36).
pub fn preview(text: &str, paths: &Paths) -> Result<Preview, PreviewError> {
    let stored = super::read_existing(&paths.config)?;
    let text = &*super::keep_stored_secrets(text, stored.as_deref())
        .map_err(|e| PreviewError::Invalid(e.diagnostics(text)))?;
    let candidate = ferrospot_config::load_toml(text)
        .map_err(|e| PreviewError::Invalid(e.diagnostics(text)))?;
    if let Some(e) = super::check_startup_links(&candidate, paths).error {
        return Err(PreviewError::Invalid(
            ferrospot_config::LoadError::Invalid(vec![e]).diagnostics(text),
        ));
    }
    let refused = super::refused_dmr_ids(&candidate, stored.as_deref());
    if !refused.is_empty() {
        return Err(PreviewError::Invalid(
            ferrospot_config::LoadError::Invalid(refused).diagnostics(text),
        ));
    }
    let (current, old) = current_config(paths)?;
    let desired = super::plan(&candidate, paths)?;
    let planned = super::snapshot_rendered(desired, paths)?;
    Ok(Preview {
        current,
        changes: ferrospot_config::diff(old.as_ref(), &candidate),
        restarts: impact::restart_order(&impact::changed_files(&planned)),
    })
}

fn current_config(paths: &Paths) -> Result<(Current, Option<Config>), ApplyError> {
    match std::fs::read_to_string(&paths.config) {
        Ok(text) => Ok(match ferrospot_config::load_toml(&text) {
            Ok(config) => (Current::Valid, Some(config)),
            Err(_) => (Current::Invalid, None),
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((Current::Missing, None)),
        Err(e) => Err(super::io_err("reading", &paths.config, &e)),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::apply::apply;
    use crate::apply::tests::{EXAMPLE, Recorder, TempLayout};
    use std::path::{Path, PathBuf};
    use std::time::SystemTime;

    pub(crate) const FULL: &str =
        include_str!("../../../ferrospot-config/tests/fixtures/full.toml");

    /// Every file under `root` with its contents and modification time.
    pub(crate) fn tree(root: &Path) -> Vec<(PathBuf, Vec<u8>, SystemTime)> {
        let mut out = Vec::new();
        let mut dirs = vec![root.to_path_buf()];
        while let Some(dir) = dirs.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    dirs.push(path);
                } else {
                    let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
                    out.push((path.clone(), std::fs::read(&path).unwrap(), modified));
                }
            }
        }
        out.sort();
        out
    }

    fn applied(tag: &str, text: &str) -> TempLayout {
        let t = TempLayout::new(tag);
        apply(text, &t.paths, &Recorder::default()).unwrap();
        t
    }

    /// One edit per top-level section of the config.
    pub(crate) fn section_edits() -> [(&'static str, String); 20] {
        [
            ("station", FULL.replace("\"N0CALL\"", "\"N0CALM\"")),
            (
                "station",
                FULL.replace("FerroSpot test hotspot", "FerroSpot hotspot"),
            ),
            ("modem", FULL.replace("/dev/ttyAMA0", "/dev/ttyUSB0")),
            ("rf", FULL.replace("438800000", "438812500")),
            ("dmr", FULL.replace("color_code = 1", "color_code = 2")),
            (
                "dmr",
                FULL.replace("fixture-bm-password", "fixture-bm-password-2"),
            ),
            ("ysf", FULL.replace("suffix = \"ND\"", "suffix = \"RPT\"")),
            (
                "display",
                FULL.replace("brightness = 128", "brightness = 64"),
            ),
            (
                "mqtt",
                format!("{FULL}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n"),
            ),
            // Read by the server alone: no service restarts.
            ("auth", format!("{FULL}\n[auth]\nanonymous_view = false\n")),
            (
                "hostfiles",
                format!("{FULL}\n[hostfiles.dmr_ids]\nenabled = false\n"),
            ),
            // HTTPS settings are followed live by the HTTPS manager (#100).
            ("web", format!("{FULL}\n[web.tls]\nport = 9443\n")),
            // The station's lookup default (#304) is the web app's alone.
            ("web", format!("{FULL}\n[web]\nlookup = \"off\"\n")),
            // Read by the About page's update check alone (#259).
            (
                "updates",
                format!("{FULL}\n[updates]\ncheck_daily = true\n"),
            ),
            // Read by the gpsd client alone (#284); nothing is written to
            // the services' files.
            ("gps", format!("{FULL}\n[gps]\nsky_card = true\n")),
            // Read by `/metrics` alone (#299).
            ("metrics", format!("{FULL}\n[metrics]\nenabled = true\n")),
            // Read by the APRS-IS client alone (#236); the gateways' own
            // APRS stays off.
            ("aprs", format!("{FULL}\n[aprs]\nenabled = true\n")),
            // MMDVM-Host's D-Star sections and DStarGateway (decision 79).
            ("dstar", format!("{FULL}\n[dstar]\nenabled = true\n")),
            // `[m17]` runs only on an SX1255 radio (#273); on this MMDVM
            // config it renders nothing, so nothing restarts.
            ("m17", format!("{FULL}\n[m17]\nannounce_links = false\n")),
            // Read by the link test alone (#786).
            ("links", format!("{FULL}\n[links]\nallow_local = true\n")),
        ]
    }

    /// The preview names exactly the services the apply then restarts, for
    /// an edit in every top-level section of the schema.
    #[test]
    fn preview_and_apply_agree_for_every_section() {
        let schema = ferrospot_config::json_schema();
        let mut sections: Vec<&str> = schema["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        sections.sort_unstable();
        let edits = section_edits();
        let mut covered: Vec<&str> = edits.iter().map(|(s, _)| *s).collect();
        covered.sort_unstable();
        covered.dedup();
        assert_eq!(covered, sections, "add an edit for every section");

        for (i, (section, text)) in edits.iter().enumerate() {
            let t = applied(&format!("agree-{i}"), FULL);
            let p = preview(text, &t.paths).unwrap();
            assert_eq!(p.current, Current::Valid);
            assert!(!p.changes.changes.is_empty(), "{section}: no change seen");
            for c in &p.changes.changes {
                assert!(c.path.starts_with(section), "{section}: {c:?}");
            }
            // Read by the server alone: no service restarts.
            let live = matches!(
                *section,
                "auth"
                    | "hostfiles"
                    | "web"
                    | "updates"
                    | "metrics"
                    | "gps"
                    | "m17"
                    | "aprs"
                    | "links"
            );
            assert_eq!(p.restarts.is_empty(), live, "{section}: {:?}", p.restarts);

            let svc = Recorder::default();
            let report = apply(text, &t.paths, &svc).unwrap();
            assert_eq!(p.restarts, report.restarted, "{section} #{i}");
            assert_eq!(p.restarts, *svc.restarted.lock().unwrap(), "{section} #{i}");
        }
    }

    #[test]
    fn preview_writes_and_restarts_nothing() {
        let t = applied("untouched", FULL);
        let before = tree(&t.root);
        for (_, text) in section_edits() {
            preview(&text, &t.paths).unwrap();
        }
        assert!(matches!(
            preview("not toml", &t.paths),
            Err(PreviewError::Invalid(_))
        ));
        assert_eq!(tree(&t.root), before);
    }

    #[test]
    fn the_same_config_changes_nothing() {
        let t = applied("same", FULL);
        let p = preview(FULL, &t.paths).unwrap();
        assert_eq!(
            p,
            Preview {
                current: Current::Valid,
                changes: Changes::default(),
                restarts: Vec::new(),
            }
        );
    }

    #[test]
    fn a_password_change_restarts_its_service_but_shows_no_value() {
        let t = applied("pw", FULL);
        let text = FULL.replace("fixture-bm-password", "fixture-new-secret");
        let p = preview(&text, &t.paths).unwrap();
        assert_eq!(p.restarts, ["dmrgateway"]);
        assert_eq!(p.changes.changes.len(), 1);
        let c = &p.changes.changes[0];
        assert_eq!(c.path, "dmr.networks[0].password");
        assert!(c.secret && c.old.is_none() && c.new.is_none());
        let shown = format!("{p:?}{}", serde_json::to_string(&p.changes).unwrap());
        assert!(!shown.contains("fixture-new-secret") && !shown.contains("fixture-bm-password"));
    }

    #[test]
    fn without_a_config_file_everything_is_added_and_restarts() {
        let t = TempLayout::new("missing");
        let p = preview(EXAMPLE, &t.paths).unwrap();
        assert_eq!(p.current, Current::Missing);
        assert!(
            p.changes
                .changes
                .iter()
                .all(|c| c.kind == ferrospot_config::ChangeKind::Added)
        );
        assert_eq!(
            p.restarts,
            ["mosquitto", "mmdvm-host", "dmrgateway", "ysfgateway"]
        );
        assert!(!t.paths.config.exists());
        assert!(!t.paths.rendered_dir.exists());
    }

    #[test]
    fn an_invalid_config_on_disk_is_reported() {
        let t = applied("bad-current", FULL);
        std::fs::write(&t.paths.config, "not toml").unwrap();
        let p = preview(FULL, &t.paths).unwrap();
        assert_eq!(p.current, Current::Invalid);
        assert!(!p.changes.changes.is_empty(), "{p:?}");
        // The rendered files still match FULL: nothing restarts.
        assert_eq!(p.restarts, Vec::<&str>::new());
    }

    #[test]
    fn an_invalid_candidate_gets_diagnostics() {
        let t = TempLayout::new("invalid");
        let result = preview(&FULL.replace("N0CALL", "nocall"), &t.paths);
        assert!(
            matches!(
                &result,
                Err(PreviewError::Invalid(d))
                    if d.errors[0].path == "station.callsign" && d.errors[0].line.is_some()
            ),
            "{result:?}"
        );
    }

    #[test]
    fn io_failures_are_apply_errors() {
        // The config path is a directory: reading it fails.
        let t = TempLayout::new("io-config");
        std::fs::create_dir_all(&t.paths.config).unwrap();
        assert!(matches!(
            preview(FULL, &t.paths),
            Err(PreviewError::Apply(ApplyError::Io(_)))
        ));
        // No internal broker password: the embedded render fails, as it would
        // for the apply.
        let t = TempLayout::new("io-pass");
        std::fs::remove_file(&t.paths.mqtt_internal_pass).unwrap();
        assert!(matches!(
            preview(FULL, &t.paths),
            Err(PreviewError::Apply(ApplyError::Io(_)))
        ));
        assert!(matches!(
            apply(FULL, &t.paths, &Recorder::default()),
            Err(ApplyError::Io(_))
        ));
    }
}

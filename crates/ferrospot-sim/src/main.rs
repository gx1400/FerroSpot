//! `ferrospot-sim`: generate, replay and check simulated hotspot traffic.

use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context as _, bail};
use clap::{Args, Parser, Subcommand};
use ferrospot_sim::capture;
use ferrospot_sim::modem;
use ferrospot_sim::publish::{self, Target};
use ferrospot_sim::scenario::{self, Scenario, Variant};
use ferrospot_sim::schema::Schema;
use tracing_subscriber::EnvFilter;

const MAX_START_DELAY_SECS: f64 = 86_400.0;
const MAX_GENERATE_SECONDS: f64 = 86_400.0;

#[derive(Debug, Parser)]
#[command(version, about)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Debug, Subcommand)]
enum Cmd {
    /// Publish generated traffic continuously (the dev/test simulator).
    Run(RunArgs),
    /// Publish a capture file in real time.
    Replay {
        #[command(flatten)]
        broker: Broker,
        capture: PathBuf,
        /// Start over at the end, forever.
        #[arg(long = "loop")]
        repeat: bool,
        /// Allow replaying control topics (`*/command`, `*/display-in`,
        /// `*/qso-info`, `*/dynamic`) in addition to telemetry (`*/json`).
        #[arg(long, default_value_t = false)]
        allow_control_topics: bool,
    },
    /// Write a generated scenario to a capture file (or stdout with `-`).
    Generate(GenerateArgs),
    /// Check every MQTT record of a capture against upstream schema files.
    Check {
        capture: PathBuf,
        /// `<service>=<schema.json>`, e.g. `mmdvm-host=upstream/MMDVMHost/schema.json`.
        #[arg(long = "schema", required = true)]
        schemas: Vec<String>,
    },
    /// Act as an MMDVM modem, for running MMDVM-Host without hardware.
    Modem(modem::Options),
}

#[derive(Debug, Args)]
struct RunArgs {
    #[command(flatten)]
    broker: Broker,
    /// Random seed (same seed = same traffic).
    #[arg(long, default_value_t = 1)]
    seed: u64,
    /// Faults to add to the traffic.
    #[arg(long, env = "FSP_SIM_SCENARIO", value_enum, default_value_t = Variant::Normal)]
    scenario: Variant,
    /// Seconds to wait before the first message, so subscribers that
    /// start alongside (the dashboard feed) see the startup messages,
    /// which the real services publish only once.
    #[arg(long, default_value_t = 3.0)]
    start_delay: f64,
}

#[derive(Debug, Args)]
struct GenerateArgs {
    #[arg(long, default_value_t = 1)]
    seed: u64,
    /// Faults to add to the traffic.
    #[arg(long, value_enum, default_value_t = Variant::Normal)]
    scenario: Variant,
    /// Length in seconds.
    #[arg(long, default_value_t = 600.0)]
    seconds: f64,
    #[arg(default_value = "-")]
    out: PathBuf,
}

#[derive(Debug, Args)]
struct Broker {
    #[arg(long, env = "FSP_SIM_HOST", default_value = "127.0.0.1")]
    host: String,
    #[arg(long, env = "FSP_MQTT_PORT", default_value_t = 1883)]
    port: u16,
    #[arg(long, env = "FSP_SIM_USER", default_value = "fsp-internal")]
    user: String,
    /// File holding the password (waited for up to 60 s at startup).
    #[arg(long, env = "FSP_SIM_PASSWORD_FILE")]
    password_file: Option<PathBuf>,
    /// Topic prefix (no trailing `/`).
    #[arg(long, env = "FSP_SIM_PREFIX", default_value = "")]
    prefix: String,
    /// Playback speed multiplier.
    #[arg(long, default_value_t = 1.0)]
    speed: f64,
}

impl Broker {
    async fn target(&self, allow_control_topics: bool) -> anyhow::Result<Target> {
        publish::validate_speed(self.speed)?;
        let prefix = self.prefix.trim_end_matches('/').to_owned();
        if !prefix.is_empty() {
            capture::validate_topic_syntax(&prefix).context("invalid --prefix")?;
        }
        let credentials = match &self.password_file {
            Some(path) => Some((self.user.clone(), wait_for_password(path).await?)),
            None => None,
        };
        Ok(Target {
            host: self.host.clone(),
            port: self.port,
            credentials,
            prefix,
            speed: self.speed,
            modem_info: None,
            allow_control_topics,
        })
    }
}

fn parse_start_delay(secs: f64) -> anyhow::Result<Duration> {
    anyhow::ensure!(
        secs.is_finite() && (0.0..=MAX_START_DELAY_SECS).contains(&secs),
        "--start-delay must be a finite number between 0 and {MAX_START_DELAY_SECS} s"
    );
    Duration::try_from_secs_f64(secs).map_err(|e| anyhow::anyhow!("invalid --start-delay: {e}"))
}

fn validate_generate_seconds(seconds: f64) -> anyhow::Result<f64> {
    anyhow::ensure!(
        seconds.is_finite() && (0.0..=MAX_GENERATE_SECONDS).contains(&seconds),
        "--seconds must be a finite number between 0 and {MAX_GENERATE_SECONDS} s"
    );
    Ok(seconds)
}

/// Publish generated traffic until the process is stopped.
// coverage: ignore-start needs a live broker; exercised by the image smoke test and the simulator service
async fn run(args: RunArgs) -> anyhow::Result<()> {
    let delay = parse_start_delay(args.start_delay)?;
    let mut target = args.broker.target(false).await?;
    // Answer the dashboard's `modem` command like MMDVM-Host does;
    // m17-gateway has no command topic.
    target.modem_info = (args.scenario != Variant::M17).then(scenario::modem_info);
    tokio::time::sleep(delay).await;
    let (seed, scenario) = (args.seed, args.scenario);
    tracing::info!(?target, seed, ?scenario, "simulating hotspot traffic");
    publish::run(&target, Scenario::with_variant(seed, scenario)).await
}
// coverage: ignore-end

/// Write `seconds` of a generated scenario to `out` (stdout with `-`).
fn generate(args: &GenerateArgs) -> anyhow::Result<()> {
    let GenerateArgs {
        seed,
        scenario,
        seconds,
        ref out,
    } = *args;
    let seconds = validate_generate_seconds(seconds)?;
    let records = scenario::generate_variant(seed, scenario, seconds);
    if out.as_os_str() == "-" {
        capture::write(std::io::stdout().lock(), &records)?;
    } else {
        let file = File::create(out).with_context(|| format!("creating {}", out.display()))?;
        capture::write(file, &records)?;
        eprintln!("{} records written to {}", records.len(), out.display());
    }
    Ok(())
}

/// The broker's service starts concurrently and writes the password file.
async fn wait_for_password(path: &Path) -> anyhow::Result<String> {
    for _ in 0..60 {
        if let Ok(text) = std::fs::read_to_string(path) {
            let pass = text.trim().to_owned();
            if !pass.is_empty() {
                return Ok(pass);
            }
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    bail!("password file {} not readable after 60 s", path.display())
}

/// The records of a capture that `replay` publishes. Control topics are an
/// error unless allowed; other topics that aren't telemetry, and serial
/// records (for `modem`), are skipped with a warning.
fn replayable(
    records: Vec<capture::Record>,
    allow_control_topics: bool,
    speed: f64,
) -> anyhow::Result<Vec<capture::Record>> {
    let now = Instant::now();
    let mut skipped = std::collections::BTreeMap::<String, usize>::new();
    let mut kept = Vec::with_capacity(records.len());
    for (i, rec) in records.into_iter().enumerate() {
        let context = || format!("record {}", i + 1);
        let Some((topic, _)) = rec.event.as_mqtt() else {
            *skipped.entry("serial frames".to_owned()).or_default() += 1;
            continue;
        };
        match capture::validate_topic(topic, allow_control_topics) {
            Err(capture::TopicError::NotTelemetryTopic { topic }) => {
                *skipped.entry(format!("topic {topic}")).or_default() += 1;
                continue;
            }
            other => other.with_context(context)?,
        }
        publish::compute_due(now, rec.t, speed).with_context(context)?;
        kept.push(rec);
    }
    for (what, count) in &skipped {
        let msg = format!("skipping {count} records, not telemetry: {what}");
        tracing::warn!("{msg}");
    }
    anyhow::ensure!(!kept.is_empty(), "no telemetry records to replay");
    Ok(kept)
}

fn read_capture(path: &Path) -> anyhow::Result<Vec<capture::Record>> {
    let file = File::open(path).with_context(|| format!("opening {}", path.display()))?;
    capture::read(BufReader::new(file)).with_context(|| format!("reading {}", path.display()))
}

// coverage: ignore-start process entry point, not run by cargo test; dispatch() is tested
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
    dispatch(Cli::parse().cmd).await
}
// coverage: ignore-end

async fn dispatch(cmd: Cmd) -> anyhow::Result<()> {
    match cmd {
        Cmd::Modem(options) => tokio::task::spawn_blocking(move || modem::run(&options)).await?,
        Cmd::Run(args) => run(args).await, // coverage: ignore needs a live broker (see run())
        Cmd::Replay {
            broker,
            capture,
            repeat,
            allow_control_topics,
        } => {
            publish::validate_speed(broker.speed)?;
            let records = replayable(read_capture(&capture)?, allow_control_topics, broker.speed)
                .with_context(|| format!("replaying {}", capture.display()))?;
            let target = broker.target(allow_control_topics).await?;
            tracing::info!(?target, records = records.len(), repeat, "replaying");
            loop {
                publish::run(&target, records.iter().cloned()).await?;
                if !repeat {
                    return Ok(());
                }
            }
        }
        Cmd::Generate(args) => generate(&args),
        Cmd::Check { capture, schemas } => {
            let mut by_service = std::collections::BTreeMap::new();
            for spec in &schemas {
                let (service, path) = spec
                    .split_once('=')
                    .with_context(|| format!("--schema {spec}: expected <service>=<path>"))?;
                let text =
                    std::fs::read_to_string(path).with_context(|| format!("reading {path}"))?;
                by_service.insert(service.to_owned(), Schema::parse(&text)?);
            }
            let mut problems = 0_usize;
            let records = read_capture(&capture)?;
            let mqtt = records.iter().enumerate().filter_map(|(i, rec)| {
                let (topic, payload) = rec.event.as_mqtt()?;
                Some((i, rec, topic, payload))
            });
            for (i, rec, topic, payload) in mqtt {
                let service = topic.strip_suffix("/json").unwrap_or(topic);
                let Some(schema) = by_service.get(service) else {
                    continue;
                };
                for e in schema.check(payload) {
                    problems += 1;
                    println!("record {} (t={}, {topic}): {e}", i + 1, rec.t);
                }
            }
            println!("{} records, {problems} problems", records.len());
            if problems > 0 {
                bail!("capture does not conform");
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_delay_rejects_bad_floats() {
        assert_eq!(parse_start_delay(0.0).unwrap(), Duration::ZERO);
        assert_eq!(parse_start_delay(3.0).unwrap(), Duration::from_secs(3));
        assert!(parse_start_delay(-0.1).is_err());
        assert!(parse_start_delay(f64::NAN).is_err());
        assert!(parse_start_delay(f64::INFINITY).is_err());
        assert!(parse_start_delay(f64::MAX).is_err());
        assert!(parse_start_delay(MAX_START_DELAY_SECS + 1.0).is_err());
    }

    #[test]
    fn generate_seconds_rejects_bad_floats() {
        assert!(validate_generate_seconds(0.0).is_ok());
        assert!(validate_generate_seconds(600.0).is_ok());
        assert!(validate_generate_seconds(-1.0).is_err());
        assert!(validate_generate_seconds(f64::NAN).is_err());
        assert!(validate_generate_seconds(f64::INFINITY).is_err());
        assert!(validate_generate_seconds(MAX_GENERATE_SECONDS + 1.0).is_err());
    }

    #[test]
    fn scenario_option_selects_the_variant() {
        let run = |args: &[&str]| match Cli::try_parse_from(args).unwrap().cmd {
            Cmd::Run(RunArgs { scenario, .. }) | Cmd::Generate(GenerateArgs { scenario, .. }) => {
                scenario
            }
            other => panic!("unexpected {other:?}"), // coverage: ignore assertion arm, only reached if parsing picks another subcommand
        };
        assert_eq!(run(&["ferrospot-sim", "generate"]), Variant::Normal);
        assert_eq!(
            run(&["ferrospot-sim", "generate", "--scenario", "modem-fault"]),
            Variant::ModemFault
        );
        assert_eq!(
            run(&["ferrospot-sim", "run", "--scenario", "network-auth-failure"]),
            Variant::NetworkAuthFailure
        );
        assert_eq!(
            run(&["ferrospot-sim", "run", "--scenario", "m17"]),
            Variant::M17
        );
        assert!(Cli::try_parse_from(["ferrospot-sim", "run", "--scenario", "nope"]).is_err());
    }

    fn generate_args(seconds: f64, out: &Path) -> GenerateArgs {
        GenerateArgs {
            seed: 3,
            scenario: Variant::Normal,
            seconds,
            out: out.to_owned(),
        }
    }

    #[tokio::test]
    async fn dispatch_runs_the_modem_and_reports_its_failure() {
        // 192.0.2.1 (TEST-NET-1) isn't a local address, so the bind fails
        // and the modem returns instead of serving forever.
        let cli =
            Cli::try_parse_from(["ferrospot-sim", "modem", "--udp", "192.0.2.1:3334"]).unwrap();
        let error = dispatch(cli.cmd).await.unwrap_err();
        assert!(format!("{error:#}").contains("binding UDP"), "{error:#}");
    }

    #[tokio::test]
    async fn generate_writes_the_selected_variant() {
        let dir = std::env::temp_dir().join(format!("ferrospot-sim-gen-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("fault.jsonl");
        let out_arg = out.to_str().unwrap();
        let cli = Cli::try_parse_from([
            "ferrospot-sim",
            "generate",
            "--seed",
            "3",
            "--scenario",
            "modem-fault",
            "--seconds",
            "120",
            out_arg,
        ])
        .unwrap();
        dispatch(cli.cmd).await.unwrap();
        let records = read_capture(&out).unwrap();
        assert_eq!(
            records,
            scenario::generate_variant(3, Variant::ModemFault, 120.0)
        );
        assert!(generate(&generate_args(-1.0, &out)).is_err());
        assert!(generate(&generate_args(1.0, &dir.join("missing/x.jsonl"))).is_err());
        generate(&generate_args(0.0, Path::new("-"))).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn mqtt(t: f64, topic: &str) -> capture::Record {
        capture::Record {
            t,
            event: capture::Event::Mqtt {
                topic: topic.into(),
                payload: serde_json::json!({}),
            },
        }
    }

    fn serial(t: f64) -> capture::Record {
        capture::Record {
            t,
            event: capture::Event::Serial {
                dir: capture::Direction::ToModem,
                frame: vec![0xE0, 3, 0x01],
            },
        }
    }

    #[tokio::test]
    async fn check_and_replay_skip_serial_records() {
        let dir = std::env::temp_dir().join(format!("ferrospot-sim-check-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("mixed.jsonl");
        let mut records = scenario::generate_variant(5, Variant::Normal, 30.0);
        records.insert(0, serial(0.0));
        capture::write(File::create(&path).unwrap(), &records).unwrap();
        let schema = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../upstream/MMDVMHost/schema.json"
        );
        let cli = Cli::try_parse_from([
            "ferrospot-sim",
            "check",
            path.to_str().unwrap(),
            "--schema",
            &format!("mmdvm-host={schema}"),
        ])
        .unwrap();
        dispatch(cli.cmd).await.unwrap();

        // `replay` checks only the MQTT records: a serial-only capture has
        // nothing to publish, and a bad MQTT record after a serial one is
        // named by its place in the file.
        let replay = |name: &str, records: &[capture::Record]| {
            let path = dir.join(name);
            capture::write(File::create(&path).unwrap(), records).unwrap();
            Cli::try_parse_from(["ferrospot-sim", "replay", path.to_str().unwrap()])
                .unwrap()
                .cmd
        };
        let err = dispatch(replay("serial.jsonl", &[serial(0.0)]))
            .await
            .unwrap_err();
        assert!(
            format!("{err:#}").contains("no telemetry records"),
            "{err:#}"
        );
        let late = [serial(0.0), mqtt(0.0, "a/json"), mqtt(f64::MAX, "a/json")];
        let err = dispatch(replay("late.jsonl", &late)).await.unwrap_err();
        assert!(format!("{err:#}").contains(": record 3: "), "{err:#}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn replay_skips_what_is_not_telemetry_but_refuses_control_topics() {
        let records = vec![
            serial(0.0),
            mqtt(0.0, "mmdvm-host/json"),
            mqtt(1.0, "mmdvm-host/response"),
            mqtt(1.0, "mmdvm-host/response"),
            mqtt(2.0, "dmr-gateway/json"),
        ];
        let kept = replayable(records, false, 1.0).unwrap();
        let topics: Vec<_> = kept.iter().filter_map(|r| r.event.as_mqtt()).collect();
        assert_eq!(topics.len(), 2);
        assert_eq!(topics[1].0, "dmr-gateway/json");

        // A control topic stays an error, naming its record.
        let control = vec![
            mqtt(0.0, "mmdvm-host/json"),
            mqtt(1.0, "mmdvm-host/command"),
        ];
        let err = replayable(control.clone(), false, 1.0).unwrap_err();
        assert!(format!("{err:#}").starts_with("record 2: "), "{err:#}");
        assert!(
            format!("{err:#}").contains("--allow-control-topics"),
            "{err:#}"
        );
        assert_eq!(replayable(control, true, 1.0).unwrap().len(), 2);

        // Nothing left to publish.
        assert!(replayable(Vec::new(), false, 1.0).is_err());
        assert!(replayable(vec![mqtt(0.0, "a/response")], false, 1.0).is_err());
    }

    #[test]
    fn replay_allow_control_topics_defaults_false() {
        let cli = Cli::try_parse_from(["ferrospot-sim", "replay", "cap.jsonl"]).unwrap();
        let Cmd::Replay {
            allow_control_topics,
            ..
        } = cli.cmd
        else {
            panic!("expected Replay subcommand");
        };
        assert!(!allow_control_topics);

        let cli = Cli::try_parse_from([
            "ferrospot-sim",
            "replay",
            "--allow-control-topics",
            "cap.jsonl",
        ])
        .unwrap();
        let Cmd::Replay {
            allow_control_topics,
            ..
        } = cli.cmd
        else {
            panic!("expected Replay subcommand");
        };
        assert!(allow_control_topics);
    }
}

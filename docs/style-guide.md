# FerroSpot style guide

Conventions for keeping code, scripts, configuration, commits, and documentation consistent across human and agent contributions. It covers how things are written. The rules for clean-room work, secrets, upstream pins, quality gates and merging are in [`AGENTS.md`](../AGENTS.md); issues, branches, reviews and screenshots are in [`methodology.md`](methodology.md). Those files win if this one disagrees.

Items marked *Recommended* are good practice, not a reason to block a PR.

---

## Core principles

- **Small, focused changes:** Prefer one PR per issue with minimal, purposeful diffs. Avoid drive-by refactors unrelated to the task.
- **Minimal dependencies:** Use the standard library or existing workspace crates/packages before adding a new dependency. Every Rust dependency must comply with [`deny.toml`](../deny.toml) (GPL-3.0-or-later compatible licenses, crates.io only, no wildcards, no yanked/vulnerable/unsound crates).
- **Fail closed & defend boundaries:** Validate untrusted input at every trust boundary (HTTP headers/bodies, TOML/INI, filesystem paths, MQTT payloads/topics, shell variables, browser SSE/DOM).
- **No secret leakage:** Keep credentials out of logs, HTTP error strings, `Debug` output and CLI argv (`/proc/<pid>/cmdline`).

---

## Formatting & whitespace

These rules describe how the tree is already formatted. `cargo fmt` enforces the Rust rules; nothing checks the rest automatically yet, so check them by eye in the diff. Documentation has its own rules [below](#documentation-formatting).

**All text files:** UTF-8 without a BOM, LF line endings, no trailing whitespace, exactly one newline at the end of the file, and never tabs and spaces mixed in one file's indentation.

| Files | Indent | Line length |
| --- | --- | --- |
| Rust (`*.rs`) | 4 spaces (`rustfmt`) | 100 (`rustfmt`; long string literals may exceed it) |
| TypeScript, TSX, CSS, HTML, JSON (`web/`) | 2 spaces | 100 |
| Shell (`*.sh`, s6 `run` scripts, `rootfs/usr/local/lib/ferrospot/`) | 1 tab | about 100 |
| YAML (workflows, compose, issue forms) | 2 spaces, list items indented under their key | about 100 |
| TOML | 4 spaces inside multi-line arrays; keys under a `[table]` are not indented | about 100 |
| Dockerfile | 4 spaces for continuation lines; 1 space before a leading `&&` | no limit |
| Markdown | `-` bullets; indent nested content to the parent's text | see [Documentation formatting](#documentation-formatting) |

Do not split URLs, digests, or commands just to meet a line length.

- **TypeScript/TSX:** no semicolons; single quotes in code and double quotes in JSX attributes; trailing commas in multi-line lists; parentheses around arrow function parameters (`(x) => ...`). Include the extension in relative imports (`./status.ts`) and mark type imports with `type`.
- **Shell:** put `then` and `do` on the same line as `if`, `for`, `while`, or `until`; align `case` patterns with `case`; write functions as `name() {`; use `$(...)`, not backticks. End a line with `|` or `||` to continue a pipeline or list, and use `\` only to split a single command.
- **Dockerfile:** chain simple commands with `&&` at the start of each line. Use `RUN set -e; \` with `;` at the end of each line when the step contains loops or `case`.
- **Imports (Rust):** group as `std`, then external and workspace crates, then `crate::`, with a blank line between groups. `rustfmt` sorts within a group but does not create the groups.
- **Naming:** Rust follows the standard conventions (`snake_case` items, `CamelCase` types, `SCREAMING_SNAKE_CASE` constants). In TypeScript use `camelCase` for functions and variables, `PascalCase` for components and types, and `SCREAMING_SNAKE_CASE` for module-level constant data. Fields that mirror the API keep its `snake_case` names. FerroSpot's own runtime environment variables start with `FSP_`.
- **Comments:** explain why, not what. Comments and docs use British spelling (`colour`, `behaviour`, `labelled`); identifiers and external APIs keep their own spelling.
- **Generated and third-party files:** never hand-format `Cargo.lock`, `web/package-lock.json`, the golden INI files, or anything under `upstream/`.
- **Formatting-only changes:** keep them in their own commit, separate from behaviour changes.

### Documentation formatting

These rules apply to every Markdown file, including `README.md`, `AGENTS.md`, and `docs/`.

- **Headings:** one `#` title at the top of each file (GitHub templates have none), then `##` and `###` without skipping a level. Use sentence case, no trailing punctuation, and a blank line before and after.
- **Lists:** `-` for bullets and `1.` for steps that must happen in order. Indent wrapped lines and nested items with spaces to line up with the parent's text (2 for `-`, 3 for `1.`), never tabs.
- **Code:** backticks for file names, commands, config keys, environment variables, and API paths. Use fenced blocks with a language tag (`sh`, `toml`, `rust`; `text` for diagrams and plain output), and indent the code inside them by the rules for that language.
- **Tables:** for short facts compared across the same columns; use a list when cells need several sentences. Start and end every row with `|`. Do not pad cells to align the columns.
- **Links:** relative paths for files in this repo (`[Architecture](architecture.md)`), with descriptive link text rather than "here" or a bare URL.
- **Emphasis:** `**bold**` for key terms and list labels, `*italic*` sparingly. Use `>` block quotes for status notes and warnings. Do not use raw HTML or trailing spaces to force a layout; the one exception is `<img>` with a `width` for screenshots.
- **Line wrapping:** some docs wrap at about 80 columns and others use one line per paragraph. Match the file you are editing and do not rewrap text you are not changing.
- **Docs index:** list every new file in `docs/` in [`docs/README.md`](README.md).

---

## Rust (`crates/`)

- **Formatting & toolchain:** Use the pinned toolchain in [`rust-toolchain.toml`](../rust-toolchain.toml) and default `cargo fmt --all` formatting (no custom overrides).
- **Safety & lints:**
  - `unsafe_code = "deny"` workspace-wide — do not introduce `unsafe`. The one exception is the audited `adjtimex` reader in `crates/ferrospot/src/clock.rs` (decision 128); any other needs its own decision. `clippy::undocumented_unsafe_blocks` is denied, so an `unsafe` block without a `// SAFETY:` comment fails the build.
  - Pass `cargo clippy --workspace --all-targets -- -D warnings` (workspace enables `clippy::pedantic`, `unwrap_used = "warn"` and `expect_used = "warn"`).
  - Never call `.unwrap()` or `.expect()` in production/runtime paths; handle errors explicitly. Both are allowed only in `#[cfg(test)]` (see [`clippy.toml`](../clippy.toml)).
  - Prefer checked arithmetic (`checked_add`, `try_from`, `Duration::try_from_secs_f64`) on external/untrusted numbers and floats.
- **Error handling:**
  - Libraries (`ferrospot-config`) return typed `thiserror` enums with actionable, secret-free `Display` messages.
  - Binaries (`ferrospot`, `ferrospot-sim`) use `anyhow` at top-level boundaries, logging full internal errors via `tracing` and returning sanitized messages to HTTP clients.
- **Serialization & secrets:**
  - Put `#[serde(deny_unknown_fields)]` on every TOML/config struct and enum.
  - Implement `std::fmt::Debug` manually on any struct/enum holding passwords or tokens, printing `"<redacted>"` (and add a unit test asserting secrets never appear in `{:?}`).
  - Never expose raw `toml::de::Error::to_string()` snippets (which reproduce raw source lines) on status/API responses, nor `err.message()`, which can quote a value of the wrong type. Report config mistakes through `ferrospot_config::diagnostic` (`LoadError::diagnostics`): line and column, a hint, and only there an excerpt of the line with secret values masked. Responses about the file on disk (`/config/status`) leave the excerpt out.
- **Config & INI rendering:**
  - Every generated G4KLX INI file must go through `ferrospot_config::ini` (rejecting control characters, invalid sections/keys, and lines approaching G4KLX's 500-byte `fgets` buffer, and quoting values as required by `Conf.cpp`).
  - Keep golden INI fixtures under `crates/ferrospot-config/tests/golden/` in sync (`UPDATE_GOLDEN=1 cargo test`) and review every golden diff line by line.
- **Concurrency & I/O:**
  - Do not block Tokio worker threads with synchronous filesystem I/O, `s6-svc` subprocesses, or large TOML parses (`spawn_blocking` + bounded timeouts).
  - Write sensitive files atomically using unique temp filenames opened with `.create_new(true).mode(0o600)` (`O_EXCL`) and fd-based permissions before writing.
  - Wire shutdown signals cleanly so streaming handlers (e.g., SSE) terminate on `SIGTERM`.
- **Documentation & tests:**
  - Use module doc comments (`//!`) and concise `///` comments on public items; keep domain identifiers in `clippy.toml`'s `doc-valid-idents` list rather than scattering `#[allow]`.
  - Place unit tests in `#[cfg(test)] mod tests` at the bottom of the module they exercise, and integration/golden tests in `tests/`. *Recommended:* add a regression test with every bug fix or security hardening.

---

## Web frontend (`web/`)

- **Stack & compiler settings:** React 19, TypeScript (strict bundler config in [`tsconfig.app.json`](../web/tsconfig.app.json): `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`), Vite, and `oxlint --deny-warnings`.
- **Architecture:**
  - Keep display mapping, formatting, and runtime payload validation in pure `.ts` modules (`status.ts`, `format.ts`, `feed.ts`, `api.ts`) so they are unit-tested independently of React components.
  - Keep components small, accessible (semantic HTML, ARIA roles/labels where needed), and responsive across desktop and mobile viewports.
- **Security & resilience:**
  - Never use `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or unvalidated dynamic `href`/`src` attributes.
  - Validate untrusted JSON from REST and SSE at runtime rather than relying solely on TypeScript `as T` casts; malformed events must never white-screen the UI.
  - Use system font stacks and local assets only — no external CDNs, fonts, or scripts.
  - Bound rendered lists and isolate high-frequency timers (e.g., 1 Hz clocks) to leaf components.
- **Testing:**
  - Test logic and components with Vitest + Testing Library (`npm test`), and verify `npm run lint` and `npm run typecheck`.

---

## Writing for users

Most people running FerroSpot are hams, not software people, and they read the
dashboard on a phone across the room from a headless Pi (NFR-11).

- **Plain words:** "Can't reach the hotspot", not "SSE stream error". No
  internal paths, status codes, stack traces or protocol names (MQTT, HTTP,
  JSON); log those on the server instead.
- **Say what to do next:** every problem message ends with a step the user can
  take from where they are, starting with a verb: "Check the USB cable",
  "Open Configuration and enter your callsign". If FerroSpot is already fixing
  it, say so and say when to act: "Reconnecting… If this lasts more than a
  minute, check the Pi is powered and on Wi-Fi."
- **Point at the place:** for config mistakes, name the setting and the line
  and column, and what a valid value looks like.
- **No dead ends:** every state, including first start and errors, offers a
  way forward that works from another device, in the browser.
- **Short headline, detail below:** a status word or two ("Not set up"), then
  one sentence with the next step.
- **Tested:** every message the UI can show has a row in
  `web/src/messages.test.ts`, checked by `web/src/plain-language.ts`.

---

## Shell scripts, s6-overlay & Dockerfile (`rootfs/`, `container/`, `scripts/`, `Dockerfile`)

- **POSIX `sh` by default:** Use `#!/bin/sh` with `set -eu` for scripts (`scripts/`, `container/`, `rootfs/usr/local/lib/ferrospot/`) so they work in minimal Debian without Bash. s6 `run` scripts start with `#!/command/with-contenv sh` instead, because s6 clears the environment and they need the container's `FSP_*` variables.
- **`shellcheck` clean:** Every shell script (and inline workflow `run:` block) must pass `shellcheck` with zero warnings.
- **Safe quoting & file operations:**
  - Always double-quote variable expansions (`"$var"`) and use `--` before file arguments (`mv -f --`, `cat --`).
  - Never interpolate untrusted inputs into `sh -c "..."`, `eval`, or bare `expr`; pass arguments positionally (`sh -c '...' _ "$arg"`) and validate inputs explicitly.
  - Never pass passwords or tokens in process CLI argv (visible in `/proc/<pid>/cmdline`); use `0600` files under `umask 077` or stdin/shell builtins.
  - Use `mktemp` (`O_CREAT | O_EXCL`) for temporary files and refuse symlinks on target paths.
- **s6-overlay services:** Follow existing `s6-rc.d/<service>/{type,run|up,dependencies.d/}` and `user-bundles.d/user/contents.d/` conventions. Executable scripts in `rootfs/usr/local/lib/ferrospot/` must be mode `0755`.
- **Container & Dockerfile:**
  - Pass `hadolint` per [`.hadolint.yaml`](../.hadolint.yaml).
  - Pin base images as [`AGENTS.md`](../AGENTS.md) says, and verify downloaded archives (e.g., `s6-overlay`) by SHA-256 before extracting.
  - Keep build tools and setuid or setgid binaries out of the runtime image. The one exception is `s6-overlay-suexec`, which s6-overlay needs.
  - Compile bundled C/C++ upstream binaries (`upstream/`) with full hardening flags and strip debug symbols.

---

## CI workflows (`.github/workflows/`)

Actions are pinned by commit SHA as [`AGENTS.md`](../AGENTS.md) says. *Recommended* on top of that:

- Put the version tag in a trailing comment (`# v7.0.1`), and pin any container image run inside CI by tag and `@sha256:` digest.
- Declare minimal explicit `permissions:` at workflow and job level (`contents: read` or `{}` by default).
- Set `persist-credentials: false` on `actions/checkout`.
- Never interpolate `${{ github.event.* }}` into shell `run:` strings (pass it through `env:`, or use `actions/github-script` with `context.payload`), and never check out untrusted PR code in `pull_request_target` workflows.

---

## Git, PRs & documentation

- **Branches:** Use descriptive prefixes (`feat/...`, `fix/...`, `docs/...`, `chore/...`).
- **Commits:** Short, imperative subject line scoped to the area (`area: what changed` or `type(scope): what changed`, e.g., `fix(config): cap INI line length below 500 bytes`), with a concise body explaining *why* when non-obvious. When an agent contributes to a commit, include a `Co-authored-by:` trailer as [`AGENTS.md`](../AGENTS.md) says.
- **Signed commits:** Preferred, not required. Sign commits (GPG or SSH) when your setup supports it, but never block or reject a PR because its commits are unsigned. Agents use the operator's existing signing setup and do not create keys or change signing configuration on their own.
- **Pull requests:** Follow [`.github/PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) (including agent and model attribution as [`AGENTS.md`](../AGENTS.md) says), and mark any behaviour not tried on real hardware as **untested** in the PR description and the docs (NFR-10; it's a word, not a GitHub label).
- **Documentation prose:** Keep `docs/` direct, concise, and factual — state what exists vs. what is *(planned)*, and reference requirement IDs (`FR-N`, `NFR-N`) and decision numbers.

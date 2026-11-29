//! The CI pipeline file (`.infrawrench/ci/*.yml`): parsing, validation,
//! matrix expansion and `${{ }}` interpolation.
//!
//! [`parse`] takes the file and the commit it runs for and returns a
//! [`Plan`] with nothing left to interpret: every matrix entry is its own
//! job, every expression is substituted, every default is filled in, and
//! jobs that need the same clone and dependencies point at one shared
//! [`WorkspaceSpec`]. Validation collects every problem it finds rather than
//! stopping at the first, so one push shows a user all of them.
//!
//! The file format is documented in `ci-runner/README.md` and described for
//! editors by `ci-runner/schema/ci.schema.json`; `tests/schema.rs` keeps the
//! JSON Schema's keys in step with the structs in [`raw`].

pub mod cron;
pub mod expr;
mod glob;
pub mod inputs;
mod interp;
pub mod packages;
pub mod plan;
pub mod raw;
mod shell;
mod units;
pub mod workspace;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;

use sha2::Digest;

pub use glob::PathFilter;
pub use plan::*;

/// Where a parsed file runs: substituted for `${{ commit.* }}` and
/// `${{ repo.* }}`.
#[derive(Debug, Clone, Default)]
pub struct Context {
    pub commit_sha: String,
    pub branch: String,
    pub repo_id: String,
    pub event: Event,
    /// The repository's variables (organisation ones overridden by the
    /// repository's), for `${{ vars.<name> }}`. Not secret: they are
    /// substituted into the plan like any other name.
    pub vars: std::collections::BTreeMap<String, String>,
    /// The repository's workspace packages, for `packages:` jobs.
    pub packages: PackagesSource,
    /// A pull request's number, for `${{ pull-request.number }}`; `None` for
    /// any other event.
    pub pull_request: Option<u64>,
    /// The pipeline's `name:`, for `${{ pipeline.name }}`. [`parse`] sets it
    /// from the file; what a caller passes is ignored.
    pub pipeline_name: String,
    /// A manual run's inputs as given, by name, for `${{ inputs.<name> }}`.
    /// [`parse`] checks them against the file's `on.manual.inputs` and
    /// keeps every declared input's value in the plan's context, its
    /// default where none was given. Not secret.
    pub inputs: BTreeMap<String, String>,
}

impl Context {
    /// `${{ pull-request.number }}`: the number, or empty.
    pub fn pull_request_number(&self) -> String {
        match (self.event, self.pull_request) {
            (Event::PullRequest, Some(n)) => n.to_string(),
            _ => String::new(),
        }
    }
}

/// The number in a pull request's ref (`refs/pull/<n>/head`) or in the
/// branch name a pull request run is given (`pull/<n>`), if either is one.
pub fn pull_request_number(git_ref: Option<&str>, branch: &str) -> Option<u64> {
    let from = |text: &str, prefix: &str| -> Option<u64> {
        let rest = text.strip_prefix(prefix)?;
        let digits = rest.split('/').next()?;
        digits.parse().ok().filter(|n| *n > 0)
    };
    git_ref
        .and_then(|r| from(r, "refs/pull/"))
        .or_else(|| from(branch, "pull/"))
}

/// What `packages:` jobs expand over.
#[derive(Debug, Clone, Default)]
#[allow(clippy::large_enum_variant)]
pub enum PackagesSource {
    /// Not looked at (`iwci validate`): each `packages:` job is checked
    /// with one placeholder package.
    #[default]
    Unknown,
    /// The repository declares no workspace.
    Missing,
    /// Its workspace files could not be read.
    Invalid(String),
    Found(std::sync::Arc<workspace::WorkspacePackages>),
}

impl PackagesSource {
    /// From what [`workspace::discover`] made of a commit.
    pub fn from_discovery(found: Result<Option<workspace::WorkspacePackages>, String>) -> Self {
        match found {
            Ok(Some(ws)) => PackagesSource::Found(std::sync::Arc::new(ws)),
            Ok(None) => PackagesSource::Missing,
            Err(e) => PackagesSource::Invalid(e),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpecError {
    /// Where in the file, as a dotted path (`jobs.typescript.cwd`). Empty
    /// for a YAML syntax error, whose message carries the line instead.
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpecErrors(pub Vec<SpecError>);

impl fmt::Display for SpecErrors {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, e) in self.0.iter().enumerate() {
            if i > 0 {
                writeln!(f)?;
            }
            if e.path.is_empty() {
                write!(f, "{}", e.message)?;
            } else {
                write!(f, "{}: {}", e.path, e.message)?;
            }
        }
        Ok(())
    }
}

impl std::error::Error for SpecErrors {}

/// Limits that keep one pipeline file from asking for an unbounded run.
/// A turbo-style graph of a monorepo is several jobs per package (build,
/// bundle, test, format): 180 packages already make about 700.
pub const MAX_JOBS: usize = 1024;
/// The longest a concurrency group may be, once substituted.
pub const MAX_CONCURRENCY_GROUP: usize = 256;
pub const MAX_MATRIX_ENTRIES: usize = 64;
pub const DEFAULT_TIMEOUT_SECS: u64 = 10 * 60;
/// The longest `timeout:` a job may have. Long enough for a data load or a
/// release build; a job still stops sooner when it stalls (prints nothing
/// and uses no CPU for 5 minutes). Whatever stops a runner by draining it
/// (its systemd unit's `TimeoutStopSec`) has to wait at least this long.
pub const MAX_TIMEOUT_SECS: u64 = 6 * 60 * 60;
pub const DEFAULT_MEMORY: u64 = 2 << 30;
/// What the run's shared `/tmp/workflow` holds unless `scratch:` says.
pub const DEFAULT_SCRATCH: u64 = 1 << 30;
/// Where every job of a run finds the scratch directory they share.
pub const SCRATCH_PATH: &str = "/tmp/workflow";
/// The most `tools:` one job may list.
pub const MAX_TOOLS: usize = 16;
/// The most services one job may start.
pub const MAX_SERVICES: usize = 8;
/// The most names one job's `connections:`, `ssh-keys:` or `env-from:` may
/// list.
pub const MAX_LENT: usize = 16;
/// How long a job waits for a service's `ready:` unless it says.
pub const DEFAULT_READY_TIMEOUT_SECS: u64 = 60;
/// The most whole vCPUs a job may ask for with `cpus:`. A runner with
/// fewer gives the job all of its own.
pub const MAX_CPUS: u32 = 64;
pub const MIN_MEMORY: u64 = 16 << 20;
pub const MAX_MEMORY: u64 = 16 << 30;
pub const DEFAULT_CLONE_INTO: &str = "/app";

/// The most `cache:` entries one job may have.
pub const MAX_CACHES: usize = 16;
/// The most paths one job's `artifacts:` may list.
pub const MAX_ARTIFACT_PATHS: usize = 64;
/// The most paths one job's `downloads:` may list.
pub const MAX_DOWNLOAD_PATHS: usize = 64;
/// How long downloads are kept unless `retention:` says.
pub const DEFAULT_DOWNLOAD_RETENTION_SECS: u64 = 30 * 86_400;
/// The longest `retention:` a pipeline may ask for. A runner may hold
/// downloads to less (`--download-max-retention`).
pub const MAX_DOWNLOAD_RETENTION_SECS: u64 = 365 * 86_400;

/// Fills in every `${{ hashFiles('glob', ...) }}` left in a cache key, with
/// `hash` turning a list of globs (relative to the clone) into a digest.
pub fn expand_hash_files(
    key: &str,
    mut hash: impl FnMut(&[String]) -> String,
) -> Result<String, String> {
    let mut out = String::with_capacity(key.len());
    let mut rest = key;
    while let Some(start) = rest.find("${{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        let end = after.find("}}").ok_or("`${{` is never closed with `}}`")?;
        let globs = interp::hash_files_globs(after[..end].trim())?;
        out.push_str(&hash(&globs));
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

/// `512MiB`, `4GiB` and the like, as `memory:` takes them.
pub fn parse_size(text: &str) -> Option<u64> {
    units::parse_bytes(text)
}

/// A duration such as `90s`, `10m` or `1h`, in seconds.
pub fn parse_duration_secs(text: &str) -> Option<u64> {
    units::parse_duration_secs(text)
}

/// Parses and validates a pipeline file for one commit.
pub fn parse(yaml: &str, ctx: &Context) -> Result<Plan, SpecErrors> {
    let mut raw: raw::Pipeline = serde_yaml_ng::from_str(yaml).map_err(|e| {
        SpecErrors(vec![SpecError {
            path: String::new(),
            message: e.to_string(),
        }])
    })?;
    let mut expand_errors = Vec::new();
    // Inputs first: every expression after this reads their checked values.
    let manual = raw
        .on
        .as_ref()
        .and_then(|on| on.manual.as_ref())
        .map(|m| inputs::declare(m, &mut expand_errors));
    let resolved = inputs::resolve(manual.as_ref(), &ctx.inputs, ctx.event, &mut expand_errors);
    let ctx = &Context {
        pipeline_name: raw.name.clone(),
        inputs: resolved,
        ..ctx.clone()
    };
    let generated = packages::expand(&mut raw, &ctx.packages, &mut expand_errors);
    // Each job carries the services it starts with from here on, so a job
    // expanded later (a deferred matrix) needs nothing but itself.
    let base_services = raw
        .workspace
        .as_ref()
        .and_then(|w| w.services.clone())
        .unwrap_or_default();
    for job in raw.jobs.values_mut() {
        if job.cloud.is_some() || vm_os(job).is_some() {
            // A cloud job starts nothing on the runner, and a virtual
            // machine has no isolate to start them in, so the workspace's
            // services are not theirs; services of their own are an error.
            job.services = match job.services.take() {
                Some(raw::Services::Map(own)) => Some(raw::Services::Map(own)),
                _ => Some(raw::Services::Map(indexmap::IndexMap::new())),
            };
            continue;
        }
        let services = effective_services(&base_services, job.services.as_ref());
        job.services = Some(raw::Services::Map(services));
    }
    let decls: HashMap<String, JobDecl> = raw
        .jobs
        .iter()
        .map(|(k, j)| {
            (
                k.clone(),
                JobDecl {
                    outputs: j.outputs.clone(),
                    has_matrix: j.matrix.is_some(),
                },
            )
        })
        .collect();
    let mut v = Validator {
        errors: expand_errors,
        ctx,
        decls: &decls,
        generated: &generated,
        install_scripts: false,
    };
    let mut plan = v.pipeline(raw);
    plan.triggers.manual = manual;
    if v.errors.is_empty() {
        Ok(plan)
    } else {
        Err(SpecErrors(v.errors))
    }
}

/// The services a job starts: `workspace.services`, with the job's own of
/// the same name in their place and its others after them, or none at all
/// for `services: false`.
fn effective_services(
    base: &indexmap::IndexMap<String, raw::Service>,
    job: Option<&raw::Services>,
) -> indexmap::IndexMap<String, raw::Service> {
    match job {
        None | Some(raw::Services::Enabled(true)) => base.clone(),
        Some(raw::Services::Enabled(false)) => indexmap::IndexMap::new(),
        Some(raw::Services::Map(own)) => {
            let mut all = base.clone();
            for (name, service) in own {
                all.insert(name.clone(), service.clone());
            }
            all
        }
    }
}

fn is_name(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

/// A resource grant's CI name, as `${{ resources.<name>.<output> }}` and
/// `env-from:` read it: letters, digits, `-` and `_`, starting with a letter
/// or digit, up to 64.
pub(crate) fn is_grant_name(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
}

/// The most substitutions one `env-file:` may set with `vars:`.
pub const MAX_ENV_FILE_VARS: usize = 16;
/// The longest an `env-file:` substitution's value may be, in characters.
pub const MAX_ENV_FILE_VAR_VALUE: usize = 256;

/// Why `path` is not an `env-file:` path: relative to the repository's
/// root, without `.` or `..` segments or a backslash, up to 256 characters.
fn env_file_path_problem(path: &str) -> Option<&'static str> {
    if path.is_empty() || path.chars().count() > 256 {
        Some("a path has 1 to 256 characters")
    } else if path.chars().any(char::is_control) || path.contains('\\') {
        Some("a path has no control characters or backslashes")
    } else if path.contains("${{") {
        Some(
            "the path is literal, so the app can read the file before the run starts; `${{ }}` is not allowed here",
        )
    } else if path.starts_with('/')
        || path
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        Some(
            "a path is relative to the repository's root, such as `.infraenv` or `apps/web/.infraenv`, without `.` or `..`",
        )
    } else {
        None
    }
}

/// The most paths one job's `secret-files:` may list.
pub const MAX_SECRET_FILES: usize = 32;
/// The longest a `secret-files:` path may be, in bytes.
pub const MAX_SECRET_FILE_PATH: usize = 512;

/// Why `path` is not a secret file's path: a literal path of a file
/// relative to the repository's root, as Git names it. The runner checks a
/// run request's `lent.secret-files` keys with the same rule.
pub fn secret_file_path_problem(path: &str) -> Option<&'static str> {
    if path.is_empty() || path.len() > MAX_SECRET_FILE_PATH {
        Some("a path has 1 to 512 bytes")
    } else if path.chars().any(char::is_control) {
        Some("a path has no control characters")
    } else if path.contains("${{") {
        Some(
            "the path is literal, so the app can read the file before the run starts; `${{ }}` is not allowed here",
        )
    } else if path.contains(['*', '?', '[', ']', '{', '}']) {
        Some("names one file, so it takes no glob (`*`, `?`, `[ ]` or `{ }`)")
    } else if path.ends_with('/') {
        Some("names a file, not a directory, so it has no trailing `/`")
    } else if path.starts_with('/')
        || path
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        Some(
            "a path is relative to the repository's root, such as `config/prod.yaml`, without `.` or `..`",
        )
    } else if path.split('/').any(|seg| seg == ".git") {
        Some("a path in `.git` is not a file of the repository")
    } else {
        None
    }
}

/// A `.infraenv` environment's name: `[env.<name>]`.
fn is_env_file_environment(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
}

/// A `.infraenv` substitution's name: `${name}`.
fn is_env_file_var(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// An Infrawrench connection's or SSH key's name as the app shows it: any
/// text up to 128 characters without control characters or padding, and
/// literal, so the app can resolve it before the run starts.
fn lent_name_problem(s: &str) -> Option<&'static str> {
    if s.is_empty() || s.chars().count() > 128 {
        Some("needs a name of 1 to 128 characters")
    } else if s.trim() != s || s.chars().any(char::is_control) {
        Some("a name has no leading or trailing spaces and no control characters")
    } else if s.contains("${{") {
        Some(
            "names are literal, so the app can check them before the run starts; `${{ }}` is not allowed here",
        )
    } else {
        None
    }
}

/// `cloud.gpu`: `<type>` or `<type>:<count>`.
fn is_gpu(s: &str) -> bool {
    let (kind, count) = match s.split_once(':') {
        Some((k, c)) => (k, Some(c)),
        None => (s, None),
    };
    !kind.is_empty()
        && kind.len() <= 64
        && kind
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && count.is_none_or(|c| c.parse::<u8>().is_ok_and(|n| (1..=64).contains(&n)))
}

/// The job key of a `jobs.<key>` path.
fn job_key(path: &str) -> String {
    path.strip_prefix("jobs.").unwrap_or(path).to_string()
}

/// A Kubernetes namespace: a DNS label.
fn is_namespace(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 63
        && b[0].is_ascii_alphanumeric()
        && b[b.len() - 1].is_ascii_alphanumeric()
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn is_version_req(s: &str) -> bool {
    let (core, pre) = match s.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (s, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    // A fourth number is a rebuild of an upstream release (`1.4.4.1`).
    let core_ok = (1..=4).contains(&parts.len())
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= 9 && p.bytes().all(|b| b.is_ascii_digit()));
    // A prerelease only makes sense on a full version: `7.1.0-beta.1`.
    let rebuild_ok = parts.len() < 4 || (pre.is_none() && !parts[3].starts_with('0'));
    let pre_ok = pre.is_none_or(|pre| {
        parts.len() == 3
            && !pre.is_empty()
            && pre
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    });
    core_ok && rebuild_ok && pre_ok
}

fn is_env_key(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && (bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// Parses `using:`.
fn parse_tool(using: &str) -> Result<ToolRef, String> {
    let Some((kind, rest)) = using.split_once(':') else {
        return Err(format!(
            "`{using}` is not a tool reference; write `builtin:<name>@<version>`, `repo:<name>@<version>` or `env:<name>@<version>`"
        ));
    };
    let Some((name, version)) = rest.split_once('@') else {
        return Err(format!(
            "`{using}` has no version; pin one, e.g. `{kind}:{rest}@1`, so a new release cannot change what a commit runs"
        ));
    };
    if !is_name(name) {
        return Err(format!(
            "`{name}` is not a valid tool name (lowercase letters, digits, `-` and `_`, up to 64)"
        ));
    }
    if !is_version_req(version) {
        return Err(format!(
            "`{version}` is not a version; use `7`, `7.1`, `7.1.3` or a rebuild, `7.1.3.1`"
        ));
    }
    let (name, version) = (name.to_string(), version.to_string());
    match kind {
        "builtin" => Ok(ToolRef::Builtin { name, version }),
        "repo" => Ok(ToolRef::Repo { name, version }),
        "env" => Ok(ToolRef::Env { name, version }),
        other => Err(format!(
            "unknown tool kind `{other}`; expected `builtin`, `repo` or `env`"
        )),
    }
}

/// One expanded matrix entry: axis name to value, in axis order. The list
/// shorthand uses the axis name `""`, which only `${{ matrix }}` reads.
type MatrixEntry = Vec<(String, String)>;

/// What a job declares, which other jobs' expressions are checked against.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct JobDecl {
    pub outputs: Vec<String>,
    pub has_matrix: bool,
}

struct Validator<'a> {
    errors: Vec<SpecError>,
    ctx: &'a Context,
    decls: &'a HashMap<String, JobDecl>,
    /// The jobs `packages:` jobs became, by key.
    generated: &'a packages::Generated,
    /// The pipeline's `install-scripts:`.
    install_scripts: bool,
}

/// The parts of a job that do not depend on its matrix entry or on other
/// jobs' outputs, checked once.
struct JobStatic {
    tool: Option<ToolRef>,
    /// `cloud:`, checked, its matrix expressions left for each entry.
    cloud: Option<CloudSpec>,
    /// `platform: linux`, checked.
    vm: Option<VmSpec>,
    access: JobAccess,
    tools: Vec<ToolRef>,
    timeout: u64,
    memory: u64,
    /// `cpus:`, checked; `None` for the runner's share of one.
    cpus: Option<u32>,
    changes: ChangePolicy,
    /// The services that passed their checks, substituted per entry.
    services: Vec<ServiceStatic>,
    /// `downloads:`' retention and `when:`, when it has any.
    downloads: Option<(u64, DownloadWhen)>,
}

/// A service's parts that do not depend on the matrix entry.
struct ServiceStatic {
    name: String,
    raw: raw::Service,
    tool: ToolRef,
    timeout: u64,
}

/// The shape of a matrix, which decides how `${{ matrix }}` reads.
enum Shape {
    None,
    List,
    Axes,
    /// From another job's output, not known yet.
    Pending,
}

/// The operating system of the virtual machine a job asks for with
/// `platform:`, or `None` for a job on the runner (no `platform:`, `wasm`,
/// or something [`Validator::platform`] reports).
fn vm_os(job: &raw::Job) -> Option<VmOs> {
    match job.platform.as_ref()? {
        raw::PlatformField::Short(os) => VmOs::parse(os.trim()),
        raw::PlatformField::Full(p) => VmOs::parse(p.os.as_deref()?.trim()),
    }
}

/// `` `a`, `b` or `c` ``.
fn quoted_list(items: &[&str]) -> String {
    let quoted: Vec<String> = items.iter().map(|i| format!("`{i}`")).collect();
    match quoted.split_last() {
        None => String::new(),
        Some((last, [])) => last.clone(),
        Some((last, rest)) => format!("{} or {last}", rest.join(", ")),
    }
}

fn is_output_name(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

/// Expands a template whose jobs depend on other jobs' outputs.
pub(crate) fn instantiate(
    plan: &Plan,
    template: &JobTemplate,
    needs: &NeedsValues,
) -> Result<Vec<PlannedJob>, SpecErrors> {
    let raw = template
        .raw
        .as_ref()
        .expect("deferred templates keep their source");
    let generated: packages::Generated = template
        .package
        .iter()
        .map(|p| (template.key.clone(), p.clone()))
        .collect();
    let mut v = Validator {
        errors: Vec::new(),
        ctx: &plan.ctx,
        decls: &plan.decls,
        generated: &generated,
        install_scripts: false,
    };
    let st = v.job_static(
        &format!("jobs.{}", template.key),
        raw,
        &plan.workspaces[template.workspace],
    );
    let (jobs, _) = v.instances(
        &template.key,
        raw,
        &st,
        template.workspace,
        &plan.workspaces,
        Some(needs),
    );
    if v.errors.is_empty() {
        Ok(jobs)
    } else {
        Err(SpecErrors(v.errors))
    }
}

impl Validator<'_> {
    fn error(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.errors.push(SpecError {
            path: path.into(),
            message: message.into(),
        });
    }

    fn pipeline(&mut self, raw: raw::Pipeline) -> Plan {
        if raw.name.trim().is_empty() {
            self.error("name", "must not be empty");
        }
        let triggers = self.triggers(raw.on);
        let concurrency = raw.concurrency.as_ref().and_then(|c| self.concurrency(c));
        self.install_scripts = raw.install_scripts == Some(true);
        let base_ws = raw.workspace.unwrap_or_default();
        let base_clone = Some(base_ws.clone.unwrap_or_default());
        let base_deps = base_ws.deps.unwrap_or_default();

        if raw.jobs.is_empty() {
            self.error("jobs", "a pipeline needs at least one job");
        }
        for (key, job) in &raw.jobs {
            for need in &job.needs {
                if need == key {
                    self.error(format!("jobs.{key}.needs"), "a job cannot need itself");
                } else if !raw.jobs.contains_key(need) {
                    self.error(
                        format!("jobs.{key}.needs"),
                        format!("no job named `{need}`"),
                    );
                }
            }
            let mut seen = HashSet::new();
            for output in &job.outputs {
                if !is_output_name(output) {
                    self.error(
                        format!("jobs.{key}.outputs"),
                        format!("`{output}` is not a valid output name"),
                    );
                }
                if !seen.insert(output) {
                    self.error(
                        format!("jobs.{key}.outputs"),
                        format!("lists `{output}` twice"),
                    );
                }
            }
            if !job.outputs.is_empty() && job.matrix.is_some() {
                // Every entry would write the same names, and which one won
                // would depend on timing.
                self.error(
                    format!("jobs.{key}.outputs"),
                    "a job with a matrix cannot declare outputs",
                );
            }
        }
        if let Some(cycle) = find_cycle(&raw.jobs) {
            self.error(
                "jobs",
                format!("`needs` forms a cycle: {}", cycle.join(" -> ")),
            );
        }

        let mut workspaces: Vec<WorkspaceSpec> = Vec::new();
        let mut jobs: Vec<JobTemplate> = Vec::new();
        for (key, job) in raw.jobs {
            let path = format!("jobs.{key}");
            let package = self.generated.get(&key).cloned();
            if package.is_none() && !is_name(&key) {
                self.error(
                    &path,
                    "job keys use lowercase letters, digits, `-` and `_`, up to 64",
                );
            }
            let clone = match &job.clone {
                None | Some(raw::Override::Disabled(true)) => base_clone.clone(),
                Some(raw::Override::Disabled(false)) => None,
                Some(raw::Override::Value(c)) => Some(c.clone()),
            };
            let deps = match &job.deps {
                // A cloud job installs nothing on the runner: its machine
                // starts from the commit alone.
                _ if job.cloud.is_some() => Vec::new(),
                // Nor does a virtual machine's: the runner installs for
                // `wasm32`, and the machine's script installs for itself
                // as it would on any other CI.
                _ if vm_os(&job).is_some() => Vec::new(),
                None | Some(raw::Override::Disabled(true)) => base_deps.clone(),
                Some(raw::Override::Disabled(false)) => Vec::new(),
                Some(raw::Override::Value(d)) => d.clone(),
            };
            let ws_path = if job.clone.is_some() || job.deps.is_some() {
                path.clone()
            } else {
                "workspace".to_string()
            };
            let workspace = self.workspace(&ws_path, clone.as_ref(), &deps);
            let ws_index = match workspaces.iter().position(|w| w.key == workspace.key) {
                Some(i) => i,
                None => {
                    workspaces.push(workspace);
                    workspaces.len() - 1
                }
            };

            let condition = job
                .condition
                .as_ref()
                .and_then(|src| match expr::parse(src) {
                    Ok(e) => {
                        for name in e.names() {
                            if let Err(msg) = interp::check_name(name, &job.needs, self.decls) {
                                self.error(format!("{path}.if"), msg);
                            }
                            if let expr::Name::Input { name } = name
                                && !self.ctx.inputs.contains_key(name)
                            {
                                self.error(
                                    format!("{path}.if"),
                                    format!("the pipeline declares no input `{name}`; declare it under `on.manual.inputs`"),
                                );
                            }
                        }
                        Some(e)
                    }
                    Err(msg) => {
                        self.error(format!("{path}.if"), msg);
                        None
                    }
                });
            let st = self.job_static(&path, &job, &workspaces[ws_index]);
            let (instances, deferred) =
                self.instances(&key, &job, &st, ws_index, &workspaces, None);
            let path_tools = st.tools.clone();
            let cloud = st.cloud.clone();
            let vm = st.vm.clone();
            let access = st.access.clone();
            let Some(tool) = st.tool else { continue };
            jobs.push(JobTemplate {
                key: key.clone(),
                needs: job.needs.clone(),
                condition_source: job.condition.clone(),
                condition,
                outputs: job.outputs.clone(),
                workspace: ws_index,
                paths: job.paths.clone(),
                tool,
                tools: path_tools,
                instances: (!deferred).then_some(instances),
                package,
                cloud,
                vm,
                access,
                raw: deferred.then(|| job.clone()),
            });
        }
        let count: usize = jobs
            .iter()
            .map(|t| t.instances.as_ref().map_or(0, Vec::len))
            .sum();
        if count > MAX_JOBS {
            self.error(
                "jobs",
                format!("expands to {count} jobs; the limit is {MAX_JOBS}"),
            );
        }

        let scratch_bytes = match &raw.scratch {
            None => DEFAULT_SCRATCH,
            Some(text) => match units::parse_bytes(text) {
                Some(b) if (MIN_MEMORY..=MAX_MEMORY).contains(&b) => b,
                Some(_) => {
                    self.error("scratch", "must be between 16MiB and 16GiB");
                    DEFAULT_SCRATCH
                }
                None => {
                    self.error(
                        "scratch",
                        format!("`{text}` is not a size; use e.g. `512MiB` or `4GiB`"),
                    );
                    DEFAULT_SCRATCH
                }
            },
        };

        Plan {
            name: raw.name,
            triggers,
            concurrency,
            workspaces,
            jobs,
            scratch_bytes,
            decls: self.decls.clone(),
            ctx: self.ctx.clone(),
        }
    }

    /// The pipeline's `concurrency:`, its group substituted from the run's
    /// context. Only names that are known before the run starts are
    /// allowed: a group decides whether the run starts at all.
    fn concurrency(&mut self, raw: &raw::Concurrency) -> Option<Concurrency> {
        let (text, cancel_in_progress, path) = match raw {
            raw::Concurrency::Group(g) => (g.as_str(), false, "concurrency"),
            raw::Concurrency::Full(m) => {
                (m.group.as_str(), m.cancel_in_progress, "concurrency.group")
            }
        };
        let mut rest = text;
        while let Some(start) = rest.find("${{") {
            let after = &rest[start + 3..];
            let Some(end) = after.find("}}") else { break };
            let name = after[..end].trim();
            if name == "matrix"
                || name.starts_with("matrix.")
                || name.starts_with("needs.")
                || name.starts_with("package.")
                || name.starts_with("hashFiles(")
            {
                self.error(
                    path,
                    format!(
                        "`{name}` is not known before the run starts, so a concurrency group cannot use it"
                    ),
                );
                return None;
            }
            rest = &after[end + 2..];
        }
        let scope = interp::Scope {
            ctx: self.ctx,
            matrix: interp::MatrixScope::None,
            needs_list: &[],
            decls: self.decls,
            needs: None,
            deferred: std::cell::Cell::new(false),
            hash_files: std::cell::Cell::new(false),
            text: std::cell::Cell::new(interp::Text::Data),
            package: None,
        };
        let group = match interp::substitute(text, &scope) {
            Ok(g) => g.trim().to_string(),
            Err(e) => {
                self.error(path, e);
                return None;
            }
        };
        if group.is_empty() {
            self.error(path, "the group is empty once substituted");
            return None;
        }
        if group.chars().count() > MAX_CONCURRENCY_GROUP {
            self.error(
                path,
                format!("the group is over {MAX_CONCURRENCY_GROUP} characters once substituted"),
            );
            return None;
        }
        Some(Concurrency {
            group,
            cancel_in_progress,
        })
    }

    fn triggers(&mut self, raw: Option<raw::Triggers>) -> Triggers {
        let Some(raw) = raw else {
            // No `on:` means every push, which is what a first pipeline file
            // almost always wants.
            return Triggers {
                push: Some(TriggerFilter::default()),
                pull_request: None,
                schedule: Vec::new(),
                manual: None,
            };
        };
        let mut filter = |name: &str, f: Option<raw::TriggerFilter>| {
            f.map(|f| {
                for (field, globs) in [("branches", &f.branches), ("paths", &f.paths)] {
                    for g in globs {
                        if let Err(e) = glob::check_filter(g) {
                            self.error(format!("on.{name}.{field}"), e);
                        }
                    }
                }
                TriggerFilter {
                    branches: f.branches,
                    paths: f.paths,
                }
            })
        };
        let push = filter("push", raw.push);
        let pull_request = filter("pull-request", raw.pull_request);
        let mut schedule = Vec::new();
        if raw.schedule.len() > 16 {
            self.error("on.schedule", "lists more than 16 schedules");
        }
        for (i, entry) in raw.schedule.iter().enumerate() {
            match cron::Cron::parse(&entry.cron) {
                Ok(c) => schedule.push(c),
                Err(e) => self.error(format!("on.schedule[{i}].cron"), e),
            }
        }
        if push.is_none()
            && pull_request.is_none()
            && raw.schedule.is_empty()
            && raw.manual.is_none()
        {
            self.error("on", "lists no events, so the pipeline would never run");
        }
        Triggers {
            push,
            pull_request,
            schedule,
            // Checked before the jobs, in `parse`, and set there.
            manual: None,
        }
    }

    fn workspace(
        &mut self,
        path: &str,
        clone: Option<&raw::Clone>,
        deps: &[raw::Dep],
    ) -> WorkspaceSpec {
        let clone = clone.map(|c| {
            let depth = match &c.depth {
                None => CloneDepth::Shallow(1),
                Some(raw::Depth::Commits(0)) => {
                    self.error(format!("{path}.clone.depth"), "must be at least 1");
                    CloneDepth::Shallow(1)
                }
                Some(raw::Depth::Commits(n)) => CloneDepth::Shallow(*n),
                Some(raw::Depth::Named(s)) if s == "full" => CloneDepth::Full,
                Some(raw::Depth::Named(s)) => {
                    self.error(
                        format!("{path}.clone.depth"),
                        format!("`{s}` is not a depth; use a number of commits or `full`"),
                    );
                    CloneDepth::Shallow(1)
                }
            };
            let into = c
                .into
                .clone()
                .unwrap_or_else(|| DEFAULT_CLONE_INTO.to_string());
            let into = match normalise_abs(&into) {
                Some(p) if p != "/" => p,
                _ => {
                    self.error(
                        format!("{path}.clone.into"),
                        format!("`{into}` must be an absolute path below `/`, without `..`"),
                    );
                    DEFAULT_CLONE_INTO.to_string()
                }
            };
            CloneSpec {
                depth,
                into,
                submodules: c.submodules.unwrap_or(false),
            }
        });

        let mut specs = Vec::new();
        for (i, dep) in deps.iter().enumerate() {
            let dep_path = format!("{path}.deps[{i}]");
            let (name, options) = match dep {
                raw::Dep::Name(n) => (n.clone(), raw::DepOptions::default()),
                raw::Dep::Configured(map) if map.len() == 1 => {
                    let (n, o) = map.iter().next().expect("one entry");
                    (n.clone(), o.clone())
                }
                raw::Dep::Configured(_) => {
                    self.error(
                        &dep_path,
                        "write one ecosystem per entry, e.g. `- go: { dir: tools }`",
                    );
                    continue;
                }
            };
            let Some(ecosystem) = Ecosystem::parse(&name) else {
                self.error(
                    &dep_path,
                    format!(
                        "unknown ecosystem `{name}`; expected `pnpm`, `npm`, `bun`, `go`, `cargo`, `pip`, `composer` or `bundler`"
                    ),
                );
                continue;
            };
            let Some(clone) = &clone else {
                self.error(
                    &dep_path,
                    "dependencies need a clone to read the lockfile from",
                );
                continue;
            };
            let dir = match options.dir.as_deref() {
                None | Some("") | Some(".") => Some(clone.into.clone()),
                Some(rel) => join_relative(&clone.into, rel),
            };
            let Some(dir) = dir else {
                self.error(
                    format!("{dep_path}.dir"),
                    "must be a relative path inside the clone, without `..`",
                );
                continue;
            };
            if options.only.is_some() && ecosystem != Ecosystem::Pnpm {
                self.error(format!("{dep_path}.only"), "only applies to pnpm");
            }
            let native = options.native.unwrap_or(false);
            if native && !matches!(ecosystem, Ecosystem::Pnpm | Ecosystem::Npm | Ecosystem::Bun) {
                self.error(
                    format!("{dep_path}.native"),
                    "native applies only to pnpm, npm and bun",
                );
            }
            let file = match options.file {
                Some(_) if ecosystem != Ecosystem::Pip => {
                    self.error(format!("{dep_path}.file"), "file applies only to pip");
                    None
                }
                Some(file) if join_relative(&dir, &file).is_none() || file.is_empty() => {
                    self.error(
                        format!("{dep_path}.file"),
                        "must be a relative path inside the clone, without `..`",
                    );
                    None
                }
                file => file,
            };
            let ruby = match options.ruby {
                Some(_) if ecosystem != Ecosystem::Bundler => {
                    self.error(format!("{dep_path}.ruby"), "ruby applies only to bundler");
                    None
                }
                Some(v) if !is_major_minor(&v) => {
                    self.error(
                        format!("{dep_path}.ruby"),
                        format!("{v:?} is not a Ruby version such as \"3.4\" or \"4.0\""),
                    );
                    None
                }
                ruby => ruby,
            };
            let without_extensions = match options.without_extensions {
                Some(_) if ecosystem != Ecosystem::Bundler => {
                    self.error(
                        format!("{dep_path}.without-extensions"),
                        "without-extensions applies only to bundler",
                    );
                    None
                }
                Some(names) => {
                    for name in &names {
                        if !is_gem_name(name) {
                            self.error(
                                format!("{dep_path}.without-extensions"),
                                format!("{name:?} is not a gem name"),
                            );
                        }
                    }
                    let mut names = names;
                    names.sort();
                    names.dedup();
                    Some(names)
                }
                None => None,
            };
            let spec = DepSpec {
                ecosystem,
                dir,
                only: options.only,
                file,
                ruby,
                without_extensions,
                native,
            };
            if specs.contains(&spec) {
                self.error(&dep_path, "listed twice");
                continue;
            }
            specs.push(spec);
        }

        // Only where there is an install whose scripts could run.
        let install_scripts = self.install_scripts
            && specs.iter().any(|d| {
                matches!(
                    d.ecosystem,
                    Ecosystem::Pnpm | Ecosystem::Npm | Ecosystem::Bun
                )
            });
        let key = {
            let canonical = if install_scripts {
                serde_json::to_vec(&(&clone, &specs, "install-scripts"))
            } else {
                serde_json::to_vec(&(&clone, &specs))
            }
            .expect("serialisable");
            hex::encode(&sha2::Sha256::digest(&canonical)[..12])
        };
        WorkspaceSpec {
            key,
            clone,
            deps: specs,
            install_scripts,
        }
    }

    /// Expands `raw` into its entries. A `${{ }}` matrix is substituted
    /// first and read as JSON; while its value is not known yet the result
    /// is one placeholder entry and [`Shape::Pending`].
    fn matrix(
        &mut self,
        path: &str,
        raw: Option<&raw::Matrix>,
        scope: &interp::Scope<'_>,
    ) -> (Vec<MatrixEntry>, Shape) {
        let path = format!("{path}.matrix");
        let Some(raw) = raw else {
            return (vec![Vec::new()], Shape::None);
        };
        let resolved;
        let from_output = matches!(raw, raw::Matrix::Expr(_));
        let raw = match raw {
            raw::Matrix::Expr(text) => {
                match self.dynamic(&path, text, scope) {
                    Some(json) => {
                        match serde_json::from_str::<raw::Matrix>(&json) {
                            Ok(raw::Matrix::Expr(_)) | Err(_) => {
                                self.error(&path, format!("`{text}` must hold a JSON list or object of axes, not `{}`", short(&json)));
                                return (vec![Vec::new()], Shape::Pending);
                            }
                            Ok(m) => {
                                resolved = m;
                                &resolved
                            }
                        }
                    }
                    None => return (vec![Vec::new()], Shape::Pending),
                }
            }
            m => m,
        };
        let (entries, shape) = match raw {
            raw::Matrix::Expr(_) => unreachable!("resolved above"),
            raw::Matrix::List(values) => {
                let values: Vec<String> = values.iter().map(raw::Scalar::as_text).collect();
                // An output may say "nothing to do" with an empty list.
                if !(from_output && values.is_empty()) {
                    self.check_axis(&path, &values);
                }
                (
                    values
                        .into_iter()
                        .map(|v| vec![(String::new(), v)])
                        .collect::<Vec<_>>(),
                    Shape::List,
                )
            }
            raw::Matrix::Axes(axes) => {
                let mut names = Vec::new();
                let mut product: Vec<MatrixEntry> = vec![Vec::new()];
                let mut excludes = Vec::new();
                let mut pending = false;
                for (axis, values) in axes {
                    let values: Vec<String> = match (axis.as_str(), values) {
                        ("exclude", raw::AxisOrExclude::Exclude(list)) => {
                            excludes = list.clone();
                            continue;
                        }
                        ("exclude", _) => {
                            self.error(format!("{path}.exclude"), "is a list of combinations to drop, e.g. `- { os: windows, mode: strict }`");
                            continue;
                        }
                        (_, raw::AxisOrExclude::Exclude(_)) => {
                            self.error(format!("{path}.{axis}"), "an axis is a list of values");
                            continue;
                        }
                        (_, raw::AxisOrExclude::Axis(values)) => {
                            let values: Vec<String> =
                                values.iter().map(raw::Scalar::as_text).collect();
                            if !from_output || !values.is_empty() {
                                self.check_axis(&format!("{path}.{axis}"), &values);
                            }
                            values
                        }
                        (_, raw::AxisOrExclude::Expr(text)) => {
                            match self.dynamic(&format!("{path}.{axis}"), text, scope) {
                                None => {
                                    pending = true;
                                    vec!["pending".to_string()]
                                }
                                Some(json) => match serde_json::from_str::<Vec<raw::Scalar>>(&json)
                                {
                                    Ok(values) => {
                                        let values: Vec<String> =
                                            values.iter().map(raw::Scalar::as_text).collect();
                                        if !values.is_empty() {
                                            self.check_axis(&format!("{path}.{axis}"), &values);
                                        }
                                        values
                                    }
                                    Err(_) => {
                                        self.error(
                                            format!("{path}.{axis}"),
                                            format!(
                                                "`{text}` must hold a JSON list, not `{}`",
                                                short(&json)
                                            ),
                                        );
                                        continue;
                                    }
                                },
                            }
                        }
                    };
                    if !is_name(axis) {
                        self.error(
                            format!("{path}.{axis}"),
                            "axis names use lowercase letters, digits, `-` and `_`",
                        );
                    }
                    names.push(axis.clone());
                    product = product
                        .into_iter()
                        .flat_map(|entry| {
                            values.iter().map(move |v| {
                                let mut e = entry.clone();
                                e.push((axis.clone(), v.clone()));
                                e
                            })
                        })
                        .collect();
                }
                if names.is_empty() {
                    self.error(&path, "needs at least one axis");
                    return (vec![Vec::new()], Shape::None);
                }
                if pending {
                    return (vec![Vec::new()], Shape::Pending);
                }
                for (i, exclude) in excludes.iter().enumerate() {
                    for k in exclude.keys() {
                        if !names.contains(k) {
                            self.error(
                                format!("{path}.exclude[{i}]"),
                                format!("no axis named `{k}`"),
                            );
                        }
                    }
                }
                let before = product.len();
                product.retain(|entry| {
                    !excludes.iter().any(|ex| {
                        ex.iter().all(|(k, v)| {
                            entry.iter().any(|(ek, ev)| ek == k && *ev == v.as_text())
                        })
                    })
                });
                if product.is_empty() && before > 0 {
                    self.error(&path, "`exclude` removes every combination");
                }
                (product, Shape::Axes)
            }
        };
        if entries.len() > MAX_MATRIX_ENTRIES {
            self.error(
                &path,
                format!(
                    "expands to {} entries; the limit is {MAX_MATRIX_ENTRIES}",
                    entries.len()
                ),
            );
        }
        if entries.is_empty() {
            // A dynamic matrix may legitimately come back empty (nothing
            // changed): the job then has no entries and simply does not run.
            return (Vec::new(), shape);
        }
        (entries, shape)
    }

    /// Substitutes a `${{ }}` matrix value. `None` while it reads outputs
    /// that do not exist yet.
    fn dynamic(&mut self, path: &str, text: &str, scope: &interp::Scope<'_>) -> Option<String> {
        let trimmed = text.trim();
        if !(trimmed.starts_with("${{") && trimmed.ends_with("}}")) {
            self.error(
                path,
                format!("`{text}` is neither a list nor `${{{{ needs.<job>.outputs.<name> }}}}`"),
            );
            return Some("[]".into());
        }
        let before = scope.deferred.get();
        let value = match interp::substitute(trimmed, scope) {
            Ok(v) => v,
            Err(e) => {
                self.error(path, e);
                return Some("[]".into());
            }
        };
        if scope.deferred.get() && !before {
            return None;
        }
        Some(value)
    }

    fn check_axis(&mut self, path: &str, values: &[String]) {
        if values.is_empty() {
            self.error(path, "needs at least one value");
        }
        let mut seen = HashSet::new();
        for v in values {
            if !seen.insert(v) {
                self.error(path, format!("lists `{v}` twice"));
            }
            if v.contains([',', '[', ']']) || v.trim() != v || v.is_empty() {
                // These would make the expanded job id ambiguous.
                self.error(
                    path,
                    format!("`{v}` cannot be empty, padded, or contain `,`, `[` or `]`"),
                );
            }
        }
    }

    fn job_static(&mut self, path: &str, job: &raw::Job, workspace: &WorkspaceSpec) -> JobStatic {
        let cloud = job.cloud.as_ref().and_then(|c| self.cloud(path, c));
        let vm = self.platform(path, job);
        let wants_vm = vm_os(job).is_some();
        let tool = match (&job.using, &job.cloud) {
            _ if wants_vm && job.cloud.is_some() => {
                self.error(
                    format!("{path}.platform"),
                    "`platform:` and `cloud:` both say where the job runs; give it one",
                );
                None
            }
            (Some(_), _) if wants_vm => {
                self.error(
                    format!("{path}.using"),
                    "a job on a virtual machine runs in the machine's image; give it a `run:` script, not `using:`",
                );
                None
            }
            (None, None) if wants_vm => vm.as_ref().map(|v| ToolRef::Vm {
                os: v.os,
                image: v.image.clone(),
            }),
            (Some(_), Some(_)) => {
                self.error(
                    format!("{path}.using"),
                    "a cloud job runs in its machine's image; give it `using:` or `cloud:`, not both",
                );
                None
            }
            (None, None) => {
                self.error(
                    path,
                    "needs `using:` (a tool or environment), `platform: linux` to run a script in a virtual machine, or `cloud:` to run on a connected cloud account",
                );
                None
            }
            (Some(using), None) => match parse_tool(using) {
                Ok(t) => Some(t),
                Err(e) => {
                    self.error(format!("{path}.using"), e);
                    None
                }
            },
            (None, Some(_)) => cloud.as_ref().map(|c| ToolRef::Cloud {
                provider: c.provider.clone(),
                kind: c.kind.clone(),
            }),
        };
        if job.cloud.is_some() {
            self.cloud_limits(path, job);
        }
        if let Some(os) = vm_os(job) {
            self.vm_limits(path, job, os);
        } else if job.shell.is_some() {
            self.error(
                format!("{path}.shell"),
                "is for a `platform: linux` job's script; a job on the runner runs its script with its environment's shell",
            );
        }
        let access = self.access(path, job);
        let timeout = match &job.timeout {
            None => DEFAULT_TIMEOUT_SECS,
            Some(t) => match units::parse_duration_secs(t) {
                Some(s) if (1..=MAX_TIMEOUT_SECS).contains(&s) => s,
                Some(_) => {
                    self.error(format!("{path}.timeout"), "must be between 1s and 6h");
                    DEFAULT_TIMEOUT_SECS
                }
                None => {
                    self.error(
                        format!("{path}.timeout"),
                        format!("`{t}` is not a duration; use e.g. `90s`, `10m` or `1h`"),
                    );
                    DEFAULT_TIMEOUT_SECS
                }
            },
        };
        // A machine's `memory:` is its whole memory, operating system
        // included, so each kind has a floor of its own.
        let (default_memory, min_memory) = match vm_os(job) {
            Some(os) => (os.default_memory(), os.min_memory()),
            None => (DEFAULT_MEMORY, MIN_MEMORY),
        };
        let memory = match &job.memory {
            None => default_memory,
            Some(m) => match units::parse_bytes(m) {
                Some(b) if (min_memory..=MAX_MEMORY).contains(&b) => b,
                Some(_) => {
                    self.error(
                        format!("{path}.memory"),
                        format!(
                            "must be between {}MiB and 16GiB{}",
                            min_memory >> 20,
                            match vm_os(job) {
                                Some(VmOs::Windows) => ": Windows does not start in less than 4GiB",
                                _ => "",
                            }
                        ),
                    );
                    default_memory
                }
                None => {
                    self.error(
                        format!("{path}.memory"),
                        format!("`{m}` is not a size; use e.g. `512MiB` or `4GiB`"),
                    );
                    DEFAULT_MEMORY
                }
            },
        };
        let cpus = match job.cpus {
            Some(n) if !(1..=MAX_CPUS).contains(&n) => {
                self.error(
                    format!("{path}.cpus"),
                    format!("must be a whole number of vCPUs from 1 to {MAX_CPUS}"),
                );
                None
            }
            n => n,
        };
        let changes = match &job.changes {
            None => ChangePolicy::Ignore,
            Some(raw::Changes::Mode(m)) if m == "ignore" => ChangePolicy::Ignore,
            Some(raw::Changes::Mode(m)) if m == "fail" => ChangePolicy::Fail,
            Some(raw::Changes::Mode(m)) => {
                self.error(
                    format!("{path}.changes"),
                    format!("`{m}` is not a policy; use `ignore`, `fail` or `commit: <message>`"),
                );
                ChangePolicy::Ignore
            }
            Some(raw::Changes::Commit(c)) => {
                if c.commit.trim().is_empty() || c.commit.len() > 4096 {
                    self.error(
                        format!("{path}.changes.commit"),
                        "needs a commit message of 1 to 4096 characters",
                    );
                }
                ChangePolicy::Commit {
                    message: c.commit.clone(),
                }
            }
        };
        if !matches!(changes, ChangePolicy::Ignore) && workspace.clone.is_none() {
            self.error(
                format!("{path}.changes"),
                "a job without a clone has no repository to change",
            );
        }
        for p in &job.paths {
            if let Err(e) = glob::check_filter(p) {
                self.error(format!("{path}.paths"), e);
            }
        }
        for k in job.env.keys() {
            if !is_env_key(k) {
                self.error(
                    format!("{path}.env.{k}"),
                    "is not a valid environment variable name",
                );
            } else if k.starts_with("IWCI_") {
                self.error(
                    format!("{path}.env.{k}"),
                    "`IWCI_` variables are set by the runner",
                );
            }
        }
        let using = job.using.as_deref().unwrap_or_default();
        match (&tool, &job.args, &job.run) {
            (_, Some(_), _) if wants_vm => {
                self.error(
                    format!("{path}.args"),
                    "a job on a virtual machine takes a `run:` script, not `args:`",
                );
            }
            (_, _, None) if wants_vm => {
                self.error(
                    path,
                    "a job on a virtual machine needs a `run:` script, which runs with its `shell:`",
                );
            }
            (_, Some(_), _) if job.cloud.is_some() => {
                self.error(
                    format!("{path}.args"),
                    "a cloud job takes a `run:` script, not `args:`",
                );
            }
            (_, _, None) if job.cloud.is_some() => {
                self.error(
                    path,
                    "a cloud job needs a `run:` script, which runs with bash on its machine",
                );
            }
            (Some(t), _, None) if t.is_env() => {
                self.error(
                    path,
                    format!("`{using}` is an environment; give the job a `run:` script"),
                );
            }
            (Some(t), Some(_), _) if t.is_env() => {
                self.error(
                    format!("{path}.args"),
                    "an environment job takes a `run:` script, not `args:`",
                );
            }
            (Some(t), _, Some(_)) if !t.is_env() && !t.is_cloud() && !t.is_vm() => {
                self.error(format!("{path}.run"), format!("`{using}` is a tool; give it `args:`, or use an `env:` environment for a script"));
            }
            _ => {}
        }
        let caches = job.cache.as_ref().map(|c| c.as_slice()).unwrap_or_default();
        if caches.len() > MAX_CACHES {
            self.error(
                format!("{path}.cache"),
                format!("lists {} caches; the limit is {MAX_CACHES}", caches.len()),
            );
        }
        for (i, entry) in caches.iter().enumerate() {
            let at = format!("{path}.cache[{i}]");
            if entry.key.trim().is_empty() || entry.key.len() > 512 {
                self.error(format!("{at}.key"), "needs a key of 1 to 512 characters");
            }
            if entry.restore_keys.len() > 8
                || entry.restore_keys.iter().any(|k| k.trim().is_empty())
            {
                self.error(
                    format!("{at}.restore-keys"),
                    "takes up to 8 non-empty prefixes",
                );
            }
            if entry.paths.is_empty() || entry.paths.len() > 64 {
                self.error(format!("{at}.paths"), "needs 1 to 64 paths");
            }
            if workspace.clone.is_none() && entry.paths.iter().any(|p| !p.starts_with('/')) {
                self.error(
                    format!("{at}.paths"),
                    "a job without a clone can only cache absolute paths",
                );
            }
        }
        if job.artifacts.len() > MAX_ARTIFACT_PATHS
            || job.artifacts.iter().any(|p| p.trim().is_empty())
        {
            self.error(
                format!("{path}.artifacts"),
                format!("takes up to {MAX_ARTIFACT_PATHS} non-empty paths"),
            );
        }
        if workspace.clone.is_none() && job.artifacts.iter().any(|p| !p.starts_with('/')) {
            self.error(
                format!("{path}.artifacts"),
                "a job without a clone can only keep absolute paths",
            );
        }
        if matches!(
            job.task_cache,
            Some(raw::TaskCache::Inputs(_)) | Some(raw::TaskCache::Enabled(true))
        ) {
            let at = format!("{path}.task-cache");
            if workspace.clone.is_none() {
                self.error(
                    &at,
                    "a job without a clone has no files to key its cache on",
                );
            }
            let reads_secret = |env: &indexmap::IndexMap<String, String>| {
                env.values()
                    .any(|v| matches!(interp::secret_parts(v), Ok(Some(_))))
            };
            if reads_secret(&job.env) {
                // Its result could depend on a secret the key cannot hold.
                self.error(&at, "a job that reads secrets cannot be task-cached");
            } else if let Some(raw::Services::Map(services)) = &job.services
                && services.values().any(|s| reads_secret(&s.env))
            {
                self.error(
                    &at,
                    "a job whose services read secrets cannot be task-cached",
                );
            }
            if matches!(changes, ChangePolicy::Commit { .. }) {
                self.error(&at, "a job that commits its changes cannot be task-cached");
            }
            if !(job.connections.is_empty() && job.ssh_keys.is_empty() && job.env_from.is_empty()) {
                // As with secrets: its result could depend on what it is lent.
                self.error(
                    &at,
                    "a job that is lent connections, SSH keys or resources cannot be task-cached",
                );
            }
            if job.github_token.is_some() {
                // It exists to change something on GitHub.
                self.error(
                    &at,
                    "a job that is lent a GitHub token cannot be task-cached",
                );
            }
            if job.env_file.is_some() {
                // Its variables are read fresh for every run, from outside
                // anything the key can hold.
                self.error(&at, "a job with `env-file:` cannot be task-cached");
            }
            if job.secret_files.is_some() {
                // Its files are read fresh for every run, from outside
                // anything the key can hold, and their contents are secret.
                self.error(&at, "a job with `secret-files:` cannot be task-cached");
            }
        }
        let mut tools: Vec<ToolRef> = Vec::new();
        if !job.tools.is_empty() && tool.as_ref().is_some_and(|t| !t.is_env()) {
            self.error(
                format!("{path}.tools"),
                "puts tools on an environment's PATH, so it needs `using: env:...`",
            );
        }
        if job.tools.len() > MAX_TOOLS {
            self.error(
                format!("{path}.tools"),
                format!("lists {} tools; the limit is {MAX_TOOLS}", job.tools.len()),
            );
        }
        for text in &job.tools {
            match parse_tool(text) {
                Ok(t) if t.is_env() => self.error(
                    format!("{path}.tools"),
                    format!(
                        "`{text}` is an environment; `tools:` takes `builtin:` and `repo:` tools"
                    ),
                ),
                Ok(t) => {
                    if tools.iter().any(|o| o.name() == t.name()) {
                        self.error(
                            format!("{path}.tools"),
                            format!(
                                "lists two tools named `{}`; each becomes a command of that name",
                                t.name()
                            ),
                        );
                    }
                    tools.push(t);
                }
                Err(e) => self.error(format!("{path}.tools"), e),
            }
        }
        let services = match &job.services {
            Some(raw::Services::Map(services)) => self.services(path, services, timeout),
            _ => Vec::new(),
        };
        let downloads = job
            .downloads
            .as_ref()
            .map(|d| self.downloads(path, &d.0, job, workspace));
        JobStatic {
            tool,
            cloud,
            vm,
            access,
            tools,
            timeout,
            memory,
            cpus,
            changes,
            services,
            downloads,
        }
    }

    /// Checks `cloud:` and returns it with its literal parts checked and
    /// the others as written (each matrix entry substitutes them).
    fn cloud(&mut self, path: &str, field: &raw::CloudField) -> Option<CloudSpec> {
        let at = format!("{path}.cloud");
        let raw = match field {
            raw::CloudField::Short(text) => match text.split_once('/') {
                Some((provider, kind)) => raw::Cloud {
                    provider: Some(provider.trim().to_string()),
                    kind: Some(kind.trim().to_string()),
                    ..Default::default()
                },
                None => {
                    self.error(
                        &at,
                        format!(
                            "`{text}` is `<provider>/<kind>`, such as `gcp/build`, or `{{ provider, kind, ... }}`"
                        ),
                    );
                    return None;
                }
            },
            raw::CloudField::Full(c) => c.clone(),
        };
        let errors = self.errors.len();
        let provider = raw.provider.unwrap_or_default();
        if provider.is_empty() {
            self.error(
                format!("{at}.provider"),
                "is required: the plugin id of an opted-in connection, such as `aws` or `gcp`",
            );
        } else if !is_name(&provider) {
            self.error(
                format!("{at}.provider"),
                format!("`{provider}` is not a provider id (lowercase letters, digits, `-` and `_`, up to 64, written out rather than an expression)"),
            );
        }
        let kind = raw.kind.unwrap_or_default();
        if !CLOUD_KINDS.contains(&kind.as_str()) {
            self.error(
                format!("{at}.kind"),
                format!(
                    "is one of {}, not `{kind}`",
                    CLOUD_KINDS
                        .iter()
                        .map(|k| format!("`{k}`"))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            );
        }
        if let Some(connection) = &raw.connection
            && let Some(problem) = lent_name_problem(connection)
        {
            self.error(format!("{at}.connection"), problem);
        }
        for (field, value) in [
            ("machine", &raw.machine),
            ("image", &raw.image),
            ("region", &raw.region),
            ("gpu", &raw.gpu),
        ] {
            let Some(value) = value else { continue };
            if value.trim().is_empty()
                || value.chars().count() > 256
                || value.chars().any(char::is_control)
            {
                self.error(
                    format!("{at}.{field}"),
                    "needs 1 to 256 characters without control characters",
                );
            } else if field == "gpu" && !value.contains("${{") && !is_gpu(value) {
                self.error(
                    format!("{at}.gpu"),
                    format!(
                        "`{value}` is `<type>` or `<type>:<count>`, such as `a100` or `h100:2`"
                    ),
                );
            }
        }
        (self.errors.len() == errors).then_some(CloudSpec {
            provider,
            kind,
            connection: raw.connection,
            machine: raw.machine,
            image: raw.image,
            region: raw.region,
            gpu: raw.gpu,
        })
    }

    /// Checks `platform:` and `shell:`, and returns where a job on a
    /// virtual machine runs. `None` for a job on the runner (`wasm`, or no
    /// `platform:`), and for one whose platform has an error.
    fn platform(&mut self, path: &str, job: &raw::Job) -> Option<VmSpec> {
        let at = format!("{path}.platform");
        let (os, image) = match job.platform.as_ref()? {
            raw::PlatformField::Short(os) => (os.trim().to_string(), None),
            raw::PlatformField::Full(p) => (
                p.os.as_deref().unwrap_or_default().trim().to_string(),
                p.image.clone(),
            ),
        };
        let os = match os.as_str() {
            "wasm" => {
                if image.is_some() {
                    self.error(
                        format!("{at}.image"),
                        "a `wasm` job runs in an isolate; its `using:` is its environment",
                    );
                }
                return None;
            }
            other => {
                let at_os = if matches!(job.platform, Some(raw::PlatformField::Full(_))) {
                    format!("{at}.os")
                } else {
                    at.clone()
                };
                match VmOs::parse(other) {
                    Some(os) if os.enabled() => os,
                    Some(os) => {
                        self.error(
                            at_os,
                            format!("`{os}` machines are not available yet; use `linux`"),
                        );
                        return None;
                    }
                    None => {
                        self.error(
                            at_os,
                            format!("is `wasm` or `linux`, written out, not `{other}`"),
                        );
                        return None;
                    }
                }
            }
        };
        let image = match image {
            None => os.images()[0].to_string(),
            Some(image) if os.images().contains(&image.as_str()) => image,
            Some(image) => {
                self.error(
                    format!("{at}.image"),
                    format!(
                        "`{image}` is not a {os} image; use {}",
                        quoted_list(os.images())
                    ),
                );
                return None;
            }
        };
        let shell = match &job.shell {
            None => os.shells()[0].to_string(),
            Some(shell) if os.shells().contains(&shell.as_str()) => shell.clone(),
            Some(shell) => {
                self.error(
                    format!("{path}.shell"),
                    format!(
                        "`{shell}` is not a {os} shell; use {}",
                        quoted_list(os.shells())
                    ),
                );
                return None;
            }
        };
        Some(VmSpec { os, image, shell })
    }

    /// What a job on a virtual machine cannot have: what only means
    /// something inside an isolate on the runner, and on Windows what is
    /// written for Linux paths.
    fn vm_limits(&mut self, path: &str, job: &raw::Job, os: VmOs) {
        let mut refuse = |key: &str, why: &str| self.error(format!("{path}.{key}"), why);
        if job.deps.is_some() {
            refuse(
                "deps",
                "installs dependencies for the runner's isolates; a virtual machine's script installs its own (`pnpm install`, `go mod download`)",
            );
        }
        if !job.tools.is_empty() {
            refuse(
                "tools",
                "puts the runner's tools on an isolate's PATH; a virtual machine has its image's tools, and installs any other in its script",
            );
        }
        if matches!(&job.services, Some(raw::Services::Map(m)) if !m.is_empty()) {
            refuse(
                "services",
                "starts services in the job's isolate; on a virtual machine, start them in the script (`docker run -d`, `pg_ctl start`)",
            );
        }
        if matches!(
            job.task_cache,
            Some(raw::TaskCache::Inputs(_)) | Some(raw::TaskCache::Enabled(true))
        ) {
            refuse(
                "task-cache",
                "replays a job from the task cache, which a job on a virtual machine does not support yet",
            );
        }
        if os == VmOs::Windows {
            let linux_paths = "writes files at Linux paths (`~/.ssh`, a kubeconfig, Git's configuration), which a Windows machine does not support yet";
            if !job.connections.is_empty() {
                refuse("connections", linux_paths);
            }
            if !job.ssh_keys.is_empty() {
                refuse("ssh-keys", linux_paths);
            }
            if job.github_token.is_some() {
                refuse("github-token", linux_paths);
            }
        }
    }

    /// What a cloud job cannot have yet: everything that only means
    /// something on the runner.
    fn cloud_limits(&mut self, path: &str, job: &raw::Job) {
        let not_yet = |what: &str| format!("{what}, which a cloud job does not support yet");
        let packaged = self.generated.contains_key(&job_key(path)) || job.packages.is_some();
        let mut refuse = |key: &str, why: String| self.error(format!("{path}.{key}"), why);
        if job.deps.is_some() {
            refuse("deps", not_yet("installs dependencies on the runner"));
        }
        if !job.tools.is_empty() {
            refuse("tools", not_yet("puts runner tools on PATH"));
        }
        if job.cache.is_some() {
            refuse("cache", not_yet("keeps files in the runner's cache"));
        }
        if job.memory.is_some() {
            refuse(
                "memory",
                "sizes a job on the runner; a cloud job's size is its `cloud.machine`".into(),
            );
        }
        if job.cpus.is_some() {
            refuse(
                "cpus",
                "sizes a job on the runner; a cloud job's size is its `cloud.machine`".into(),
            );
        }
        if job.network == Some(false) {
            refuse("network", not_yet("keeps a job off the internet"));
        }
        if matches!(&job.services, Some(raw::Services::Map(m)) if !m.is_empty()) {
            refuse("services", not_yet("starts services beside the job"));
        }
        match &job.clone {
            Some(raw::Override::Disabled(false)) => refuse(
                "clone",
                "a cloud job always starts from the commit; only `clone: { depth }` can change"
                    .into(),
            ),
            Some(raw::Override::Value(c)) if c.into.is_some() || c.submodules.is_some() => {
                refuse("clone", "a cloud job takes only `clone: { depth }`".into())
            }
            _ => {}
        }
        if packaged {
            refuse("packages", not_yet("runs one job per workspace package"));
        }
        if matches!(
            job.task_cache,
            Some(raw::TaskCache::Inputs(_)) | Some(raw::TaskCache::Enabled(true))
        ) {
            refuse("task-cache", not_yet("replays a run from the task cache"));
        }
        if job.env_cache.is_some() {
            refuse("env-cache", not_yet("keeps an environment's caches"));
        }
        if job.downloads.is_some() {
            refuse("downloads", not_yet("keeps files for people to download"));
        }
        if matches!(job.changes, Some(raw::Changes::Commit(_))) {
            refuse("changes", not_yet("commits its changes"));
        }
        if job.secret_files.is_some() {
            refuse(
                "secret-files",
                "writes secret files into the runner's clone; a cloud job's machine gets the commit as an archive, with their pointers".into(),
            );
        }
    }

    /// `connections:`, `ssh-keys:`, `env-from:` and the resources the
    /// job's and its services' `env:` read, checked.
    fn access(&mut self, path: &str, job: &raw::Job) -> JobAccess {
        let mut access = JobAccess::default();
        for (key, len) in [
            ("connections", job.connections.len()),
            ("ssh-keys", job.ssh_keys.len()),
            ("env-from", job.env_from.len()),
        ] {
            if len > MAX_LENT {
                self.error(
                    format!("{path}.{key}"),
                    format!("lists {len} names; the limit is {MAX_LENT}"),
                );
            }
        }
        for c in &job.connections {
            let name = c.name();
            if let Some(problem) = lent_name_problem(name) {
                self.error(
                    format!("{path}.connections"),
                    format!("`{name}`: {problem}"),
                );
                continue;
            }
            if let Some(ns) = c.namespace()
                && !is_namespace(ns)
            {
                self.error(
                    format!("{path}.connections"),
                    format!("`{ns}` is not a Kubernetes namespace (lowercase letters, digits and `-`, up to 63)"),
                );
            }
            if access.connections.iter().any(|u| u.name == name) {
                self.error(
                    format!("{path}.connections"),
                    format!("lists `{name}` twice"),
                );
                continue;
            }
            access.connections.push(ConnectionUse {
                name: name.to_string(),
                namespace: c.namespace().map(str::to_string),
            });
        }
        for name in &job.ssh_keys {
            if let Some(problem) = lent_name_problem(name) {
                self.error(format!("{path}.ssh-keys"), format!("`{name}`: {problem}"));
            } else if access.ssh_keys.contains(name) {
                self.error(format!("{path}.ssh-keys"), format!("lists `{name}` twice"));
            } else {
                access.ssh_keys.push(name.clone());
            }
        }
        for name in &job.env_from {
            if !is_grant_name(name) {
                self.error(
                    format!("{path}.env-from"),
                    format!("`{name}` is not a resource name (letters, digits, `-` and `_`, starting with a letter or digit, up to 64)"),
                );
            } else if access.env_from.contains(name) {
                self.error(format!("{path}.env-from"), format!("lists `{name}` twice"));
            } else {
                access.env_from.push(name.clone());
            }
        }
        if let Some(permissions) = &job.github_token {
            let at = format!("{path}.github-token");
            if permissions.is_empty() {
                self.error(
                    &at,
                    "names no permission; write one, such as `contents: write`",
                );
            }
            for (permission, level) in permissions {
                if !GITHUB_TOKEN_PERMISSIONS.contains(&permission.as_str()) {
                    self.error(
                        &at,
                        format!(
                            "`{permission}` is not a permission a job's token may have; it may have {}",
                            GITHUB_TOKEN_PERMISSIONS.join(", ")
                        ),
                    );
                } else if level != "read" && level != "write" {
                    self.error(
                        &at,
                        format!("`{permission}: {level}`: a permission is `read` or `write`"),
                    );
                } else {
                    access
                        .github_token
                        .insert(permission.clone(), level.clone());
                }
            }
        }
        if let Some(file) = &job.env_file {
            access.env_file = self.env_file(&format!("{path}.env-file"), &file.entry());
        }
        if let Some(files) = &job.secret_files {
            let at = format!("{path}.secret-files");
            if files.is_empty() {
                self.error(
                    &at,
                    "names no file; list the secret files the job reads, such as `[config/prod.yaml]`",
                );
            } else if files.len() > MAX_SECRET_FILES {
                self.error(
                    &at,
                    format!(
                        "lists {} files; the limit is {MAX_SECRET_FILES}",
                        files.len()
                    ),
                );
            }
            for file in files {
                if let Some(problem) = secret_file_path_problem(file) {
                    self.error(&at, format!("`{file}`: {problem}"));
                } else if access.secret_files.contains(file) {
                    self.error(&at, format!("lists `{file}` twice"));
                } else {
                    access.secret_files.push(file.clone());
                }
            }
        }
        let services = match &job.services {
            Some(raw::Services::Map(m)) => m.values().map(|s| &s.env).collect(),
            _ => Vec::new(),
        };
        for env in std::iter::once(&job.env).chain(services) {
            for value in env.values() {
                // A malformed one is reported where the value is planned.
                if let Ok(Some(parts)) = interp::secret_parts(value) {
                    for part in parts {
                        if let interp::RawPart::Resource { name, output } = part {
                            access.resources.entry(name).or_default().insert(output);
                        }
                    }
                }
            }
        }
        access
    }

    /// `env-file:`, checked: everything in it is literal, since the app
    /// reads the file and resolves it before the run starts.
    fn env_file(&mut self, at: &str, entry: &raw::EnvFileEntry) -> Option<EnvFileUse> {
        let mut ok = true;
        if let Some(problem) = env_file_path_problem(&entry.path) {
            self.error(at, format!("`{}`: {problem}", entry.path));
            ok = false;
        }
        if let Some(env) = &entry.environment
            && !is_env_file_environment(env)
        {
            self.error(
                at,
                format!("`{env}` is not an environment name (letters, digits, `-` and `_`, starting with a letter or digit, up to 64)"),
            );
            ok = false;
        }
        if entry.vars.len() > MAX_ENV_FILE_VARS {
            self.error(
                at,
                format!(
                    "sets {} vars; the limit is {MAX_ENV_FILE_VARS}",
                    entry.vars.len()
                ),
            );
            ok = false;
        }
        for (key, value) in &entry.vars {
            if !is_env_file_var(key) {
                self.error(
                    at,
                    format!("`{key}` is not a substitution name (letters, digits and `_`, not starting with a digit, up to 64)"),
                );
                ok = false;
            } else if value.chars().count() > MAX_ENV_FILE_VAR_VALUE
                || value.chars().any(char::is_control)
                || value.contains("${{")
            {
                self.error(
                    at,
                    format!("`vars.{key}` is up to {MAX_ENV_FILE_VAR_VALUE} characters of literal text, without control characters or `${{{{ }}}}`: the app reads it before the run starts"),
                );
                ok = false;
            }
        }
        ok.then(|| EnvFileUse {
            path: entry.path.clone(),
            environment: entry.environment.clone(),
            vars: entry
                .vars
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
        })
    }

    /// Checks a job's `downloads:` and returns its retention and `when:`.
    fn downloads(
        &mut self,
        path: &str,
        downloads: &raw::Downloads,
        job: &raw::Job,
        workspace: &WorkspaceSpec,
    ) -> (u64, DownloadWhen) {
        let at = format!("{path}.downloads");
        if downloads.paths.is_empty()
            || downloads.paths.len() > MAX_DOWNLOAD_PATHS
            || downloads.paths.iter().any(|p| p.trim().is_empty())
        {
            self.error(
                format!("{at}.paths"),
                format!("needs 1 to {MAX_DOWNLOAD_PATHS} non-empty paths"),
            );
        }
        if workspace.clone.is_none() && downloads.paths.iter().any(|p| !p.starts_with('/')) {
            self.error(
                format!("{at}.paths"),
                "a job without a clone can only keep absolute paths",
            );
        }
        let retention = match &downloads.retention {
            None => DEFAULT_DOWNLOAD_RETENTION_SECS,
            Some(r) => match units::parse_duration_secs(r) {
                Some(s) if (3600..=MAX_DOWNLOAD_RETENTION_SECS).contains(&s) => s,
                Some(_) => {
                    self.error(format!("{at}.retention"), "must be between 1h and 365d");
                    DEFAULT_DOWNLOAD_RETENTION_SECS
                }
                None => {
                    self.error(
                        format!("{at}.retention"),
                        format!("`{r}` is not a duration; use e.g. `12h`, `7d` or `30d`"),
                    );
                    DEFAULT_DOWNLOAD_RETENTION_SECS
                }
            },
        };
        let when = match &downloads.when {
            None => DownloadWhen::Success,
            Some(w) => DownloadWhen::parse(w).unwrap_or_else(|| {
                self.error(
                    format!("{at}.when"),
                    format!("is `success`, `failure` or `always`, not `{w}`"),
                );
                DownloadWhen::Success
            }),
        };
        // A hit does not run the job, so it would have nothing to upload.
        if matches!(
            job.task_cache,
            Some(raw::TaskCache::Inputs(_)) | Some(raw::TaskCache::Enabled(true))
        ) {
            self.error(
                format!("{path}.task-cache"),
                "a job with `downloads:` cannot be task-cached: a hit does not run it, so it would have nothing to upload",
            );
        }
        (retention, when)
    }

    /// Checks a job's services (`workspace.services` already merged in)
    /// and returns the ones that can be planned.
    fn services(
        &mut self,
        path: &str,
        services: &indexmap::IndexMap<String, raw::Service>,
        job_timeout: u64,
    ) -> Vec<ServiceStatic> {
        if services.len() > MAX_SERVICES {
            self.error(
                format!("{path}.services"),
                format!(
                    "starts {} services; the limit is {MAX_SERVICES}",
                    services.len()
                ),
            );
        }
        let mut out = Vec::new();
        for (name, service) in services {
            let at = format!("{path}.services.{name}");
            let errors = self.errors.len();
            if !is_name(name) {
                self.error(
                    &at,
                    "service names use lowercase letters, digits, `-` and `_`, up to 64",
                );
            } else if name == "localhost" {
                self.error(&at, "`localhost` already names the job's loopback");
            }
            let tool = match parse_tool(&service.using) {
                Ok(t) => Some(t),
                Err(e) => {
                    self.error(format!("{at}.using"), e);
                    None
                }
            };
            match (&tool, &service.args, &service.run) {
                (Some(t), _, None) if t.is_env() => self.error(
                    &at,
                    format!(
                        "`{}` is an environment; give the service a `run:` script that starts it",
                        service.using
                    ),
                ),
                (Some(t), Some(_), _) if t.is_env() => self.error(
                    format!("{at}.args"),
                    "an environment service takes a `run:` script, not `args:`",
                ),
                (Some(t), _, Some(_)) if !t.is_env() => self.error(
                    format!("{at}.run"),
                    format!(
                        "`{}` is a tool; give it `args:`, or use an `env:` environment for a script",
                        service.using
                    ),
                ),
                _ => {}
            }
            for k in service.env.keys() {
                if !is_env_key(k) {
                    self.error(
                        format!("{at}.env.{k}"),
                        "is not a valid environment variable name",
                    );
                } else if k.starts_with("IWCI_") {
                    self.error(
                        format!("{at}.env.{k}"),
                        "`IWCI_` variables are set by the runner",
                    );
                }
            }
            let mut timeout = DEFAULT_READY_TIMEOUT_SECS.min(job_timeout);
            if let Some(ready) = &service.ready {
                let checks = [
                    ready.port.is_some(),
                    ready.log.is_some(),
                    ready.command.is_some(),
                ];
                if checks.iter().filter(|c| **c).count() > 1 {
                    self.error(
                        format!("{at}.ready"),
                        "give one of `port`, `log` or `command`",
                    );
                }
                if ready.port == Some(0) {
                    self.error(format!("{at}.ready.port"), "must be between 1 and 65535");
                }
                if ready.command.is_some() && tool.as_ref().is_some_and(|t| !t.is_env()) {
                    self.error(
                        format!("{at}.ready.command"),
                        "runs in the service's environment, so the service needs `using: env:...`",
                    );
                }
                if let Some(t) = &ready.timeout {
                    match units::parse_duration_secs(t) {
                        Some(s) if (1..=job_timeout).contains(&s) => timeout = s,
                        Some(_) => self.error(
                            format!("{at}.ready.timeout"),
                            "must be at least 1s and no longer than the job's timeout",
                        ),
                        None => self.error(
                            format!("{at}.ready.timeout"),
                            format!("`{t}` is not a duration; use e.g. `30s` or `2m`"),
                        ),
                    }
                }
            }
            if self.errors.len() == errors
                && let Some(tool) = tool
            {
                out.push(ServiceStatic {
                    name: name.clone(),
                    raw: service.clone(),
                    tool,
                    timeout,
                });
            }
        }
        out
    }

    /// The job's expanded entries, and whether any of them read outputs
    /// that are not known yet (`needs` is `None` while parsing).
    fn instances(
        &mut self,
        key: &str,
        job: &raw::Job,
        st: &JobStatic,
        ws_index: usize,
        workspaces: &[WorkspaceSpec],
        needs: Option<&NeedsValues>,
    ) -> (Vec<PlannedJob>, bool) {
        let path = format!("jobs.{key}");
        let package = self.generated.get(key).cloned();
        let matrix_scope = interp::Scope {
            ctx: self.ctx,
            matrix: interp::MatrixScope::None,
            needs_list: &job.needs,
            decls: self.decls,
            needs,
            deferred: std::cell::Cell::new(false),
            hash_files: std::cell::Cell::new(false),
            text: std::cell::Cell::new(interp::Text::Data),
            package: package.as_ref(),
        };
        let (entries, shape) = self.matrix(&path, job.matrix.as_ref(), &matrix_scope);
        let mut deferred = matrix_scope.deferred.get();
        let workspace = &workspaces[ws_index];
        // A package's job starts in, and resolves relative paths against,
        // its package's directory.
        let default_cwd = match (&workspace.clone, &package) {
            (Some(c), Some(p)) => format!("{}/{}", c.into, p.dir),
            (Some(c), None) => c.into.clone(),
            (None, _) => "/".to_string(),
        };

        let mut out: Vec<PlannedJob> = Vec::new();
        for entry in &entries {
            let matrix = match shape {
                Shape::None => interp::MatrixScope::None,
                Shape::Pending => interp::MatrixScope::Pending,
                Shape::List => interp::MatrixScope::List(&entry[0].1),
                Shape::Axes => interp::MatrixScope::Axes(entry),
            };
            let scope = interp::Scope {
                ctx: self.ctx,
                matrix,
                needs_list: &job.needs,
                decls: self.decls,
                needs,
                deferred: std::cell::Cell::new(false),
                hash_files: std::cell::Cell::new(false),
                text: std::cell::Cell::new(interp::Text::Data),
                package: package.as_ref(),
            };
            // Errors from this entry, gathered locally because `sub` borrows
            // them while the rest of the loop also reports.
            let local = std::cell::RefCell::new(Vec::<SpecError>::new());
            let report = |field: &str, message: String| {
                local.borrow_mut().push(SpecError {
                    path: format!("{path}.{field}"),
                    message,
                });
            };
            let sub = |field: &str, text: &str| -> String {
                match interp::substitute(text, &scope) {
                    Ok(s) => s,
                    Err(e) => {
                        report(field, e);
                        text.to_string()
                    }
                }
            };
            // Substitutes with the scope reading its text as `kind`.
            let as_text = |kind: interp::Text, f: &dyn Fn() -> String| -> String {
                scope.text.set(kind);
                let out = f();
                scope.text.set(interp::Text::Data);
                out
            };
            let values: Vec<&str> = entry.iter().map(|(_, v)| v.as_str()).collect();
            let id = if values.is_empty() {
                key.to_string()
            } else {
                format!("{key}[{}]", values.join(","))
            };
            let display_name = match (&job.name, &package) {
                (Some(n), _) => sub("name", n),
                (None, Some(p)) if values.is_empty() => format!("{} ({})", p.job, p.dir),
                (None, Some(p)) => format!("{} ({}, {})", p.job, p.dir, values.join(", ")),
                (None, None) if values.is_empty() => key.to_string(),
                (None, None) => format!("{key} ({})", values.join(", ")),
            };
            let cwd_raw = job.cwd.as_deref().map(|c| sub("cwd", c));
            // `args:`/`run:` and `env:`, for the job and for each service
            // (whose fields are under `services.<name>.`).
            let action_of =
                |at: &str, args: &Option<raw::Args>, run: &Option<String>| match (args, run) {
                    (_, Some(script)) => Action::Script {
                        script: as_text(interp::Text::Script, &|| sub(&format!("{at}run"), script)),
                    },
                    (Some(raw::Args::List(list)), None) => Action::Args {
                        args: list.iter().map(|a| sub(&format!("{at}args"), a)).collect(),
                    },
                    (Some(raw::Args::Line(line)), None) => {
                        let line =
                            as_text(interp::Text::Words, &|| sub(&format!("{at}args"), line));
                        match shell::split(&line) {
                            Ok(args) => Action::Args { args },
                            Err(e) => {
                                report(&format!("{at}args"), e);
                                Action::Args { args: Vec::new() }
                            }
                        }
                    }
                    (None, None) => Action::Args { args: Vec::new() },
                };
            let env_of = |at: &str, vars: &indexmap::IndexMap<String, String>| {
                let mut env: Vec<(String, String)> = Vec::new();
                let mut secret_env: Vec<SecretEnv> = Vec::new();
                for (k, v) in vars {
                    let field = format!("{at}env.{k}");
                    match interp::secret_parts(v) {
                        Ok(None) => env.push((k.clone(), sub(&field, v))),
                        Ok(Some(parts)) => secret_env.push(SecretEnv {
                            key: k.clone(),
                            parts: parts
                                .into_iter()
                                .map(|p| match p {
                                    interp::RawPart::Text(t) => SecretPart::Text(sub(&field, &t)),
                                    interp::RawPart::Secret(name) => SecretPart::Secret(name),
                                    interp::RawPart::Resource { name, output } => {
                                        SecretPart::Resource { name, output }
                                    }
                                })
                                .collect(),
                        }),
                        Err(e) => report(&field, e),
                    }
                }
                (env, secret_env)
            };
            let action = action_of("", &job.args, &job.run);
            let (env, secret_env) = env_of("", &job.env);
            // Each entry's own machine, image, region and GPU.
            let cloud = st.cloud.as_ref().map(|c| {
                let field = |name: &str, v: &Option<String>| {
                    v.as_ref().map(|v| sub(&format!("cloud.{name}"), v))
                };
                let gpu = field("gpu", &c.gpu);
                if let Some(g) = &gpu
                    && !is_gpu(g)
                    && !scope.deferred.get()
                {
                    report(
                        "cloud.gpu",
                        format!(
                            "`{g}` is `<type>` or `<type>:<count>`, such as `a100` or `h100:2`"
                        ),
                    );
                }
                CloudSpec {
                    provider: c.provider.clone(),
                    kind: c.kind.clone(),
                    connection: c.connection.clone(),
                    machine: field("machine", &c.machine),
                    image: field("image", &c.image),
                    region: field("region", &c.region),
                    gpu,
                }
            });
            let services: Vec<PlannedService> = st
                .services
                .iter()
                .map(|s| {
                    let at = format!("services.{}.", s.name);
                    let (env, secret_env) = env_of(&at, &s.raw.env);
                    let ready = s.raw.ready.clone().unwrap_or_default();
                    let check = if let Some(port) = ready.port {
                        ReadyCheck::Port { port }
                    } else if let Some(pattern) = &ready.log {
                        let pattern = sub(&format!("{at}ready.log"), pattern);
                        if let Err(e) = regex::RegexBuilder::new(&pattern)
                            .size_limit(1 << 20)
                            .build()
                        {
                            report(
                                &format!("{at}ready.log"),
                                format!("is not a regular expression: {e}"),
                            );
                        }
                        ReadyCheck::Log { pattern }
                    } else if let Some(script) = &ready.command {
                        ReadyCheck::Command {
                            script: as_text(interp::Text::Script, &|| {
                                sub(&format!("{at}ready.command"), script)
                            }),
                        }
                    } else {
                        ReadyCheck::Started
                    };
                    PlannedService {
                        name: s.name.clone(),
                        tool: s.tool.clone(),
                        action: action_of(&at, &s.raw.args, &s.raw.run),
                        env,
                        secret_env,
                        ready: Readiness {
                            check,
                            timeout: std::time::Duration::from_secs(s.timeout),
                        },
                    }
                })
                .collect();
            let clone_root = workspace.clone.as_ref().map(|_| default_cwd.clone());
            // A `cache:` or `artifacts:` path: substituted, then relative to
            // the clone or absolute, without `..`, and never the runner's own.
            let guest_path = |field: &str, p: &str, what: &str| -> Option<String> {
                let p = sub(field, p);
                let resolved = if p.starts_with('/') {
                    normalise_abs(&p)
                } else {
                    clone_root
                        .as_deref()
                        .and_then(|root| join_relative(root, &p))
                };
                match resolved {
                    Some(r)
                        if r == "/"
                            || r.starts_with("/iwci")
                            || r == "/dev"
                            || r.starts_with("/dev/") =>
                    {
                        report(field, format!("`{p}` is not a path a job can {what}"));
                        None
                    }
                    Some(r) => Some(r),
                    None => {
                        report(
                            field,
                            format!(
                                "`{p}` must be relative to the clone or absolute, without `..`"
                            ),
                        );
                        None
                    }
                }
            };
            let artifacts: Vec<String> = job
                .artifacts
                .iter()
                .filter_map(|p| guest_path("artifacts", p, "keep"))
                .collect();
            let download_paths: Vec<String> = job
                .downloads
                .as_ref()
                .map(|d| d.0.paths.as_slice())
                .unwrap_or_default()
                .iter()
                .filter_map(|p| guest_path("downloads", p, "download"))
                .collect();
            let caches: Vec<CacheSpec> = job
                .cache
                .as_ref()
                .map(|c| c.as_slice())
                .unwrap_or_default()
                .iter()
                .enumerate()
                .map(|(i, entry)| {
                    scope.hash_files.set(true);
                    let key = sub(&format!("cache[{i}].key"), &entry.key);
                    let restore_keys = entry
                        .restore_keys
                        .iter()
                        .map(|k| sub(&format!("cache[{i}].restore-keys"), k))
                        .collect();
                    scope.hash_files.set(false);
                    let paths = entry
                        .paths
                        .iter()
                        .filter_map(|p| guest_path(&format!("cache[{i}].paths"), p, "cache"))
                        .collect();
                    CacheSpec {
                        key,
                        restore_keys,
                        paths,
                    }
                })
                .collect();
            let task_cache = match &job.task_cache {
                None | Some(raw::TaskCache::Enabled(false)) => None,
                Some(t) => {
                    let (inputs, root_inputs, handed) = match t {
                        raw::TaskCache::Inputs(i) => (
                            i.inputs.clone(),
                            i.root_inputs.clone(),
                            i.artifacts.unwrap_or(true),
                        ),
                        _ => (Vec::new(), Vec::new(), true),
                    };
                    let prefix = package.as_ref().map(|p| format!("{}/", p.dir));
                    let mut globs = Vec::new();
                    let mut check = |field: &str, glob: String| {
                        let body = glob.strip_prefix('!').unwrap_or(&glob);
                        if body.starts_with('/') || body.split('/').any(|c| c == "..") {
                            report(
                                field,
                                format!("`{glob}` must be a glob inside the clone, without `..`"),
                            );
                        } else if let Err(e) = glob::check_filter(&glob) {
                            report(field, e);
                        } else {
                            globs.push(glob);
                        }
                    };
                    if inputs.is_empty() {
                        globs_default(&prefix, &mut check);
                    }
                    for g in &inputs {
                        let g = sub("task-cache.inputs", g);
                        let (neg, body) = match g.strip_prefix('!') {
                            Some(b) => ("!", b.to_string()),
                            None => ("", g.clone()),
                        };
                        check(
                            "task-cache.inputs",
                            format!("{neg}{}{body}", prefix.as_deref().unwrap_or("")),
                        );
                    }
                    for g in &root_inputs {
                        check("task-cache.root-inputs", sub("task-cache.root-inputs", g));
                    }
                    Some(TaskCacheSpec {
                        inputs: globs,
                        artifacts: handed,
                    })
                }
            };
            deferred |= scope.deferred.get();
            let cwd = match cwd_raw {
                None => default_cwd.clone(),
                // A path that is only known later is checked then.
                Some(_) if deferred => default_cwd.clone(),
                Some(c) => match normalise_abs(&c) {
                    Some(p) => p,
                    None => {
                        report(
                            "cwd",
                            format!("`{c}` must be an absolute path without `..`"),
                        );
                        default_cwd.clone()
                    }
                },
            };
            // Each matrix entry substitutes the same text, so a bad
            // expression would otherwise be reported once per entry.
            for e in local.into_inner() {
                if !self.errors.contains(&e) {
                    self.errors.push(e);
                }
            }
            if out.iter().any(|j| j.id == id) {
                self.error(&path, format!("expands to `{id}` more than once"));
                continue;
            }
            let matrix: BTreeMap<String, String> = entry
                .iter()
                .map(|(k, v)| {
                    (
                        if k.is_empty() {
                            "value".to_string()
                        } else {
                            k.clone()
                        },
                        v.clone(),
                    )
                })
                .collect();
            if let Some(tool) = &st.tool {
                out.push(PlannedJob {
                    id,
                    key: key.to_string(),
                    display_name,
                    matrix,
                    tool: tool.clone(),
                    action,
                    cwd,
                    env,
                    secret_env,
                    tools: st.tools.clone(),
                    workspace: ws_index,
                    changes: st.changes.clone(),
                    outputs: job.outputs.clone(),
                    timeout: std::time::Duration::from_secs(st.timeout),
                    // A cloud job takes none of the runner's memory.
                    memory_bytes: if cloud.is_some() { 0 } else { st.memory },
                    cpus: if cloud.is_some() { None } else { st.cpus },
                    caches,
                    artifacts,
                    downloads: st.downloads.map(|(retention_secs, when)| DownloadSpec {
                        paths: download_paths,
                        retention_secs,
                        when,
                    }),
                    network: job.network.unwrap_or(true),
                    env_cache: match &job.env_cache {
                        None | Some(raw::EnvCache::Enabled(true)) => EnvCachePolicy::All,
                        Some(raw::EnvCache::Enabled(false)) => EnvCachePolicy::Off,
                        Some(raw::EnvCache::Each(each)) => EnvCachePolicy::Except(
                            each.iter()
                                .filter(|(_, on)| !**on)
                                .map(|(name, _)| name.clone())
                                .collect(),
                        ),
                    },
                    package: package.clone(),
                    task_cache,
                    services,
                    cloud,
                    vm: st.vm.clone(),
                    access: st.access.clone(),
                });
            }
        }
        (out, deferred)
    }
}

/// A task cache's inputs when it names none: every file of its package, or
/// of the clone.
fn globs_default(prefix: &Option<String>, add: &mut impl FnMut(&str, String)) {
    add(
        "task-cache",
        format!("{}**", prefix.as_deref().unwrap_or("")),
    );
}

fn short(text: &str) -> String {
    let mut s: String = text.chars().take(60).collect();
    if s.len() < text.len() {
        s.push_str("...");
    }
    s
}

/// `path` normalised, if it is absolute and has no `..`.
fn normalise_abs(path: &str) -> Option<String> {
    if !path.starts_with('/') {
        return None;
    }
    let mut parts = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            p => parts.push(p),
        }
    }
    Some(format!("/{}", parts.join("/")))
}

/// `3.4`, `4.0`: digits, one dot, digits.
/// What RubyGems accepts as a gem's name.
fn is_gem_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        && name.bytes().any(|b| b.is_ascii_alphanumeric())
}

fn is_major_minor(v: &str) -> bool {
    v.split_once('.').is_some_and(|(major, minor)| {
        !major.is_empty()
            && !minor.is_empty()
            && major.bytes().all(|b| b.is_ascii_digit())
            && minor.bytes().all(|b| b.is_ascii_digit())
    })
}

fn join_relative(root: &str, rel: &str) -> Option<String> {
    if rel.starts_with('/') {
        return None;
    }
    normalise_abs(&format!("{root}/{rel}"))
}

/// The first `needs` cycle among the job keys, if there is one.
fn find_cycle(jobs: &indexmap::IndexMap<String, raw::Job>) -> Option<Vec<String>> {
    fn visit<'a>(
        key: &'a str,
        jobs: &'a indexmap::IndexMap<String, raw::Job>,
        state: &mut HashMap<&'a str, bool>,
        stack: &mut Vec<&'a str>,
    ) -> Option<Vec<String>> {
        match state.get(key) {
            Some(true) => return None,
            Some(false) => {
                let start = stack.iter().position(|k| *k == key).unwrap_or(0);
                let mut cycle: Vec<String> = stack[start..].iter().map(|s| s.to_string()).collect();
                cycle.push(key.to_string());
                return Some(cycle);
            }
            None => {}
        }
        state.insert(key, false);
        stack.push(key);
        if let Some(job) = jobs.get(key) {
            for need in &job.needs {
                if need != key
                    && jobs.contains_key(need)
                    && let Some(c) = visit(need, jobs, state, stack)
                {
                    return Some(c);
                }
            }
        }
        stack.pop();
        state.insert(key, true);
        None
    }
    let mut state = HashMap::new();
    for key in jobs.keys() {
        if let Some(c) = visit(key, jobs, &mut state, &mut Vec::new()) {
            return Some(c);
        }
    }
    None
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_platform;

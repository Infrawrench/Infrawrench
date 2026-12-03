//! Releases of `iwci` itself, which servers started with
//! `--update-channel` install by draining and re-executing
//! (`server_lifecycle.rs`).
//!
//! ```text
//! iwci version
//! iwci release-keygen [--ml-dsa-65]
//! IWCI_RELEASE_SIGNING_KEY=... [IWCI_RELEASE_ML_DSA_SIGNING_KEY=...]
//!   iwci release <binary> --version 0.3.0
//!     [--target x86_64-linux] [--channel stable] [--store <dir>] [--cache <dir>]
//! IWCI_RELEASE_PUBLIC_KEY=... [IWCI_RELEASE_ML_DSA_PUBLIC_KEY=...]
//!   iwci release-status --version 0.3.0
//!     [--target x86_64-linux] [--channel stable] [--store <dir>] [--cache <dir>]
//! ```
//!
//! A binary is uploaded once per version and target and never replaced.
//! `--channel` then signs a manifest naming it and points the channel at
//! it; publishing another target of the same version adds to that
//! manifest, carrying over only targets the release keys signed. The
//! signing keys come from the environment only.
//!
//! With `IWCI_RELEASE_ML_DSA_SIGNING_KEY` the release is also signed with
//! ML-DSA-65, beside the manifest (`lifecycle::ml_dsa_signature_key`), and
//! only targets both keys signed carry over. A variable that is empty
//! counts as unset, so the release workflow can pass a secret that does
//! not exist yet. Once a channel has an ML-DSA-65 signature, publishing to
//! it without that key is refused: the servers that require it would
//! refuse the new manifest, and the channel would stop moving.
//!
//! `release-status` reads without writing: it prints one word saying
//! whether `iwci release` with the same version, target and channel has
//! anything left to do, which is how the release workflow publishes each
//! target on its own and finishes a version that is half published.

use std::process::ExitCode;

use iwci_store::{ObjectStore, Version};
use sha2::{Digest, Sha256};

use super::Args;
use crate::server::lifecycle::{
    self, Release, ReleaseBinary, ReleaseKeys, ReleaseSigner, VERSION, binary_key, channel_key,
    ml_dsa_signature_key,
};

pub fn version(args: Args) -> Result<ExitCode, String> {
    if !args.rest().is_empty() {
        return Err("`iwci version` takes no arguments".into());
    }
    println!("{VERSION}");
    Ok(ExitCode::SUCCESS)
}

pub fn keygen(mut args: Args) -> Result<ExitCode, String> {
    let ml_dsa = args.flag("--ml-dsa-65");
    if !args.rest().is_empty() {
        return Err("`iwci release-keygen` takes only --ml-dsa-65".into());
    }
    if ml_dsa {
        let (seed, public) = lifecycle::generate_ml_dsa_keypair()?;
        println!("# Keep this one secret: `iwci release` signs with it beside the Ed25519 key.");
        println!("IWCI_RELEASE_ML_DSA_SIGNING_KEY={seed}");
        println!(
            "# Give this one to every server (`iwci serve --update-channel`) once the channel is signed with it."
        );
        println!("IWCI_RELEASE_ML_DSA_PUBLIC_KEY={public}");
        return Ok(ExitCode::SUCCESS);
    }
    let (seed, public) = lifecycle::generate_keypair()?;
    println!("# Keep this one secret: it is what `iwci release` signs with.");
    println!("IWCI_RELEASE_SIGNING_KEY={seed}");
    println!("# Give this one to every server (`iwci serve --update-channel`).");
    println!("IWCI_RELEASE_PUBLIC_KEY={public}");
    Ok(ExitCode::SUCCESS)
}

fn is_label(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// `--version`, `--target` and `--channel`, checked.
fn release_args(args: &mut Args) -> Result<(String, String, Option<String>), String> {
    let version = args
        .value("--version")?
        .ok_or("--version <version> is required")?;
    let target = args.value("--target")?.unwrap_or_else(lifecycle::target);
    let channel = args.value("--channel")?;
    for (what, value) in [("version", Some(&version)), ("target", Some(&target))]
        .into_iter()
        .chain([("channel", channel.as_ref())])
    {
        if let Some(value) = value
            && !is_label(value)
        {
            return Err(format!(
                "--{what} `{value}` must be letters, digits, `.`, `-` or `_`"
            ));
        }
    }
    Ok((version, target, channel))
}

/// An environment variable, unless it is unset or blank.
fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

pub fn release(mut args: Args) -> Result<ExitCode, String> {
    let (version, target, channel) = release_args(&mut args)?;
    // Read the keys before uploading anything, so a missing key fails early.
    let signing = match &channel {
        Some(_) => Some(ReleaseSigner {
            ed25519: lifecycle::signing_key(
                &env("IWCI_RELEASE_SIGNING_KEY")
                    .ok_or("set IWCI_RELEASE_SIGNING_KEY to sign the channel")?,
            )?,
            ml_dsa: env("IWCI_RELEASE_ML_DSA_SIGNING_KEY")
                .map(|seed| lifecycle::ml_dsa_signing_key(&seed))
                .transpose()?,
        }),
        None => None,
    };
    let cache = super::cache_dir(&mut args)?;
    let store = super::store::open(&mut args, &cache)?;
    let rest = args.rest();
    let [path] = rest.as_slice() else {
        return Err("give exactly one binary: `iwci release <binary> --version <v>`".into());
    };
    let bytes = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    publish(
        store.as_ref(),
        &version,
        &target,
        &bytes,
        channel.as_deref().zip(signing.as_ref()),
    )?;
    Ok(ExitCode::SUCCESS)
}

pub fn status(mut args: Args) -> Result<ExitCode, String> {
    let (version, target, channel) = release_args(&mut args)?;
    let verifying = match &channel {
        Some(_) => Some(release_verifying_key()?),
        None => None,
    };
    let cache = super::cache_dir(&mut args)?;
    let store = super::store::open(&mut args, &cache)?;
    if !args.rest().is_empty() {
        return Err("`iwci release-status` takes only flags".into());
    }
    let channel = channel.as_deref().zip(verifying.as_ref());
    let status = target_status(store.as_ref(), &version, &target, channel)?;
    let channel = channel.map_or("", |(c, _)| c);
    // The word on stdout for scripts, the sentence on stderr for people.
    let explanation = match &status {
        Status::Published if channel.is_empty() => format!("{target} {version} is uploaded"),
        Status::Published => format!("channel `{channel}` lists {target} {version}"),
        Status::Uploaded => {
            format!("{target} {version} is uploaded, but channel `{channel}` does not list it")
        }
        Status::Absent => format!("{target} {version} is not uploaded"),
        Status::Superseded(later) => format!(
            "channel `{channel}` is at {later}, later than {version}; publishing {version} would roll it back"
        ),
    };
    eprintln!("{explanation}");
    println!("{}", status.word());
    Ok(ExitCode::SUCCESS)
}

/// The keys `release-status` checks the channel's signatures with:
/// `IWCI_RELEASE_PUBLIC_KEY`, or the public half of
/// `IWCI_RELEASE_SIGNING_KEY` where only that is set (the release
/// workflow), and the same for ML-DSA-65 when either of its is set.
fn release_verifying_key() -> Result<ReleaseKeys, String> {
    let ed25519 = if let Some(public) = env("IWCI_RELEASE_PUBLIC_KEY") {
        lifecycle::verifying_key(&public)?
    } else if let Some(seed) = env("IWCI_RELEASE_SIGNING_KEY") {
        lifecycle::signing_key(&seed)?.verifying_key()
    } else {
        return Err("set IWCI_RELEASE_PUBLIC_KEY (or IWCI_RELEASE_SIGNING_KEY) to check the channel's signature".into());
    };
    let ml_dsa = if let Some(public) = env("IWCI_RELEASE_ML_DSA_PUBLIC_KEY") {
        Some(lifecycle::ml_dsa_public_key(&public)?)
    } else if let Some(seed) = env("IWCI_RELEASE_ML_DSA_SIGNING_KEY") {
        Some(lifecycle::ml_dsa_public_of(&lifecycle::ml_dsa_signing_key(
            &seed,
        )?))
    } else {
        None
    };
    Ok(ReleaseKeys { ed25519, ml_dsa })
}

/// Where one target of one version stands.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Status {
    /// Uploaded and, with a channel, listed by it under a valid signature
    /// for this version: `iwci release` would change nothing.
    Published,
    /// Uploaded, but the channel does not list it for this version.
    /// `iwci release` adds it if given the same bytes and refuses others.
    Uploaded,
    /// Not uploaded.
    Absent,
    /// The channel is signed for a later version. Publishing this one
    /// would move every host back to it, which only a person should do.
    Superseded(String),
}

impl Status {
    fn word(&self) -> &'static str {
        match self {
            Status::Published => "published",
            Status::Uploaded => "uploaded",
            Status::Absent => "absent",
            Status::Superseded(_) => "superseded",
        }
    }
}

/// A channel manifest as read from the store.
enum Channel {
    Missing,
    /// Present, but not signed by every release key (or not a manifest).
    Unverified,
    Verified(Release),
}

fn read_channel(
    store: &dyn ObjectStore,
    channel: &str,
    keys: &ReleaseKeys,
) -> Result<Channel, String> {
    Ok(match lifecycle::read_channel(store, channel, keys)? {
        None => Channel::Missing,
        Some(Ok(release)) => Channel::Verified(release),
        Some(Err(_)) => Channel::Unverified,
    })
}

/// Whether `a` is a later version than `b`.
fn is_later(a: &str, b: &str) -> Result<bool, String> {
    let parse = |v: &str| v.parse::<Version>().map_err(|e| e.to_string());
    Ok(parse(a)? > parse(b)?)
}

fn target_status(
    store: &dyn ObjectStore,
    version: &str,
    target: &str,
    channel: Option<(&str, &ReleaseKeys)>,
) -> Result<Status, String> {
    let uploaded = store
        .head(&binary_key(version, target))
        .map_err(|e| e.to_string())?
        .is_some();
    let Some((channel, key)) = channel else {
        return Ok(if uploaded {
            Status::Published
        } else {
            Status::Absent
        });
    };
    let release = match read_channel(store, channel, key)? {
        Channel::Verified(release) => Some(release),
        Channel::Unverified => {
            eprintln!(
                "warning: channel `{channel}` is not signed by every release key; ignoring what it lists"
            );
            None
        }
        Channel::Missing => None,
    };
    if let Some(release) = &release
        && release.version != version
        && is_later(&release.version, version)?
    {
        return Ok(Status::Superseded(release.version.clone()));
    }
    let listed = release.is_some_and(|r| r.version == version && r.targets.contains_key(target));
    Ok(match (uploaded, listed) {
        (true, true) => Status::Published,
        (true, false) => Status::Uploaded,
        (false, _) => Status::Absent,
    })
}

/// Uploads `bytes` as `version`'s binary for `target`, unless exactly these
/// bytes are already there, and with a channel, signs a manifest for
/// `version` naming it plus the version's other targets the channel already
/// lists under the release keys' signatures.
fn publish(
    store: &dyn ObjectStore,
    version: &str,
    target: &str,
    bytes: &[u8],
    channel: Option<(&str, &ReleaseSigner)>,
) -> Result<(), String> {
    // Before anything is uploaded: a channel the servers check with
    // ML-DSA-65 is not moved by a manifest they would refuse.
    if let Some((channel, signing)) = channel
        && signing.ml_dsa.is_none()
        && store
            .head(&ml_dsa_signature_key(channel))
            .map_err(|e| e.to_string())?
            .is_some()
    {
        return Err(format!(
            "channel `{channel}` is signed with ML-DSA-65 too; set IWCI_RELEASE_ML_DSA_SIGNING_KEY, or delete {} first to stop signing it so",
            ml_dsa_signature_key(channel)
        ));
    }
    let binary = ReleaseBinary {
        sha256: hex::encode(Sha256::digest(bytes)),
        size: bytes.len() as u64,
    };

    let key = binary_key(version, target);
    let created = store
        .put_if_absent(&key, bytes, "application/octet-stream")
        .map_err(|e| e.to_string())?;
    if !created {
        let existing = store
            .get(&key)
            .map_err(|e| e.to_string())?
            .unwrap_or_default();
        if hex::encode(Sha256::digest(&existing)) != binary.sha256 {
            return Err(format!(
                "{key} already holds a different binary; a released version never changes, so publish a new version"
            ));
        }
    }
    println!(
        "{} {key} ({} MiB)",
        if created { "uploaded" } else { "already had" },
        binary.size >> 20
    );

    if let Some((channel, signing)) = channel {
        // Only the same version's other targets carry over, and only from a
        // manifest the release key signed: the signature below is made
        // again over the whole manifest, so carrying over an unsigned one
        // would sign whatever a host with store credentials wrote there.
        let mut targets = match read_channel(store, channel, &signing.keys())? {
            Channel::Verified(old) if old.version == version => old.targets,
            Channel::Unverified => {
                eprintln!(
                    "warning: channel `{channel}` is not signed by every release key; replacing it"
                );
                Default::default()
            }
            _ => Default::default(),
        };
        targets.insert(target.to_string(), binary);
        let release = Release {
            version: version.to_string(),
            targets,
        };
        // The ML-DSA-65 signature first, so a server that requires it never
        // finds a manifest newer than it. One that reads the manifest just
        // before both are written and the signature just after refuses
        // that pair and reads them again at its next check.
        if let Some(ml_dsa) = &signing.ml_dsa {
            store
                .put(
                    &ml_dsa_signature_key(channel),
                    &serde_json::to_vec_pretty(&lifecycle::sign_ml_dsa(&release, ml_dsa))
                        .expect("serialisable"),
                    "application/json",
                )
                .map_err(|e| e.to_string())?;
        }
        let signed = lifecycle::sign(release, &signing.ed25519);
        store
            .put(
                &channel_key(channel),
                &serde_json::to_vec_pretty(&signed).expect("serialisable"),
                "application/json",
            )
            .map_err(|e| e.to_string())?;
        println!(
            "channel `{channel}` now points at {version} ({target} and any targets published before it)"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use iwci_store::LocalStore;

    use super::*;

    /// A local store in a fresh directory, removed on drop.
    struct TempStore(std::path::PathBuf, LocalStore);

    impl TempStore {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "iwci-release-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let store = LocalStore::new(&dir).unwrap();
            TempStore(dir, store)
        }
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn keys() -> (ReleaseSigner, ReleaseKeys) {
        let (seed, _) = lifecycle::generate_keypair().unwrap();
        let signing = ReleaseSigner {
            ed25519: lifecycle::signing_key(&seed).unwrap(),
            ml_dsa: None,
        };
        let verifying = signing.keys();
        (signing, verifying)
    }

    /// Ed25519 and ML-DSA-65.
    fn hybrid_keys() -> (ReleaseSigner, ReleaseKeys) {
        let (mut signing, _) = keys();
        let (seed, _) = lifecycle::generate_ml_dsa_keypair().unwrap();
        signing.ml_dsa = Some(lifecycle::ml_dsa_signing_key(&seed).unwrap());
        let verifying = signing.keys();
        (signing, verifying)
    }

    const X86: &str = "x86_64-linux";
    const ARM: &str = "aarch64-linux";

    #[test]
    fn each_target_is_published_on_its_own() {
        let store = TempStore::new();
        let s = &store.1;
        let (signing, verifying) = keys();
        let ch = Some(("stable", &verifying));
        let pub_ch = Some(("stable", &signing));

        assert_eq!(target_status(s, "0.3.5", X86, ch).unwrap(), Status::Absent);
        assert_eq!(target_status(s, "0.3.5", ARM, ch).unwrap(), Status::Absent);

        // The x86 half goes out and the ARM64 half never does: the version
        // is half published, and the status says which half is missing.
        publish(s, "0.3.5", X86, b"x86 build", pub_ch).unwrap();
        assert_eq!(
            target_status(s, "0.3.5", X86, ch).unwrap(),
            Status::Published
        );
        assert_eq!(target_status(s, "0.3.5", ARM, ch).unwrap(), Status::Absent);

        // Finishing it adds ARM64 and keeps x86.
        publish(s, "0.3.5", ARM, b"arm build", pub_ch).unwrap();
        for target in [X86, ARM] {
            assert_eq!(
                target_status(s, "0.3.5", target, ch).unwrap(),
                Status::Published
            );
        }
        let Channel::Verified(release) = read_channel(s, "stable", &verifying).unwrap() else {
            panic!("the channel is signed");
        };
        assert_eq!(release.version, "0.3.5");
        assert_eq!(
            release.targets.keys().collect::<Vec<_>>(),
            [&ARM.to_string(), &X86.to_string()]
        );

        // Without a channel, uploaded is all there is to it.
        assert_eq!(
            target_status(s, "0.3.5", ARM, None).unwrap(),
            Status::Published
        );
    }

    #[test]
    fn a_published_target_is_never_replaced() {
        let store = TempStore::new();
        let s = &store.1;
        let (signing, _) = keys();
        publish(s, "0.3.5", X86, b"x86 build", Some(("stable", &signing))).unwrap();
        // The same bytes again are harmless; other bytes are refused.
        publish(s, "0.3.5", X86, b"x86 build", Some(("stable", &signing))).unwrap();
        let err = publish(s, "0.3.5", X86, b"rebuilt", Some(("stable", &signing))).unwrap_err();
        assert!(err.contains("already holds a different binary"), "{err}");
        assert_eq!(
            s.get(&binary_key("0.3.5", X86)).unwrap().unwrap(),
            b"x86 build"
        );
    }

    #[test]
    fn uploaded_but_unlisted_is_not_published() {
        let store = TempStore::new();
        let s = &store.1;
        let (signing, verifying) = keys();
        // A binary that made it to the store before its channel write did.
        publish(s, "0.3.5", ARM, b"arm build", None).unwrap();
        assert_eq!(
            target_status(s, "0.3.5", ARM, Some(("stable", &verifying))).unwrap(),
            Status::Uploaded
        );
        publish(s, "0.3.5", ARM, b"arm build", Some(("stable", &signing))).unwrap();
        assert_eq!(
            target_status(s, "0.3.5", ARM, Some(("stable", &verifying))).unwrap(),
            Status::Published
        );
    }

    #[test]
    fn a_later_channel_is_never_rolled_back_by_a_status_check() {
        let store = TempStore::new();
        let s = &store.1;
        let (signing, verifying) = keys();
        let ch = Some(("stable", &verifying));
        publish(s, "0.3.6", X86, b"new", Some(("stable", &signing))).unwrap();
        assert_eq!(
            target_status(s, "0.3.5", ARM, ch).unwrap(),
            Status::Superseded("0.3.6".into())
        );
        // An earlier channel is just the previous release.
        assert_eq!(target_status(s, "0.3.7", X86, ch).unwrap(), Status::Absent);
        assert_eq!(
            target_status(s, "0.3.6-rc.1", X86, ch).unwrap(),
            Status::Superseded("0.3.6".into())
        );
    }

    #[test]
    fn an_unsigned_channel_lists_nothing_and_is_never_signed_over() {
        let store = TempStore::new();
        let s = &store.1;
        let (signing, verifying) = keys();
        let (other, _) = keys();
        // What a host with store credentials could write: a manifest for
        // the current version naming its own x86 binary.
        let forged = lifecycle::sign(
            Release {
                version: "0.3.5".into(),
                targets: [(
                    X86.to_string(),
                    ReleaseBinary {
                        sha256: "ab".repeat(32),
                        size: 1,
                    },
                )]
                .into(),
            },
            &other.ed25519,
        );
        s.put(
            &channel_key("stable"),
            &serde_json::to_vec(&forged).unwrap(),
            "application/json",
        )
        .unwrap();
        s.put(
            &binary_key("0.3.5", X86),
            b"planted",
            "application/octet-stream",
        )
        .unwrap();
        let ch = Some(("stable", &verifying));
        assert_eq!(
            target_status(s, "0.3.5", X86, ch).unwrap(),
            Status::Uploaded
        );
        // A later forged version does not block publishing either.
        let mut later = forged.clone();
        later.release.version = "9.9.9".into();
        s.put(
            &channel_key("stable"),
            &serde_json::to_vec(&later).unwrap(),
            "application/json",
        )
        .unwrap();
        assert_eq!(target_status(s, "0.3.5", ARM, ch).unwrap(), Status::Absent);

        // Publishing ARM64 signs a manifest with ARM64 alone, not the
        // forged x86 entry.
        s.put(
            &channel_key("stable"),
            &serde_json::to_vec(&forged).unwrap(),
            "application/json",
        )
        .unwrap();
        publish(s, "0.3.5", ARM, b"arm build", Some(("stable", &signing))).unwrap();
        let Channel::Verified(release) = read_channel(s, "stable", &verifying).unwrap() else {
            panic!("the channel is signed");
        };
        assert_eq!(
            release.targets.keys().collect::<Vec<_>>(),
            [&ARM.to_string()]
        );
    }

    #[test]
    fn a_hybrid_channel_is_published_and_read_with_both_signatures() {
        let store = TempStore::new();
        let s = &store.1;
        let (signing, verifying) = hybrid_keys();
        let ch = Some(("stable", &verifying));
        publish(s, "0.3.5", X86, b"x86 build", Some(("stable", &signing))).unwrap();
        publish(s, "0.3.5", ARM, b"arm build", Some(("stable", &signing))).unwrap();
        for target in [X86, ARM] {
            assert_eq!(
                target_status(s, "0.3.5", target, ch).unwrap(),
                Status::Published
            );
        }
        // The manifest is the one every server already deployed reads.
        let manifest: serde_json::Value =
            serde_json::from_slice(&s.get(&channel_key("stable")).unwrap().unwrap()).unwrap();
        assert!(manifest.get("release").is_some() && manifest.get("signature").is_some());
        assert_eq!(manifest.as_object().unwrap().len(), 2);
        // A server with the Ed25519 key alone reads it as before.
        let ed25519_only = ReleaseKeys {
            ed25519: verifying.ed25519,
            ml_dsa: None,
        };
        let Channel::Verified(release) = read_channel(s, "stable", &ed25519_only).unwrap() else {
            panic!("the Ed25519 signature is there");
        };
        assert_eq!(release.targets.len(), 2);

        // Without the ML-DSA-65 signature, a server that requires it reads
        // nothing, and the status says there is something to publish.
        s.delete(&ml_dsa_signature_key("stable")).unwrap();
        assert!(matches!(
            read_channel(s, "stable", &verifying).unwrap(),
            Channel::Unverified
        ));
        assert_eq!(
            target_status(s, "0.3.5", X86, ch).unwrap(),
            Status::Uploaded
        );
    }

    #[test]
    fn moving_to_ml_dsa_signs_again_and_never_moves_back_unasked() {
        let store = TempStore::new();
        let s = &store.1;
        let (ed25519_only, _) = keys();
        // A channel from before ML-DSA-65: x86 is published under Ed25519.
        publish(
            s,
            "0.3.5",
            X86,
            b"x86 build",
            Some(("stable", &ed25519_only)),
        )
        .unwrap();
        // The release workflow gets the ML-DSA-65 key; same Ed25519 key.
        let (seed, _) = lifecycle::generate_ml_dsa_keypair().unwrap();
        let signing = ReleaseSigner {
            ed25519: ed25519_only.ed25519,
            ml_dsa: Some(lifecycle::ml_dsa_signing_key(&seed).unwrap()),
        };
        let verifying = signing.keys();
        let ch = Some(("stable", &verifying));
        // x86 is not published as far as both keys go, so it is signed again.
        assert_eq!(
            target_status(s, "0.3.5", X86, ch).unwrap(),
            Status::Uploaded
        );
        publish(s, "0.3.5", X86, b"x86 build", Some(("stable", &signing))).unwrap();
        publish(s, "0.3.5", ARM, b"arm build", Some(("stable", &signing))).unwrap();
        for target in [X86, ARM] {
            assert_eq!(
                target_status(s, "0.3.5", target, ch).unwrap(),
                Status::Published
            );
        }
        // Publishing without the ML-DSA-65 key now is refused before
        // anything is uploaded, rather than leaving a manifest the servers
        // that require both would refuse.
        let without = ReleaseSigner {
            ed25519: signing.ed25519.clone(),
            ml_dsa: None,
        };
        let err = publish(s, "0.3.6", X86, b"next", Some(("stable", &without))).unwrap_err();
        assert!(err.contains("IWCI_RELEASE_ML_DSA_SIGNING_KEY"), "{err}");
        assert!(s.head(&binary_key("0.3.6", X86)).unwrap().is_none());
    }

    #[test]
    fn release_flags_are_checked() {
        let args = |a: &[&str]| Args(a.iter().map(|s| s.to_string()).collect());
        let (v, t, c) = release_args(&mut args(&[
            "--version",
            "0.3.5",
            "--target",
            ARM,
            "--channel",
            "stable",
        ]))
        .unwrap();
        assert_eq!(
            (v.as_str(), t.as_str(), c.as_deref()),
            ("0.3.5", ARM, Some("stable"))
        );
        assert!(release_args(&mut args(&["--version", "../x"])).is_err());
        assert!(release_args(&mut args(&["--version", "1", "--channel", ".."])).is_err());
        assert!(release_args(&mut args(&[])).is_err());
    }
}

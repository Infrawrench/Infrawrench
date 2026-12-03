//! The TLS every client of the runner speaks: rustls on aws-lc-rs, whose
//! key exchange (built with `prefer-post-quantum`, Cargo.toml) offers
//! X25519MLKEM768 first and falls back to X25519 for a server that has no
//! ML-KEM yet. What a run sends and fetches (its notices, its store, its
//! dependencies, its git fetches) is then not something a recording made
//! today can decrypt once a quantum computer breaks X25519.
//!
//! The ureq agents are each given [`provider`] (here, `iwci-store` and
//! `iwci-deps`), and reqwest under gix reads the process default, which
//! [`install_default`] sets at startup and `iwci-git` sets again before a
//! fetch. ring is not linked, so no client can fall back to it.

use std::sync::Arc;

use rustls::crypto::CryptoProvider;

/// aws-lc-rs's provider, X25519MLKEM768 first.
pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::aws_lc_rs::default_provider())
}

/// A ureq agent's TLS on [`provider`].
pub fn ureq_config() -> ureq::tls::TlsConfig {
    ureq::tls::TlsConfig::builder()
        .unversioned_rustls_crypto_provider(provider())
        .build()
}

/// Makes [`provider`] the process default, for clients that take theirs
/// from there. Fails only when one was installed already, which in this
/// process is this one.
pub fn install_default() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_exchange_offered_first_is_post_quantum() {
        let first = |p: &CryptoProvider| p.kx_groups.first().map(|g| g.name());
        assert_eq!(first(&provider()), Some(rustls::NamedGroup::X25519MLKEM768));
        // X25519 alone is still there for a server without ML-KEM.
        assert!(
            provider()
                .kx_groups
                .iter()
                .any(|g| g.name() == rustls::NamedGroup::X25519)
        );
        install_default();
        assert_eq!(
            first(CryptoProvider::get_default().expect("installed")),
            Some(rustls::NamedGroup::X25519MLKEM768)
        );
        // The agents the runner makes carry it themselves.
        let agent = crate::notify::agent();
        let theirs = agent
            .config()
            .tls_config()
            .unversioned_rustls_crypto_provider()
            .clone()
            .expect("a provider of its own");
        assert_eq!(first(&theirs), Some(rustls::NamedGroup::X25519MLKEM768));
    }
}

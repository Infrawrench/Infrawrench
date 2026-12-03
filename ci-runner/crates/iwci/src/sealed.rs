//! A run's secrets for a helper of a split run, sealed to a key only that
//! helper holds, so the store they pass through never holds them.
//!
//! The sealed secrets sit in a store every runner's credentials can read,
//! so whoever copies them today must not be able to open them once a
//! quantum computer can break X25519. The seal is therefore a hybrid of
//! X25519 and ML-KEM-768 (FIPS 203), and stays shut as long as either one
//! holds:
//!
//! - The helper makes an X25519 key and an ML-KEM-768 key for the run
//!   ([`Opener`]) and publishes both public halves, X25519's 32 bytes then
//!   ML-KEM's 1184-byte encapsulation key ([`PUBLIC_KEY_LEN`]).
//! - The runner that has the run ([`seal`]) makes an X25519 key of its own
//!   for that one message and agrees a secret with the helper's, and
//!   encapsulates a second secret to the helper's ML-KEM key.
//! - HKDF-SHA256 makes one ChaCha20-Poly1305 key of both secrets (ML-KEM's
//!   first, then X25519's, as X-Wing and SSH's `mlkem768x25519-sha256`
//!   order them), salted with everything both sides saw: the version, a
//!   label, the sender's X25519 key, the ML-KEM ciphertext and the
//!   helper's whole public key. That key seals the secrets once, so the
//!   nonce is fixed.
//!
//! The private halves of the helper's keys never leave its memory and are
//! gone once it has opened what it was sent.
//!
//! What is sent: a version byte (2), the sender's X25519 public key, the
//! ML-KEM ciphertext, then the sealed secrets and their tag. The salt is
//! also the associated data, so nothing can be moved between runs or
//! helpers. Version 1 (X25519 alone) is refused: runners only share a run
//! with runners of their own version (`adapters/split.rs`), so no runner
//! that could open one is ever asked to.

use aws_lc_rs::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{self, EphemeralPrivateKey, UnparsedPublicKey, X25519};
use aws_lc_rs::error::Unspecified;
use aws_lc_rs::hkdf::{HKDF_SHA256, Salt};
use aws_lc_rs::kem::{AlgorithmId, Ciphertext, DecapsulationKey, EncapsulationKey, ML_KEM_768};
use aws_lc_rs::rand::SystemRandom;
use zeroize::Zeroizing;

const VERSION: u8 = 2;
const LABEL: &[u8] = b"iwci split secrets";
/// An X25519 public key.
const X25519_LEN: usize = 32;
/// An ML-KEM-768 encapsulation key (FIPS 203, table 3).
const ML_KEM_KEY_LEN: usize = 1184;
/// An ML-KEM-768 ciphertext (FIPS 203, table 3).
const ML_KEM_CIPHERTEXT_LEN: usize = 1088;
/// Each shared secret, X25519's and ML-KEM's.
const SECRET_LEN: usize = 32;
/// The length of a helper's public key: X25519's, then ML-KEM-768's.
pub const PUBLIC_KEY_LEN: usize = X25519_LEN + ML_KEM_KEY_LEN;
/// What comes before the sealed secrets.
const HEADER_LEN: usize = 1 + X25519_LEN + ML_KEM_CIPHERTEXT_LEN;

/// What a helper keeps to open what it is sent: one message, once.
pub struct Opener {
    x25519: EphemeralPrivateKey,
    ml_kem: DecapsulationKey<AlgorithmId>,
    public: Vec<u8>,
}

impl std::fmt::Debug for Opener {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Opener").finish_non_exhaustive()
    }
}

impl Opener {
    pub fn new() -> Result<Self, String> {
        let failed = |_| "could not make a key".to_string();
        let x25519 =
            EphemeralPrivateKey::generate(&X25519, &SystemRandom::new()).map_err(failed)?;
        let ml_kem = DecapsulationKey::generate(&ML_KEM_768).map_err(failed)?;
        let mut public = Vec::with_capacity(PUBLIC_KEY_LEN);
        public.extend_from_slice(x25519.compute_public_key().map_err(failed)?.as_ref());
        public.extend_from_slice(
            ml_kem
                .encapsulation_key()
                .and_then(|key| key.key_bytes())
                .map_err(failed)?
                .as_ref(),
        );
        if public.len() != PUBLIC_KEY_LEN {
            return Err("could not make a key".into());
        }
        Ok(Self {
            x25519,
            ml_kem,
            public,
        })
    }

    /// The public halves, for the sender: X25519's, then ML-KEM-768's.
    pub fn public(&self) -> &[u8] {
        &self.public
    }

    /// Opens what was sealed to this key, which it uses up.
    pub fn open(self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        let bad = |_| "what was sent does not open".to_string();
        if sealed.len() < HEADER_LEN + CHACHA20_POLY1305.tag_len() || sealed[0] != VERSION {
            return Err(bad(Unspecified));
        }
        let sender = &sealed[1..1 + X25519_LEN];
        let ciphertext = &sealed[1 + X25519_LEN..HEADER_LEN];
        let ml_kem_secret = self
            .ml_kem
            .decapsulate(Ciphertext::from(ciphertext))
            .map_err(bad)?;
        let aad = associated(sender, ciphertext, &self.public);
        let key = agreement::agree_ephemeral(
            self.x25519,
            UnparsedPublicKey::new(&X25519, sender),
            Unspecified,
            |x25519_secret| message_key(ml_kem_secret.as_ref(), x25519_secret, &aad),
        )
        .map_err(bad)?;
        let mut body = sealed[HEADER_LEN..].to_vec();
        let plain = key
            .open_in_place(
                Nonce::assume_unique_for_key([0; 12]),
                Aad::from(&aad),
                &mut body,
            )
            .map_err(bad)?;
        Ok(plain.to_vec())
    }
}

/// Seals `plain` to the holder of `recipient`'s private halves.
pub fn seal(recipient: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
    if recipient.len() != PUBLIC_KEY_LEN {
        return Err("not a public key".into());
    }
    let (recipient_x25519, recipient_ml_kem) = recipient.split_at(X25519_LEN);
    let encapsulation = EncapsulationKey::new(&ML_KEM_768, recipient_ml_kem)
        .map_err(|_| "not a public key".to_string())?;
    let failed = |_| "could not seal".to_string();
    let (ciphertext, ml_kem_secret) = encapsulation.encapsulate().map_err(failed)?;
    let private = EphemeralPrivateKey::generate(&X25519, &SystemRandom::new()).map_err(failed)?;
    let sender = private.compute_public_key().map_err(failed)?;
    let sender = sender.as_ref().to_vec();
    let aad = associated(&sender, ciphertext.as_ref(), recipient);
    let key = agreement::agree_ephemeral(
        private,
        UnparsedPublicKey::new(&X25519, recipient_x25519),
        Unspecified,
        |x25519_secret| message_key(ml_kem_secret.as_ref(), x25519_secret, &aad),
    )
    .map_err(failed)?;
    let mut body = plain.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key([0; 12]),
        Aad::from(&aad),
        &mut body,
    )
    .map_err(failed)?;
    let mut out = Vec::with_capacity(HEADER_LEN + body.len());
    out.push(VERSION);
    out.extend_from_slice(&sender);
    out.extend_from_slice(ciphertext.as_ref());
    out.extend_from_slice(&body);
    Ok(out)
}

/// The version, the label, the sender's X25519 key, the ML-KEM ciphertext
/// and the helper's public key: the HKDF salt and the associated data.
fn associated(sender: &[u8], ciphertext: &[u8], recipient: &[u8]) -> Vec<u8> {
    let mut aad = vec![VERSION];
    aad.extend_from_slice(LABEL);
    aad.extend_from_slice(sender);
    aad.extend_from_slice(ciphertext);
    aad.extend_from_slice(recipient);
    aad
}

/// The message's key, from both shared secrets: whoever lacks either one
/// cannot make it.
fn message_key(
    ml_kem_secret: &[u8],
    x25519_secret: &[u8],
    associated: &[u8],
) -> Result<LessSafeKey, Unspecified> {
    if ml_kem_secret.len() != SECRET_LEN || x25519_secret.len() != SECRET_LEN {
        return Err(Unspecified);
    }
    let mut both = Zeroizing::new([0u8; 2 * SECRET_LEN]);
    both[..SECRET_LEN].copy_from_slice(ml_kem_secret);
    both[SECRET_LEN..].copy_from_slice(x25519_secret);
    let prk = Salt::new(HKDF_SHA256, associated).extract(&both[..]);
    let okm = prk.expand(&[LABEL], &CHACHA20_POLY1305)?;
    Ok(LessSafeKey::new(UnboundKey::from(okm)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_key_it_was_sealed_to_opens_it() {
        let helper = Opener::new().unwrap();
        assert_eq!(helper.public().len(), PUBLIC_KEY_LEN);
        let sealed = seal(helper.public(), b"{\"TOKEN\":\"t0k3n\"}").unwrap();
        assert!(
            !sealed.windows(5).any(|w| w == b"t0k3n"),
            "nothing in the clear"
        );
        assert_eq!(sealed[0], 2);
        assert_eq!(sealed.len(), HEADER_LEN + 17 + 16);
        let other = Opener::new().unwrap();
        assert!(other.open(&sealed).is_err());
        assert_eq!(helper.open(&sealed).unwrap(), b"{\"TOKEN\":\"t0k3n\"}");
    }

    #[test]
    fn what_was_changed_or_cut_does_not_open() {
        // One byte of each part: the version, the sender's X25519 key, the
        // ML-KEM ciphertext, the sealed secrets, the tag.
        let len = HEADER_LEN + 6 + CHACHA20_POLY1305.tag_len();
        for at in [
            0,
            1,
            X25519_LEN,
            1 + X25519_LEN,
            HEADER_LEN - 1,
            HEADER_LEN,
            len - 1,
        ] {
            let helper = Opener::new().unwrap();
            let mut sealed = seal(helper.public(), b"secret").unwrap();
            assert_eq!(sealed.len(), len);
            sealed[at] ^= 1;
            assert!(helper.open(&sealed).is_err(), "byte {at}");
        }
        let helper = Opener::new().unwrap();
        let public = helper.public().to_vec();
        let sealed = seal(&public, b"secret").unwrap();
        assert!(helper.open(&sealed[..sealed.len() - 1]).is_err());
        assert!(Opener::new().unwrap().open(&[VERSION]).is_err());
        assert!(seal(b"short", b"x").is_err());
        assert!(seal(&public[..X25519_LEN], b"x").is_err());
        // An ML-KEM key that is not one (FIPS 203's modulus check).
        let mut not_a_key = public.clone();
        not_a_key[X25519_LEN..X25519_LEN + 2].copy_from_slice(&[0xff, 0xff]);
        assert!(seal(&not_a_key, b"x").is_err());
    }

    #[test]
    fn neither_half_of_the_key_opens_it_alone() {
        // Sealed to one helper's X25519 key and another's ML-KEM key, it
        // opens for neither: each lacks one of the two secrets.
        let one = Opener::new().unwrap();
        let two = Opener::new().unwrap();
        let mut mixed = one.public()[..X25519_LEN].to_vec();
        mixed.extend_from_slice(&two.public()[X25519_LEN..]);
        let sealed = seal(&mixed, b"secret").unwrap();
        assert!(one.open(&sealed).is_err());
        assert!(two.open(&sealed).is_err());
    }

    #[test]
    fn a_first_version_seal_is_refused() {
        // Version 1 was X25519 alone: the version byte, the sender's key,
        // then the sealed secrets. Neither that nor a version 2 seal
        // relabelled as version 1 opens.
        let helper = Opener::new().unwrap();
        let mut v1 = vec![1u8];
        v1.extend_from_slice(&[7; X25519_LEN]);
        v1.extend_from_slice(&[0; 6 + 16]);
        assert!(helper.open(&v1).is_err());
        let helper = Opener::new().unwrap();
        let mut relabelled = seal(helper.public(), b"secret").unwrap();
        relabelled[0] = 1;
        assert!(helper.open(&relabelled).is_err());
    }

    #[test]
    fn each_seal_is_new() {
        let helper = Opener::new().unwrap();
        assert_ne!(
            seal(helper.public(), b"same").unwrap(),
            seal(helper.public(), b"same").unwrap()
        );
    }
}

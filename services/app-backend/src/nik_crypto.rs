use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::env;

use crate::ApiError;

type HmacSha256 = Hmac<Sha256>;

const CIPHERTEXT_PREFIX: &str = "v1:";
const NONCE_LEN: usize = 12;
const AES_SUBKEY_DOMAIN: &[u8] = b"talent-mobility:nik:aes-256-gcm:v1";
const HMAC_SUBKEY_DOMAIN: &[u8] = b"talent-mobility:nik:hmac-sha256:v1";
const DEV_FALLBACK_SEED: &[u8] = b"talent-mobility-local-dev-nik-key-do-not-use-in-production";

#[derive(Clone)]
pub(super) struct NikCrypto {
    aes_key: [u8; 32],
    hmac_key: [u8; 32],
}

impl NikCrypto {
    pub(super) fn from_env() -> Result<Self, Box<dyn std::error::Error>> {
        let is_production = env::var("DEPLOY_ENV")
            .map(|value| value.trim().eq_ignore_ascii_case("production"))
            .unwrap_or(false);
        let raw_key = env::var("NIK_ENCRYPTION_KEY")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());

        match raw_key {
            Some(value) => {
                let master = parse_master_key(&value)?;
                Ok(Self::from_master_key(&master))
            }
            None if is_production => Err(
                "NIK_ENCRYPTION_KEY must be set in production (64 hex characters or 32-byte base64url)."
                    .into(),
            ),
            None => {
                tracing::warn!(
                    "NIK_ENCRYPTION_KEY is not set; using deterministic dev/test key (never allowed in production)."
                );
                let master: [u8; 32] = Sha256::digest(DEV_FALLBACK_SEED).into();
                Ok(Self::from_master_key(&master))
            }
        }
    }

    #[cfg(test)]
    pub(super) fn for_tests() -> Self {
        let master: [u8; 32] = Sha256::digest(DEV_FALLBACK_SEED).into();
        Self::from_master_key(&master)
    }

    fn from_master_key(master: &[u8; 32]) -> Self {
        let aes_key = derive_subkey(AES_SUBKEY_DOMAIN, master);
        let hmac_key = derive_subkey(HMAC_SUBKEY_DOMAIN, master);
        Self { aes_key, hmac_key }
    }

    pub(super) fn blind_index(&self, plaintext_nik: &str) -> String {
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.hmac_key)
            .expect("HMAC-SHA256 accepts 32-byte key");
        mac.update(plaintext_nik.as_bytes());
        hex::encode(mac.finalize().into_bytes())
    }

    pub(super) fn encrypt(&self, plaintext_nik: &str) -> Result<(String, String), ApiError> {
        let cipher = Aes256Gcm::new_from_slice(&self.aes_key).map_err(|_| ApiError::Internal)?;
        let mut nonce_bytes = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, plaintext_nik.as_bytes())
            .map_err(|_| ApiError::Internal)?;
        let mut combined = Vec::with_capacity(NONCE_LEN + ciphertext.len());
        combined.extend_from_slice(&nonce_bytes);
        combined.extend_from_slice(&ciphertext);
        let encoded = format!("{CIPHERTEXT_PREFIX}{}", URL_SAFE_NO_PAD.encode(&combined));
        let blind_index = self.blind_index(plaintext_nik);
        Ok((encoded, blind_index))
    }

    pub(super) fn encrypt_optional(
        &self,
        plaintext_nik: Option<&str>,
    ) -> Result<(Option<String>, Option<String>), ApiError> {
        match plaintext_nik {
            Some(nik) if !nik.is_empty() => {
                let (encrypted, index) = self.encrypt(nik)?;
                Ok((Some(encrypted), Some(index)))
            }
            _ => Ok((None, None)),
        }
    }

    pub(super) fn decrypt(&self, stored: &str) -> Result<String, ApiError> {
        let trimmed = stored.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        let Some(payload) = trimmed.strip_prefix(CIPHERTEXT_PREFIX) else {
            return Err(ApiError::Internal);
        };
        let combined = URL_SAFE_NO_PAD
            .decode(payload)
            .map_err(|_| ApiError::Internal)?;
        if combined.len() <= NONCE_LEN {
            return Err(ApiError::Internal);
        }
        let (nonce_bytes, ciphertext) = combined.split_at(NONCE_LEN);
        let cipher = Aes256Gcm::new_from_slice(&self.aes_key).map_err(|_| ApiError::Internal)?;
        let plaintext = cipher
            .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
            .map_err(|_| ApiError::Internal)?;
        String::from_utf8(plaintext).map_err(|_| ApiError::Internal)
    }

    pub(super) fn decrypt_optional(
        &self,
        stored: Option<String>,
    ) -> Result<Option<String>, ApiError> {
        match stored {
            Some(value) if !value.trim().is_empty() => self.decrypt(&value).map(Some),
            _ => Ok(None),
        }
    }

    /// Automatically encrypts any legacy plaintext NIK rows in `applicants` on startup.
    /// Idempotent: rows already stored with the `v1:` prefix and a blind index are untouched.
    pub(super) async fn migrate_plaintext_niks(
        &self,
        pool: &PgPool,
    ) -> Result<usize, Box<dyn std::error::Error>> {
        let mut transaction = pool.begin().await?;
        let rows = sqlx::query_as::<_, (i64, String)>(
            "SELECT id, nik FROM applicants WHERE nik IS NOT NULL AND (nik NOT LIKE 'v1:%' OR nik_blind_index IS NULL) FOR UPDATE",
        )
        .fetch_all(&mut *transaction)
        .await?;

        if rows.is_empty() {
            transaction.commit().await?;
            return Ok(0);
        }

        let mut migrated = 0usize;
        for (id, stored) in rows {
            let plaintext = if stored.starts_with(CIPHERTEXT_PREFIX) {
                self.decrypt(&stored)
                    .map_err(|_| format!("Failed to decrypt NIK for applicant {id}"))?
            } else {
                stored.trim().to_owned()
            };
            if plaintext.is_empty() {
                sqlx::query(
                    "UPDATE applicants SET nik = NULL, nik_blind_index = NULL WHERE id = $1",
                )
                .bind(id)
                .execute(&mut *transaction)
                .await?;
                continue;
            }
            let (encrypted, blind_index) = if stored.starts_with(CIPHERTEXT_PREFIX) {
                (stored, self.blind_index(&plaintext))
            } else {
                self.encrypt(&plaintext)
                    .map_err(|_| format!("Failed to encrypt NIK for applicant {id}"))?
            };
            sqlx::query("UPDATE applicants SET nik = $1, nik_blind_index = $2 WHERE id = $3")
                .bind(encrypted)
                .bind(blind_index)
                .bind(id)
                .execute(&mut *transaction)
                .await?;
            migrated += 1;
        }

        transaction.commit().await?;
        if migrated > 0 {
            tracing::info!(
                count = migrated,
                "Encrypted legacy plaintext NIK records with AES-256-GCM + HMAC blind index."
            );
        }
        Ok(migrated)
    }
}

fn derive_subkey(domain: &[u8], master: &[u8; 32]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(domain);
    hasher.update(master);
    hasher.finalize().into()
}

fn parse_master_key(raw: &str) -> Result<[u8; 32], Box<dyn std::error::Error>> {
    if raw.len() == 64 && raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        let bytes = hex::decode(raw)?;
        let array: [u8; 32] = bytes
            .try_into()
            .map_err(|_| "NIK_ENCRYPTION_KEY must decode to exactly 32 bytes.")?;
        return Ok(array);
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(raw.trim_end_matches('='))
        .map_err(|_| "NIK_ENCRYPTION_KEY must be 64 hex characters or 32-byte base64url.")?;
    let array: [u8; 32] = decoded
        .try_into()
        .map_err(|_| "NIK_ENCRYPTION_KEY must decode to exactly 32 bytes.")?;
    Ok(array)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypt_decrypt_roundtrip_and_randomized_nonce() {
        let crypto = NikCrypto::for_tests();
        let nik = "3578011508950002";

        let (ct1, idx1) = crypto.encrypt(nik).unwrap();
        let (ct2, idx2) = crypto.encrypt(nik).unwrap();

        assert!(ct1.starts_with("v1:"));
        assert_ne!(
            ct1, ct2,
            "AES-GCM must use a fresh random nonce per encryption"
        );
        assert_eq!(
            idx1, idx2,
            "HMAC blind index must be deterministic for exact lookup"
        );
        assert_eq!(idx1.len(), 64);
        assert_eq!(crypto.decrypt(&ct1).unwrap(), nik);
        assert_eq!(crypto.decrypt(&ct2).unwrap(), nik);
    }

    #[test]
    fn rejects_tampered_ciphertext_and_wrong_key() {
        let crypto = NikCrypto::for_tests();
        let (ct, _) = crypto.encrypt("3578015205940001").unwrap();

        let mut tampered = ct.clone();
        let last = tampered.pop().unwrap();
        tampered.push(if last == 'A' { 'B' } else { 'A' });
        assert!(crypto.decrypt(&tampered).is_err());

        let other_master = [0x42u8; 32];
        let other_crypto = NikCrypto::from_master_key(&other_master);
        assert!(other_crypto.decrypt(&ct).is_err());
        assert_ne!(
            crypto.blind_index("3578015205940001"),
            other_crypto.blind_index("3578015205940001")
        );
    }

    #[test]
    fn parses_hex_and_base64url_master_keys() {
        let hex_key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert!(parse_master_key(hex_key).is_ok());

        let b64_key = URL_SAFE_NO_PAD.encode([7u8; 32]);
        assert!(parse_master_key(&b64_key).is_ok());

        assert!(parse_master_key("too-short").is_err());
        assert!(parse_master_key("zzzz").is_err());
    }
}

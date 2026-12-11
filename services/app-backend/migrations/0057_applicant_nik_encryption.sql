-- Add HMAC-SHA256 blind index for encrypted NIK uniqueness & exact lookup.
-- Plaintext NIK values are automatically encrypted on app startup by NikCrypto::migrate_plaintext_niks.

ALTER TABLE applicants
    ADD COLUMN IF NOT EXISTS nik_blind_index TEXT;

DROP INDEX IF EXISTS applicants_nik_unique;

CREATE UNIQUE INDEX IF NOT EXISTS applicants_nik_blind_index_unique
    ON applicants (nik_blind_index)
    WHERE nik_blind_index IS NOT NULL;

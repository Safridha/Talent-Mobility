ALTER TABLE applicants
    ADD COLUMN IF NOT EXISTS nik TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS applicants_nik_unique
    ON applicants (nik)
    WHERE nik IS NOT NULL;

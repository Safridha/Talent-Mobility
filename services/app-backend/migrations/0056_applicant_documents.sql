-- Move applicant CV / portfolio documents to profile-level storage (single source of truth per applicant).
-- Existing application_documents are migrated and deduplicated per (applicant_id, file_name, file_size).

CREATE TABLE applicant_documents (
    id BIGSERIAL PRIMARY KEY,
    applicant_id BIGINT NOT NULL REFERENCES applicants(id) ON DELETE CASCADE,
    document_type TEXT NOT NULL CHECK (document_type IN ('cv', 'cover_letter', 'certificate', 'supporting_document')),
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/pdf',
    file_size INTEGER NOT NULL,
    content BYTEA,
    storage_path TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX applicant_documents_applicant_idx
    ON applicant_documents (applicant_id, created_at, id);

CREATE OR REPLACE FUNCTION queue_stored_file_deletion() RETURNS trigger AS $$
DECLARE
    old_path TEXT;
    new_path TEXT;
BEGIN
    IF TG_TABLE_NAME IN ('application_documents', 'applicant_documents') THEN
        old_path := OLD.storage_path;
        new_path := CASE WHEN TG_OP = 'UPDATE' THEN NEW.storage_path END;
    ELSE
        old_path := OLD.profile_photo_path;
        new_path := CASE WHEN TG_OP = 'UPDATE' THEN NEW.profile_photo_path END;
    END IF;
    IF old_path IS NOT NULL AND old_path IS DISTINCT FROM new_path THEN
        INSERT INTO stored_file_deletions (storage_path) VALUES (old_path) ON CONFLICT DO NOTHING;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER applicant_documents_queue_file_deletion
    AFTER DELETE OR UPDATE OF storage_path ON applicant_documents
    FOR EACH ROW EXECUTE FUNCTION queue_stored_file_deletion();

WITH ranked AS (
    SELECT
        a.applicant_id,
        d.document_type,
        d.file_name,
        d.content_type,
        d.file_size,
        d.content,
        d.storage_path,
        d.created_at,
        ROW_NUMBER() OVER (
            PARTITION BY a.applicant_id, d.file_name, d.file_size
            ORDER BY CASE WHEN d.document_type = 'cv' THEN 0 ELSE 1 END, d.created_at, d.id
        ) AS rn
    FROM application_documents d
    JOIN applications a ON a.id = d.application_id
)
INSERT INTO applicant_documents (
    applicant_id,
    document_type,
    file_name,
    content_type,
    file_size,
    content,
    storage_path,
    created_at
)
SELECT
    applicant_id,
    document_type,
    file_name,
    content_type,
    file_size,
    content,
    storage_path,
    created_at
FROM ranked
WHERE rn = 1;

DELETE FROM application_documents;

-- Keep files that were transferred to applicant_documents; only duplicate copies remain queued for cleanup.
DELETE FROM stored_file_deletions
WHERE storage_path IN (
    SELECT storage_path FROM applicant_documents WHERE storage_path IS NOT NULL
);

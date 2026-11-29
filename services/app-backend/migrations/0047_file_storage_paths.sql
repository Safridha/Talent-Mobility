-- Uploaded files move from database columns to files on disk (FILE_STORAGE_DIR).
-- Additive and backward compatible: existing rows keep their bytes in the database until
-- `app-backend files-migrate` copies them to disk, and readers fall back to the database
-- whenever a row has no storage path yet. Nothing is dropped or rewritten here.

ALTER TABLE application_documents
    ADD COLUMN storage_path TEXT,
    ALTER COLUMN content DROP NOT NULL,
    ADD CONSTRAINT application_documents_content_or_path_check
        CHECK (content IS NOT NULL OR storage_path IS NOT NULL);
-- The existing CHECK (octet_length(content) = file_size) still applies when content is present.

CREATE UNIQUE INDEX application_documents_storage_path_key
    ON application_documents (storage_path) WHERE storage_path IS NOT NULL;

ALTER TABLE applicants
    ADD COLUMN profile_photo_path TEXT,
    DROP CONSTRAINT applicants_profile_photo_pair_check,
    ADD CONSTRAINT applicants_profile_photo_pair_check
        CHECK ((profile_photo IS NULL AND profile_photo_path IS NULL) = (profile_photo_content_type IS NULL));

ALTER TABLE admins
    ADD COLUMN profile_photo_path TEXT,
    DROP CONSTRAINT admins_profile_photo_pair_check,
    ADD CONSTRAINT admins_profile_photo_pair_check
        CHECK ((profile_photo IS NULL AND profile_photo_path IS NULL) = (profile_photo_content_type IS NULL));

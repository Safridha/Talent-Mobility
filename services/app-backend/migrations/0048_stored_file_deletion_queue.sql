-- Transactional outbox for file deletion: whenever a row that points to a stored file is deleted (also by
-- ON DELETE CASCADE) or stops pointing to it, the path is queued in the SAME transaction. A background
-- worker deletes the file afterwards and removes the queue row. A crash between the two only delays the
-- deletion; it can never lose it, so files cannot be orphaned by any delete path.

CREATE TABLE stored_file_deletions (
    storage_path TEXT PRIMARY KEY,
    queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE FUNCTION queue_stored_file_deletion() RETURNS trigger AS $$
DECLARE
    old_path TEXT;
    new_path TEXT;
BEGIN
    IF TG_TABLE_NAME = 'application_documents' THEN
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

CREATE TRIGGER application_documents_queue_file_deletion
    AFTER DELETE OR UPDATE OF storage_path ON application_documents
    FOR EACH ROW EXECUTE FUNCTION queue_stored_file_deletion();

CREATE TRIGGER applicants_queue_file_deletion
    AFTER DELETE OR UPDATE OF profile_photo_path ON applicants
    FOR EACH ROW EXECUTE FUNCTION queue_stored_file_deletion();

CREATE TRIGGER admins_queue_file_deletion
    AFTER DELETE OR UPDATE OF profile_photo_path ON admins
    FOR EACH ROW EXECUTE FUNCTION queue_stored_file_deletion();

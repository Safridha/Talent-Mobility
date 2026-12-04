ALTER TABLE admins
    ALTER COLUMN email DROP NOT NULL;

ALTER TABLE admins
    DROP CONSTRAINT IF EXISTS admins_email_lowercase_check;

ALTER TABLE admins
    ADD CONSTRAINT admins_email_lowercase_check
    CHECK (email IS NULL OR email = lower(email)) NOT VALID;

ALTER TABLE admin_audit_events
    ALTER COLUMN actor_email DROP NOT NULL;

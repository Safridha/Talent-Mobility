ALTER TABLE application_batches
    ADD COLUMN announcement_start DATE,
    ADD COLUMN announcement_end DATE,
    ADD CONSTRAINT application_batches_announcement_dates_check CHECK (
        (announcement_start IS NULL AND announcement_end IS NULL)
        OR (announcement_start IS NOT NULL AND announcement_end IS NOT NULL
            AND interview_end < announcement_start AND announcement_start <= announcement_end)
    );

ALTER TABLE applications
    ADD COLUMN chosen_at TIMESTAMPTZ,
    ADD CONSTRAINT applications_choice_requires_acceptance_check
        CHECK (chosen_at IS NULL OR (batch_id IS NOT NULL AND status = 'accepted'));

CREATE UNIQUE INDEX applications_one_choice_per_batch
    ON applications (applicant_id, batch_id) WHERE chosen_at IS NOT NULL;

ALTER TABLE application_status_notifications
    ADD COLUMN kind TEXT NOT NULL DEFAULT 'status' CHECK (kind IN ('status', 'comment', 'choice_reminder')),
    ADD COLUMN author_name TEXT,
    ADD COLUMN dismissed_at TIMESTAMPTZ,
    ADD COLUMN reminder_batch_id BIGINT REFERENCES application_batches(id) ON DELETE CASCADE,
    ADD COLUMN push_attempted_at TIMESTAMPTZ,
    ADD CONSTRAINT application_notifications_reminder_batch_check
        CHECK ((kind = 'choice_reminder') = (reminder_batch_id IS NOT NULL));

CREATE INDEX application_notifications_application_created_idx
    ON application_status_notifications (application_id, created_at, id);
CREATE UNIQUE INDEX application_notifications_one_choice_reminder
    ON application_status_notifications (applicant_id, reminder_batch_id) WHERE kind = 'choice_reminder';

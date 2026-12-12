CREATE TABLE email_blast_settings (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    automation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    statuses JSONB NOT NULL DEFAULT '["interview"]',
    subject TEXT NOT NULL DEFAULT 'Pembaruan lamaran Talent Mobility',
    message TEXT NOT NULL DEFAULT 'Ada pembaruan pada lamaran Anda. Silakan periksa informasi berikut dan ikuti petunjuk yang diberikan.',
    updated_by BIGINT REFERENCES admins(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO email_blast_settings (id) VALUES (TRUE);

CREATE TABLE email_blast_campaigns (
    id TEXT PRIMARY KEY,
    audience TEXT NOT NULL CHECK (audience IN ('missing_nik', 'all')),
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    scheduled_at TIMESTAMPTZ,
    created_by BIGINT REFERENCES admins(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE email_outbox (
    id BIGSERIAL PRIMARY KEY,
    provider_key UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    campaign_id TEXT REFERENCES email_blast_campaigns(id) ON DELETE SET NULL,
    event_id BIGINT UNIQUE REFERENCES application_status_notifications(id) ON DELETE SET NULL,
    applicant_id BIGINT REFERENCES applicants(id) ON DELETE SET NULL,
    application_id BIGINT REFERENCES applications(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('missing_nik', 'all', 'status')),
    recipient TEXT NOT NULL,
    recipient_name TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
    payload JSONB,
    attempts INTEGER NOT NULL DEFAULT 0,
    first_attempt_at TIMESTAMPTZ,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    provider_id TEXT,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    UNIQUE (campaign_id, applicant_id)
);
CREATE INDEX email_outbox_pending ON email_outbox (next_attempt_at, id) WHERE status IN ('pending', 'sending');
CREATE INDEX email_outbox_applicant ON email_outbox (applicant_id, created_at DESC);

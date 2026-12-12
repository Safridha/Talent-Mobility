use super::*;
use sqlx::{Postgres, Transaction};
use std::{collections::BTreeSet, time::Duration};

const RESEND_ENDPOINT: &str = "https://api.resend.com/emails";

struct MailConfig {
    key: String,
    from: String,
    reply_to: Option<String>,
    public_url: String,
}

impl MailConfig {
    fn from_env() -> Option<Self> {
        let key = env::var("RESEND_API_KEY").ok()?.trim().to_owned();
        let from = env::var("RESEND_FROM_EMAIL").ok()?.trim().to_owned();
        let address = from
            .rsplit_once('<')
            .map_or(from.as_str(), |(_, v)| v.trim_end_matches('>'));
        let public_url = env::var("APP_PUBLIC_URL").ok()?;
        let url = url::Url::parse(&public_url).ok()?;
        let reply_to = env::var("RESEND_REPLY_TO")
            .ok()
            .filter(|s| !s.trim().is_empty());
        if key.is_empty()
            || !is_valid_email(address)
            || from.contains(['\r', '\n'])
            || !matches!(url.scheme(), "https" | "http")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || reply_to.as_ref().is_some_and(|s| !is_valid_email(s))
        {
            return None;
        }
        Some(Self {
            key,
            from,
            reply_to,
            public_url: url.origin().ascii_serialization(),
        })
    }
}

fn sending_enabled() -> bool {
    env::var("RESEND_ENABLED").is_ok_and(|v| v == "true")
}

#[derive(Deserialize, Serialize, FromRow)]
pub(super) struct BlastSettings {
    automation_enabled: bool,
    statuses: SqlJson<Vec<String>>,
    subject: String,
    message: String,
}

fn validate_message(subject: &str, message: &str) -> Result<(), ApiError> {
    if subject.trim().is_empty()
        || subject.chars().count() > 200
        || subject.contains(['\n', '\r'])
        || message.trim().is_empty()
        || message.chars().count() > 10000
    {
        return Err(ApiError::BadRequest(
            "Isi subjek (maks. 200 karakter, satu baris) dan pesan (maks. 10.000 karakter).",
        ));
    }
    Ok(())
}

pub(super) async fn get_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    authorized_super_admin(&state.pool, &headers).await?;
    let settings = sqlx::query_as::<_, BlastSettings>(
        "SELECT automation_enabled, statuses, subject, message FROM email_blast_settings WHERE id",
    )
    .fetch_one(&state.pool)
    .await
    .map_err(internal_error)?;
    let config = MailConfig::from_env();
    Ok(Json(json!({ "settings": settings, "service": {
        "configured": config.is_some(), "enabled": sending_enabled(),
        "from": config.as_ref().map(|c| &c.from), "reply_to": config.as_ref().and_then(|c| c.reply_to.as_ref()),
        "public_url": config.as_ref().map(|c| &c.public_url)
    }})))
}

pub(super) async fn save_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(settings): Json<BlastSettings>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_super_admin(&state.pool, &headers).await?;
    validate_message(&settings.subject, &settings.message)?;
    let statuses: BTreeSet<_> = settings.statuses.iter().collect();
    if statuses.len() != settings.statuses.len()
        || statuses.iter().any(|s| {
            !matches!(
                s.as_str(),
                "screening" | "interview" | "accepted" | "rejected"
            )
        })
        || (settings.automation_enabled && statuses.is_empty())
    {
        return Err(ApiError::BadRequest(
            "Pilih tahap seleksi yang valid untuk email otomatis.",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(internal_error)?;
    sqlx::query("UPDATE email_blast_settings SET automation_enabled = $1, statuses = $2, subject = $3, message = $4, updated_by = $5, updated_at = NOW() WHERE id")
        .bind(settings.automation_enabled).bind(&settings.statuses).bind(settings.subject.trim()).bind(settings.message.trim()).bind(admin.id)
        .execute(&mut *tx).await.map_err(internal_error)?;
    record_admin_audit(
        &mut tx,
        admin.id,
        "update",
        "email_blast",
        "settings",
        json!({ "enabled": settings.automation_enabled, "statuses": settings.statuses }),
    )
    .await
    .map_err(internal_error)?;
    tx.commit().await.map_err(internal_error)?;
    Ok(Json(
        json!({ "message": "Pengaturan email otomatis disimpan." }),
    ))
}

#[derive(Deserialize)]
pub(super) struct RecipientQuery {
    audience: Option<String>,
    search: Option<String>,
    page: Option<i64>,
}

fn validate_audience(audience: &str) -> Result<(), ApiError> {
    if !matches!(audience, "missing_nik" | "all") {
        return Err(ApiError::BadRequest("Filter penerima tidak valid."));
    }
    Ok(())
}

#[derive(Serialize, FromRow)]
struct Recipient {
    id: i64,
    name: String,
    email: String,
    employee_number: Option<String>,
    division: Option<String>,
    department: Option<String>,
    last_sent_at: Option<String>,
}

pub(super) async fn recipients(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<RecipientQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    authorized_super_admin(&state.pool, &headers).await?;
    let audience = query.audience.as_deref().unwrap_or("missing_nik");
    validate_audience(audience)?;
    let search = query.search.unwrap_or_default();
    let filter = "a.is_active AND ($1 = 'all' OR NULLIF(BTRIM(a.nik), '') IS NULL) AND ($2 = '' OR STRPOS(LOWER(CONCAT_WS(' ', a.name, a.email, a.employee_number)), LOWER($2)) > 0)";
    let total: i64 =
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM applicants a WHERE {filter}"))
            .bind(audience)
            .bind(search.trim())
            .fetch_one(&state.pool)
            .await
            .map_err(internal_error)?;
    let page = query.page.unwrap_or(1).clamp(1, ((total + 49) / 50).max(1));
    let data = sqlx::query_as::<_, Recipient>(&format!("SELECT a.id, a.name, COALESCE(a.email, '') AS email, a.employee_number, d.name AS division, dep.name AS department, (SELECT MAX(o.sent_at)::text FROM email_outbox o WHERE o.applicant_id = a.id AND o.kind = $1 AND o.status = 'sent') AS last_sent_at FROM applicants a LEFT JOIN divisions d ON d.id = a.division_id LEFT JOIN departments dep ON dep.id = a.department_id WHERE {filter} ORDER BY a.name, a.id LIMIT 50 OFFSET $3"))
        .bind(audience).bind(search.trim()).bind((page - 1) * 50).fetch_all(&state.pool).await.map_err(internal_error)?;
    Ok(Json(
        json!({ "data": data, "total": total, "page": page, "page_size": 50 }),
    ))
}

#[derive(Deserialize, Serialize)]
pub(super) struct BlastRequest {
    audience: String,
    applicant_ids: Vec<i64>,
    subject: String,
    message: String,
    scheduled_at_wib: Option<String>,
}

fn validate_schedule(value: &str) -> Result<(), ApiError> {
    let valid = value.is_ascii()
        && value.len() == 16
        && value.as_bytes()[10] == b'T'
        && value.as_bytes()[13] == b':'
        && value[11..13].bytes().all(|b| b.is_ascii_digit())
        && value[14..16].bytes().all(|b| b.is_ascii_digit())
        && batches::parse_date(&value[..10]).is_ok()
        && value[11..13].parse::<u8>().is_ok_and(|v| v < 24)
        && value[14..16].parse::<u8>().is_ok_and(|v| v < 60);
    if !valid {
        return Err(ApiError::BadRequest(
            "Jadwal harus berupa tanggal dan jam WIB yang valid.",
        ));
    }
    Ok(())
}

pub(super) async fn create_campaign(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<BlastRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_super_admin(&state.pool, &headers).await?;
    if MailConfig::from_env().is_none() || !sending_enabled() {
        return Err(ApiError::Unavailable(
            "Lengkapi konfigurasi Resend dan aktifkan pengiriman di server terlebih dahulu.",
        ));
    }
    validate_audience(&request.audience)?;
    validate_message(&request.subject, &request.message)?;
    if let Some(schedule) = &request.scheduled_at_wib {
        validate_schedule(schedule)?;
    }
    let ids: BTreeSet<i64> = request.applicant_ids.iter().copied().collect();
    if ids.is_empty() || ids.len() > 500 || ids.iter().any(|id| *id <= 0) {
        return Err(ApiError::BadRequest("Pilih 1–500 penerima."));
    }
    let key = read_idempotency_key(&headers)?.ok_or(ApiError::BadRequest(
        "Idempotency-Key wajib untuk mengirim blast.",
    ))?;
    let scope = format!("email-blast:{}", admin.id);
    let fingerprint =
        request_fingerprint(&[&serde_json::to_vec(&request).map_err(internal_error)?]);
    let mut tx = state.pool.begin().await.map_err(internal_error)?;
    if let Claim::Replay(response) =
        claim_idempotency_key(&mut tx, &scope, &key, &fingerprint).await?
    {
        return Ok(Json(response));
    }
    if let Some(schedule) = &request.scheduled_at_wib {
        let future: bool =
            sqlx::query_scalar("SELECT ($1::text::timestamp AT TIME ZONE 'Asia/Jakarta') > NOW()")
                .bind(schedule)
                .fetch_one(&mut *tx)
                .await
                .map_err(internal_error)?;
        if !future {
            return Err(ApiError::BadRequest(
                "Pilih tanggal dan jam WIB yang belum berlalu.",
            ));
        }
    }
    // Lock recipients until the snapshot is committed; the worker rechecks eligibility before sending.
    let recipients = sqlx::query_as::<_, (i64, String, String, bool)>("SELECT id, name, COALESCE(email, ''), (is_active AND ($2 = 'all' OR NULLIF(BTRIM(nik), '') IS NULL)) FROM applicants WHERE id = ANY($1) ORDER BY id FOR SHARE")
        .bind(ids.iter().copied().collect::<Vec<_>>()).bind(&request.audience).fetch_all(&mut *tx).await.map_err(internal_error)?;
    let campaign_id = Ulid::new().to_string();
    let eligible: Vec<_> = recipients
        .into_iter()
        .filter(|(_, _, email, eligible)| *eligible && is_valid_email(email))
        .collect();
    if eligible.is_empty() {
        return Err(ApiError::BadRequest("Tidak ada penerima yang masih sesuai filter dan memiliki email valid. Muat ulang daftar."));
    }
    sqlx::query("INSERT INTO email_blast_campaigns (id, audience, subject, message, created_by, scheduled_at) VALUES ($1, $2, $3, $4, $5, $6::text::timestamp AT TIME ZONE 'Asia/Jakarta')")
        .bind(&campaign_id).bind(&request.audience).bind(request.subject.trim()).bind(request.message.trim()).bind(admin.id).bind(&request.scheduled_at_wib).execute(&mut *tx).await.map_err(internal_error)?;
    for (id, name, email, _) in &eligible {
        sqlx::query("INSERT INTO email_outbox (campaign_id, applicant_id, kind, recipient, recipient_name, subject, message, next_attempt_at) VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::text::timestamp AT TIME ZONE 'Asia/Jakarta', NOW()))")
            .bind(&campaign_id).bind(id).bind(&request.audience).bind(email).bind(name).bind(request.subject.trim()).bind(request.message.trim()).bind(&request.scheduled_at_wib).execute(&mut *tx).await.map_err(internal_error)?;
    }
    let response = json!({ "message": "Blast masuk antrean pengiriman.", "campaign_id": campaign_id, "queued": eligible.len(), "skipped": ids.len() - eligible.len() });
    record_admin_audit(
        &mut tx,
        admin.id,
        "create",
        "email_campaign",
        &campaign_id,
        response.clone(),
    )
    .await
    .map_err(internal_error)?;
    complete_idempotency_key(&mut tx, &scope, &key, &response).await?;
    tx.commit().await.map_err(internal_error)?;
    Ok(Json(response))
}

fn status_label(status: &str) -> &str {
    match status {
        "submitted" => "Dikirim",
        "screening" => "Seleksi administrasi",
        "interview" => "Wawancara",
        "accepted" => "Diterima",
        "rejected" => "Tidak lolos",
        _ => status,
    }
}

pub(super) async fn enqueue_status(
    tx: &mut Transaction<'_, Postgres>,
    event: &ApplicationReviewEvent,
    application_id: i64,
    applicant_id: i64,
    target: &str,
) -> Result<(), ApiError> {
    if event.kind != "status" || event.previous_status == event.new_status {
        return Ok(());
    }
    let settings = sqlx::query_as::<_, BlastSettings>(
        "SELECT automation_enabled, statuses, subject, message FROM email_blast_settings WHERE id",
    )
    .fetch_one(&mut **tx)
    .await
    .map_err(internal_error)?;
    if !settings.automation_enabled || !settings.statuses.contains(&event.new_status) {
        return Ok(());
    }
    // Mandatory factual section cannot be removed by editing the configurable introduction.
    // The admin's name is intentionally excluded from outgoing email.
    let message = format!(
        "{}\n\nUnit tujuan: {}\nPerubahan status: {} → {}\n\nCatatan untuk pelamar:\n{}",
        settings.message,
        target,
        status_label(&event.previous_status),
        status_label(&event.new_status),
        event
            .reason
            .as_deref()
            .unwrap_or("Tidak ada catatan tambahan.")
    );
    sqlx::query("INSERT INTO email_outbox (event_id, applicant_id, application_id, kind, recipient, recipient_name, subject, message, status, last_error) SELECT $1, id, $2, 'status', COALESCE(email, ''), name, $3, $4, CASE WHEN is_active AND NULLIF(BTRIM(email), '') IS NOT NULL THEN 'pending' ELSE 'skipped' END, CASE WHEN NOT is_active OR NULLIF(BTRIM(email), '') IS NULL THEN 'Akun tidak aktif atau belum memiliki email.' END FROM applicants WHERE id = $5 ON CONFLICT (event_id) DO NOTHING")
        .bind(event.id).bind(application_id).bind(&settings.subject).bind(message).bind(applicant_id).execute(&mut **tx).await.map_err(internal_error)?;
    Ok(())
}

pub(super) async fn history(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    authorized_super_admin(&state.pool, &headers).await?;
    let data: Vec<serde_json::Value> = sqlx::query_scalar("SELECT jsonb_build_object('id', id, 'campaign_id', campaign_id, 'kind', kind, 'recipient', recipient, 'name', recipient_name, 'subject', subject, 'status', status, 'attempts', attempts, 'last_error', last_error, 'provider_id', provider_id, 'created_at', created_at::text, 'sent_at', sent_at::text) FROM email_outbox ORDER BY id DESC LIMIT 200")
        .fetch_all(&state.pool).await.map_err(internal_error)?;
    let counts: serde_json::Value = sqlx::query_scalar("SELECT jsonb_build_object('pending', COUNT(*) FILTER (WHERE status IN ('pending', 'sending')), 'sent', COUNT(*) FILTER (WHERE status = 'sent'), 'failed', COUNT(*) FILTER (WHERE status = 'failed'), 'skipped', COUNT(*) FILTER (WHERE status = 'skipped')) FROM email_outbox")
        .fetch_one(&state.pool).await.map_err(internal_error)?;
    let campaigns: Vec<serde_json::Value> = sqlx::query_scalar("SELECT jsonb_build_object('id', c.id, 'subject', c.subject, 'audience', c.audience, 'scheduled_at', c.scheduled_at::text, 'created_at', c.created_at::text, 'total', COUNT(o.id), 'pending', COUNT(o.id) FILTER (WHERE o.status = 'pending'), 'sent', COUNT(o.id) FILTER (WHERE o.status = 'sent')) FROM email_blast_campaigns c LEFT JOIN email_outbox o ON o.campaign_id = c.id GROUP BY c.id ORDER BY c.created_at DESC LIMIT 50")
        .fetch_all(&state.pool).await.map_err(internal_error)?;
    Ok(Json(
        json!({ "data": data, "counts": counts, "campaigns": campaigns }),
    ))
}

pub(super) async fn cancel_campaign(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_super_admin(&state.pool, &headers).await?;
    let mut tx = state.pool.begin().await.map_err(internal_error)?;
    let cancelled = sqlx::query("UPDATE email_outbox SET status = 'skipped', last_error = 'Pengiriman dibatalkan oleh admin.' WHERE campaign_id = $1 AND status = 'pending'")
        .bind(&id).execute(&mut *tx).await.map_err(internal_error)?.rows_affected();
    record_admin_audit(
        &mut tx,
        admin.id,
        "deactivate",
        "email_campaign",
        &id,
        json!({"cancelled": cancelled}),
    )
    .await
    .map_err(internal_error)?;
    tx.commit().await.map_err(internal_error)?;
    Ok(Json(
        json!({"message": format!("{cancelled} email dalam antrean dibatalkan. Email yang sudah diproses tidak ditarik kembali.")}),
    ))
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn linkify(text: &str) -> String {
    // Preserve whitespace and accept only absolute HTTP(S) links; never interpret supplied HTML.
    text.split_inclusive(char::is_whitespace)
        .map(|part| {
            let token = part.trim_end();
            let link = token.trim_end_matches(['.', ',', ';', ')']);
            if url::Url::parse(link)
                .is_ok_and(|u| matches!(u.scheme(), "https" | "http") && u.host_str().is_some())
            {
                format!(
                    "<a href=\"{}\" style=\"color:#1d4ed8\">{}</a>{}",
                    escape_html(link),
                    escape_html(link),
                    escape_html(&part[link.len()..])
                )
            } else {
                escape_html(part)
            }
        })
        .collect()
}

fn build_payload(
    config: &MailConfig,
    name: &str,
    recipient: &str,
    subject: &str,
    message: &str,
    kind: &str,
) -> serde_json::Value {
    let profile_url = format!("{}/akun/profil", config.public_url);
    let application_url = format!("{}/lamaran", config.public_url);
    let message = message
        .replace("{{nama}}", name)
        .replace("{{link_profil}}", &profile_url)
        .replace("{{link_lamaran}}", &application_url);
    let subject = subject.replace("{{nama}}", name).replace(['\r', '\n'], " ");
    let link = if kind == "status" {
        &application_url
    } else {
        &profile_url
    };
    let text = format!("Halo {name},\n\n{message}\n\nBuka akun Talent Mobility: {link}");
    let html = format!("<!doctype html><html lang=\"id\"><body style=\"margin:0;padding:24px;background:#f1f5f9;font-family:Arial,sans-serif;color:#172033\"><div style=\"max-width:600px;margin:auto;padding:28px;background:white;border-radius:16px\"><p style=\"color:#2563eb;font-weight:bold;letter-spacing:1px\">TALENT MOBILITY</p><h1 style=\"font-size:22px\">{}</h1><div style=\"white-space:pre-wrap;line-height:1.8;overflow-wrap:anywhere\">{}</div></div></body></html>", escape_html(&subject), linkify(&text));
    let mut payload = json!({ "from": config.from, "to": [recipient], "subject": subject, "text": text, "html": html });
    if let Some(reply_to) = &config.reply_to {
        payload["reply_to"] = json!(reply_to);
    }
    payload
}

#[derive(FromRow)]
struct Delivery {
    id: i64,
    provider_key: String,
    kind: String,
    recipient: String,
    recipient_name: String,
    subject: String,
    message: String,
    payload: Option<serde_json::Value>,
    attempts: i32,
    eligible: bool,
}

// Commit a durable lease + immutable provider payload before making any network request.
// A crash is retried with the same key and bytes, within Resend's 24-hour deduplication window.
async fn claim_delivery(
    pool: &PgPool,
    config: &MailConfig,
) -> Result<Option<Delivery>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE email_outbox SET status = 'failed', last_error = 'Batas percobaan aman terlewati. Periksa riwayat Resend sebelum mengirim ulang.' WHERE status IN ('pending', 'sending') AND (first_attempt_at < NOW() - INTERVAL '23 hours' OR (attempts >= 8 AND next_attempt_at <= NOW()))")
        .execute(&mut *tx).await?;
    sqlx::query("UPDATE email_outbox SET status = 'skipped', last_error = 'Akun atau lamaran terkait sudah dihapus.' WHERE status = 'pending' AND (applicant_id IS NULL OR (kind = 'status' AND (application_id IS NULL OR event_id IS NULL)))")
        .execute(&mut *tx).await?;
    let delivery = sqlx::query_as::<_, Delivery>("SELECT o.id, o.provider_key::text AS provider_key, o.kind, o.recipient, o.recipient_name, o.subject, o.message, o.payload, o.attempts, COALESCE(a.is_active AND a.email = o.recipient AND (o.kind <> 'missing_nik' OR NULLIF(BTRIM(a.nik), '') IS NULL) AND (o.kind <> 'status' OR (app.status = n.new_status AND n.kind = 'status')), FALSE) AS eligible FROM email_outbox o LEFT JOIN applicants a ON a.id = o.applicant_id LEFT JOIN applications app ON app.id = o.application_id LEFT JOIN application_status_notifications n ON n.id = o.event_id LEFT JOIN application_batches b ON b.id = app.batch_id CROSS JOIN email_blast_settings settings WHERE o.status IN ('pending', 'sending') AND o.next_attempt_at <= NOW() AND (o.kind <> 'status' OR (settings.automation_enabled AND settings.statuses ? n.new_status)) AND (o.kind <> 'status' OR n.new_status NOT IN ('accepted', 'rejected') OR b.announcement_start IS NULL OR b.announcement_start <= (NOW() AT TIME ZONE 'Asia/Jakarta')::date) ORDER BY o.id FOR UPDATE OF o SKIP LOCKED LIMIT 1")
        .fetch_optional(&mut *tx).await?;
    let Some(mut delivery) = delivery else {
        tx.commit().await?;
        return Ok(None);
    };
    if !delivery.eligible || !is_valid_email(&delivery.recipient) {
        sqlx::query("UPDATE email_outbox SET status = 'skipped', last_error = 'Penerima tidak lagi memenuhi filter, email berubah, atau status lamaran sudah berganti.' WHERE id = $1")
            .bind(delivery.id).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(Some(delivery));
    }
    let payload = delivery.payload.get_or_insert_with(|| {
        build_payload(
            config,
            &delivery.recipient_name,
            &delivery.recipient,
            &delivery.subject,
            &delivery.message,
            &delivery.kind,
        )
    });
    sqlx::query("UPDATE email_outbox SET status = 'sending', payload = $2, first_attempt_at = COALESCE(first_attempt_at, NOW()), attempts = attempts + 1, next_attempt_at = NOW() + INTERVAL '2 minutes' WHERE id = $1")
        .bind(delivery.id).bind(&*payload).execute(&mut *tx).await?;
    delivery.attempts += 1;
    tx.commit().await?;
    Ok(Some(delivery))
}

async fn deliver_once(
    pool: &PgPool,
    config: &MailConfig,
    client: &reqwest::Client,
    endpoint: &str,
) -> Result<bool, sqlx::Error> {
    let Some(delivery) = claim_delivery(pool, config).await? else {
        return Ok(false);
    };
    if !delivery.eligible || !is_valid_email(&delivery.recipient) {
        return Ok(true);
    }
    let response = client
        .post(endpoint)
        .bearer_auth(&config.key)
        .header(
            "Idempotency-Key",
            format!("talent-mobility-email-{}", delivery.provider_key),
        )
        .header("Content-Type", "application/json")
        .body(
            delivery
                .payload
                .as_ref()
                .expect("claimed payload")
                .to_string(),
        )
        .send()
        .await;
    let (status, provider_id, error, delay) = match response {
        Ok(response) => {
            let code = response.status();
            let retry_after = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<i32>().ok())
                .unwrap_or(60)
                .clamp(1, 3600);
            if code.is_success() {
                let body = response.text().await.unwrap_or_default();
                let id = serde_json::from_str::<serde_json::Value>(&body)
                    .ok()
                    .and_then(|v| v["id"].as_str().map(str::to_owned));
                if id.is_some() {
                    ("sent", id, None, 0)
                } else {
                    ("pending", None, Some("Respons Resend belum dapat dikonfirmasi; mencoba ulang dengan kunci yang sama.".to_owned()), 60)
                }
            } else {
                let retryable =
                    code.as_u16() == 429 || code.as_u16() == 408 || code.is_server_error();
                (
                    if retryable { "pending" } else { "failed" },
                    None,
                    Some(format!(
                        "Resend HTTP {}. Periksa konfigurasi, domain, atau kuota Resend.",
                        code.as_u16()
                    )),
                    retry_after.max(30 * 2_i32.pow(delivery.attempts.min(6) as u32)),
                )
            }
        }
        Err(_) => (
            "pending",
            None,
            Some("Koneksi Resend gagal; pengiriman akan dicoba ulang.".to_owned()),
            60 * delivery.attempts.min(10),
        ),
    };
    let status = if status == "pending" && delivery.attempts >= 8 {
        "failed"
    } else {
        status
    };
    sqlx::query("UPDATE email_outbox SET status = $2, provider_id = $3, last_error = $4, next_attempt_at = NOW() + make_interval(secs => $5::double precision), sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE sent_at END WHERE id = $1")
        .bind(delivery.id).bind(status).bind(provider_id).bind(error).bind(f64::from(delay)).execute(pool).await?;
    Ok(true)
}

pub(super) fn spawn_worker(pool: PgPool) {
    if !sending_enabled() {
        return;
    }
    let Some(config) = MailConfig::from_env() else {
        tracing::warn!("Email blast disabled: Resend configuration is incomplete");
        return;
    };
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
    else {
        return;
    };
    tokio::spawn(async move {
        loop {
            let delay = match deliver_once(&pool, &config, &client, RESEND_ENDPOINT).await {
                Ok(true) => 1000, // Conservative pacing; honor provider backoff on retries.
                Ok(false) => 5000,
                Err(_) => {
                    tracing::error!("Email outbox worker failed; retrying later");
                    5000
                }
            };
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
    });
}

#[cfg(test)]
mod tests;

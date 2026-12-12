use super::*;

pub(super) async fn list_applications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApplicationsResponse>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let direct_bureau_label = bureau_target_label_sql("direct_bureaus");
    let data = sqlx::query_as::<_, ApplicationSummary>(&format!(
        r#"SELECT applications.public_id AS id, applications.batch_id, application_batches.name AS batch_name,
                  application_batches.announcement_start::text AS announcement_start,
                  application_batches.announcement_end::text AS announcement_end,
                  COALESCE(application_batches.announcement_start > {JAKARTA_TODAY}, FALSE) AS announcement_pending,
                  applications.chosen_at::text AS chosen_at, applications.job_id,
                  applications.target_department_id, applications.target_bureau_id,
                  COALESCE(job_postings.title, direct_bureaus.name, direct_departments.name) AS job_title,
                  COALESCE(job_postings.target_level, CASE WHEN applications.target_bureau_id IS NOT NULL THEN 'bureau' WHEN direct_departments.is_secretariat THEN 'secretariat' ELSE 'department' END) AS target_level,
                  COALESCE(job_postings.division, direct_divisions.name, '') AS division,
                  COALESCE(job_postings.department, CASE WHEN NOT direct_departments.is_secretariat OR direct_bureaus.id IS NOT NULL THEN direct_departments.name END, '') AS department,
                  COALESCE(job_postings.unit, CASE WHEN direct_bureaus.id IS NOT NULL THEN {direct_bureau_label} WHEN direct_departments.is_secretariat THEN direct_departments.name ELSE '' END, '') AS unit,
                  applications.position_description,
                  CASE
                      WHEN applications.status IN ('accepted', 'rejected')
                           AND application_batches.announcement_start > {JAKARTA_TODAY}
                      THEN COALESCE((
                          SELECT notifications.previous_status
                          FROM application_status_notifications AS notifications
                          WHERE notifications.application_id = applications.id
                            AND notifications.kind = 'status'
                            AND notifications.new_status IN ('accepted', 'rejected')
                          ORDER BY notifications.id DESC
                          LIMIT 1
                      ), (
                          SELECT notifications.new_status
                          FROM application_status_notifications AS notifications
                          WHERE notifications.application_id = applications.id
                            AND notifications.kind = 'status'
                            AND notifications.new_status IN ('submitted', 'screening', 'interview')
                          ORDER BY notifications.id DESC
                          LIMIT 1
                      ), 'submitted')
                      ELSE applications.status
                  END AS status,
                  applications.created_at::text AS created_at,
                  COALESCE((
                      SELECT json_agg(json_build_object(
                          'kind', status_history.kind, 'status', status_history.status,
                          'created_at', status_history.changed_at::text, 'reason', status_history.reason,
                          'author_name', status_history.author_name
                      ) ORDER BY status_history.changed_at, status_history.sequence)
                      FROM (
                          SELECT 'status'::text AS kind, 'submitted'::text AS status,
                                 applications.created_at AS changed_at, 0::bigint AS sequence,
                                 NULL::text AS reason, 'Pelamar'::text AS author_name
                          UNION ALL
                          SELECT notifications.kind, notifications.new_status, notifications.created_at,
                                 notifications.id, notifications.reason, notifications.author_name
                          FROM application_status_notifications AS notifications
                          WHERE notifications.application_id = applications.id
                            AND notifications.kind IN ('status', 'comment')
                            AND (
                                notifications.new_status NOT IN ('accepted', 'rejected')
                                OR application_batches.announcement_start IS NULL
                                OR application_batches.announcement_start <= {JAKARTA_TODAY}
                            )
                      ) AS status_history
                  ), '[]'::json) AS status_history
           FROM applications
           LEFT JOIN job_postings ON job_postings.id = applications.job_id
           LEFT JOIN departments AS direct_departments ON direct_departments.id = applications.target_department_id
           LEFT JOIN divisions AS direct_divisions ON direct_divisions.id = direct_departments.division_id
           LEFT JOIN bureaus AS direct_bureaus ON direct_bureaus.id = applications.target_bureau_id
           LEFT JOIN application_batches ON application_batches.id = applications.batch_id
           WHERE applications.applicant_id = $1
           ORDER BY applications.created_at DESC"#
    ))
    .bind(applicant_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let max_applications = sqlx::query_scalar::<_, Option<i32>>(
        "SELECT max_applications FROM application_batches WHERE (NOW() AT TIME ZONE 'Asia/Jakarta')::date BETWEEN registration_start AND registration_end",
    )
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .flatten();
    let batch_application_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM applications WHERE applicant_id = $1 AND batch_id = (SELECT id FROM application_batches WHERE (NOW() AT TIME ZONE 'Asia/Jakarta')::date BETWEEN registration_start AND registration_end)",
    )
    .bind(applicant_id)
    .fetch_one(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(ApplicationsResponse {
        data,
        today: jakarta_today(&state.pool).await?,
        max_applications,
        batch_application_count,
    }))
}

pub(super) async fn choose_application(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(public_id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(applicant_id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    let (id, batch_id, status, is_chosen, choice_open) =
        sqlx::query_as::<_, (i64, Option<i64>, String, bool, bool)>(&format!(
            "SELECT a.id, a.batch_id, a.status, a.chosen_at IS NOT NULL,
                   COALESCE(b.announcement_start <= {JAKARTA_TODAY}, FALSE)
                  FROM applications a LEFT JOIN application_batches b ON b.id = a.batch_id
                  WHERE a.public_id = $1 AND a.applicant_id = $2"
        ))
        .bind(public_id)
        .bind(applicant_id)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(internal_error)?
        .ok_or(ApiError::NotFound("Lamaran tidak ditemukan."))?;
    let Some(batch_id) = batch_id.filter(|_| is_chosen || (status == "accepted" && choice_open))
    else {
        return Err(ApiError::Conflict(
            "Pilihan tersedia untuk lamaran yang diterima setelah pengumuman dimulai.",
        ));
    };
    if !is_chosen {
        let accepted_count = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM applications WHERE applicant_id = $1 AND batch_id = $2 AND status = 'accepted'",
        )
        .bind(applicant_id)
        .bind(batch_id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?;
        if accepted_count <= 1 {
            return Err(ApiError::Conflict(
                "Pilihan tidak diperlukan karena hanya satu unit yang menerima.",
            ));
        }
        sqlx::query("UPDATE applications SET chosen_at = NOW() WHERE id = $1")
            .bind(id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| {
                if unique_violation_constraint(&error) == Some("applications_one_choice_per_batch")
                {
                    ApiError::Conflict("Anda sudah mengonfirmasi satu unit untuk batch ini.")
                } else {
                    internal_error(error)
                }
            })?;
        sqlx::query("UPDATE application_status_notifications SET dismissed_at = NOW() WHERE applicant_id = $1 AND reminder_batch_id = $2 AND dismissed_at IS NULL")
            .bind(applicant_id)
            .bind(batch_id)
            .execute(&mut *transaction)
            .await
            .map_err(internal_error)?;
    }
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(
        json!({ "message": "Pilihan unit kerja berhasil dikonfirmasi." }),
    ))
}

async fn create_overdue_choice_reminders(pool: &PgPool) -> Result<Vec<i64>, sqlx::Error> {
    let candidates = sqlx::query_as::<_, (i64, i64)>(&format!(
        "SELECT a.applicant_id, b.id FROM applications a
         JOIN application_batches b ON b.id = a.batch_id
         JOIN applicants p ON p.id = a.applicant_id
         WHERE p.is_active AND a.status = 'accepted' AND b.announcement_end < {JAKARTA_TODAY}
           AND NOT EXISTS (
               SELECT 1 FROM application_status_notifications n
               WHERE n.applicant_id = a.applicant_id AND n.reminder_batch_id = b.id AND n.kind = 'choice_reminder'
           )
         GROUP BY a.applicant_id, b.id
         HAVING count(*) > 1 AND count(a.chosen_at) = 0
         ORDER BY b.id, a.applicant_id LIMIT 200"
    ))
    .fetch_all(pool)
    .await?;

    let mut reminded = Vec::new();
    for (applicant_id, batch_id) in candidates {
        let mut transaction = pool.begin().await?;
        // The applicant may have confirmed a unit since the scan. Use the same lock as confirmation
        // and check again in a fresh statement before creating the reminder.
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(applicant_id)
            .execute(&mut *transaction)
            .await?;
        let inserted = sqlx::query(&format!(
            "INSERT INTO application_status_notifications
                (application_id, applicant_id, previous_status, new_status, kind, reason, reminder_batch_id)
             SELECT min(a.id), $1, 'accepted', 'accepted', 'choice_reminder',
                    'Segera konfirmasi pilihan unit kerja di Lamaran Saya. Masa pengumuman ' || b.name || ' telah berakhir.', b.id
             FROM applications a
             JOIN application_batches b ON b.id = a.batch_id
             JOIN applicants p ON p.id = a.applicant_id
             WHERE a.applicant_id = $1 AND b.id = $2 AND p.is_active
               AND a.status = 'accepted' AND b.announcement_end < {JAKARTA_TODAY}
             GROUP BY b.id
             HAVING count(*) > 1 AND count(a.chosen_at) = 0
             ON CONFLICT (applicant_id, reminder_batch_id) WHERE kind = 'choice_reminder' DO NOTHING"
        ))
        .bind(applicant_id)
        .bind(batch_id)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        if inserted.rows_affected() == 1 {
            reminded.push(applicant_id);
        }
    }
    Ok(reminded)
}

pub(super) async fn remind_overdue_application_choices(
    pool: &PgPool,
    push_service: Option<Arc<PushService>>,
) {
    if let Err(error) = create_overdue_choice_reminders(pool).await {
        tracing::warn!(?error, "Could not create unit choice reminders");
    }
    let Some(push_service) = push_service else {
        return;
    };
    let queued = sqlx::query_scalar::<_, i64>(
        "WITH claimed AS (
             UPDATE application_status_notifications n SET push_attempted_at = NOW()
             WHERE n.kind = 'choice_reminder' AND n.dismissed_at IS NULL AND n.push_attempted_at IS NULL
               AND EXISTS (SELECT 1 FROM applicants p WHERE p.id = n.applicant_id AND p.is_active)
               AND EXISTS (SELECT 1 FROM web_push_subscriptions s WHERE s.applicant_id = n.applicant_id)
             RETURNING applicant_id
         )
         SELECT DISTINCT applicant_id FROM claimed",
    )
    .fetch_all(pool)
    .await;
    match queued {
        Ok(applicant_ids) => {
            for applicant_id in applicant_ids {
                dispatch_applicant_push(
                    pool.clone(),
                    Some(push_service.clone()),
                    applicant_id,
                    "choice_reminder".to_owned(),
                );
            }
        }
        Err(error) => tracing::warn!(
            ?error,
            "Could not queue push notifications for unit choice reminders"
        ),
    }
}

pub(super) async fn list_applicant_notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApplicantNotificationsResponse>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let direct_bureau_label = bureau_target_label_sql("direct_bureaus");
    let data = sqlx::query_as::<_, ApplicantStatusNotification>(&format!(
        "SELECT notifications.id, notifications.kind, applications.public_id AS application_id, applications.job_id, COALESCE(job_postings.title, direct_bureaus.name, direct_departments.name) AS job_title, CASE WHEN job_postings.id IS NOT NULL THEN CONCAT_WS(' / ', job_postings.division, job_postings.department, NULLIF(job_postings.unit, '')) ELSE CONCAT_WS(' / ', direct_divisions.name, direct_departments.name, CASE WHEN direct_bureaus.id IS NOT NULL THEN {direct_bureau_label} END) END AS target_label, COALESCE(job_postings.target_level, CASE WHEN applications.target_bureau_id IS NOT NULL THEN 'bureau' WHEN direct_departments.is_secretariat THEN 'secretariat' ELSE 'department' END) AS target_level, notifications.previous_status, notifications.new_status, notifications.reason, notifications.created_at::text AS created_at, notifications.read_at::text AS read_at FROM application_status_notifications AS notifications JOIN applications ON applications.id = notifications.application_id LEFT JOIN application_batches ON application_batches.id = applications.batch_id LEFT JOIN job_postings ON job_postings.id = applications.job_id LEFT JOIN departments AS direct_departments ON direct_departments.id = applications.target_department_id LEFT JOIN divisions AS direct_divisions ON direct_divisions.id = direct_departments.division_id LEFT JOIN bureaus AS direct_bureaus ON direct_bureaus.id = applications.target_bureau_id WHERE notifications.applicant_id = $1 AND notifications.dismissed_at IS NULL AND (notifications.new_status NOT IN ('accepted', 'rejected') OR application_batches.announcement_start IS NULL OR application_batches.announcement_start <= {JAKARTA_TODAY}) ORDER BY notifications.created_at DESC, notifications.id DESC LIMIT 50"
    ))
    .bind(applicant_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let unread_count = sqlx::query_scalar::<_, i64>(&format!(
        "SELECT COUNT(*) FROM application_status_notifications AS notifications JOIN applications ON applications.id = notifications.application_id LEFT JOIN application_batches ON application_batches.id = applications.batch_id WHERE notifications.applicant_id = $1 AND notifications.read_at IS NULL AND notifications.dismissed_at IS NULL AND (notifications.new_status NOT IN ('accepted', 'rejected') OR application_batches.announcement_start IS NULL OR application_batches.announcement_start <= {JAKARTA_TODAY})"
    ))
    .bind(applicant_id)
    .fetch_one(&state.pool)
    .await
    .map_err(internal_error)?;
    let read_count = sqlx::query_scalar::<_, i64>(&format!(
        "SELECT COUNT(*) FROM application_status_notifications AS notifications JOIN applications ON applications.id = notifications.application_id LEFT JOIN application_batches ON application_batches.id = applications.batch_id WHERE notifications.applicant_id = $1 AND notifications.read_at IS NOT NULL AND notifications.dismissed_at IS NULL AND (notifications.new_status NOT IN ('accepted', 'rejected') OR application_batches.announcement_start IS NULL OR application_batches.announcement_start <= {JAKARTA_TODAY})"
    ))
    .bind(applicant_id)
    .fetch_one(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(ApplicantNotificationsResponse {
        data,
        unread_count,
        read_count,
    }))
}

pub(super) async fn dispatch_published_application_decision_pushes(
    pool: &PgPool,
    push_service: Option<Arc<PushService>>,
) {
    let Some(push_service) = push_service else {
        return;
    };
    let applicant_ids = sqlx::query_scalar::<_, i64>(&format!(
        "WITH claimed AS (
             UPDATE application_status_notifications AS notifications
             SET push_attempted_at = NOW()
             FROM applications
             LEFT JOIN application_batches ON application_batches.id = applications.batch_id
             WHERE notifications.application_id = applications.id
               AND notifications.kind = 'status'
               AND notifications.new_status IN ('accepted', 'rejected')
               AND notifications.push_attempted_at IS NULL
               AND (
                   application_batches.id IS NULL
                   OR application_batches.announcement_start IS NULL
                   OR application_batches.announcement_start <= {JAKARTA_TODAY}
               )
               AND EXISTS (
                   SELECT 1 FROM applicants
                   WHERE applicants.id = notifications.applicant_id AND applicants.is_active
               )
               AND EXISTS (
                   SELECT 1 FROM web_push_subscriptions
                   WHERE web_push_subscriptions.applicant_id = notifications.applicant_id
               )
             RETURNING notifications.applicant_id
         )
         SELECT DISTINCT applicant_id FROM claimed"
    ))
    .fetch_all(pool)
    .await;
    match applicant_ids {
        Ok(applicant_ids) => {
            for applicant_id in applicant_ids {
                dispatch_applicant_push(
                    pool.clone(),
                    Some(push_service.clone()),
                    applicant_id,
                    "announcement_published".to_owned(),
                );
            }
        }
        Err(error) => tracing::warn!(?error, "Could not queue announced application decisions"),
    }
}

pub(crate) fn validate_application_status_reason(
    status: &str,
    reason: Option<&str>,
    is_status_change: bool,
) -> Result<Option<String>, &'static str> {
    let reason = reason
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    if reason
        .as_ref()
        .is_some_and(|value| value.chars().count() > MAX_APPLICATION_STATUS_REASON_CHARS)
    {
        return Err("Alasan perubahan status maksimal 1000 karakter.");
    }

    if is_status_change && status == "rejected" && reason.is_none() {
        return Err("Alasan wajib diisi saat status lamaran menjadi Ditolak.");
    }

    Ok(reason)
}

pub(super) async fn mark_applicant_notification_read(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let result = sqlx::query(&format!(
        "UPDATE application_status_notifications AS notifications SET read_at = COALESCE(read_at, NOW()) WHERE notifications.id = $1 AND notifications.applicant_id = $2 AND notifications.dismissed_at IS NULL AND EXISTS (SELECT 1 FROM applications LEFT JOIN application_batches ON application_batches.id = applications.batch_id WHERE applications.id = notifications.application_id AND (notifications.new_status NOT IN ('accepted', 'rejected') OR application_batches.announcement_start IS NULL OR application_batches.announcement_start <= {JAKARTA_TODAY}))"
    ))
    .bind(id)
    .bind(applicant_id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound("Notifikasi tidak ditemukan."));
    }
    Ok(Json(
        json!({ "message": "Notifikasi ditandai sudah dibaca." }),
    ))
}

/// Marks every unread status notification of the signed-in applicant as read.
pub(super) async fn mark_all_applicant_notifications_read(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let result = sqlx::query(&format!(
        "UPDATE application_status_notifications AS notifications SET read_at = NOW() FROM applications LEFT JOIN application_batches ON application_batches.id = applications.batch_id WHERE notifications.application_id = applications.id AND notifications.applicant_id = $1 AND notifications.read_at IS NULL AND notifications.dismissed_at IS NULL AND (notifications.new_status NOT IN ('accepted', 'rejected') OR application_batches.announcement_start IS NULL OR application_batches.announcement_start <= {JAKARTA_TODAY})"
    ))
    .bind(applicant_id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(json!({
        "updated_count": result.rows_affected(),
        "message": "Semua notifikasi ditandai sudah dibaca."
    })))
}

pub(super) async fn clear_read_applicant_notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let result = sqlx::query(&format!(
        "UPDATE application_status_notifications AS notifications SET dismissed_at = NOW() FROM applications LEFT JOIN application_batches ON application_batches.id = applications.batch_id WHERE notifications.application_id = applications.id AND notifications.applicant_id = $1 AND notifications.read_at IS NOT NULL AND notifications.dismissed_at IS NULL AND (notifications.new_status NOT IN ('accepted', 'rejected') OR application_batches.announcement_start IS NULL OR application_batches.announcement_start <= {JAKARTA_TODAY})"
    ))
    .bind(applicant_id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(json!({
        "deleted_count": result.rows_affected(),
        "message": "Notifikasi yang sudah dibaca berhasil dihapus."
    })))
}

async fn parse_application_submission(
    mut multipart: Multipart,
) -> Result<
    (
        ApplicationSubmissionFields,
        Vec<UploadedApplicationDocument>,
    ),
    ApiError,
> {
    let mut job_id = None;
    let mut target_department_id = None;
    let mut target_bureau_id = None;
    let mut employee_number = None;
    let mut applicant_full_name = None;
    let mut origin_division = None;
    let mut origin_unit = None;
    let mut education_level = None;
    let mut study_field = None;
    let mut motivation = None;
    let mut documents: Vec<UploadedApplicationDocument> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("Formulir lamaran tidak dapat dibaca."))?
    {
        let name = field
            .name()
            .ok_or(ApiError::BadRequest("Formulir lamaran tidak lengkap."))?
            .to_owned();
        match name.as_str() {
            "job_id" => set_application_text(&mut job_id, field).await?,
            "target_department_id" => {
                set_application_text(&mut target_department_id, field).await?
            }
            "target_bureau_id" => set_application_text(&mut target_bureau_id, field).await?,
            "employee_number" => set_application_text(&mut employee_number, field).await?,
            "applicant_full_name" => set_application_text(&mut applicant_full_name, field).await?,
            "origin_division" => set_application_text(&mut origin_division, field).await?,
            "origin_unit" => set_application_text(&mut origin_unit, field).await?,
            "education_level" => set_application_text(&mut education_level, field).await?,
            "study_field" => set_application_text(&mut study_field, field).await?,
            "motivation" => set_application_text(&mut motivation, field).await?,
            "supporting_document" | "cv" | "cover_letter" | "certificate" => {
                let document_type = match name.as_str() {
                    "supporting_document" => "supporting_document",
                    "cv" => "cv",
                    "cover_letter" => "cover_letter",
                    "certificate" => "certificate",
                    _ => unreachable!(),
                };
                if documents.len() >= MAX_APPLICATION_DOCUMENTS {
                    return Err(ApiError::BadRequest(
                        "Maksimal 5 berkas pendukung dapat diunggah.",
                    ));
                }
                if document_type != "supporting_document"
                    && documents
                        .iter()
                        .any(|document| document.document_type == document_type)
                {
                    return Err(ApiError::BadRequest(
                        "Setiap jenis dokumen hanya dapat diunggah satu kali.",
                    ));
                }
                let file_name = field.file_name().unwrap_or_default().to_owned();
                let content_type = field.content_type().unwrap_or_default().to_owned();
                let content = field
                    .bytes()
                    .await
                    .map_err(|_| ApiError::BadRequest("Dokumen tidak dapat dibaca."))?;
                let file_name = validate_application_pdf(&file_name, &content_type, &content)?;
                documents.push(UploadedApplicationDocument {
                    document_type,
                    file_name,
                    content: content.to_vec(),
                });
            }
            _ => {
                return Err(ApiError::BadRequest(
                    "Formulir berisi kolom yang tidak dikenal.",
                ))
            }
        }
    }

    let job_id = job_id
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if job_id.as_ref().is_some_and(|value| value.len() > 64) {
        return Err(ApiError::BadRequest("Kode lowongan tidak valid."));
    }
    let target_department_id = parse_optional_application_id(target_department_id)?;
    let target_bureau_id = parse_optional_application_id(target_bureau_id)?;
    let is_job_application = job_id.is_some();
    if is_job_application == target_department_id.is_some()
        || (is_job_application && target_bureau_id.is_some())
        || target_bureau_id.is_some() && target_department_id.is_none()
    {
        return Err(ApiError::BadRequest(
            "Pilih satu lowongan atau satu unit tujuan secara valid.",
        ));
    }
    let fields = ApplicationSubmissionFields {
        job_id,
        target_department_id,
        target_bureau_id,
        employee_number: employee_number.unwrap_or_default().trim().to_owned(),
        applicant_full_name: applicant_full_name.unwrap_or_default().trim().to_owned(),
        origin_division: origin_division.unwrap_or_default().trim().to_owned(),
        origin_unit: origin_unit.unwrap_or_default().trim().to_owned(),
        education_level: education_level.unwrap_or_default().trim().to_owned(),
        study_field: study_field.unwrap_or_default().trim().to_owned(),
        motivation: motivation.unwrap_or_default().trim().to_owned(),
    };
    if fields.employee_number.is_empty()
        || fields.employee_number.len() > 40
        || fields.employee_number.chars().any(char::is_control)
    {
        return Err(ApiError::BadRequest(
            "NIP wajib diisi dan maksimal 40 karakter.",
        ));
    }
    if fields.applicant_full_name.is_empty() || fields.applicant_full_name.len() > 200 {
        return Err(ApiError::BadRequest(
            "Nama sesuai ID wajib diisi dan maksimal 200 karakter.",
        ));
    }
    if fields.origin_division.chars().count() > 160 {
        return Err(ApiError::BadRequest("Divisi asal maksimal 160 karakter."));
    }
    if fields.origin_unit.chars().count() > 160 {
        return Err(ApiError::BadRequest(
            "Departemen atau unit asal maksimal 160 karakter.",
        ));
    }
    if !matches!(
        fields.education_level.as_str(),
        "SMA/SMK" | "D1" | "D2" | "D3" | "D4/S1" | "S2" | "S3" | "Lainnya"
    ) {
        return Err(ApiError::BadRequest("Jenjang pendidikan wajib dipilih."));
    }
    if fields.study_field.is_empty() || fields.study_field.len() > 160 {
        return Err(ApiError::BadRequest(
            "Jurusan atau bidang studi wajib diisi dan maksimal 160 karakter.",
        ));
    }
    if fields.motivation.is_empty() || fields.motivation.len() > 3000 {
        return Err(ApiError::BadRequest(
            "Alasan melamar wajib diisi dan maksimal 3000 karakter.",
        ));
    }
    Ok((fields, documents))
}

fn parse_optional_application_id(value: Option<String>) -> Result<Option<i64>, ApiError> {
    value
        .map(|value| {
            let value = value.trim();
            value
                .parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .ok_or(ApiError::BadRequest("Unit tujuan tidak valid."))
        })
        .transpose()
}

async fn set_application_text(
    target: &mut Option<String>,
    field: axum::extract::multipart::Field<'_>,
) -> Result<(), ApiError> {
    if target.is_some() {
        return Err(ApiError::BadRequest(
            "Kolom formulir lamaran tidak boleh dikirim berulang.",
        ));
    }
    *target = Some(
        field
            .text()
            .await
            .map_err(|_| ApiError::BadRequest("Formulir lamaran tidak dapat dibaca."))?,
    );
    Ok(())
}

pub(super) fn validate_application_pdf(
    file_name: &str,
    content_type: &str,
    content: &[u8],
) -> Result<String, ApiError> {
    if content.is_empty() || content.len() > MAX_APPLICATION_FILE_BYTES {
        return Err(ApiError::BadRequest(
            "Setiap dokumen harus berukuran maksimal 5 MB.",
        ));
    }
    if !content_type.is_empty()
        && !content_type.eq_ignore_ascii_case("application/pdf")
        && !content_type.eq_ignore_ascii_case("application/octet-stream")
    {
        return Err(ApiError::BadRequest("Dokumen harus berformat PDF."));
    }
    if !content.starts_with(b"%PDF-") {
        return Err(ApiError::BadRequest(
            "Isi dokumen bukan berkas PDF yang valid.",
        ));
    }
    let file_name = file_name
        .rsplit(|character| character == '/' || character == '\\')
        .next()
        .unwrap_or_default()
        .trim();
    if file_name.is_empty()
        || file_name.len() > 255
        || file_name.chars().any(char::is_control)
        || !file_name.to_ascii_lowercase().ends_with(".pdf")
    {
        return Err(ApiError::BadRequest("Nama berkas PDF tidak valid."));
    }
    Ok(file_name.to_owned())
}

/// Everything that defines the submitted request, so a retry with the same key but different content is
/// told apart from a genuine retry.
fn application_fingerprint(
    fields: &ApplicationSubmissionFields,
    documents: &[UploadedApplicationDocument],
) -> String {
    let job_id = fields.job_id.clone().unwrap_or_default();
    let department = fields
        .target_department_id
        .map(|id| id.to_string())
        .unwrap_or_default();
    let bureau = fields
        .target_bureau_id
        .map(|id| id.to_string())
        .unwrap_or_default();
    let mut parts: Vec<Vec<u8>> = vec![
        job_id.into_bytes(),
        department.into_bytes(),
        bureau.into_bytes(),
        fields.employee_number.clone().into_bytes(),
        fields.applicant_full_name.clone().into_bytes(),
        fields.origin_division.clone().into_bytes(),
        fields.origin_unit.clone().into_bytes(),
        fields.education_level.clone().into_bytes(),
        fields.study_field.clone().into_bytes(),
        fields.motivation.clone().into_bytes(),
    ];
    for document in documents {
        parts.push(document.document_type.as_bytes().to_vec());
        parts.push(document.file_name.clone().into_bytes());
        parts.push(Sha256::digest(&document.content).to_vec());
    }
    let borrowed: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    request_fingerprint(&borrowed)
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Syncs `origin_division` and `origin_unit` with the applicant's admin-managed profile.
/// Applicants must have a division assigned by an admin before applying; division and department
/// always come from the profile, while an optional manual bureau is allowed when no bureau is
/// stored in the profile. Positions without a department may leave `origin_unit` empty.
fn resolve_origin_from_profile(
    profile_division: Option<&str>,
    profile_department: Option<&str>,
    profile_bureau: Option<&str>,
    submitted_unit: &str,
) -> Result<(String, String), ApiError> {
    let submitted_unit = submitted_unit.trim();
    let Some(division) = profile_division
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Err(ApiError::BadRequest(
            "Divisi pada akun Anda belum ditetapkan. Hubungi admin untuk menetapkan divisi terlebih dahulu sebelum melamar.",
        ));
    };

    let division = truncate_chars(division, 160);
    let department = profile_department
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let bureau = profile_bureau
        .map(str::trim)
        .filter(|value| !value.is_empty());

    let unit = match (department, bureau) {
        (Some(dept), Some(bur)) => truncate_chars(&format!("{dept} / {bur}"), 160),
        (Some(dept), None) => {
            let prefix = format!("{dept} / ");
            let manual_bureau = submitted_unit
                .strip_prefix(&prefix)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            match manual_bureau {
                Some(manual) => truncate_chars(&format!("{dept} / {manual}"), 160),
                None => truncate_chars(dept, 160),
            }
        }
        (None, Some(bur)) => truncate_chars(bur, 160),
        (None, None) => truncate_chars(submitted_unit, 160),
    };
    Ok((division, unit))
}

async fn sync_origin_from_applicant_profile(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    applicant_id: i64,
    fields: &mut ApplicationSubmissionFields,
) -> Result<(), ApiError> {
    let profile = sqlx::query_as::<_, (Option<String>, Option<String>, Option<String>)>(
        "SELECT divisions.name, departments.name, COALESCE(bureaus.name, applicants.bureau_name) FROM applicants LEFT JOIN divisions ON divisions.id = applicants.division_id LEFT JOIN departments ON departments.id = applicants.department_id LEFT JOIN bureaus ON bureaus.id = applicants.bureau_id WHERE applicants.id = $1",
    )
    .bind(applicant_id)
    .fetch_optional(&mut **transaction)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::Unauthorized)?;

    let (origin_division, origin_unit) = resolve_origin_from_profile(
        profile.0.as_deref(),
        profile.1.as_deref(),
        profile.2.as_deref(),
        &fields.origin_unit,
    )?;
    fields.origin_division = origin_division;
    fields.origin_unit = origin_unit;
    Ok(())
}

pub(super) async fn create_application(
    State(state): State<AppState>,
    headers: HeaderMap,
    multipart: Multipart,
) -> Result<(HeaderMap, Json<serde_json::Value>), ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let idempotency_key = read_idempotency_key(&headers)?;
    let (mut fields, documents) = parse_application_submission(multipart).await?;

    let (target_department_id, target_bureau_id) = if let Some(job_id) = &fields.job_id {
        let (job_department_id, job_bureau_id) = sqlx::query_as::<_, (Option<i64>, Option<i64>)>(
            "SELECT department_id, bureau_id FROM job_postings WHERE id = $1 AND status = 'open'",
        )
        .bind(job_id)
        .fetch_optional(&state.pool)
        .await
        .map_err(internal_error)?
        .ok_or(ApiError::NotFound(
            "Lowongan tidak ditemukan atau sudah ditutup.",
        ))?;
        (job_department_id, job_bureau_id)
    } else {
        (fields.target_department_id, fields.target_bureau_id)
    };
    // Hold the batch lock through insertion so schedule, targets and exclusions cannot change
    // between the eligibility check and the submission.
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let (batch_id, max_applications) =
        registration_batch_for_department(&mut transaction, target_department_id, target_bureau_id)
            .await?;
    ensure_applicant_division_allowed(&mut transaction, batch_id, applicant_id).await?;
    sync_origin_from_applicant_profile(&mut transaction, applicant_id, &mut fields).await?;
    let fingerprint = idempotency_key
        .as_ref()
        .map(|_| application_fingerprint(&fields, &documents));

    // Idempotency: a retry or double click with the same key replays the first response. A concurrent
    // duplicate waits here for the first transaction to commit, so the work below runs once.
    let idempotency_scope = format!("application:{applicant_id}");
    if let (Some(key), Some(fingerprint)) = (&idempotency_key, &fingerprint) {
        if let Claim::Replay(response) =
            claim_idempotency_key(&mut transaction, &idempotency_scope, key, fingerprint).await?
        {
            return Ok((replayed_headers(), Json(response)));
        }
    }
    // Lock the vacancy unit until insertion so it cannot close during a new submission.
    let position_description = if fields.job_id.is_none() {
        let description = match target_bureau_id {
            Some(id) => sqlx::query_scalar::<_, String>(
                "SELECT description FROM bureaus WHERE id = $1 AND department_id = $2 AND is_vacancy_unit FOR SHARE",
            )
            .bind(id)
            .bind(target_department_id)
            .fetch_optional(&mut *transaction)
            .await,
            None => sqlx::query_scalar::<_, String>(
                "SELECT description FROM departments WHERE id = $1 AND is_vacancy_unit FOR SHARE",
            )
            .bind(target_department_id)
            .fetch_optional(&mut *transaction)
            .await,
        }
        .map_err(internal_error)?
        .ok_or(ApiError::BadRequest("Unit tujuan tidak ditemukan atau sudah ditutup."))?;
        let description = description.trim();
        (!description.is_empty()).then(|| description.to_owned())
    } else {
        None
    };
    // Lock per applicant so profile document checks and batch limits are serialized.
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(applicant_id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    if let Some(max_applications) = max_applications {
        let application_count = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM applications WHERE applicant_id = $1 AND batch_id = $2",
        )
        .bind(applicant_id)
        .bind(batch_id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?;
        if application_count >= i64::from(max_applications) {
            return Err(ApiError::Conflict(
                "Anda telah mencapai batas maksimal lamaran yang diizinkan.",
            ));
        }
    }

    // Files are stored per applicant profile (`applicant_documents`). If a caller still sends files
    // inline with the application request, save any new ones into the profile (up to the 5-file cap).
    let mut existing_doc_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM applicant_documents WHERE applicant_id = $1",
    )
    .bind(applicant_id)
    .fetch_one(&mut *transaction)
    .await
    .map_err(internal_error)?;
    if documents.is_empty() && existing_doc_count == 0 {
        return Err(ApiError::BadRequest(
            "Unggah minimal satu berkas PDF (CV / Portofolio) di halaman Profil Anda terlebih dahulu sebelum melamar.",
        ));
    }

    let public_id = Ulid::new().to_string();
    let application = sqlx::query_as::<_, (i64, String, String)>(
        "INSERT INTO applications (applicant_id, job_id, target_department_id, target_bureau_id, position_description, public_id, employee_number, applicant_full_name, origin_division, origin_unit, education_level, study_field, motivation, batch_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING RETURNING id, public_id, created_at::text",
    )
    .bind(applicant_id)
    .bind(&fields.job_id)
    .bind(fields.target_department_id)
    .bind(fields.target_bureau_id)
    .bind(position_description)
    .bind(&public_id)
    .bind(fields.employee_number)
    .bind(fields.applicant_full_name)
    .bind(fields.origin_division)
    .bind((!fields.origin_unit.is_empty()).then_some(fields.origin_unit.as_str()))
    .bind(fields.education_level)
    .bind(fields.study_field)
    .bind(fields.motivation)
    .bind(batch_id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(internal_error)?;
    let Some((application_id, public_id, created_at)) = application else {
        return Err(ApiError::Conflict("Anda sudah melamar posisi ini."));
    };

    // Files are written to disk before the transaction commits; if anything below fails, `pending_files`
    // deletes them again when it is dropped, so no orphan files are left behind.
    let mut pending_files = PendingFiles::new(&state.files);
    for document in documents {
        if existing_doc_count >= MAX_APPLICATION_DOCUMENTS as i64 {
            break;
        }
        let file_size = i32::try_from(document.content.len()).map_err(internal_error)?;
        let already_exists = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM applicant_documents WHERE applicant_id = $1 AND file_name = $2 AND file_size = $3)",
        )
        .bind(applicant_id)
        .bind(&document.file_name)
        .bind(file_size)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?;
        if already_exists {
            continue;
        }
        let storage_path = state
            .files
            .save("documents", "pdf", document.content.clone())
            .await
            .map_err(internal_error)?;
        pending_files.add(storage_path.clone());
        let database_copy = state.files.keep_db_copy().then_some(document.content);
        sqlx::query(
            "INSERT INTO applicant_documents (applicant_id, document_type, file_name, content_type, file_size, content, storage_path) VALUES ($1, $2, $3, 'application/pdf', $4, $5, $6)",
        )
        .bind(applicant_id)
        .bind(document.document_type)
        .bind(document.file_name)
        .bind(file_size)
        .bind(database_copy)
        .bind(storage_path)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
        existing_doc_count += 1;
    }

    sqlx::query(
        "INSERT INTO admin_application_notifications (admin_id, application_id) SELECT admins.id, $1 FROM admins LEFT JOIN job_postings AS target_job ON target_job.id = $2 LEFT JOIN departments AS target_department ON target_department.id = $3 WHERE admins.is_active = TRUE AND (admins.admin_role IN ('super_admin', 'admin') OR (admins.admin_role = 'division_head' AND admins.division_id = COALESCE(target_job.division_id, target_department.division_id)) OR (admins.admin_role = 'department_head' AND admins.department_id = COALESCE(target_job.department_id, $3))) ON CONFLICT (admin_id, application_id, notification_type) DO NOTHING",
    )
    .bind(application_id)
    .bind(&fields.job_id)
    .bind(fields.target_department_id)
    .execute(&mut *transaction)
    .await
    .map_err(internal_error)?;

    let response = json!({
        "message": "Lamaran berhasil dikirim.",
        "application_id": public_id,
        "job_id": fields.job_id,
        "target_department_id": fields.target_department_id,
        "target_bureau_id": fields.target_bureau_id,
        "target_level": if fields.target_bureau_id.is_some() { "bureau" } else if fields.job_id.is_none() { "department" } else { "" },
        "status": "submitted",
        "created_at": created_at,
    });
    if let Some(key) = &idempotency_key {
        complete_idempotency_key(&mut transaction, &idempotency_scope, key, &response).await?;
    }
    transaction.commit().await.map_err(internal_error)?;
    pending_files.keep();
    dispatch_admin_application_push(
        state.pool.clone(),
        state.push_service.clone(),
        application_id,
    );
    Ok((HeaderMap::new(), Json(response)))
}

#[cfg(test)]
mod tests {
    use super::resolve_origin_from_profile;
    use crate::ApiError;

    #[cfg(feature = "postgres-migration-tests")]
    #[sqlx::test(migrations = "./migrations")]
    async fn acceptance_history_and_overdue_choice_work_per_batch(pool: sqlx::PgPool) {
        use super::*;

        sqlx::raw_sql(
            "INSERT INTO admins (id, name, password_hash) VALUES (9601, 'Admin Uji', 'hash');
             INSERT INTO applicants (id, name, password_hash)
                 VALUES (9701, 'Pelamar Uji', 'hash'), (9702, 'Pelamar Lain', 'hash');
             INSERT INTO applications (applicant_id, target_department_id, batch_id, public_id, status)
                 SELECT 9701, department.id, batch.id, '01ARZ3NDEKTSV4RRFFQ69G5FA' || department.seq, 'interview'
                 FROM (SELECT id, row_number() OVER (ORDER BY id) AS seq FROM departments LIMIT 2) department
                 CROSS JOIN application_batches batch;
             UPDATE application_batches
                 SET registration_start = CURRENT_DATE - 10, registration_end = CURRENT_DATE - 5,
                     interview_start = CURRENT_DATE - 4, interview_end = CURRENT_DATE + 1,
                     announcement_start = CURRENT_DATE + 2, announcement_end = CURRENT_DATE + 8;",
        )
        .execute(&pool)
        .await
        .unwrap();
        let session = |token: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(
                COOKIE,
                format!("{SESSION_COOKIE_NAME}={token}").parse().unwrap(),
            );
            headers
        };
        let (admin_token, admin_hash) = create_token();
        sqlx::query("INSERT INTO admin_tokens (token_hash, admin_id, expires_at) VALUES ($1, 9601, NOW() + INTERVAL '1 day')")
            .bind(admin_hash).execute(&pool).await.unwrap();
        let admin_headers = session(&admin_token);
        let (applicant_token, applicant_hash) = create_token();
        let (other_token, other_hash) = create_token();
        sqlx::query("INSERT INTO applicant_tokens (token_hash, applicant_id, expires_at) VALUES ($1, 9701, NOW() + INTERVAL '1 day'), ($2, 9702, NOW() + INTERVAL '1 day')")
            .bind(applicant_hash).bind(other_hash).execute(&pool).await.unwrap();
        let applicant_headers = session(&applicant_token);
        let state = AppState {
            pool: pool.clone(),
            push_service: None,
            files: FileStore::new(std::env::temp_dir()),
            nik_crypto: Arc::new(NikCrypto::for_tests()),
        };
        let ids: Vec<String> =
            sqlx::query_scalar("SELECT public_id FROM applications ORDER BY public_id")
                .fetch_all(&pool)
                .await
                .unwrap();
        let mut retry_headers = admin_headers.clone();
        retry_headers.insert("idempotency-key", "status-retry-key-001".parse().unwrap());
        let (first_headers, Json(first_change)) = admin_set_application_status(
            State(state.clone()),
            retry_headers.clone(),
            Path(ids[0].clone()),
            Json(ApplicationStatusRequest {
                status: "accepted".to_owned(),
                reason: None,
                expected_status: Some("interview".to_owned()),
            }),
        )
        .await
        .unwrap();
        let (replay_headers, Json(replayed_change)) = admin_set_application_status(
            State(state.clone()),
            retry_headers,
            Path(ids[0].clone()),
            Json(ApplicationStatusRequest {
                status: "accepted".to_owned(),
                reason: None,
                expected_status: Some("interview".to_owned()),
            }),
        )
        .await
        .unwrap();
        assert_eq!(replay_headers.get("idempotent-replayed").unwrap(), "true");
        assert_eq!(first_change["event"]["id"], replayed_change["event"]["id"]);
        assert!(first_headers.get("idempotent-replayed").is_none());
        let first_event_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM application_status_notifications WHERE application_id = (SELECT id FROM applications WHERE public_id = $1)",
        )
        .bind(&ids[0])
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(first_event_count, 1);

        let mut first_race_headers = admin_headers.clone();
        first_race_headers.insert("idempotency-key", "status-race-key-001".parse().unwrap());
        let mut second_race_headers = admin_headers.clone();
        second_race_headers.insert("idempotency-key", "status-race-key-002".parse().unwrap());
        let (first_race, second_race) = tokio::join!(
            admin_set_application_status(
                State(state.clone()),
                first_race_headers,
                Path(ids[1].clone()),
                Json(ApplicationStatusRequest {
                    status: "accepted".to_owned(),
                    reason: None,
                    expected_status: Some("interview".to_owned()),
                }),
            ),
            admin_set_application_status(
                State(state.clone()),
                second_race_headers,
                Path(ids[1].clone()),
                Json(ApplicationStatusRequest {
                    status: "accepted".to_owned(),
                    reason: None,
                    expected_status: Some("interview".to_owned()),
                }),
            )
        );
        match (first_race, second_race) {
            (Ok(_), Err(ApiError::Conflict(_))) | (Err(ApiError::Conflict(_)), Ok(_)) => {}
            _ => panic!("Exactly one competing status update should succeed."),
        }
        let second_event_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM application_status_notifications WHERE application_id = (SELECT id FROM applications WHERE public_id = $1)",
        )
        .bind(&ids[1])
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(second_event_count, 1);

        let link = "Jadwal: https://example.test/briefing";
        let (_, Json(comment)) = admin_set_application_status(
            State(state.clone()),
            admin_headers.clone(),
            Path(ids[0].clone()),
            Json(ApplicationStatusRequest {
                status: "accepted".to_owned(),
                reason: Some(link.to_owned()),
                expected_status: Some("accepted".to_owned()),
            }),
        )
        .await
        .unwrap();
        assert_eq!(comment["event"]["kind"], "comment");
        assert_eq!(comment["event"]["author_name"], "Admin Uji");

        let Json(applications_before_announcement) =
            list_applications(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        assert_eq!(applications_before_announcement.data.len(), 2);
        assert!(applications_before_announcement
            .data
            .iter()
            .all(
                |application| application.status == "interview" && application.announcement_pending
            ));
        assert!(applications_before_announcement
            .data
            .iter()
            .all(|application| {
                application.status_history.0.iter().all(|event| {
                    !matches!(event.status.as_str(), "accepted" | "rejected")
                        && !(event.kind == "comment" && event.reason.as_deref() == Some(link))
                })
            }));
        let Json(hidden_notifications) =
            list_applicant_notifications(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        assert!(hidden_notifications.data.is_empty());
        assert_eq!(hidden_notifications.unread_count, 0);

        let _ =
            mark_all_applicant_notifications_read(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        let _ = clear_read_applicant_notifications(State(state.clone()), applicant_headers.clone())
            .await
            .unwrap();
        let Json(notifications) =
            list_applicant_notifications(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        assert!(notifications.data.is_empty());
        let Json(detail) = admin_get_application(
            State(state.clone()),
            admin_headers.clone(),
            Path(ids[0].clone()),
        )
        .await
        .unwrap();
        assert_eq!(detail.review_history.len(), 2);
        assert_eq!(detail.review_history[1].reason.as_deref(), Some(link));
        assert_eq!(detail.other_applications.len(), 1);
        assert_eq!(detail.other_applications[0].status, "accepted");
        let Json(applications) = list_applications(State(state.clone()), applicant_headers.clone())
            .await
            .unwrap();
        assert!(applications
            .data
            .iter()
            .all(|application| application.status == "interview"));
        assert!(matches!(
            choose_application(
                State(state.clone()),
                applicant_headers.clone(),
                Path(ids[0].clone())
            )
            .await,
            Err(ApiError::Conflict(_))
        ));

        sqlx::query("UPDATE application_batches SET interview_end = CURRENT_DATE - 3, announcement_start = CURRENT_DATE - 2, announcement_end = CURRENT_DATE - 1")
            .execute(&pool).await.unwrap();
        let Json(published_applications) =
            list_applications(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        assert!(published_applications
            .data
            .iter()
            .all(
                |application| application.status == "accepted" && !application.announcement_pending
            ));
        assert!(published_applications
            .data
            .iter()
            .any(|application| application
                .status_history
                .0
                .iter()
                .any(|event| event.kind == "comment"
                    && event.reason.as_deref() == Some(link)
                    && event.author_name.as_deref() == Some("Admin Uji"))));
        let Json(published_notifications) =
            list_applicant_notifications(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        assert_eq!(published_notifications.data.len(), 3);
        assert_eq!(published_notifications.unread_count, 3);
        assert_eq!(
            create_overdue_choice_reminders(&pool).await.unwrap(),
            vec![9701]
        );
        assert!(create_overdue_choice_reminders(&pool)
            .await
            .unwrap()
            .is_empty());
        assert!(matches!(
            choose_application(
                State(state.clone()),
                session(&other_token),
                Path(ids[0].clone())
            )
            .await,
            Err(ApiError::NotFound(_))
        ));
        let (first, second) = tokio::join!(
            choose_application(
                State(state.clone()),
                applicant_headers.clone(),
                Path(ids[0].clone())
            ),
            choose_application(
                State(state.clone()),
                applicant_headers.clone(),
                Path(ids[1].clone())
            ),
        );
        assert_ne!(first.is_ok(), second.is_ok());
        let chosen = if first.is_ok() { &ids[0] } else { &ids[1] };
        let _ = choose_application(
            State(state.clone()),
            applicant_headers.clone(),
            Path(chosen.clone()),
        )
        .await
        .unwrap();
        let Json(notifications) =
            list_applicant_notifications(State(state.clone()), applicant_headers.clone())
                .await
                .unwrap();
        assert_eq!(notifications.data.len(), 3);
        assert_eq!(notifications.unread_count, 3);
        let Json(applications) = list_applications(State(state), applicant_headers)
            .await
            .unwrap();
        assert_eq!(
            applications
                .data
                .iter()
                .filter(|application| application.status == "accepted")
                .count(),
            2
        );
        assert_eq!(
            applications
                .data
                .iter()
                .filter(|application| application.chosen_at.is_some())
                .count(),
            1
        );
    }

    #[cfg(feature = "postgres-migration-tests")]
    #[sqlx::test(migrations = "./migrations")]
    async fn single_accepted_unit_does_not_require_applicant_choice(pool: sqlx::PgPool) {
        use super::*;

        let public_id = Ulid::new().to_string();
        sqlx::query(
            "INSERT INTO applicants (id, name, password_hash) VALUES (9701, 'Pelamar Uji', 'hash')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO applications (applicant_id, target_department_id, batch_id, public_id, status)
             SELECT 9701, department.id, batch.id, $1, 'accepted'
             FROM (SELECT id FROM departments ORDER BY id LIMIT 1) department
             CROSS JOIN (SELECT id FROM application_batches ORDER BY id LIMIT 1) batch",
        )
        .bind(&public_id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE application_batches
             SET registration_start = CURRENT_DATE - 10, registration_end = CURRENT_DATE - 5,
                 interview_start = CURRENT_DATE - 4, interview_end = CURRENT_DATE - 3,
                 announcement_start = CURRENT_DATE - 2, announcement_end = CURRENT_DATE + 8",
        )
        .execute(&pool)
        .await
        .unwrap();

        let (token, token_hash) = create_token();
        sqlx::query("INSERT INTO applicant_tokens (token_hash, applicant_id, expires_at) VALUES ($1, 9701, NOW() + INTERVAL '1 day')")
            .bind(token_hash)
            .execute(&pool)
            .await
            .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            format!("{SESSION_COOKIE_NAME}={token}").parse().unwrap(),
        );
        let state = AppState {
            pool: pool.clone(),
            push_service: None,
            files: FileStore::new(std::env::temp_dir()),
            nik_crypto: Arc::new(NikCrypto::for_tests()),
        };

        let Json(applications) = list_applications(State(state.clone()), headers.clone())
            .await
            .unwrap();
        assert_eq!(applications.data.len(), 1);
        assert_eq!(applications.data[0].status, "accepted");
        assert!(applications.data[0].chosen_at.is_none());
        assert!(matches!(
            choose_application(State(state), headers, Path(public_id)).await,
            Err(ApiError::Conflict(_))
        ));
    }

    #[test]
    fn profile_division_without_department_allows_empty_or_manual_bureau() {
        let (div, unit) =
            resolve_origin_from_profile(Some("Divisi Kapal Niaga"), None, None, "").unwrap();
        assert_eq!(div, "Divisi Kapal Niaga");
        assert_eq!(unit, "");

        let (div, unit) = resolve_origin_from_profile(
            Some("Divisi Kapal Niaga"),
            None,
            None,
            "Sekretariat Divisi",
        )
        .unwrap();
        assert_eq!(div, "Divisi Kapal Niaga");
        assert_eq!(unit, "Sekretariat Divisi");
    }

    #[test]
    fn profile_department_is_authoritative_and_preserves_optional_manual_bureau() {
        let (div, unit) = resolve_origin_from_profile(
            Some("Divisi Kapal Niaga"),
            Some("Departemen Produksi"),
            Some("Biro Perencanaan"),
            "Departemen Palsu / Biro Palsu",
        )
        .unwrap();
        assert_eq!(div, "Divisi Kapal Niaga");
        assert_eq!(unit, "Departemen Produksi / Biro Perencanaan");

        let (div, unit) = resolve_origin_from_profile(
            Some("Divisi Kapal Niaga"),
            Some("Departemen Produksi"),
            None,
            "Departemen Produksi / Biro Manual",
        )
        .unwrap();
        assert_eq!(div, "Divisi Kapal Niaga");
        assert_eq!(unit, "Departemen Produksi / Biro Manual");

        let (div, unit) = resolve_origin_from_profile(
            Some("Divisi Kapal Niaga"),
            Some("Departemen Produksi"),
            None,
            "Departemen Palsu / Biro Manual",
        )
        .unwrap();
        assert_eq!(div, "Divisi Kapal Niaga");
        assert_eq!(unit, "Departemen Produksi");
    }

    #[test]
    fn missing_profile_division_is_rejected() {
        assert!(matches!(
            resolve_origin_from_profile(None, None, None, "Departemen Asal"),
            Err(ApiError::BadRequest(message)) if message.contains("Hubungi admin")
        ));
        assert!(matches!(
            resolve_origin_from_profile(Some("   "), None, None, ""),
            Err(ApiError::BadRequest(message)) if message.contains("Hubungi admin")
        ));
    }
}

use super::*;

const APPLICATION_TARGET_JOINS: &str = "LEFT JOIN job_postings AS target_job ON target_job.id = applications.job_id LEFT JOIN departments AS target_department ON target_department.id = applications.target_department_id LEFT JOIN divisions AS target_division ON target_division.id = target_department.division_id LEFT JOIN bureaus AS target_bureau ON target_bureau.id = applications.target_bureau_id LEFT JOIN application_batches ON application_batches.id = applications.batch_id";
fn application_target_label_sql() -> String {
    let bureau_label = bureau_target_label_sql("target_bureau");
    format!("CASE WHEN target_job.id IS NOT NULL THEN CONCAT_WS(' / ', target_job.division, target_job.department, NULLIF(target_job.unit, '')) ELSE CONCAT_WS(' / ', target_division.name, target_department.name, CASE WHEN target_bureau.id IS NOT NULL THEN {bureau_label} END) END")
}

fn application_target_fields() -> String {
    let target_label = application_target_label_sql();
    format!("applications.job_id, COALESCE(target_job.title, target_bureau.name, target_department.name) AS job_title, CASE WHEN target_job.id IS NOT NULL THEN CONCAT('job:', target_job.id) ELSE CONCAT('direct:', applications.target_department_id, ':', COALESCE(applications.target_bureau_id::text, '')) END AS target_key, COALESCE(target_job.target_level, CASE WHEN applications.target_bureau_id IS NOT NULL THEN 'bureau' WHEN target_department.is_secretariat THEN 'secretariat' ELSE 'department' END) AS target_level, {target_label} AS target_label, applications.position_description")
}

pub(super) async fn admin_list_notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AdminNotificationsResponse>, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_VIEW)?;
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let target_label = application_target_label_sql();
    let data = sqlx::query_as::<_, AdminApplicationNotification>(&format!(
        "SELECT notifications.id, applications.public_id AS application_id, applications.job_id, COALESCE(target_job.title, target_bureau.name, target_department.name) AS job_title, {target_label} AS target_label, COALESCE(applications.applicant_full_name, applicants.name) AS applicant_name, COALESCE(target_job.target_level, CASE WHEN applications.target_bureau_id IS NOT NULL THEN 'bureau' WHEN target_department.is_secretariat THEN 'secretariat' ELSE 'department' END) AS target_level, notifications.created_at::text AS created_at, notifications.read_at::text AS read_at FROM admin_application_notifications AS notifications JOIN applications ON applications.id = notifications.application_id JOIN applicants ON applicants.id = applications.applicant_id {APPLICATION_TARGET_JOINS} WHERE notifications.admin_id = $1 AND {scope_filter} ORDER BY notifications.created_at DESC, notifications.id DESC LIMIT 50"
    ))
    .bind(admin.id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let unread_count = sqlx::query_scalar::<_, i64>(&format!(
        "SELECT COUNT(*) FROM admin_application_notifications AS notifications JOIN applications ON applications.id = notifications.application_id {APPLICATION_TARGET_JOINS} WHERE notifications.admin_id = $1 AND notifications.read_at IS NULL AND {scope_filter}"
    ))
    .bind(admin.id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_one(&state.pool)
    .await
    .map_err(internal_error)?;
    let read_count = sqlx::query_scalar::<_, i64>(&format!(
        "SELECT COUNT(*) FROM admin_application_notifications AS notifications JOIN applications ON applications.id = notifications.application_id {APPLICATION_TARGET_JOINS} WHERE notifications.admin_id = $1 AND notifications.read_at IS NOT NULL AND {scope_filter}"
    ))
    .bind(admin.id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_one(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(AdminNotificationsResponse {
        data,
        unread_count,
        read_count,
    }))
}

pub(super) async fn admin_mark_notification_read(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_VIEW)?;
    let result = sqlx::query(&format!(
        "UPDATE admin_application_notifications AS notifications SET read_at = COALESCE(notifications.read_at, NOW()) FROM applications {APPLICATION_TARGET_JOINS} WHERE notifications.id = $1 AND notifications.admin_id = $2 AND notifications.application_id = applications.id AND ($3 IN ('super_admin', 'admin') OR ($3 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $4) OR ($3 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $5))"
    ))
    .bind(id)
    .bind(admin.id)
    .bind(admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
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

/// Marks every unread notification in the admin's scope as read (the "Tandai semua terbaca" button).
/// Already-read notifications keep their original read time.
pub(super) async fn admin_mark_all_notifications_read(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_VIEW)?;
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let result = sqlx::query(&format!(
        "UPDATE admin_application_notifications AS notifications SET read_at = NOW() FROM applications {APPLICATION_TARGET_JOINS} WHERE notifications.application_id = applications.id AND notifications.admin_id = $1 AND notifications.read_at IS NULL AND {scope_filter}"
    ))
    .bind(admin.id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(json!({
        "updated_count": result.rows_affected(),
        "message": "Semua notifikasi ditandai sudah dibaca."
    })))
}

pub(super) async fn admin_clear_read_notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_VIEW)?;
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let result = sqlx::query(&format!(
        "DELETE FROM admin_application_notifications AS notifications USING applications {APPLICATION_TARGET_JOINS} WHERE notifications.application_id = applications.id AND notifications.admin_id = $1 AND notifications.read_at IS NOT NULL AND {scope_filter}"
    ))
    .bind(admin.id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(json!({
        "deleted_count": result.rows_affected(),
        "message": "Notifikasi yang sudah dibaca berhasil dihapus."
    })))
}

pub(super) async fn admin_list_applications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AdminApplicationsResponse>, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_VIEW)?;
    let scope_filter = "($1 IN ('super_admin', 'admin') OR ($1 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $2) OR ($1 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $3))";
    let target_fields = application_target_fields();
    let mut data = sqlx::query_as::<_, AdminApplication>(
        &format!("SELECT applications.public_id AS id, applications.chosen_at::text AS chosen_at, applications.batch_id, application_batches.name AS batch_name, COALESCE(applications.applicant_full_name, applicants.name) AS applicant_name, COALESCE(applicants.email, '') AS applicant_email, applicants.nik AS applicant_nik, {target_fields}, applications.employee_number, applications.origin_division, applications.origin_unit, applications.education_level, applications.study_field, applications.current_position, applications.current_unit, applications.motivation, applications.status, (SELECT COUNT(*) FROM applicant_documents WHERE applicant_id = applications.applicant_id) AS documents_count, applications.created_at::text AS created_at FROM applications JOIN applicants ON applicants.id = applications.applicant_id {APPLICATION_TARGET_JOINS} WHERE {scope_filter} ORDER BY applications.created_at DESC"),
    )
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    for application in &mut data {
        application.applicant_nik = state
            .nik_crypto
            .decrypt_optional(application.applicant_nik.take())?;
    }
    Ok(Json(AdminApplicationsResponse { data }))
}

pub(super) async fn admin_get_application(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(public_id): Path<String>,
) -> Result<Json<AdminApplicationDetail>, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_VIEW)?;
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let (internal_id, applicant_id) = sqlx::query_as::<_, (i64, i64)>(
        &format!("SELECT applications.id, applications.applicant_id FROM applications {APPLICATION_TARGET_JOINS} WHERE applications.public_id = $1 AND {scope_filter}"),
    )
    .bind(&public_id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::NotFound("Lamaran tidak ditemukan."))?;
    let target_fields = application_target_fields();
    let application = sqlx::query_as::<_, AdminApplication>(
        &format!("SELECT applications.public_id AS id, applications.chosen_at::text AS chosen_at, applications.batch_id, application_batches.name AS batch_name, COALESCE(applications.applicant_full_name, applicants.name) AS applicant_name, COALESCE(applicants.email, '') AS applicant_email, applicants.nik AS applicant_nik, {target_fields}, applications.employee_number, applications.origin_division, applications.origin_unit, applications.education_level, applications.study_field, applications.current_position, applications.current_unit, applications.motivation, applications.status, (SELECT COUNT(*) FROM applicant_documents WHERE applicant_id = applications.applicant_id) AS documents_count, applications.created_at::text AS created_at FROM applications JOIN applicants ON applicants.id = applications.applicant_id {APPLICATION_TARGET_JOINS} WHERE applications.id = $1"),
    )
    .bind(internal_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?;
    let Some(mut application) = application else {
        return Err(ApiError::NotFound("Lamaran tidak ditemukan."));
    };
    application.applicant_nik = state
        .nik_crypto
        .decrypt_optional(application.applicant_nik.take())?;
    let documents = sqlx::query_as::<_, ApplicationDocumentSummary>(
        "SELECT id, document_type, file_name, file_size FROM applicant_documents WHERE applicant_id = $1 ORDER BY created_at, id",
    )
    .bind(applicant_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let review_history = sqlx::query_as::<_, ApplicationReviewEvent>(
        "SELECT id, kind, previous_status, new_status, reason, author_name, created_at::text AS created_at
         FROM application_status_notifications
         WHERE application_id = $1 AND kind IN ('status', 'comment') ORDER BY created_at, id",
    )
    .bind(internal_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    // Only return the decision summary for other targets, even if the admin cannot open them.
    let target_label = application_target_label_sql();
    let other_applications = sqlx::query_as::<_, RelatedApplication>(&format!(
        "SELECT {target_label} AS target_label, applications.status, applications.chosen_at::text AS chosen_at
         FROM applications {APPLICATION_TARGET_JOINS}
         WHERE applications.applicant_id = $1 AND applications.id <> $2
           AND applications.batch_id IS NOT DISTINCT FROM $3
         ORDER BY applications.created_at, applications.id"
    ))
    .bind(applicant_id)
    .bind(internal_id)
    .bind(application.batch_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(AdminApplicationDetail {
        application,
        documents,
        review_history,
        other_applications,
    }))
}

pub(super) async fn admin_download_application_document(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((public_id, document_id)): Path<(String, i64)>,
) -> Result<Response, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_DOWNLOAD_DOCUMENTS)?;
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let applicant_id = sqlx::query_scalar::<_, i64>(
        &format!("SELECT applications.applicant_id FROM applications {APPLICATION_TARGET_JOINS} WHERE applications.public_id = $1 AND {scope_filter}"),
    )
    .bind(&public_id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::NotFound("Lamaran tidak ditemukan."))?;
    let document = sqlx::query_as::<_, ApplicationDocumentFile>(
        "SELECT document_type, content, storage_path FROM applicant_documents WHERE id = $1 AND applicant_id = $2",
    )
    .bind(document_id)
    .bind(applicant_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::NotFound("Dokumen lamaran tidak ditemukan."))?;
    let content = state
        .files
        .load(document.storage_path.as_deref(), document.content)
        .await
        .map_err(internal_error)?;
    let document_label = match document.document_type.as_str() {
        "cv" => "cv".to_owned(),
        "cover_letter" => "cover-letter".to_owned(),
        "certificate" => "certificate".to_owned(),
        "supporting_document" => format!("supporting-document-{document_id}"),
        _ => return Err(ApiError::Internal),
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(CACHE_CONTROL, "private, no-store")
        .header(CONTENT_TYPE, "application/pdf")
        .header(
            CONTENT_DISPOSITION,
            format!("attachment; filename=\"application-{public_id}-{document_label}.pdf\""),
        )
        .header("x-content-type-options", "nosniff")
        .body(Body::from(content))
        .map_err(internal_error)
}

/// Downloads every PDF of one application as a single ZIP. Same access rules as a single document:
/// `applications.download_documents` plus the admin's organization scope.
pub(super) async fn admin_download_application_documents_archive(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(public_id): Path<String>,
) -> Result<Response, ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_DOWNLOAD_DOCUMENTS)?;
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let applicant_id = sqlx::query_scalar::<_, i64>(
        &format!("SELECT applications.applicant_id FROM applications {APPLICATION_TARGET_JOINS} WHERE applications.public_id = $1 AND {scope_filter}"),
    )
    .bind(&public_id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::NotFound("Lamaran tidak ditemukan."))?;
    let rows = sqlx::query_as::<_, (i64, String, Option<Vec<u8>>, Option<String>)>(
        "SELECT id, document_type, content, storage_path FROM applicant_documents WHERE applicant_id = $1 ORDER BY created_at, id",
    )
    .bind(applicant_id)
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    if rows.is_empty() {
        return Err(ApiError::NotFound("Lamaran ini belum memiliki berkas."));
    }
    let mut documents = Vec::with_capacity(rows.len());
    for (id, document_type, content, storage_path) in rows {
        let content = state
            .files
            .load(storage_path.as_deref(), content)
            .await
            .map_err(internal_error)?;
        documents.push((id, document_type, content));
    }
    let mut used_names = std::collections::HashSet::new();
    let entries = documents
        .into_iter()
        .map(|(id, document_type, content)| {
            let base = match document_type.as_str() {
                "cv" => "cv",
                "cover_letter" => "cover-letter",
                "certificate" => "certificate",
                "supporting_document" => "supporting-document",
                _ => return Err(ApiError::Internal),
            };
            let name = if document_type != "supporting_document"
                && used_names.insert(format!("{base}.pdf"))
            {
                format!("{base}.pdf")
            } else {
                format!("{base}-{id}.pdf")
            };
            Ok((name, content))
        })
        .collect::<Result<Vec<_>, ApiError>>()?;
    let archive = build_stored_zip(&entries).ok_or(ApiError::Internal)?;

    Response::builder()
        .status(StatusCode::OK)
        .header(CACHE_CONTROL, "private, no-store")
        .header(CONTENT_TYPE, "application/zip")
        .header(
            CONTENT_DISPOSITION,
            format!("attachment; filename=\"application-{public_id}-documents.zip\""),
        )
        .header("x-content-type-options", "nosniff")
        .body(Body::from(archive))
        .map_err(internal_error)
}

pub(super) async fn admin_set_application_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(public_id): Path<String>,
    Json(request): Json<ApplicationStatusRequest>,
) -> Result<(HeaderMap, Json<serde_json::Value>), ApiError> {
    let admin = authorized_admin_context(&state.pool, &headers).await?;
    admin.require_permission(APPLICATIONS_CHANGE_STATUS)?;
    let status = request.status.trim().to_ascii_lowercase();
    if !matches!(
        status.as_str(),
        "submitted" | "screening" | "interview" | "accepted" | "rejected"
    ) {
        return Err(ApiError::BadRequest("Status lamaran tidak valid."));
    }
    let idempotency_key = read_idempotency_key(&headers)?;
    let idempotency_scope = format!("admin-application-status:{}", admin.id);
    let expected_status = request
        .expected_status
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let reason_for_fingerprint = request.reason.as_deref().unwrap_or("").trim();
    let fingerprint = request_fingerprint(&[
        public_id.as_bytes(),
        status.as_bytes(),
        expected_status.as_bytes(),
        reason_for_fingerprint.as_bytes(),
    ]);
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    if let Some(key) = &idempotency_key {
        if let Claim::Replay(response) =
            claim_idempotency_key(&mut transaction, &idempotency_scope, key, &fingerprint).await?
        {
            return Ok((replayed_headers(), Json(response)));
        }
    }
    let scope_filter = "($2 IN ('super_admin', 'admin') OR ($2 = 'division_head' AND COALESCE(target_job.division_id, target_division.id) = $3) OR ($2 = 'department_head' AND COALESCE(target_job.department_id, applications.target_department_id) = $4))";
    let target = sqlx::query_as::<_, (i64, i64)>(
        &format!("SELECT applications.id, applications.applicant_id FROM applications {APPLICATION_TARGET_JOINS} WHERE applications.public_id = $1 AND {scope_filter}"),
    )
    .bind(&public_id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(internal_error)?;
    let Some((target_application_id, target_applicant_id)) = target else {
        return Err(ApiError::NotFound("Lamaran tidak ditemukan."));
    };
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(target_applicant_id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    let current = sqlx::query_as::<_, (i64, i64, String)>(
        &format!("SELECT applications.id, applications.applicant_id, applications.status FROM applications {APPLICATION_TARGET_JOINS} WHERE applications.id = $1 AND {scope_filter} FOR UPDATE OF applications"),
    )
    .bind(target_application_id)
    .bind(&admin.admin_role)
    .bind(admin.division_id)
    .bind(admin.department_id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(internal_error)?;
    let Some((application_id, applicant_id, previous_status)) = current else {
        return Err(ApiError::NotFound("Lamaran tidak ditemukan."));
    };
    let status_changed = previous_status != status;
    if request
        .expected_status
        .as_deref()
        .is_some_and(|expected| !expected.trim().eq_ignore_ascii_case(&previous_status))
    {
        return Err(ApiError::Conflict(
            "Status lamaran sudah diubah admin lain. Muat ulang lalu periksa kembali.",
        ));
    }
    if !is_valid_application_status_transition(&previous_status, &status) {
        return Err(ApiError::Conflict(
            "Perubahan status tidak sesuai tahapan lamaran.",
        ));
    }
    let reason =
        validate_application_status_reason(&status, request.reason.as_deref(), status_changed)
            .map_err(ApiError::BadRequest)?;
    if status_changed {
        sqlx::query("UPDATE applications SET status = $2 WHERE id = $1")
            .bind(application_id)
            .bind(&status)
            .execute(&mut *transaction)
            .await
            .map_err(internal_error)?;
    }
    let saved_event = status_changed || reason.is_some();
    let kind = if status_changed { "status" } else { "comment" };
    let event = if saved_event {
        Some(sqlx::query_as::<_, ApplicationReviewEvent>(
            "INSERT INTO application_status_notifications
                (application_id, applicant_id, previous_status, new_status, reason, author_name, kind)
             SELECT $1, $2, $3, $4, $5, name, $7 FROM admins WHERE id = $6
             RETURNING id, kind, previous_status, new_status, reason, author_name, created_at::text AS created_at",
        )
        .bind(application_id)
        .bind(applicant_id)
        .bind(previous_status)
        .bind(&status)
        .bind(reason)
        .bind(admin.id)
        .bind(kind)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?)
    } else {
        None
    };
    if status_changed {
        if let Some(event) = &event {
            let target: String = sqlx::query_scalar(&format!(
                "SELECT {} FROM applications {APPLICATION_TARGET_JOINS} WHERE applications.id = $1",
                application_target_label_sql()
            ))
            .bind(application_id)
            .fetch_one(&mut *transaction)
            .await
            .map_err(internal_error)?;
            email_blast::enqueue_status(
                &mut transaction,
                event,
                application_id,
                applicant_id,
                &target,
            )
            .await?;
        }
    }
    let response = json!({
        "message": if status_changed { "Status lamaran berhasil diperbarui." } else { "Komentar berhasil disimpan." },
        "status": status,
        "event": event,
    });
    if let Some(key) = &idempotency_key {
        complete_idempotency_key(&mut transaction, &idempotency_scope, key, &response).await?;
    }
    transaction.commit().await.map_err(internal_error)?;
    if saved_event {
        if matches!(status.as_str(), "accepted" | "rejected") {
            dispatch_published_application_decision_pushes(&state.pool, state.push_service.clone())
                .await;
        } else {
            dispatch_applicant_push(
                state.pool.clone(),
                state.push_service.clone(),
                applicant_id,
                if status_changed {
                    status.clone()
                } else {
                    kind.to_owned()
                },
            );
        }
    }
    Ok((HeaderMap::new(), Json(response)))
}

pub(super) fn is_valid_application_status_transition(
    previous_status: &str,
    new_status: &str,
) -> bool {
    previous_status == new_status
        || matches!(
            (previous_status, new_status),
            ("submitted", "screening")
                | ("submitted", "rejected")
                | ("screening", "interview")
                | ("screening", "rejected")
                | ("interview", "accepted" | "rejected")
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "postgres-migration-tests")]
    #[sqlx::test(migrations = "./migrations")]
    async fn new_applications_follow_admin_target_hierarchy(pool: PgPool) {
        use axum::extract::FromRequest;

        sqlx::raw_sql(
            "INSERT INTO divisions (id, name) VALUES (9101, 'Divisi Uji A'), (9102, 'Divisi Uji B');
             INSERT INTO departments (id, division_id, name, is_vacancy_unit, is_secretariat) VALUES
                 (9201, 9101, 'Departemen Teknik', TRUE, FALSE),
                 (9202, 9101, 'Sekretariat Divisi Uji A', TRUE, TRUE),
                 (9203, 9102, 'Departemen Teknik', TRUE, FALSE);
             INSERT INTO bureaus (id, department_id, name, unit_type, is_vacancy_unit)
                 VALUES (9301, 9201, 'Bengkel Las', 'bengkel', TRUE);
             INSERT INTO admins (id, name, admin_role, division_id, department_id, password_hash) VALUES
                 (9400, 'Super Admin Uji', 'super_admin', NULL, NULL, 'hash'),
                 (9401, 'Kadiv A', 'division_head', 9101, NULL, 'hash'),
                 (9402, 'Kadep A', 'department_head', NULL, 9201, 'hash'),
                 (9403, 'Kadiv B', 'division_head', 9102, NULL, 'hash'),
                 (9404, 'Kadep B', 'department_head', NULL, 9203, 'hash');
             INSERT INTO admin_permissions (admin_id, permission_key)
                 SELECT id, 'applications.view' FROM admins WHERE id BETWEEN 9401 AND 9404;
             INSERT INTO applicants (id, name, employee_number, division_id, department_id, password_hash)
                 VALUES (9501, 'Pelamar Uji', '9501', 9102, 9203, 'hash');
             INSERT INTO applicant_documents (applicant_id, document_type, file_name, file_size, content)
                 VALUES (9501, 'cv', 'cv.pdf', 8, convert_to('%PDF-1.7', 'UTF8'));
             UPDATE application_batches
                 SET registration_start = (NOW() AT TIME ZONE 'Asia/Jakarta')::date - 1,
                     registration_end = (NOW() AT TIME ZONE 'Asia/Jakarta')::date + 1,
                     interview_start = (NOW() AT TIME ZONE 'Asia/Jakarta')::date + 2,
                     interview_end = (NOW() AT TIME ZONE 'Asia/Jakarta')::date + 3;",
        )
        .execute(&pool)
        .await
        .unwrap();

        let state = AppState {
            pool,
            push_service: None,
            files: FileStore::new(std::env::temp_dir().join("app-backend-test-storage")),
            nik_crypto: Arc::new(NikCrypto::for_tests()),
        };
        let (applicant_token, token_hash) = create_token();
        sqlx::query("INSERT INTO applicant_tokens (applicant_id, token_hash, expires_at) VALUES (9501, $1, NOW() + INTERVAL '1 day')")
            .bind(token_hash)
            .execute(&state.pool)
            .await
            .unwrap();
        let session_headers = |token: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(
                COOKIE,
                format!("{SESSION_COOKIE_NAME}={token}").parse().unwrap(),
            );
            headers
        };
        let applicant_headers = session_headers(&applicant_token);

        let mut submissions = Vec::new();
        for (department_id, bureau_id, label) in [
            (9201, None, "Divisi Uji A / Departemen Teknik"),
            (
                9201,
                Some(9301),
                "Divisi Uji A / Departemen Teknik / Bengkel Las",
            ),
            (9202, None, "Divisi Uji A / Sekretariat Divisi Uji A"),
            (9203, None, "Divisi Uji B / Departemen Teknik"),
        ] {
            let mut fields = vec![
                ("target_department_id", department_id.to_string()),
                ("employee_number", "9501".to_owned()),
                ("applicant_full_name", "Pelamar Uji".to_owned()),
                ("education_level", "D4/S1".to_owned()),
                ("study_field", "Teknik".to_owned()),
                ("motivation", "Pengembangan karier".to_owned()),
            ];
            if let Some(bureau_id) = bureau_id {
                fields.push(("target_bureau_id", bureau_id.to_string()));
            }
            let mut body = String::new();
            for (field, value) in fields {
                body.push_str(&format!("--scope-test\r\nContent-Disposition: form-data; name=\"{field}\"\r\n\r\n{value}\r\n"));
            }
            body.push_str("--scope-test--\r\n");
            let request = Request::builder()
                .header(CONTENT_TYPE, "multipart/form-data; boundary=scope-test")
                .body(Body::from(body))
                .unwrap();
            let multipart = Multipart::from_request(request, &state).await.unwrap();
            let (_, Json(application)) =
                create_application(State(state.clone()), applicant_headers.clone(), multipart)
                    .await
                    .unwrap();
            submissions.push((
                application["application_id"].as_str().unwrap().to_owned(),
                label,
            ));
        }

        for (admin_id, visible) in [
            (9400, &submissions[..]),
            (9401, &submissions[..3]),
            (9402, &submissions[..2]),
            (9403, &submissions[3..]),
            (9404, &submissions[3..]),
        ] {
            let (token, token_hash) = create_token();
            sqlx::query("INSERT INTO admin_tokens (admin_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')")
                .bind(admin_id)
                .bind(token_hash)
                .execute(&state.pool)
                .await
                .unwrap();
            let headers = session_headers(&token);
            let mut expected: Vec<(&str, &str)> = visible
                .iter()
                .map(|(id, label)| (id.as_str(), *label))
                .collect();
            expected.sort_unstable();

            let Json(rows) = admin_list_applications(State(state.clone()), headers.clone())
                .await
                .unwrap();
            let mut actual: Vec<_> = rows
                .data
                .iter()
                .map(|row| (row.id.as_str(), row.target_label.as_str()))
                .collect();
            actual.sort_unstable();
            assert_eq!(actual, expected, "application list for admin {admin_id}");

            let Json(notifications) =
                admin_list_notifications(State(state.clone()), headers.clone())
                    .await
                    .unwrap();
            let mut actual: Vec<_> = notifications
                .data
                .iter()
                .map(|row| (row.application_id.as_str(), row.target_label.as_str()))
                .collect();
            actual.sort_unstable();
            assert_eq!(actual, expected, "notifications for admin {admin_id}");
            assert_eq!(notifications.unread_count, expected.len() as i64);

            let Json(metrics) = admin_dashboard(
                State(state.clone()),
                headers.clone(),
                Query(AdminDashboardQuery { batch_id: None }),
            )
            .await
            .unwrap();
            assert_eq!(metrics.applications_total, expected.len() as i64);

            for (id, label) in &submissions {
                let detail =
                    admin_get_application(State(state.clone()), headers.clone(), Path(id.clone()))
                        .await;
                if expected.contains(&(id.as_str(), *label)) {
                    assert_eq!(detail.unwrap().0.application.target_label, *label);
                } else {
                    assert!(matches!(detail, Err(ApiError::NotFound(_))));
                }
            }

            if admin_id == 9400 {
                let Json(accounts) = admin_list_admin_accounts(State(state.clone()), headers)
                    .await
                    .unwrap();
                let scope_label = |id| {
                    accounts["data"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|account| account["id"] == id)
                        .unwrap()["scope_label"]
                        .as_str()
                        .unwrap()
                };
                assert_eq!(scope_label(9401), "Divisi Uji A");
                assert_eq!(scope_label(9402), "Divisi Uji A / Departemen Teknik");
                assert_eq!(scope_label(9404), "Divisi Uji B / Departemen Teknik");
            }
        }
    }

    #[test]
    fn application_status_transitions_follow_the_selection_stages() {
        assert!(is_valid_application_status_transition(
            "submitted",
            "screening"
        ));
        assert!(is_valid_application_status_transition(
            "submitted",
            "rejected"
        ));
        assert!(is_valid_application_status_transition(
            "screening",
            "interview"
        ));
        assert!(is_valid_application_status_transition(
            "screening",
            "rejected"
        ));
        assert!(is_valid_application_status_transition(
            "interview",
            "accepted"
        ));
        assert!(is_valid_application_status_transition(
            "interview",
            "rejected"
        ));
        assert!(is_valid_application_status_transition(
            "accepted", "accepted"
        ));
        assert!(is_valid_application_status_transition(
            "rejected", "rejected"
        ));

        assert!(!is_valid_application_status_transition(
            "submitted",
            "interview"
        ));
        assert!(!is_valid_application_status_transition(
            "submitted",
            "accepted"
        ));
        assert!(!is_valid_application_status_transition(
            "screening",
            "accepted"
        ));
        assert!(!is_valid_application_status_transition(
            "accepted", "rejected"
        ));
        assert!(!is_valid_application_status_transition(
            "rejected",
            "screening"
        ));
    }
}

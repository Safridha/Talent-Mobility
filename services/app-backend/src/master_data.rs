use super::*;

#[derive(Deserialize)]
pub(super) struct MasterDivisionRequest {
    pub(super) name: String,
}

#[derive(Deserialize)]
pub(super) struct MasterDepartmentRequest {
    pub(super) division_id: i64,
    pub(super) name: String,
    #[serde(default)]
    pub(super) is_secretariat: bool,
}

#[derive(Deserialize)]
pub(super) struct MasterBureauRequest {
    pub(super) department_id: i64,
    pub(super) name: String,
    pub(super) unit_type: String,
}

fn master_name(value: &str) -> Result<String, ApiError> {
    let name = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 200 {
        return Err(ApiError::BadRequest(
            "Nama wajib diisi dan maksimal 200 karakter.",
        ));
    }
    Ok(name)
}

fn master_write_error(
    error: sqlx::Error,
    duplicate: &'static str,
    in_use: &'static str,
) -> ApiError {
    if is_unique_violation(&error) {
        ApiError::Conflict(duplicate)
    } else if is_foreign_key_violation(&error) {
        ApiError::Conflict(in_use)
    } else {
        internal_error(error)
    }
}

pub(super) async fn admin_list_master_data(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    authorized_operational_admin(&state.pool, &headers)
        .await?
        .require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let divisions = sqlx::query_as::<_, (i64, String, i64, bool)>(
        "SELECT divisions.id, divisions.name, (SELECT COUNT(*) FROM applicants WHERE applicants.division_id = divisions.id)::BIGINT, divisions.is_vacancy_unit FROM divisions ORDER BY lower(divisions.name)",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let departments = sqlx::query_as::<_, (i64, i64, String, i64, bool, bool)>(
        "SELECT departments.id, departments.division_id, departments.name, (SELECT COUNT(*) FROM applicants WHERE applicants.department_id = departments.id)::BIGINT, departments.is_vacancy_unit, departments.is_secretariat FROM departments ORDER BY lower(departments.name)",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let bureaus = sqlx::query_as::<_, (i64, i64, String, i64, bool, String)>(
        "SELECT bureaus.id, bureaus.department_id, bureaus.name, (SELECT COUNT(*) FROM applicants WHERE applicants.bureau_id = bureaus.id)::BIGINT, bureaus.is_vacancy_unit, bureaus.unit_type FROM bureaus ORDER BY lower(bureaus.name)",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(json!({
        "divisions": divisions.iter().map(|(id, name, accounts, active)| json!({ "id": id, "name": name, "accounts_count": accounts, "is_vacancy_unit": active })).collect::<Vec<_>>(),
        "departments": departments.iter().map(|(id, division_id, name, accounts, active, secretariat)| json!({ "id": id, "division_id": division_id, "name": name, "accounts_count": accounts, "is_vacancy_unit": active, "is_secretariat": secretariat })).collect::<Vec<_>>(),
        "bureaus": bureaus.iter().map(|(id, department_id, name, accounts, active, unit_type)| json!({ "id": id, "department_id": department_id, "name": name, "accounts_count": accounts, "is_vacancy_unit": active, "unit_type": unit_type })).collect::<Vec<_>>(),
    })))
}

pub(super) async fn admin_create_master_division(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<MasterDivisionRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let name = master_name(&request.name)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let id = sqlx::query_scalar::<_, i64>("INSERT INTO divisions (name) VALUES ($1) RETURNING id")
        .bind(&name)
        .fetch_one(&mut *transaction)
        .await
        .map_err(|error| {
            master_write_error(error, "Divisi sudah ada.", "Divisi tidak dapat disimpan.")
        })?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "create",
        "employee_division",
        &id.to_string(),
        json!({ "name": name }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Divisi ditambahkan.", "id": id })))
}

pub(super) async fn admin_update_master_division(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(request): Json<MasterDivisionRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let name = master_name(&request.name)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let result = sqlx::query("UPDATE divisions SET name = $1 WHERE id = $2")
        .bind(&name)
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| {
            master_write_error(
                error,
                "Divisi dengan nama itu sudah ada.",
                "Divisi tidak dapat disimpan.",
            )
        })?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound("Divisi tidak ditemukan."));
    }
    sqlx::query("UPDATE job_postings SET division = $1 WHERE division_id = $2")
        .bind(&name)
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "update",
        "employee_division",
        &id.to_string(),
        json!({ "name": name }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Divisi diperbarui." })))
}

pub(super) async fn admin_delete_master_division(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let result = sqlx::query("DELETE FROM divisions WHERE id = $1 AND NOT is_vacancy_unit")
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| {
            master_write_error(
                error,
                "Divisi sudah ada.",
                "Divisi masih memiliki departemen, digunakan di Lowongan, atau dipakai akun pelamar.",
            )
        })?;
    if result.rows_affected() == 0 {
        return if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM divisions WHERE id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?
        {
            Err(ApiError::Conflict("Divisi masih aktif di Lowongan."))
        } else {
            Err(ApiError::NotFound("Divisi tidak ditemukan."))
        };
    }
    record_admin_audit(
        &mut transaction,
        admin.id,
        "delete",
        "employee_division",
        &id.to_string(),
        json!({}),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Divisi dihapus." })))
}

pub(super) async fn admin_create_master_department(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<MasterDepartmentRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let name = master_name(&request.name)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO departments (division_id, name, is_secretariat) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(request.division_id)
    .bind(&name)
    .bind(request.is_secretariat)
    .fetch_one(&mut *transaction)
    .await
    .map_err(|error| {
        master_write_error(
            error,
            "Departemen sudah ada di divisi ini.",
            "Divisi tidak ditemukan.",
        )
    })?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "create",
        "employee_department",
        &id.to_string(),
        json!({ "name": name, "division_id": request.division_id }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(
        json!({ "message": "Departemen ditambahkan.", "id": id }),
    ))
}

pub(super) async fn admin_update_master_department(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(request): Json<MasterDepartmentRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let name = master_name(&request.name)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let result =
        sqlx::query("UPDATE departments SET name = $1, division_id = $2 WHERE id = $3 AND (division_id = $2 OR NOT EXISTS (SELECT 1 FROM admins WHERE department_id = $3))")
            .bind(&name)
            .bind(request.division_id)
            .bind(id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| {
                master_write_error(
                    error,
                    "Departemen dengan nama itu sudah ada di divisi tersebut.",
                    "Departemen masih dipakai akun pelamar, divisinya tidak dapat dipindahkan.",
                )
            })?;
    if result.rows_affected() == 0 {
        return if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM departments WHERE id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?
        {
            Err(ApiError::Conflict(
                "Departemen masih menjadi wilayah akses admin.",
            ))
        } else {
            Err(ApiError::NotFound("Departemen tidak ditemukan."))
        };
    }
    sqlx::query(
        "UPDATE job_postings SET department = CASE WHEN target_level = 'secretariat' THEN department ELSE $1 END, unit = CASE WHEN target_level = 'secretariat' THEN $1 ELSE unit END WHERE department_id = $2",
    )
    .bind(&name)
    .bind(id)
    .execute(&mut *transaction)
    .await
    .map_err(internal_error)?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "update",
        "employee_department",
        &id.to_string(),
        json!({ "name": name, "division_id": request.division_id }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Departemen diperbarui." })))
}

pub(super) async fn admin_delete_master_department(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let result = sqlx::query("DELETE FROM departments WHERE id = $1 AND NOT is_vacancy_unit")
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| {
            master_write_error(
                error,
                "Departemen sudah ada.",
                "Departemen masih memiliki biro, digunakan di Lowongan, atau dipakai akun pelamar.",
            )
        })?;
    if result.rows_affected() == 0 {
        return if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM departments WHERE id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?
        {
            Err(ApiError::Conflict("Departemen masih aktif di Lowongan."))
        } else {
            Err(ApiError::NotFound("Departemen tidak ditemukan."))
        };
    }
    record_admin_audit(
        &mut transaction,
        admin.id,
        "delete",
        "employee_department",
        &id.to_string(),
        json!({}),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Departemen dihapus." })))
}

/// Divisi/Departemen choices for an applicant editing their own roster details.
pub(super) async fn account_list_master_data(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    if account.role != "applicant" {
        return Err(ApiError::Forbidden);
    }
    let divisions =
        sqlx::query_as::<_, (i64, String)>("SELECT id, name FROM divisions ORDER BY lower(name)")
            .fetch_all(&state.pool)
            .await
            .map_err(internal_error)?;
    let departments = sqlx::query_as::<_, (i64, i64, String)>(
        "SELECT id, division_id, name FROM departments ORDER BY lower(name)",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    let bureaus = sqlx::query_as::<_, (i64, i64, String)>(
        "SELECT id, department_id, name FROM bureaus ORDER BY lower(name)",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(internal_error)?;
    Ok(Json(json!({
        "divisions": divisions.iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>(),
        "departments": departments.iter().map(|(id, division_id, name)| json!({ "id": id, "division_id": division_id, "name": name })).collect::<Vec<_>>(),
        "bureaus": bureaus.iter().map(|(id, department_id, name)| json!({ "id": id, "department_id": department_id, "name": name })).collect::<Vec<_>>(),
    })))
}

pub(super) async fn admin_create_master_bureau(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<MasterBureauRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let name = master_name(&request.name)?;
    let unit_type = validate_bureau_unit_type(&request.unit_type)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO bureaus (department_id, name, unit_type) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(request.department_id)
    .bind(&name)
    .bind(unit_type)
    .fetch_one(&mut *transaction)
    .await
    .map_err(|error| {
        master_write_error(
            error,
            "Biro sudah ada di departemen ini.",
            "Departemen tidak ditemukan.",
        )
    })?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "create",
        "employee_bureau",
        &id.to_string(),
        json!({ "name": name, "department_id": request.department_id }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Biro ditambahkan.", "id": id })))
}

pub(super) async fn admin_update_master_bureau(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(request): Json<MasterBureauRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let name = master_name(&request.name)?;
    let unit_type = validate_bureau_unit_type(&request.unit_type)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let result = sqlx::query(
        "UPDATE bureaus SET name = $1, department_id = $2, unit_type = $4 WHERE id = $3",
    )
    .bind(&name)
    .bind(request.department_id)
    .bind(id)
    .bind(unit_type)
    .execute(&mut *transaction)
    .await
    .map_err(|error| {
        master_write_error(
            error,
            "Biro dengan nama itu sudah ada di departemen tersebut.",
            "Biro masih dipakai akun pelamar, departemennya tidak dapat dipindahkan.",
        )
    })?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound("Biro tidak ditemukan."));
    }
    sqlx::query("UPDATE job_postings SET unit = $1 WHERE bureau_id = $2")
        .bind(&name)
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "update",
        "employee_bureau",
        &id.to_string(),
        json!({ "name": name, "department_id": request.department_id }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Biro diperbarui." })))
}

pub(super) async fn admin_delete_master_bureau(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_operational_admin(&state.pool, &headers).await?;
    admin.require_permission(APPLICANT_ACCOUNTS_MANAGE)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    let result = sqlx::query("DELETE FROM bureaus WHERE id = $1 AND NOT is_vacancy_unit")
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| {
            master_write_error(error, "Biro sudah ada.", "Biro masih dipakai akun pelamar.")
        })?;
    if result.rows_affected() == 0 {
        return if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM bureaus WHERE id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(internal_error)?
        {
            Err(ApiError::Conflict(
                "Biro / bengkel masih aktif di Lowongan.",
            ))
        } else {
            Err(ApiError::NotFound("Biro / bengkel tidak ditemukan."))
        };
    }
    record_admin_audit(
        &mut transaction,
        admin.id,
        "delete",
        "employee_bureau",
        &id.to_string(),
        json!({}),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Biro dihapus." })))
}

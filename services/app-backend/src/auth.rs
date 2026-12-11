use super::*;

pub(super) async fn login(
    State(state): State<AppState>,
    Json(credentials): Json<LoginRequest>,
) -> Result<(HeaderMap, Json<LoginResponse>), ApiError> {
    let identifier = credentials.email.trim().to_owned();
    let email = identifier.to_ascii_lowercase();
    if identifier.is_empty()
        || identifier.len() > 254
        || identifier.chars().any(char::is_whitespace)
        || credentials.password.is_empty()
    {
        return Err(ApiError::BadRequest("NIP dan kata sandi tidak sesuai."));
    }
    // Before any account lookup, so bots never reach (or lock out) a real account.
    verify_turnstile(credentials.turnstile_token.as_deref()).await?;

    let applicant = sqlx::query_as::<_, ApplicantRecord>(
        "SELECT a.id, a.name, COALESCE(a.email, '') AS email, COALESCE(a.employee_number, '') AS employee_number, COALESCE(a.nik, '') AS nik, a.division_id, d.name AS division_name, a.password_hash, a.must_change_password, COALESCE(a.locked_until > NOW(), FALSE) AS login_locked FROM applicants a LEFT JOIN employee_divisions d ON d.id = a.division_id WHERE a.employee_number = $1 AND a.is_active = TRUE",
    )
    .bind(&identifier)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?;

    if let Some(applicant) = applicant {
        if applicant.login_locked {
            return Err(ApiError::AccountSuspended);
        }
        let password_hash = PasswordHash::new(&applicant.password_hash).map_err(internal_error)?;
        if Argon2::default()
            .verify_password(credentials.password.as_bytes(), &password_hash)
            .is_ok()
        {
            ensure_applicant_login_unlocked(&state.pool, applicant.id).await?;
            let (token, token_hash) = create_token();
            sqlx::query(
                "INSERT INTO applicant_tokens (token_hash, applicant_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '6 months')",
            )
            .bind(token_hash)
            .bind(applicant.id)
            .execute(&state.pool)
            .await
            .map_err(internal_error)?;
            sqlx::query(
                "UPDATE applicants SET last_login_at = NOW(), last_seen_at = NOW() WHERE id = $1",
            )
            .bind(applicant.id)
            .execute(&state.pool)
            .await
            .map_err(internal_error)?;

            let nik = state.nik_crypto.decrypt(&applicant.nik)?;
            let mut headers = HeaderMap::new();
            headers.insert(SET_COOKIE, session_cookie(Some(&token))?);
            return Ok((
                headers,
                Json(LoginResponse::Applicant(AuthResponse {
                    role: "applicant".to_owned(),
                    applicant: Applicant {
                        name: applicant.name,
                        email: applicant.email,
                        employee_number: applicant.employee_number,
                        nik,
                        division_id: applicant.division_id,
                        division_name: applicant.division_name,
                        must_change_password: applicant.must_change_password,
                    },
                })),
            ));
        }
        if record_applicant_login_failure(&state.pool, applicant.id).await? {
            return Err(ApiError::AccountSuspended);
        }
    }

    let admin = sqlx::query_as::<_, AdminRecord>(
        "SELECT admins.id, admins.name, COALESCE(admins.email, '') AS email, admins.password_hash, COALESCE(admins.locked_until > NOW(), FALSE) AS login_locked, admins.must_change_password, admins.admin_role, admins.division_id, admins.department_id, admins.bureau_id, COALESCE((SELECT array_agg(admin_permissions.permission_key ORDER BY admin_permissions.permission_key) FROM admin_permissions WHERE admin_permissions.admin_id = admins.id), ARRAY[]::TEXT[]) AS permissions FROM admins WHERE (admins.employee_number = $1 OR admins.email = $2) AND admins.is_active = TRUE ORDER BY (admins.employee_number = $1) DESC LIMIT 1",
    )
    .bind(&identifier)
    .bind(&email)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?;
    let Some(admin) = admin else {
        return Err(ApiError::BadRequest("NIP atau kata sandi tidak sesuai."));
    };
    if admin.login_locked {
        return Err(ApiError::AccountSuspended);
    }
    let password_hash = PasswordHash::new(&admin.password_hash).map_err(internal_error)?;
    if Argon2::default()
        .verify_password(credentials.password.as_bytes(), &password_hash)
        .is_err()
    {
        if record_admin_login_failure(&state.pool, admin.id).await? {
            return Err(ApiError::AccountSuspended);
        }
        return Err(ApiError::BadRequest("NIP atau kata sandi tidak sesuai."));
    }

    ensure_admin_login_unlocked(&state.pool, admin.id).await?;
    let (token, token_hash) = create_token();
    sqlx::query(
        "INSERT INTO admin_tokens (token_hash, admin_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '6 months')",
    )
    .bind(token_hash)
    .bind(admin.id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    sqlx::query("UPDATE admins SET last_login_at = NOW(), last_seen_at = NOW() WHERE id = $1")
        .bind(admin.id)
        .execute(&state.pool)
        .await
        .map_err(internal_error)?;

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, session_cookie(Some(&token))?);
    Ok((
        headers,
        Json(LoginResponse::Admin(AdminAuthResponse {
            role: "admin".to_owned(),
            admin: Admin {
                id: admin.id,
                name: admin.name,
                email: admin.email,
                admin_role: admin.admin_role,
                division_id: admin.division_id,
                department_id: admin.department_id,
                bureau_id: admin.bureau_id,
                permissions: admin.permissions,
                must_change_password: admin.must_change_password,
            },
        })),
    ))
}

pub(super) async fn admin_login(
    State(state): State<AppState>,
    Json(credentials): Json<AdminLoginRequest>,
) -> Result<(HeaderMap, Json<AdminAuthResponse>), ApiError> {
    let identifier = credentials.email.trim().to_owned();
    let email = identifier.to_ascii_lowercase();
    if identifier.is_empty()
        || identifier.len() > 254
        || identifier.chars().any(char::is_whitespace)
        || credentials.password.is_empty()
    {
        return Err(ApiError::BadRequest(
            "NIP admin dan kata sandi tidak sesuai.",
        ));
    }
    verify_turnstile(credentials.turnstile_token.as_deref()).await?;

    let admin = sqlx::query_as::<_, AdminRecord>(
        "SELECT admins.id, admins.name, COALESCE(admins.email, '') AS email, admins.password_hash, COALESCE(admins.locked_until > NOW(), FALSE) AS login_locked, admins.must_change_password, admins.admin_role, admins.division_id, admins.department_id, admins.bureau_id, COALESCE((SELECT array_agg(admin_permissions.permission_key ORDER BY admin_permissions.permission_key) FROM admin_permissions WHERE admin_permissions.admin_id = admins.id), ARRAY[]::TEXT[]) AS permissions FROM admins WHERE (admins.employee_number = $1 OR admins.email = $2) AND admins.is_active = TRUE ORDER BY (admins.employee_number = $1) DESC LIMIT 1",
    )
    .bind(&identifier)
    .bind(&email)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?;
    let Some(admin) = admin else {
        return Err(ApiError::BadRequest(
            "NIP atau kata sandi admin tidak sesuai.",
        ));
    };
    if admin.login_locked {
        return Err(ApiError::AccountSuspended);
    }
    let password_hash = PasswordHash::new(&admin.password_hash).map_err(internal_error)?;
    if Argon2::default()
        .verify_password(credentials.password.as_bytes(), &password_hash)
        .is_err()
    {
        if record_admin_login_failure(&state.pool, admin.id).await? {
            return Err(ApiError::AccountSuspended);
        }
        return Err(ApiError::BadRequest(
            "NIP atau kata sandi admin tidak sesuai.",
        ));
    }

    ensure_admin_login_unlocked(&state.pool, admin.id).await?;
    let (token, token_hash) = create_token();
    sqlx::query(
        "INSERT INTO admin_tokens (token_hash, admin_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '6 months')",
    )
    .bind(token_hash)
    .bind(admin.id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    sqlx::query("UPDATE admins SET last_login_at = NOW(), last_seen_at = NOW() WHERE id = $1")
        .bind(admin.id)
        .execute(&state.pool)
        .await
        .map_err(internal_error)?;

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, session_cookie(Some(&token))?);
    Ok((
        headers,
        Json(AdminAuthResponse {
            role: "admin".to_owned(),
            admin: Admin {
                id: admin.id,
                name: admin.name,
                email: admin.email,
                admin_role: admin.admin_role,
                division_id: admin.division_id,
                department_id: admin.department_id,
                bureau_id: admin.bureau_id,
                permissions: admin.permissions,
                must_change_password: admin.must_change_password,
            },
        }),
    ))
}

async fn record_applicant_login_failure(
    pool: &PgPool,
    applicant_id: i64,
) -> Result<bool, ApiError> {
    sqlx::query_scalar(
        "UPDATE applicants SET failed_login_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1 ELSE failed_login_attempts + 1 END, locked_until = CASE WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1 ELSE failed_login_attempts + 1 END) >= $2 THEN NOW() + make_interval(mins => $3) ELSE NULL END WHERE id = $1 AND (locked_until IS NULL OR locked_until <= NOW()) RETURNING COALESCE(locked_until > NOW(), FALSE)",
    )
    .bind(applicant_id)
    .bind(MAX_LOGIN_FAILURES)
    .bind(LOGIN_LOCKOUT_MINUTES)
    .fetch_optional(pool)
    .await
    .map_err(internal_error)
    .map(|locked| locked.unwrap_or(true))
}

async fn record_admin_login_failure(pool: &PgPool, admin_id: i64) -> Result<bool, ApiError> {
    sqlx::query_scalar(
        "UPDATE admins SET failed_login_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1 ELSE failed_login_attempts + 1 END, locked_until = CASE WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1 ELSE failed_login_attempts + 1 END) >= $2 THEN NOW() + make_interval(mins => $3) ELSE NULL END WHERE id = $1 AND (locked_until IS NULL OR locked_until <= NOW()) RETURNING COALESCE(locked_until > NOW(), FALSE)",
    )
    .bind(admin_id)
    .bind(MAX_LOGIN_FAILURES)
    .bind(LOGIN_LOCKOUT_MINUTES)
    .fetch_optional(pool)
    .await
    .map_err(internal_error)
    .map(|locked| locked.unwrap_or(true))
}

async fn ensure_applicant_login_unlocked(pool: &PgPool, applicant_id: i64) -> Result<(), ApiError> {
    let updated = sqlx::query(
        "UPDATE applicants SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1 AND (locked_until IS NULL OR locked_until <= NOW())",
    )
    .bind(applicant_id)
    .execute(pool)
    .await
    .map_err(internal_error)?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::AccountSuspended);
    }
    Ok(())
}

async fn ensure_admin_login_unlocked(pool: &PgPool, admin_id: i64) -> Result<(), ApiError> {
    let updated = sqlx::query(
        "UPDATE admins SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1 AND (locked_until IS NULL OR locked_until <= NOW())",
    )
    .bind(admin_id)
    .execute(pool)
    .await
    .map_err(internal_error)?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::AccountSuspended);
    }
    Ok(())
}

pub(super) async fn current_session(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<LoginResponse>, ApiError> {
    let account = authorized_account_identity(&state.pool, &headers).await?;
    if account.role == "applicant" {
        let mut applicant = sqlx::query_as::<_, Applicant>(
            "SELECT a.name, COALESCE(a.email, '') AS email, COALESCE(a.employee_number, '') AS employee_number, COALESCE(a.nik, '') AS nik, a.division_id, d.name AS division_name, a.must_change_password FROM applicants a LEFT JOIN employee_divisions d ON d.id = a.division_id WHERE a.id = $1 AND a.is_active = TRUE",
        )
        .bind(account.id)
        .fetch_optional(&state.pool)
        .await
        .map_err(internal_error)?
        .ok_or(ApiError::Unauthorized)?;
        applicant.nik = state.nik_crypto.decrypt(&applicant.nik)?;
        return Ok(Json(LoginResponse::Applicant(AuthResponse {
            role: "applicant".to_owned(),
            applicant,
        })));
    }

    let admin = sqlx::query_as::<_, AdminRecord>(
        "SELECT admins.id, admins.name, COALESCE(admins.email, '') AS email, admins.password_hash, COALESCE(admins.locked_until > NOW(), FALSE) AS login_locked, admins.must_change_password, admins.admin_role, admins.division_id, admins.department_id, admins.bureau_id, COALESCE((SELECT array_agg(admin_permissions.permission_key ORDER BY admin_permissions.permission_key) FROM admin_permissions WHERE admin_permissions.admin_id = admins.id), ARRAY[]::TEXT[]) AS permissions FROM admins WHERE admins.id = $1 AND admins.is_active = TRUE",
    )
    .bind(account.id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::Unauthorized)?;
    Ok(Json(LoginResponse::Admin(AdminAuthResponse {
        role: "admin".to_owned(),
        admin: Admin {
            id: admin.id,
            name: admin.name,
            email: admin.email,
            admin_role: admin.admin_role,
            division_id: admin.division_id,
            department_id: admin.department_id,
            bureau_id: admin.bureau_id,
            permissions: admin.permissions,
            must_change_password: admin.must_change_password,
        },
    })))
}

pub(super) async fn admin_logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Json<serde_json::Value>), ApiError> {
    let (_, token_hash) = authorized_admin(&state.pool, &headers).await?;
    sqlx::query("DELETE FROM admin_tokens WHERE token_hash = $1")
        .bind(token_hash)
        .execute(&state.pool)
        .await
        .map_err(internal_error)?;
    let mut response_headers = HeaderMap::new();
    response_headers.insert(SET_COOKIE, session_cookie(None)?);
    Ok((
        response_headers,
        Json(json!({ "message": "Berhasil keluar dari dashboard admin." })),
    ))
}

pub(super) async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Json<serde_json::Value>), ApiError> {
    let account = authorized_account_identity(&state.pool, &headers).await?;
    if account.role != "applicant" {
        return Err(ApiError::Unauthorized);
    }
    sqlx::query("DELETE FROM applicant_tokens WHERE token_hash = $1")
        .bind(account.token_hash)
        .execute(&state.pool)
        .await
        .map_err(internal_error)?;
    let mut response_headers = HeaderMap::new();
    response_headers.insert(SET_COOKIE, session_cookie(None)?);
    Ok((
        response_headers,
        Json(json!({ "message": "Berhasil keluar." })),
    ))
}

pub(super) async fn get_account_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AccountProfileResponse>, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    let profile = if account.role == "applicant" {
        sqlx::query_as::<_, (String, String, String)>("SELECT name, COALESCE(email, ''), COALESCE(employee_number, '') FROM applicants WHERE id = $1")
            .bind(account.id)
            .fetch_optional(&state.pool)
            .await
            .map_err(internal_error)?
    } else {
        sqlx::query_as::<_, (String, String, String)>("SELECT name, COALESCE(email, ''), COALESCE(employee_number, '') FROM admins WHERE id = $1")
            .bind(account.id)
            .fetch_optional(&state.pool)
            .await
            .map_err(internal_error)?
    }
    .ok_or(ApiError::Unauthorized)?;

    if account.role == "applicant" {
        return Ok(Json(
            build_applicant_profile_response(&state.pool, &state.nik_crypto, account.id).await?,
        ));
    }
    Ok(Json(AccountProfileResponse {
        role: account.role.to_owned(),
        name: profile.0,
        email: profile.1,
        employee_number: profile.2,
        nik: None,
        division_id: None,
        department_id: None,
        division_name: None,
        department_name: None,
        bureau_id: None,
        bureau_name: None,
        position_title: None,
        last_education: None,
    }))
}

pub(super) async fn update_account_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<ProfileUpdateRequest>,
) -> Result<Json<AccountProfileResponse>, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    let name = request.name.trim();
    if name.is_empty() || name.len() > 200 {
        return Err(ApiError::BadRequest(
            "Nama wajib diisi dan maksimal 200 karakter.",
        ));
    }
    let profile = if account.role == "applicant" {
        // Email is optional for applicants: absent keeps it, blank removes it.
        let update_email = request.email.is_some();
        let new_email = match request.email.as_deref() {
            Some(value) => normalize_optional_email(Some(value))?,
            None => None,
        };
        // NIK: absent keeps existing; present must be a valid 16-digit Indonesian NIK (encrypted with AES-256-GCM + HMAC blind index).
        let update_nik = request.nik.is_some();
        let (new_nik_enc, new_nik_hash) = match request.nik.as_deref() {
            Some(value) => {
                let normalized = normalize_optional_nik(Some(value))?
                    .ok_or(ApiError::BadRequest("NIK wajib diisi (16 digit angka)."))?;
                let (enc, hash) = state.nik_crypto.encrypt(&normalized)?;
                (Some(enc), Some(hash))
            }
            None => (None, None),
        };
        let result = sqlx::query_as::<_, (String, String, String)>(
            "UPDATE applicants SET name = $1, email = CASE WHEN $2 THEN $3 ELSE email END, nik = CASE WHEN $4 THEN $5 ELSE nik END, nik_blind_index = CASE WHEN $4 THEN $6 ELSE nik_blind_index END WHERE id = $7 RETURNING name, COALESCE(email, ''), COALESCE(employee_number, '')",
        )
        .bind(name)
        .bind(update_email)
        .bind(new_email)
        .bind(update_nik)
        .bind(new_nik_enc)
        .bind(new_nik_hash)
        .bind(account.id)
        .fetch_optional(&state.pool)
        .await;
        match result {
            Ok(Some(profile)) => profile,
            Ok(None) => return Err(ApiError::Unauthorized),
            Err(error) if is_unique_violation(&error) => {
                if matches!(
                    unique_violation_constraint(&error),
                    Some("applicants_nik_blind_index_unique" | "applicants_nik_unique")
                ) {
                    return Err(ApiError::Conflict("NIK sudah digunakan akun lain."));
                }
                return Err(ApiError::Conflict("Email sudah digunakan akun lain."));
            }
            Err(error) => return Err(internal_error(error)),
        }
    } else {
        let mut transaction = state.pool.begin().await.map_err(internal_error)?;
        let previous = sqlx::query_as::<_, (String, Option<String>, String)>(
            "SELECT name, email, admin_role FROM admins WHERE id = $1 FOR UPDATE",
        )
        .bind(account.id)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(internal_error)?
        .ok_or(ApiError::Unauthorized)?;
        let email = match request.email.as_deref() {
            None => previous.1.clone(),
            Some(value) => {
                let email = normalize_optional_email(Some(value))?;
                // Only the Super Admin may change an existing admin email; admins without email may set theirs on onboarding.
                if email != previous.1 && previous.1.is_some() && previous.2 != "super_admin" {
                    return Err(ApiError::Forbidden);
                }
                email
            }
        };
        let profile = match sqlx::query_as::<_, (String, String, String)>(
            "UPDATE admins SET name = $1, email = $2 WHERE id = $3 RETURNING name, COALESCE(email, ''), COALESCE(employee_number, '')",
        )
        .bind(name)
        .bind(&email)
        .bind(account.id)
        .fetch_optional(&mut *transaction)
        .await
        {
            Ok(Some(profile)) => profile,
            Ok(None) => return Err(ApiError::Unauthorized),
            Err(error) if is_unique_violation(&error) => {
                return Err(ApiError::Conflict("Email sudah digunakan akun lain."));
            }
            Err(error) => return Err(internal_error(error)),
        };
        record_admin_audit(
            &mut transaction,
            account.id,
            "update",
            "admin_account",
            &account.id.to_string(),
            json!({
                "before": { "name": previous.0, "email": previous.1 },
                "after": { "name": name, "email": email },
                "source": "self_service",
            }),
        )
        .await
        .map_err(internal_error)?;
        transaction.commit().await.map_err(internal_error)?;
        profile
    };

    if account.role == "applicant" {
        return Ok(Json(
            build_applicant_profile_response(&state.pool, &state.nik_crypto, account.id).await?,
        ));
    }
    Ok(Json(AccountProfileResponse {
        role: account.role.to_owned(),
        name: profile.0,
        email: profile.1,
        employee_number: profile.2,
        nik: None,
        division_id: None,
        department_id: None,
        division_name: None,
        department_name: None,
        bureau_id: None,
        bureau_name: None,
        position_title: None,
        last_education: None,
    }))
}

type ApplicantProfileRow = (
    String,
    String,
    String,
    Option<String>,
    Option<i64>,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn build_applicant_profile_response(
    pool: &PgPool,
    nik_crypto: &NikCrypto,
    applicant_id: i64,
) -> Result<AccountProfileResponse, ApiError> {
    let row = sqlx::query_as::<_, ApplicantProfileRow>(
        "SELECT applicants.name, COALESCE(applicants.email, ''), COALESCE(applicants.employee_number, ''), applicants.nik, applicants.division_id, applicants.department_id, employee_divisions.name, employee_departments.name, applicants.bureau_id, COALESCE(employee_bureaus.name, applicants.bureau_name), applicants.position_title, applicants.last_education FROM applicants LEFT JOIN employee_divisions ON employee_divisions.id = applicants.division_id LEFT JOIN employee_departments ON employee_departments.id = applicants.department_id LEFT JOIN employee_bureaus ON employee_bureaus.id = applicants.bureau_id WHERE applicants.id = $1",
    )
    .bind(applicant_id)
    .fetch_optional(pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::Unauthorized)?;
    let nik = nik_crypto.decrypt_optional(row.3)?;
    Ok(AccountProfileResponse {
        role: "applicant".to_owned(),
        name: row.0,
        email: row.1,
        employee_number: row.2,
        nik,
        division_id: row.4,
        department_id: row.5,
        division_name: row.6,
        department_name: row.7,
        bureau_id: row.8,
        bureau_name: row.9,
        position_title: row.10,
        last_education: row.11,
    })
}

/// Applicants maintain their own roster details (everything except NIP, Divisi, and Departemen).
pub(super) async fn update_applicant_employee_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<ApplicantProfileInput>,
) -> Result<Json<AccountProfileResponse>, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    if account.role != "applicant" {
        return Err(ApiError::Forbidden);
    }
    let profile = resolve_applicant_profile(&state.pool, &input).await?;
    let updated = sqlx::query(
        "UPDATE applicants SET position_title = $3, last_education = $4, bureau_id = $5, bureau_name = $6 WHERE id = $7 AND division_id IS NOT DISTINCT FROM $1 AND department_id IS NOT DISTINCT FROM $2",
    )
    .bind(profile.division_id)
    .bind(profile.department_id)
    .bind(&profile.position_title)
    .bind(&profile.last_education)
    .bind(profile.bureau_id)
    .bind(&profile.bureau_name)
    .bind(account.id)
    .execute(&state.pool)
    .await
    .map_err(|error| {
        if is_foreign_key_violation(&error) {
            ApiError::Conflict(MASTER_DATA_CHANGED)
        } else {
            internal_error(error)
        }
    })?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::Conflict(
            "Divisi dan departemen akun hanya dapat ditetapkan atau diubah oleh admin. Muat ulang profil jika admin baru saja mengubah data Anda.",
        ));
    }
    Ok(Json(
        build_applicant_profile_response(&state.pool, &state.nik_crypto, account.id).await?,
    ))
}

pub(super) async fn download_account_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    let avatar = if account.role == "applicant" {
        sqlx::query_as::<_, (Option<String>, Option<Vec<u8>>, Option<String>)>(
            "SELECT profile_photo_content_type, profile_photo, profile_photo_path FROM applicants WHERE id = $1",
        )
        .bind(account.id)
        .fetch_optional(&state.pool)
        .await
        .map_err(internal_error)?
    } else {
        sqlx::query_as::<_, (Option<String>, Option<Vec<u8>>, Option<String>)>(
            "SELECT profile_photo_content_type, profile_photo, profile_photo_path FROM admins WHERE id = $1",
        )
        .bind(account.id)
        .fetch_optional(&state.pool)
        .await
        .map_err(internal_error)?
    }
    .ok_or(ApiError::Unauthorized)?;
    let (Some(content_type), database_copy, storage_path) = avatar else {
        return Err(ApiError::NotFound("Foto profil belum dipasang."));
    };
    if database_copy.is_none() && storage_path.is_none() {
        return Err(ApiError::NotFound("Foto profil belum dipasang."));
    }
    let content = state
        .files
        .load(storage_path.as_deref(), database_copy)
        .await
        .map_err(internal_error)?;

    Response::builder()
        .status(StatusCode::OK)
        .header(CACHE_CONTROL, "private, no-store")
        .header(CONTENT_TYPE, content_type)
        .header("x-content-type-options", "nosniff")
        .body(Body::from(content))
        .map_err(internal_error)
}

pub(super) async fn upload_account_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    let field = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("Foto profil tidak dapat dibaca."))?
        .ok_or(ApiError::BadRequest("Pilih foto profil terlebih dahulu."))?;
    if field.name() != Some("photo") {
        return Err(ApiError::BadRequest("Kolom foto profil tidak valid."));
    }
    let content_type = field.content_type().unwrap_or_default().to_owned();
    let content = field
        .bytes()
        .await
        .map_err(|_| ApiError::BadRequest("Foto profil tidak dapat dibaca."))?;
    let content_type = validate_profile_photo(&content_type, &content)?;
    if multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("Foto profil tidak dapat dibaca."))?
        .is_some()
    {
        return Err(ApiError::BadRequest(
            "Unggah satu foto profil dalam satu waktu.",
        ));
    }

    let table = if account.role == "applicant" {
        "applicants"
    } else {
        "admins"
    };
    let new_path = state
        .files
        .save("avatars", "img", content.to_vec())
        .await
        .map_err(internal_error)?;
    let mut pending_files = PendingFiles::new(&state.files);
    pending_files.add(new_path.clone());
    // Transition period: keep the bytes in the database as well (KEEP_DB_COPY) so a rollback to an
    // older image still shows the photo.
    let database_copy = state.files.keep_db_copy().then(|| content.to_vec());
    sqlx::query(&format!(
        "UPDATE {table} SET profile_photo = $1, profile_photo_path = $2, profile_photo_content_type = $3 WHERE id = $4"
    ))
    .bind(database_copy)
    .bind(&new_path)
    .bind(content_type)
    .bind(account.id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    pending_files.keep();
    // The previous photo file (if any) is queued for deletion by a database trigger (migration 0048).
    Ok(Json(
        json!({ "message": "Foto profil berhasil diperbarui." }),
    ))
}

pub(super) async fn delete_account_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let account = authorized_account(&state.pool, &headers).await?;
    let table = if account.role == "applicant" {
        "applicants"
    } else {
        "admins"
    };
    sqlx::query(&format!(
        "UPDATE {table} SET profile_photo = NULL, profile_photo_path = NULL, profile_photo_content_type = NULL WHERE id = $1"
    ))
    .bind(account.id)
    .execute(&state.pool)
    .await
    .map_err(internal_error)?;
    // The photo file is queued for deletion by a database trigger (migration 0048).
    Ok(Json(json!({ "message": "Foto profil berhasil dihapus." })))
}

pub(super) async fn change_account_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<ChangePasswordRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let account = authorized_account_identity(&state.pool, &headers).await?;
    let password_hash = if account.role == "applicant" {
        sqlx::query_scalar::<_, String>("SELECT password_hash FROM applicants WHERE id = $1")
            .bind(account.id)
            .fetch_optional(&state.pool)
            .await
            .map_err(internal_error)?
    } else {
        sqlx::query_scalar::<_, String>("SELECT password_hash FROM admins WHERE id = $1")
            .bind(account.id)
            .fetch_optional(&state.pool)
            .await
            .map_err(internal_error)?
    }
    .ok_or(ApiError::Unauthorized)?;
    let parsed_hash = PasswordHash::new(&password_hash).map_err(internal_error)?;
    let matches_stored_password = |candidate: &str| {
        Argon2::default()
            .verify_password(candidate.as_bytes(), &parsed_hash)
            .is_ok()
    };
    if account.must_change_password {
        // The user just signed in with the initial password, so it is not asked for again.
        if matches_stored_password(&request.new_password) {
            return Err(ApiError::BadRequest(
                "Kata sandi baru harus berbeda dari kata sandi awal.",
            ));
        }
    } else {
        let current = request
            .current_password
            .as_deref()
            .filter(|value| !value.is_empty())
            .ok_or(ApiError::BadRequest("Kata sandi saat ini wajib diisi."))?;
        if !matches_stored_password(current) {
            return Err(ApiError::BadRequest("Kata sandi saat ini tidak sesuai."));
        }
    }
    validate_account_password(account.role, &request.new_password)?;
    let new_hash = hash_password(&request.new_password)?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    if account.role == "applicant" {
        sqlx::query(
            "UPDATE applicants SET password_hash = $1, must_change_password = FALSE, failed_login_attempts = 0, locked_until = NULL WHERE id = $2",
        )
        .bind(new_hash)
        .bind(account.id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
        sqlx::query("DELETE FROM applicant_tokens WHERE applicant_id = $1 AND token_hash <> $2")
            .bind(account.id)
            .bind(&account.token_hash)
            .execute(&mut *transaction)
            .await
            .map_err(internal_error)?;
    } else {
        sqlx::query("UPDATE admins SET password_hash = $1, must_change_password = FALSE, failed_login_attempts = 0, locked_until = NULL WHERE id = $2")
            .bind(new_hash)
            .bind(account.id)
            .execute(&mut *transaction)
            .await
            .map_err(internal_error)?;
        sqlx::query("DELETE FROM admin_tokens WHERE admin_id = $1 AND token_hash <> $2")
            .bind(account.id)
            .bind(&account.token_hash)
            .execute(&mut *transaction)
            .await
            .map_err(internal_error)?;
        record_admin_audit(
            &mut transaction,
            account.id,
            "update",
            "admin_account",
            &account.id.to_string(),
            json!({ "password_changed": true }),
        )
        .await
        .map_err(internal_error)?;
    }
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({ "message": "Kata sandi berhasil diubah." })))
}

async fn fetch_applicant_documents_payload(
    pool: &PgPool,
    applicant_id: i64,
) -> Result<(Vec<ApplicationDocumentSummary>, bool), ApiError> {
    let documents = sqlx::query_as::<_, ApplicationDocumentSummary>(
        "SELECT id, document_type, file_name, file_size FROM applicant_documents WHERE applicant_id = $1 ORDER BY created_at, id",
    )
    .bind(applicant_id)
    .fetch_all(pool)
    .await
    .map_err(internal_error)?;
    let has_applications = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM applications WHERE applicant_id = $1)",
    )
    .bind(applicant_id)
    .fetch_one(pool)
    .await
    .map_err(internal_error)?;
    Ok((documents, has_applications))
}

pub(super) async fn list_applicant_documents(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let (data, has_applications) =
        fetch_applicant_documents_payload(&state.pool, applicant_id).await?;
    Ok(Json(json!({
        "data": data,
        "has_applications": has_applications,
    })))
}

pub(super) async fn upload_applicant_documents(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let mut uploads: Vec<(&'static str, String, Vec<u8>)> = Vec::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("Berkas tidak dapat dibaca."))?
    {
        let name = field.name().unwrap_or("").to_owned();
        let document_type = match name.as_str() {
            "cv" => "cv",
            "cover_letter" => "cover_letter",
            "certificate" => "certificate",
            "supporting_document" | "document" | "documents" => "supporting_document",
            _ => {
                return Err(ApiError::BadRequest(
                    "Formulir unggah berkas berisi kolom yang tidak dikenal.",
                ));
            }
        };
        if uploads.len() >= MAX_APPLICATION_DOCUMENTS {
            return Err(ApiError::BadRequest(
                "Maksimal 5 berkas PDF yang dapat disimpan di profil.",
            ));
        }
        let file_name = field.file_name().unwrap_or_default().to_owned();
        let content_type = field.content_type().unwrap_or_default().to_owned();
        let content = field
            .bytes()
            .await
            .map_err(|_| ApiError::BadRequest("Berkas tidak dapat dibaca."))?;
        let file_name = validate_application_pdf(&file_name, &content_type, &content)?;
        uploads.push((document_type, file_name, content.to_vec()));
    }
    if uploads.is_empty() {
        return Err(ApiError::BadRequest(
            "Pilih setidaknya satu berkas PDF untuk diunggah.",
        ));
    }

    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(applicant_id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    let existing_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM applicant_documents WHERE applicant_id = $1",
    )
    .bind(applicant_id)
    .fetch_one(&mut *transaction)
    .await
    .map_err(internal_error)?;
    if existing_count + uploads.len() as i64 > MAX_APPLICATION_DOCUMENTS as i64 {
        return Err(ApiError::BadRequest(
            "Maksimal 5 berkas PDF yang dapat disimpan di profil.",
        ));
    }

    let has_cv_already = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM applicant_documents WHERE applicant_id = $1 AND document_type = 'cv')",
    )
    .bind(applicant_id)
    .fetch_one(&mut *transaction)
    .await
    .map_err(internal_error)?;
    let mut assigned_cv = has_cv_already;
    let mut pending_files = PendingFiles::new(&state.files);
    for (doc_type, file_name, content) in uploads {
        let effective_type = if !assigned_cv {
            assigned_cv = true;
            "cv"
        } else {
            doc_type
        };
        let file_size = i32::try_from(content.len()).map_err(internal_error)?;
        let storage_path = state
            .files
            .save("documents", "pdf", content.clone())
            .await
            .map_err(internal_error)?;
        pending_files.add(storage_path.clone());
        let database_copy = state.files.keep_db_copy().then_some(content);
        sqlx::query(
            "INSERT INTO applicant_documents (applicant_id, document_type, file_name, content_type, file_size, content, storage_path) VALUES ($1, $2, $3, 'application/pdf', $4, $5, $6)",
        )
        .bind(applicant_id)
        .bind(effective_type)
        .bind(file_name)
        .bind(file_size)
        .bind(database_copy)
        .bind(storage_path)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    }
    transaction.commit().await.map_err(internal_error)?;
    pending_files.keep();

    let (data, has_applications) =
        fetch_applicant_documents_payload(&state.pool, applicant_id).await?;
    Ok(Json(json!({
        "message": "Berkas berhasil disimpan ke profil.",
        "data": data,
        "has_applications": has_applications,
    })))
}

pub(super) async fn download_applicant_document(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(document_id): Path<i64>,
) -> Result<Response, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let document = sqlx::query_as::<_, (String, Option<Vec<u8>>, Option<String>)>(
        "SELECT file_name, content, storage_path FROM applicant_documents WHERE id = $1 AND applicant_id = $2",
    )
    .bind(document_id)
    .bind(applicant_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal_error)?
    .ok_or(ApiError::NotFound("Berkas tidak ditemukan."))?;
    let content = state
        .files
        .load(document.2.as_deref(), document.1)
        .await
        .map_err(internal_error)?;
    let safe_name = document.0.replace(['"', '\\', '\r', '\n'], "_");
    Response::builder()
        .status(StatusCode::OK)
        .header(CACHE_CONTROL, "private, no-store")
        .header(CONTENT_TYPE, "application/pdf")
        .header(
            CONTENT_DISPOSITION,
            format!("inline; filename=\"{safe_name}\""),
        )
        .header("x-content-type-options", "nosniff")
        .body(Body::from(content))
        .map_err(internal_error)
}

pub(super) async fn delete_applicant_document(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(document_id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (applicant_id, _) = authorized_applicant(&state.pool, &headers).await?;
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(applicant_id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    let total_docs = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM applicant_documents WHERE applicant_id = $1",
    )
    .bind(applicant_id)
    .fetch_one(&mut *transaction)
    .await
    .map_err(internal_error)?;
    let has_applications = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM applications WHERE applicant_id = $1)",
    )
    .bind(applicant_id)
    .fetch_one(&mut *transaction)
    .await
    .map_err(internal_error)?;
    if has_applications && total_docs <= 1 {
        return Err(ApiError::Conflict(
            "Anda tidak dapat menghapus berkas terakhir karena sudah memiliki lamaran terkirim. Unggah berkas pengganti terlebih dahulu.",
        ));
    }
    let deleted =
        sqlx::query("DELETE FROM applicant_documents WHERE id = $1 AND applicant_id = $2")
            .bind(document_id)
            .bind(applicant_id)
            .execute(&mut *transaction)
            .await
            .map_err(internal_error)?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::NotFound("Berkas tidak ditemukan."));
    }
    transaction.commit().await.map_err(internal_error)?;
    let (data, has_applications) =
        fetch_applicant_documents_payload(&state.pool, applicant_id).await?;
    Ok(Json(json!({
        "message": "Berkas berhasil dihapus dari profil.",
        "data": data,
        "has_applications": has_applications,
    })))
}

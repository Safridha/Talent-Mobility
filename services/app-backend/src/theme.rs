use super::*;

// Tema yang boleh dipilih. Harus sama dengan daftar di resources/js/themeCatalog.js.
const THEME_IDS: &[&str] = &[
    "default", "ocean", "hutan", "senja", "lavender", "mawar", "mint", "sahara", "neon", "emas",
    "monokrom",
];
const DEFAULT_THEME: &str = "default";

#[derive(Deserialize)]
pub(super) struct ThemeRequest {
    theme: String,
}

async fn fetch_active_theme(pool: &PgPool) -> Result<String, ApiError> {
    let stored: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'active_theme'")
            .fetch_optional(pool)
            .await
            .map_err(internal_error)?;
    Ok(stored
        .filter(|theme| THEME_IDS.contains(&theme.as_str()))
        .unwrap_or_else(|| DEFAULT_THEME.to_string()))
}

// Publik: pelamar, tamu, dan admin semua membaca tema yang sedang aktif.
pub(super) async fn public_active_theme(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let theme = fetch_active_theme(&state.pool).await?;
    Ok(Json(json!({ "theme": theme })))
}

// Hanya super admin yang dapat mengubah tema; admin biasa mendapat 403.
pub(super) async fn admin_update_theme(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<ThemeRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let admin = authorized_super_admin(&state.pool, &headers).await?;
    if !THEME_IDS.contains(&request.theme.as_str()) {
        return Err(ApiError::BadRequest("Tema tidak dikenal."));
    }
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    sqlx::query(
        "INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ('active_theme', $1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()",
    )
    .bind(&request.theme)
    .bind(admin.id)
    .execute(&mut *transaction)
    .await
    .map_err(internal_error)?;
    record_admin_audit(
        &mut transaction,
        admin.id,
        "update",
        "app_theme",
        "active_theme",
        json!({ "theme": request.theme }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({
        "message": "Tema tampilan berhasil diubah.",
        "theme": request.theme,
    })))
}

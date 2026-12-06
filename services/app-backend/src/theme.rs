use super::*;

// Tema desain dan palet warna yang boleh dipilih. Harus sama dengan daftar di resources/js/themeCatalog.js.
const THEME_IDS: &[&str] = &[
    "default",
    "glass",
    "neo",
    "futur",
    "soft",
    "retro",
    "editorial",
    "minimal",
    "paper",
    "aurora",
];
const PALETTE_IDS: &[&str] = &["biru", "ungu", "hijau"];
const DEFAULT_THEME: &str = "default";
const DEFAULT_PALETTE: &str = "biru";

#[derive(Deserialize)]
pub(super) struct ThemeRequest {
    theme: String,
    palette: String,
}

#[derive(Serialize)]
struct ActiveTheme {
    theme: String,
    palette: String,
}

async fn fetch_setting(pool: &PgPool, key: &str) -> Result<Option<String>, ApiError> {
    sqlx::query_scalar("SELECT value FROM app_settings WHERE key = $1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .map_err(internal_error)
}

async fn fetch_active_theme(pool: &PgPool) -> Result<ActiveTheme, ApiError> {
    let theme = fetch_setting(pool, "active_theme").await?;
    let palette = fetch_setting(pool, "active_palette").await?;
    Ok(ActiveTheme {
        theme: theme
            .filter(|value| THEME_IDS.contains(&value.as_str()))
            .unwrap_or_else(|| DEFAULT_THEME.to_string()),
        palette: palette
            .filter(|value| PALETTE_IDS.contains(&value.as_str()))
            .unwrap_or_else(|| DEFAULT_PALETTE.to_string()),
    })
}

// Publik: pelamar, tamu, dan admin semua membaca tema dan palet yang sedang aktif.
pub(super) async fn public_active_theme(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let active = fetch_active_theme(&state.pool).await?;
    Ok(Json(
        json!({ "theme": active.theme, "palette": active.palette }),
    ))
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
    if !PALETTE_IDS.contains(&request.palette.as_str()) {
        return Err(ApiError::BadRequest("Palet warna tidak dikenal."));
    }
    let mut transaction = state.pool.begin().await.map_err(internal_error)?;
    for (key, value) in [
        ("active_theme", &request.theme),
        ("active_palette", &request.palette),
    ] {
        sqlx::query(
            "INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()",
        )
        .bind(key)
        .bind(value)
        .bind(admin.id)
        .execute(&mut *transaction)
        .await
        .map_err(internal_error)?;
    }
    record_admin_audit(
        &mut transaction,
        admin.id,
        "update",
        "app_theme",
        "active_theme",
        json!({ "theme": request.theme, "palette": request.palette }),
    )
    .await
    .map_err(internal_error)?;
    transaction.commit().await.map_err(internal_error)?;
    Ok(Json(json!({
        "message": "Tema tampilan berhasil diubah.",
        "theme": request.theme,
        "palette": request.palette,
    })))
}

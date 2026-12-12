use super::*;

fn config() -> MailConfig {
    MailConfig {
        key: "test-key".into(),
        from: "Talent Mobility <test@example.test>".into(),
        reply_to: None,
        public_url: "https://talent.example.test".into(),
    }
}

#[test]
fn email_escapes_markup_preserves_note_links_and_excludes_author() {
    let value = build_payload(&config(), "<Pelamar>", "applicant@example.test", "Undangan {{nama}}", "Catatan: https://meet.example.test/room?a=1&b=2\n<script>alert(1)</script>\n{{link_lamaran}}", "status");
    let html = value["html"].as_str().unwrap();
    assert!(!html.contains("<script>"));
    assert!(html.contains("&lt;Pelamar&gt;"));
    assert!(html.contains("href=\"https://meet.example.test/room?a=1&amp;b=2\""));
    assert!(value["text"]
        .as_str()
        .unwrap()
        .contains("https://talent.example.test/lamaran"));
    assert!(!html.contains("Nama admin"));
    assert!(!linkify("javascript:alert(1)").contains("href="));
    assert_eq!(value["to"].as_array().unwrap().len(), 1);
}

#[test]
fn validates_wib_schedule_and_message_limits() {
    for valid in ["2026-12-31T23:59", "2028-02-29T00:00"] {
        assert!(validate_schedule(valid).is_ok());
    }
    for invalid in [
        "2026-02-29T00:00",
        "2026-12-31T24:00",
        "2026-12-31T12:60",
        "bad",
        "2026-12-31T+1:20",
        "2026-12-31T1a:20",
        "２０２６-12-31T12:00",
    ] {
        assert!(validate_schedule(invalid).is_err(), "{invalid}");
    }
    assert!(validate_message("Hello\nBCC: bad@example.test", "message").is_err());
    assert!(validate_message("Hello", "  ").is_err());
}

#[cfg(feature = "postgres-migration-tests")]
mod database {
    use super::*;
    use std::sync::Once;

    async fn fixture(pool: PgPool) -> (AppState, HeaderMap) {
        static ENV: Once = Once::new();
        ENV.call_once(|| {
            // Fake credentials for API eligibility checks. No production provider calls in tests.
            env::set_var("RESEND_API_KEY", "test-key");
            env::set_var("RESEND_FROM_EMAIL", "Talent Mobility <test@example.test>");
            env::set_var("RESEND_ENABLED", "true");
            env::set_var("APP_PUBLIC_URL", "https://talent.example.test");
        });
        sqlx::raw_sql("INSERT INTO admins (id, name, admin_role, password_hash, must_change_password) VALUES (9801, 'Admin Rahasia', 'super_admin', 'hash', FALSE), (9802, 'Admin biasa', 'admin', 'hash', FALSE);
            INSERT INTO applicants (id, name, email, password_hash, nik, is_active) VALUES
            (9811, 'Belum NIK', 'one@example.test', 'hash', NULL, TRUE),
            (9812, 'Sudah NIK', 'two@example.test', 'hash', 'encrypted-nik', TRUE),
            (9813, 'Tidak ada email', NULL, 'hash', NULL, TRUE),
            (9814, 'Nonaktif', 'four@example.test', 'hash', NULL, FALSE);")
            .execute(&pool).await.unwrap();
        let (token, hash) = create_token();
        sqlx::query("INSERT INTO admin_tokens (admin_id, token_hash, expires_at) VALUES (9801, $1, NOW() + INTERVAL '1 day')").bind(hash).execute(&pool).await.unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            format!("{SESSION_COOKIE_NAME}={token}").parse().unwrap(),
        );
        headers.insert("Idempotency-Key", "blast-test-request-1".parse().unwrap());
        (
            AppState {
                pool,
                push_service: None,
                files: FileStore::new(env::temp_dir().join("tm-blast-tests")),
                nik_crypto: Arc::new(NikCrypto::for_tests()),
            },
            headers,
        )
    }

    fn request(audience: &str, scheduled: Option<&str>) -> BlastRequest {
        BlastRequest {
            audience: audience.into(),
            applicant_ids: vec![9811, 9812, 9813, 9814],
            subject: "Lengkapi profil".into(),
            message: "Mohon periksa {{link_profil}}".into(),
            scheduled_at_wib: scheduled.map(str::to_owned),
        }
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn manual_blast_filters_rechecks_nik_and_is_idempotent(pool: PgPool) {
        let (state, headers) = fixture(pool).await;
        let result = recipients(
            State(state.clone()),
            headers.clone(),
            Query(RecipientQuery {
                audience: None,
                search: None,
                page: None,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(result["total"], 2); // Missing email remains visible but unselectable.
        assert!(!result.to_string().contains("encrypted-nik"));
        let result = create_campaign(
            State(state.clone()),
            headers.clone(),
            Json(request("missing_nik", None)),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(result["queued"], 1);
        assert_eq!(result["skipped"], 3);
        let replay = create_campaign(
            State(state.clone()),
            headers.clone(),
            Json(request("missing_nik", None)),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(result, replay);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM email_outbox")
                .fetch_one(&state.pool)
                .await
                .unwrap(),
            1
        );
        sqlx::query("UPDATE applicants SET nik = 'just-completed' WHERE id = 9811")
            .execute(&state.pool)
            .await
            .unwrap();
        assert!(
            !claim_delivery(&state.pool, &config())
                .await
                .unwrap()
                .unwrap()
                .eligible
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT status FROM email_outbox")
                .fetch_one(&state.pool)
                .await
                .unwrap(),
            "skipped"
        );
        assert!(claim_delivery(&state.pool, &config())
            .await
            .unwrap()
            .is_none());
        assert!(matches!(
            get_settings(State(state.clone()), HeaderMap::new()).await,
            Err(ApiError::Unauthorized)
        ));
        let (token, hash) = create_token();
        sqlx::query("INSERT INTO admin_tokens (admin_id, token_hash, expires_at) VALUES (9802, $1, NOW() + INTERVAL '1 day')").bind(hash).execute(&state.pool).await.unwrap();
        let mut unauthorized = HeaderMap::new();
        unauthorized.insert(
            COOKIE,
            format!("{SESSION_COOKIE_NAME}={token}").parse().unwrap(),
        );
        assert!(matches!(
            get_settings(State(state), unauthorized).await,
            Err(ApiError::Forbidden)
        ));
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn scheduled_blast_uses_wib_can_cancel_and_generic_audience_includes_nik(pool: PgPool) {
        let (state, headers) = fixture(pool).await;
        assert!(matches!(
            create_campaign(
                State(state.clone()),
                headers.clone(),
                Json(request("all", Some("2020-01-01T10:00")))
            )
            .await,
            Err(ApiError::BadRequest(_))
        ));
        let result = create_campaign(
            State(state.clone()),
            headers.clone(),
            Json(request("all", Some("2099-12-31T10:30"))),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(result["queued"], 2);
        let utc: String = sqlx::query_scalar("SELECT to_char(scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM email_blast_campaigns").fetch_one(&state.pool).await.unwrap();
        assert_eq!(utc, "2099-12-31 03:30");
        assert!(claim_delivery(&state.pool, &config())
            .await
            .unwrap()
            .is_none());
        let _ = cancel_campaign(
            State(state.clone()),
            headers,
            Path(result["campaign_id"].as_str().unwrap().to_owned()),
        )
        .await
        .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM email_outbox WHERE status = 'skipped'"
            )
            .fetch_one(&state.pool)
            .await
            .unwrap(),
            2
        );
    }

    async fn application(state: &AppState) -> i64 {
        let dept: i64 = sqlx::query_scalar("SELECT id FROM departments ORDER BY id LIMIT 1")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        sqlx::query_scalar("INSERT INTO applications (applicant_id, target_department_id, status, applicant_full_name, employee_number, education_level, study_field, motivation, public_id) VALUES (9811, $1, 'screening', 'Belum NIK', '9811', 'S1', 'Teknik', 'Berkembang', '01K00000000000000000000001') RETURNING id").bind(dept).fetch_one(&state.pool).await.unwrap()
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn interview_transition_carries_note_excludes_author_no_comment_duplicate(pool: PgPool) {
        let (state, headers) = fixture(pool).await;
        let id = application(&state).await;
        sqlx::query("UPDATE email_blast_settings SET automation_enabled = TRUE")
            .execute(&state.pool)
            .await
            .unwrap();
        let transition = || ApplicationStatusRequest {
            status: "interview".into(),
            expected_status: Some("screening".into()),
            reason: Some("Wawancara Jumat pukul 09.00 WIB https://meet.example.test/room".into()),
        };
        let first = admin_set_application_status(
            State(state.clone()),
            headers.clone(),
            Path("01K00000000000000000000001".into()),
            Json(transition()),
        )
        .await
        .unwrap();
        let replay = admin_set_application_status(
            State(state.clone()),
            headers.clone(),
            Path("01K00000000000000000000001".into()),
            Json(transition()),
        )
        .await
        .unwrap();
        assert_eq!(first.1 .0, replay.1 .0);
        let (message, count): (String, i64) =
            sqlx::query_as("SELECT MIN(message), COUNT(*) FROM email_outbox")
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert_eq!(count, 1);
        assert!(message.contains("09.00 WIB https://meet.example.test/room"));
        assert!(message.contains("Seleksi administrasi → Wawancara"));
        assert!(!message.contains("Admin Rahasia"));
        let mut comment_headers = headers.clone();
        comment_headers.insert("Idempotency-Key", "comment-only-test-key".parse().unwrap());
        let _ = admin_set_application_status(
            State(state.clone()),
            comment_headers,
            Path("01K00000000000000000000001".into()),
            Json(ApplicationStatusRequest {
                status: "interview".into(),
                expected_status: Some("interview".into()),
                reason: Some("Catatan tambahan".into()),
            }),
        )
        .await
        .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM email_outbox")
                .fetch_one(&state.pool)
                .await
                .unwrap(),
            1
        );
        sqlx::query("UPDATE applications SET status = 'rejected' WHERE id = $1")
            .bind(id)
            .execute(&state.pool)
            .await
            .unwrap();
        assert!(
            !claim_delivery(&state.pool, &config())
                .await
                .unwrap()
                .unwrap()
                .eligible
        );
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn decisions_wait_for_announcement_and_workers_claim_only_once(pool: PgPool) {
        let (state, headers) = fixture(pool).await;
        let id = application(&state).await;
        let batch: i64 = sqlx::query_scalar("INSERT INTO application_batches (name, registration_start, registration_end, interview_start, interview_end, announcement_start, announcement_end) VALUES ('Email decision test', '2099-01-01', '2099-01-02', '2099-01-03', '2099-01-04', '2099-01-05', '2099-01-12') RETURNING id").fetch_one(&state.pool).await.unwrap();
        sqlx::query("UPDATE applications SET status = 'interview', batch_id = $2 WHERE id = $1")
            .bind(id)
            .bind(batch)
            .execute(&state.pool)
            .await
            .unwrap();
        let settings = BlastSettings {
            automation_enabled: true,
            statuses: SqlJson(vec!["accepted".into()]),
            subject: "Hasil seleksi".into(),
            message: "Silakan lihat hasil seleksi berikut.".into(),
        };
        let _ = save_settings(State(state.clone()), headers.clone(), Json(settings))
            .await
            .unwrap();
        let _ = admin_set_application_status(
            State(state.clone()),
            headers,
            Path("01K00000000000000000000001".into()),
            Json(ApplicationStatusRequest {
                status: "accepted".into(),
                expected_status: Some("interview".into()),
                reason: Some("Selamat bergabung".into()),
            }),
        )
        .await
        .unwrap();
        assert!(
            claim_delivery(&state.pool, &config())
                .await
                .unwrap()
                .is_none(),
            "must not reveal acceptance early"
        );
        sqlx::query("UPDATE application_batches SET registration_start = '2020-01-01', registration_end = '2020-01-02', interview_start = '2020-01-03', interview_end = '2020-01-04', announcement_start = '2020-01-05', announcement_end = '2020-01-12' WHERE id = $1").bind(batch).execute(&state.pool).await.unwrap();
        sqlx::query("UPDATE email_blast_settings SET automation_enabled = FALSE")
            .execute(&state.pool)
            .await
            .unwrap();
        assert!(
            claim_delivery(&state.pool, &config())
                .await
                .unwrap()
                .is_none(),
            "disabled automation pauses queue"
        );
        sqlx::query("UPDATE email_blast_settings SET automation_enabled = TRUE")
            .execute(&state.pool)
            .await
            .unwrap();
        let mail_config = config();
        let (one, two) = tokio::join!(
            claim_delivery(&state.pool, &mail_config),
            claim_delivery(&state.pool, &mail_config)
        );
        assert_eq!(
            usize::from(one.unwrap().is_some()) + usize::from(two.unwrap().is_some()),
            1
        );
        sqlx::query("UPDATE email_outbox SET next_attempt_at = NOW(), first_attempt_at = NOW() - INTERVAL '24 hours'").execute(&state.pool).await.unwrap();
        assert!(
            claim_delivery(&state.pool, &config())
                .await
                .unwrap()
                .is_none(),
            "never resend outside deduplication window"
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT status FROM email_outbox")
                .fetch_one(&state.pool)
                .await
                .unwrap(),
            "failed"
        );
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn worker_retries_immutable_payload_then_records_provider_acceptance(pool: PgPool) {
        let (state, headers) = fixture(pool).await;
        let _ = create_campaign(
            State(state.clone()),
            headers,
            Json(request("missing_nik", None)),
        )
        .await
        .unwrap();
        let captured = Arc::new(tokio::sync::Mutex::new(
            Vec::<(String, serde_json::Value)>::new(),
        ));
        let handler_capture = captured.clone();
        let mock = Router::new().route(
            "/emails",
            post(
                move |headers: HeaderMap, Json(body): Json<serde_json::Value>| {
                    let capture = handler_capture.clone();
                    async move {
                        let mut data = capture.lock().await;
                        data.push((
                            headers["idempotency-key"].to_str().unwrap().to_owned(),
                            body,
                        ));
                        if data.len() == 1 {
                            (
                                StatusCode::TOO_MANY_REQUESTS,
                                Json(json!({"error": "rate limited"})),
                            )
                        } else {
                            (StatusCode::OK, Json(json!({"id": "mock-resend-id"})))
                        }
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/emails", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        let client = reqwest::Client::new();
        assert!(deliver_once(&state.pool, &config(), &client, &endpoint)
            .await
            .unwrap());
        assert!(claim_delivery(&state.pool, &config())
            .await
            .unwrap()
            .is_none());
        sqlx::query(
            "UPDATE email_outbox SET next_attempt_at = NOW(), message = 'changed after first send'",
        )
        .execute(&state.pool)
        .await
        .unwrap();
        assert!(deliver_once(&state.pool, &config(), &client, &endpoint)
            .await
            .unwrap());
        let requests = captured.lock().await;
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0], requests[1]);
        let saved: (String, String, i32) =
            sqlx::query_as("SELECT status, provider_id, attempts FROM email_outbox")
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert_eq!(saved, ("sent".into(), "mock-resend-id".into(), 2));
        assert!(claim_delivery(&state.pool, &config())
            .await
            .unwrap()
            .is_none());
        server.abort();
    }
}

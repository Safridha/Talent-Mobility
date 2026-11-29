#![cfg(feature = "postgres-migration-tests")]

use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn all_migrations_apply_to_a_fresh_postgres_database(pool: PgPool) {
    let expected_migrations = sqlx::migrate!("./migrations").iter().count() as i64;
    let applied_migrations: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations WHERE success")
            .fetch_one(&pool)
            .await
            .expect("migration history should be queryable");

    assert_eq!(applied_migrations, expected_migrations);

    let final_schema_is_present: bool = sqlx::query_scalar(
        "SELECT to_regclass('public.admin_permissions') IS NOT NULL
            AND to_regclass('public.applications') IS NOT NULL
            AND to_regclass('public.job_postings') IS NOT NULL
            AND to_regclass('public.application_batches') IS NOT NULL
            AND to_regclass('public.applicant_application_limit') IS NULL
            AND EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                    AND table_name = 'applicants'
                    AND column_name = 'must_change_password'
            )
            AND EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                    AND table_name = 'applicants'
                    AND column_name = 'locked_until'
            )
            AND EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                    AND table_name = 'admins'
                    AND column_name = 'failed_login_attempts'
            )",
    )
    .fetch_one(&pool)
    .await
    .expect("final schema tables should be queryable");

    assert!(final_schema_is_present);
}

#[sqlx::test(migrations = "./migrations")]
async fn legacy_accounts_start_with_no_login_failures_or_lock(pool: PgPool) {
    let applicant_state: (i32, bool) = sqlx::query_as(
        "INSERT INTO applicants (name, email, password_hash) VALUES ('Applicant', 'lockout-applicant@example.test', 'hash') RETURNING failed_login_attempts, locked_until IS NULL",
    )
    .fetch_one(&pool)
    .await
    .expect("legacy applicant accounts should use unlocked defaults");
    assert_eq!(applicant_state, (0, true));

    let admin_state: (i32, bool) = sqlx::query_as(
        "INSERT INTO admins (name, email, password_hash) VALUES ('Admin', 'lockout-admin@example.test', 'hash') RETURNING failed_login_attempts, locked_until IS NULL",
    )
    .fetch_one(&pool)
    .await
    .expect("legacy admin accounts should use unlocked defaults");
    assert_eq!(admin_state, (0, true));
}

#[sqlx::test(migrations = "./migrations")]
async fn existing_applicants_do_not_require_a_password_change_by_default(pool: PgPool) {
    let must_change_password: bool = sqlx::query_scalar(
        "INSERT INTO applicants (name, email, password_hash) VALUES ('Applicant', 'existing@example.test', 'hash') RETURNING must_change_password",
    )
    .fetch_one(&pool)
    .await
    .expect("an existing-style applicant should use the migration default");

    assert!(!must_change_password);
}

#[sqlx::test(migrations = "./migrations")]
async fn seeded_batch_covers_all_units_and_existing_applications(pool: PgPool) {
    let seeded: (String, String, String, String, String, bool, Option<i32>) = sqlx::query_as(
        "SELECT name, registration_start::text, registration_end::text, interview_start::text, interview_end::text, all_units, max_applications FROM application_batches",
    )
    .fetch_one(&pool)
    .await
    .expect("the migration should seed exactly one batch");
    assert_eq!(
        seeded,
        (
            "Batch 2026".to_owned(),
            "2026-11-10".to_owned(),
            "2026-11-30".to_owned(),
            "2026-12-01".to_owned(),
            "2026-12-31".to_owned(),
            true,
            None,
        )
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn batch_limit_must_be_positive_and_dates_must_be_ordered(pool: PgPool) {
    let zero_limit = sqlx::query("UPDATE application_batches SET max_applications = 0")
        .execute(&pool)
        .await;
    assert!(zero_limit.is_err(), "the limit must remain positive");

    let interview_before_registration_end =
        sqlx::query("UPDATE application_batches SET interview_start = registration_end")
            .execute(&pool)
            .await;
    assert!(
        interview_before_registration_end.is_err(),
        "interviews must start after registration closes"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn direct_applications_allow_units_without_descriptions(pool: PgPool) {
    let applicant_id: i64 =
        sqlx::query_scalar("INSERT INTO applicants (name, email, password_hash) VALUES ('Applicant', 'direct@example.test', 'hash') RETURNING id")
            .fetch_one(&pool)
            .await
            .expect("an applicant should be insertable");
    let department_id: i64 = sqlx::query_scalar("SELECT id FROM departments ORDER BY id LIMIT 1")
        .fetch_one(&pool)
        .await
        .expect("seeded departments should be available");
    let application_id: i64 = sqlx::query_scalar(
        "INSERT INTO applications (applicant_id, target_department_id) VALUES ($1, $2) RETURNING id",
    )
    .bind(applicant_id)
    .bind(department_id)
    .fetch_one(&pool)
    .await
    .expect("direct applications should allow a missing description snapshot");

    let blank_description =
        sqlx::query("UPDATE applications SET position_description = '' WHERE id = $1")
            .bind(application_id)
            .execute(&pool)
            .await;
    assert!(
        blank_description.is_err(),
        "description snapshots should be absent or contain non-whitespace text"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn organization_migrations_seed_all_four_divisions_and_units(pool: PgPool) {
    let (division_count, department_count, unit_count, invalid_unit_type_count, secretariat_count): (
        i64,
        i64,
        i64,
        i64,
        i64,
    ) = sqlx::query_as(
        "SELECT
            (SELECT COUNT(*) FROM divisions
             WHERE name = ANY(ARRAY[
                'Divisi Kapal Permukaan',
                'Divisi Rekayasa Umum',
                'Divisi Kapal Selam',
                'Divisi Pemeliharaan & Perbaikan (Harkan)'
             ])),
            (SELECT COUNT(*) FROM departments
             JOIN divisions ON divisions.id = departments.division_id
             WHERE divisions.name = ANY(ARRAY[
                'Divisi Kapal Permukaan',
                'Divisi Rekayasa Umum',
                'Divisi Kapal Selam',
                'Divisi Pemeliharaan & Perbaikan (Harkan)'
             ])
             AND departments.name = ANY(ARRAY[
                'Departemen Perencanaan dan Pengendalian',
                'Departemen Konstruksi 1',
                'Departemen Konstruksi 2',
                'Departemen Hull Outfitting & Accomodation Oufitting (HO&AO) 1',
                'Departemen Hull Outfitting & Accomodation Oufitting (HO&AO) 2',
                'Departemen Machinery Outfitting & Electric Outfitting (MO & EO)',
                'Departemen Erection',
                'Departemen Dukungan Produksi',
                'Departemen Perencanaan & Pengendalian',
                'Departemen Permesinan & Perakitan',
                'Departemen Fabrikasi & Konstruksi',
                'Departemen Dukungan Material',
                'Departemen Lambung',
                'Departemen Perlengkapan',
                'Departemen Perencanaan dan Pengendalian',
                'Departemen Produksi',
                'Departemen Dukungan Produksi',
                'Departemen Dok Gali',
                'Departemen Dok Apung'
             ])),
            (SELECT COUNT(*) FROM bureaus
             JOIN departments ON departments.id = bureaus.department_id
             JOIN divisions ON divisions.id = departments.division_id
             WHERE divisions.name = ANY(ARRAY[
                'Divisi Kapal Permukaan',
                'Divisi Rekayasa Umum',
                'Divisi Kapal Selam',
                'Divisi Pemeliharaan & Perbaikan (Harkan)'
             ])
             AND departments.name = ANY(ARRAY[
                'Departemen Perencanaan dan Pengendalian',
                'Departemen Konstruksi 1',
                'Departemen Konstruksi 2',
                'Departemen Hull Outfitting & Accomodation Oufitting (HO&AO) 1',
                'Departemen Hull Outfitting & Accomodation Oufitting (HO&AO) 2',
                'Departemen Machinery Outfitting & Electric Outfitting (MO & EO)',
                'Departemen Erection',
                'Departemen Dukungan Produksi',
                'Departemen Perencanaan & Pengendalian',
                'Departemen Permesinan & Perakitan',
                'Departemen Fabrikasi & Konstruksi',
                'Departemen Dukungan Material',
                'Departemen Lambung',
                'Departemen Perlengkapan',
                'Departemen Perencanaan dan Pengendalian',
                'Departemen Produksi',
                'Departemen Dukungan Produksi',
                'Departemen Dok Gali',
                'Departemen Dok Apung'
             ])),
            (SELECT COUNT(*) FROM bureaus
             WHERE unit_type NOT IN ('biro', 'bengkel')),
            (SELECT COUNT(*) FROM divisions
             WHERE name = ANY(ARRAY[
                'Divisi Kapal Permukaan',
                'Divisi Rekayasa Umum',
                'Divisi Kapal Selam',
                'Divisi Pemeliharaan & Perbaikan (Harkan)'
             ])
             AND btrim(secretariat_name) <> '')",
    )
    .fetch_one(&pool)
    .await
    .expect("seeded organization data should be queryable");

    assert_eq!(division_count, 4, "all supplied divisions should be seeded");
    assert_eq!(
        department_count, 21,
        "all supplied departments should be seeded"
    );
    assert_eq!(
        unit_count, 99,
        "all supplied bureaus and workshops should be seeded"
    );
    assert_eq!(
        invalid_unit_type_count, 0,
        "all units should have valid types"
    );
    assert_eq!(
        secretariat_count, 4,
        "all supplied secretariats should be represented"
    );

    let (all_divisions, all_departments, all_units): (i64, i64, i64) = sqlx::query_as(
        "SELECT
            (SELECT COUNT(*) FROM divisions),
            (SELECT COUNT(*) FROM departments),
            (SELECT COUNT(*) FROM bureaus)",
    )
    .fetch_one(&pool)
    .await
    .expect("complete organization master counts should be queryable");
    assert_eq!(
        all_divisions, 4,
        "only the four official divisions should remain"
    );
    assert_eq!(
        all_departments, 21,
        "only official departments should remain"
    );
    assert_eq!(
        all_units, 99,
        "only official bureaus and workshops should remain"
    );

    let remaining_demo_data: i64 = sqlx::query_scalar(
        "SELECT
            (SELECT COUNT(*) FROM job_postings
             WHERE id IN (
                'POS-2026-001', 'POS-2026-002', 'POS-2026-003',
                'POS-2026-004', 'POS-2026-005', 'POS-2026-006'
             ))
            + (SELECT COUNT(*) FROM divisions
               WHERE name IN ('Divisi Kapal Niaga', 'Divisi Desain & Rekayasa', 'Divisi Kapal Perang'))
            + (SELECT COUNT(*) FROM departments
               JOIN divisions ON divisions.id = departments.division_id
               WHERE (divisions.name, departments.name) IN (
                  ('Divisi Kapal Niaga', 'Departemen Dukungan Produksi'),
                  ('Divisi Desain & Rekayasa', 'Departemen Desain Konstruksi Lambung'),
                  ('Divisi Kapal Niaga', 'Departemen Fabrikasi & Konstruksi'),
                  ('Divisi Kapal Perang', 'Departemen Penjaminan Mutu (QA/QC)'),
                  ('Divisi Rekayasa Umum', 'Departemen Fabrikasi Non-Kapal'),
                  ('Divisi Rekayasa Umum', 'Departemen Permesinan & Peralatan')
               ))",
    )
    .fetch_one(&pool)
    .await
    .expect("legacy demonstration data should be queryable");

    assert_eq!(
        remaining_demo_data, 0,
        "fresh databases should contain only the official master and no demo vacancies"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn job_listing_queries_join_organization_units_without_ambiguous_columns(pool: PgPool) {
    let public_jobs = sqlx::query(
        "SELECT job_postings.id, title, division, department, unit, CASE WHEN target_level = 'bureau' THEN bureaus.unit_type ELSE target_level END AS unit_type, target_level, job_postings.division_id, job_postings.department_id, job_postings.bureau_id, location, quota, posted, job_types.name AS job_type, summary, skills, responsibilities, status, NULL::BOOLEAN AS has_applications FROM job_postings JOIN job_types ON job_types.id = job_postings.job_type_id LEFT JOIN bureaus ON bureaus.id = job_postings.bureau_id WHERE status = 'open' ORDER BY job_postings.id",
    )
    .fetch_all(&pool)
    .await
    .expect("public job listing query should run");

    let admin_jobs = sqlx::query(
        "SELECT job_postings.id, title, division, department, unit, CASE WHEN target_level = 'bureau' THEN bureaus.unit_type ELSE target_level END AS unit_type, target_level, job_postings.division_id, job_postings.department_id, job_postings.bureau_id, location, quota, posted, job_types.name AS job_type, summary, skills, responsibilities, status, EXISTS(SELECT 1 FROM applications WHERE applications.job_id = job_postings.id) AS has_applications FROM job_postings JOIN job_types ON job_types.id = job_postings.job_type_id LEFT JOIN bureaus ON bureaus.id = job_postings.bureau_id WHERE ($1 IN ('super_admin', 'admin') OR ($1 = 'division_head' AND job_postings.division_id = $2) OR ($1 = 'department_head' AND job_postings.target_level <> 'division' AND job_postings.department_id = $3)) ORDER BY job_postings.id",
    )
    .bind("super_admin")
    .bind(None::<i64>)
    .bind(None::<i64>)
    .fetch_all(&pool)
    .await
    .expect("admin job listing query should run");

    assert!(
        public_jobs.is_empty(),
        "fresh databases should have no demo vacancies"
    );
    assert!(
        admin_jobs.is_empty(),
        "fresh databases should have no demo vacancies"
    );
}

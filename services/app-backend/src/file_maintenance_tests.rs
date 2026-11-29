//! Database tests for the deletion queue and the orphan sweeper (run with `--features postgres-migration-tests`).

use std::{env, fs, time::Duration};

use sqlx::PgPool;
use ulid::Ulid;

use crate::{
    file_maintenance::{process_deletion_queue, sweep_orphans},
    file_store::FileStore,
};

fn temporary_store() -> FileStore {
    FileStore::new(env::temp_dir().join(format!("file-maintenance-test-{}", Ulid::new())))
}

async fn applicant_with_application(pool: &PgPool) -> (i64, i64) {
    let applicant_id: i64 = sqlx::query_scalar(
        "INSERT INTO applicants (name, email, password_hash) VALUES ('Pelamar', 'orphan@example.test', 'hash') RETURNING id",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    let division_id: i64 =
        sqlx::query_scalar("INSERT INTO divisions (name) VALUES ('Divisi Uji') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let department_id: i64 = sqlx::query_scalar(
        "INSERT INTO departments (division_id, name) VALUES ($1, 'Departemen Uji') RETURNING id",
    )
    .bind(division_id)
    .fetch_one(pool)
    .await
    .unwrap();
    let batch_id: i64 =
        sqlx::query_scalar("SELECT id FROM application_batches WHERE name = 'Batch 2026'")
            .fetch_one(pool)
            .await
            .unwrap();
    let application_id: i64 = sqlx::query_scalar(
        "INSERT INTO applications (applicant_id, job_id, target_department_id, position_description, public_id, status, batch_id) VALUES ($1, NULL, $2, 'Uji', $3, 'submitted', $4) RETURNING id",
    )
    .bind(applicant_id)
    .bind(department_id)
    .bind(Ulid::new().to_string())
    .bind(batch_id)
    .fetch_one(pool)
    .await
    .unwrap();
    (applicant_id, application_id)
}

async fn add_document(pool: &PgPool, files: &FileStore, application_id: i64) -> String {
    let path = files
        .save("documents", "pdf", b"%PDF-1.7 test".to_vec())
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO application_documents (application_id, document_type, file_name, content_type, file_size, storage_path) VALUES ($1, 'cv', 'cv.pdf', 'application/pdf', 13, $2)",
    )
    .bind(application_id)
    .bind(&path)
    .execute(pool)
    .await
    .unwrap();
    path
}

async fn queued(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM stored_file_deletions")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn deleting_an_account_queues_its_files_and_the_worker_removes_them(pool: PgPool) {
    let files = temporary_store();
    let (applicant_id, application_id) = applicant_with_application(&pool).await;
    let document = add_document(&pool, &files, application_id).await;
    let photo = files
        .save("avatars", "img", b"photo".to_vec())
        .await
        .unwrap();
    sqlx::query(
        "UPDATE applicants SET profile_photo_path = $1, profile_photo_content_type = 'image/png' WHERE id = $2",
    )
    .bind(&photo)
    .bind(applicant_id)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(queued(&pool).await, 0);

    // The cascade removes the application and document rows; the triggers queue both files.
    sqlx::query("DELETE FROM applicants WHERE id = $1")
        .bind(applicant_id)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(queued(&pool).await, 2);
    assert!(
        files.read(&document).await.is_ok(),
        "not deleted before the worker runs"
    );

    assert_eq!(process_deletion_queue(&pool, &files).await.unwrap(), 2);
    assert_eq!(queued(&pool).await, 0);
    assert!(files.read(&document).await.is_err());
    assert!(files.read(&photo).await.is_err());
    let _ = fs::remove_dir_all(files.root());
}

#[sqlx::test(migrations = "./migrations")]
async fn replacing_or_clearing_a_photo_queues_only_the_previous_file(pool: PgPool) {
    let files = temporary_store();
    let (applicant_id, _) = applicant_with_application(&pool).await;
    let first = files.save("avatars", "img", b"1".to_vec()).await.unwrap();
    let second = files.save("avatars", "img", b"2".to_vec()).await.unwrap();
    async fn set_photo(pool: &PgPool, applicant_id: i64, path: Option<&str>) {
        sqlx::query(
            "UPDATE applicants SET profile_photo_path = $1, profile_photo_content_type = CASE WHEN $1::text IS NULL THEN NULL ELSE 'image/png' END WHERE id = $2",
        )
        .bind(path)
        .bind(applicant_id)
        .execute(pool)
        .await
        .unwrap();
    }
    set_photo(&pool, applicant_id, Some(&first)).await;
    assert_eq!(queued(&pool).await, 0, "first photo: nothing to delete");
    set_photo(&pool, applicant_id, Some(&first)).await;
    assert_eq!(queued(&pool).await, 0, "same path: nothing to delete");
    set_photo(&pool, applicant_id, Some(&second)).await;
    assert_eq!(queued(&pool).await, 1, "replaced photo queues the old file");
    set_photo(&pool, applicant_id, None).await;
    assert_eq!(queued(&pool).await, 2, "removed photo queues the last file");

    process_deletion_queue(&pool, &files).await.unwrap();
    assert!(files.read(&first).await.is_err() && files.read(&second).await.is_err());
    let _ = fs::remove_dir_all(files.root());
}

#[sqlx::test(migrations = "./migrations")]
async fn sweeper_removes_only_unreferenced_files_and_respects_age_and_guard(pool: PgPool) {
    let files = temporary_store();
    let (_, application_id) = applicant_with_application(&pool).await;
    let referenced = add_document(&pool, &files, application_id).await;
    let orphan = files.save("documents", "pdf", b"x".to_vec()).await.unwrap();

    // Too young to be swept: an upload may still be in flight.
    let report = sweep_orphans(&pool, &files, Duration::from_secs(3600), true, true)
        .await
        .unwrap();
    assert_eq!((report.orphans, report.deleted), (0, 0));
    assert!(files.read(&orphan).await.is_ok());

    // Dry run reports but keeps.
    let report = sweep_orphans(&pool, &files, Duration::ZERO, false, true)
        .await
        .unwrap();
    assert_eq!((report.orphans, report.deleted), (1, 0));
    assert!(files.read(&orphan).await.is_ok());

    let report = sweep_orphans(&pool, &files, Duration::ZERO, true, true)
        .await
        .unwrap();
    assert_eq!((report.orphans, report.deleted), (1, 1));
    assert!(files.read(&orphan).await.is_err());
    assert!(
        files.read(&referenced).await.is_ok(),
        "referenced file is never touched"
    );

    // A row whose file vanished is reported, not "repaired".
    files.delete_blocking(&referenced);
    let report = sweep_orphans(&pool, &files, Duration::ZERO, true, true)
        .await
        .unwrap();
    assert_eq!(report.missing, 1);

    // Safety guard: far more orphans than the floor means "wrong database", not "stray files".
    for _ in 0..40 {
        files.save("documents", "pdf", b"y".to_vec()).await.unwrap();
    }
    let report = sweep_orphans(&pool, &files, Duration::ZERO, true, true)
        .await
        .unwrap();
    assert_eq!(
        (report.orphans, report.deleted),
        (40, 0),
        "guard must refuse"
    );
    let report = sweep_orphans(&pool, &files, Duration::ZERO, true, false)
        .await
        .unwrap();
    assert_eq!(
        report.deleted, 40,
        "a manual run without the guard may proceed"
    );
    let _ = fs::remove_dir_all(files.root());
}

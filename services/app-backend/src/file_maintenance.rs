//! Keeps the files on disk and the database in step, so neither side leaves orphans behind:
//!
//! * Deletion queue (transactional outbox, migration 0048). Database triggers queue the path of every
//!   file whose row is deleted (cascades included) or re-pointed, in the same transaction. The worker
//!   below deletes the file and then the queue row. A crash in between only repeats a harmless delete.
//! * Orphan sweeper. A file written by an upload whose request then died (process killed before the
//!   transaction committed) has no row and no queue entry. The sweeper removes files that no row refers
//!   to once they are old enough that no upload can still be in flight. It also reports rows whose file
//!   is missing. It refuses to delete when the result looks like a wrong database rather than a few
//!   stray files (see `SWEEP_SAFETY_*`).

use std::{
    collections::HashSet,
    time::{Duration, SystemTime},
};

use sqlx::PgPool;

use crate::file_store::FileStore;

#[cfg(all(test, feature = "postgres-migration-tests"))]
#[path = "file_maintenance_tests.rs"]
mod database_tests;

const QUEUE_BATCH: i64 = 200;
const QUEUE_INTERVAL: Duration = Duration::from_secs(60);
const SWEEP_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// An upload writes its file before its transaction commits; a day is far beyond any request.
pub(crate) const SWEEP_MIN_AGE: Duration = Duration::from_secs(24 * 60 * 60);
/// Never auto-delete more than this share of all files (and at least `SWEEP_SAFETY_FLOOR` files).
/// Protects against sweeping everything when the app is accidentally pointed at the wrong database.
const SWEEP_SAFETY_FLOOR: usize = 25;
const SWEEP_SAFETY_PERCENT: usize = 10;

pub(crate) fn spawn_background_workers(pool: PgPool, files: FileStore) {
    {
        let (pool, files) = (pool.clone(), files.clone());
        tokio::spawn(async move {
            loop {
                if let Err(error) = process_deletion_queue(&pool, &files).await {
                    tracing::warn!(?error, "file deletion queue run failed");
                }
                tokio::time::sleep(QUEUE_INTERVAL).await;
            }
        });
    }
    tokio::spawn(async move {
        // Let the deletion queue drain first so its files are not counted as orphans.
        tokio::time::sleep(Duration::from_secs(120)).await;
        loop {
            match sweep_orphans(&pool, &files, SWEEP_MIN_AGE, true, true).await {
                Ok(report) => tracing::info!(
                    orphans = report.orphans,
                    deleted = report.deleted,
                    missing = report.missing,
                    total_files = report.total_files,
                    "file sweep finished"
                ),
                Err(error) => tracing::error!(?error, "file sweep failed"),
            }
            tokio::time::sleep(SWEEP_INTERVAL).await;
        }
    });
}

/// Deletes queued files, oldest first. Returns how many were handled.
pub(crate) async fn process_deletion_queue(
    pool: &PgPool,
    files: &FileStore,
) -> Result<usize, sqlx::Error> {
    let queued = sqlx::query_scalar::<_, String>(
        "SELECT storage_path FROM stored_file_deletions ORDER BY queued_at LIMIT $1",
    )
    .bind(QUEUE_BATCH)
    .fetch_all(pool)
    .await?;
    let mut handled = 0;
    for path in queued {
        // A path that is referenced again (should be impossible: paths are unique ULIDs) is kept.
        let still_referenced = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM application_documents WHERE storage_path = $1) OR EXISTS (SELECT 1 FROM applicant_documents WHERE storage_path = $1) OR EXISTS (SELECT 1 FROM applicants WHERE profile_photo_path = $1) OR EXISTS (SELECT 1 FROM admins WHERE profile_photo_path = $1)",
        )
        .bind(&path)
        .fetch_one(pool)
        .await?;
        if !still_referenced {
            if let Err(error) = files.try_delete_blocking(&path) {
                tracing::warn!(?error, path, "could not delete queued file, will retry");
                continue;
            }
        }
        sqlx::query("DELETE FROM stored_file_deletions WHERE storage_path = $1")
            .bind(&path)
            .execute(pool)
            .await?;
        handled += 1;
    }
    Ok(handled)
}

#[derive(Debug, Default)]
pub(crate) struct SweepReport {
    pub(crate) total_files: usize,
    pub(crate) orphans: usize,
    pub(crate) deleted: usize,
    pub(crate) missing: usize,
}

/// Finds files no row refers to (older than `min_age`) and rows whose file is gone. With `delete`
/// the orphans are removed; `guard` additionally refuses a suspiciously large deletion.
pub(crate) async fn sweep_orphans(
    pool: &PgPool,
    files: &FileStore,
    min_age: Duration,
    delete: bool,
    guard: bool,
) -> Result<SweepReport, Box<dyn std::error::Error + Send + Sync>> {
    let mut referenced: HashSet<String> = HashSet::new();
    referenced.extend(
        sqlx::query_scalar::<_, String>(
            "SELECT storage_path FROM application_documents WHERE storage_path IS NOT NULL",
        )
        .fetch_all(pool)
        .await?,
    );
    referenced.extend(
        sqlx::query_scalar::<_, String>(
            "SELECT storage_path FROM applicant_documents WHERE storage_path IS NOT NULL",
        )
        .fetch_all(pool)
        .await?,
    );
    for table in ["applicants", "admins"] {
        referenced.extend(
            sqlx::query_scalar::<_, String>(&format!(
                "SELECT profile_photo_path FROM {table} WHERE profile_photo_path IS NOT NULL"
            ))
            .fetch_all(pool)
            .await?,
        );
    }

    let on_disk = files.list_blocking()?;
    let on_disk_set: HashSet<&String> = on_disk.iter().collect();
    let mut report = SweepReport {
        total_files: on_disk.len(),
        ..SweepReport::default()
    };

    for path in &referenced {
        if !on_disk_set.contains(path) {
            report.missing += 1;
            tracing::error!(
                path,
                "a row refers to a stored file that is missing on disk"
            );
        }
    }

    let mut orphans = Vec::new();
    for relative in &on_disk {
        if referenced.contains(relative) {
            continue;
        }
        let age = std::fs::metadata(files.root().join(relative))
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok());
        if age.is_some_and(|age| age >= min_age) {
            orphans.push(relative.clone());
        }
    }
    report.orphans = orphans.len();

    if delete {
        if guard
            && orphans.len() > SWEEP_SAFETY_FLOOR
            && orphans.len() * 100 > report.total_files * SWEEP_SAFETY_PERCENT
        {
            tracing::error!(
                orphans = orphans.len(),
                total_files = report.total_files,
                "file sweep refused: too many orphans, is the app connected to the right database?"
            );
            return Ok(report);
        }
        for relative in &orphans {
            match files.try_delete_blocking(relative) {
                Ok(()) => {
                    report.deleted += 1;
                    tracing::info!(relative, "deleted orphan file");
                }
                Err(error) => tracing::warn!(?error, relative, "could not delete orphan file"),
            }
        }
    } else {
        for relative in &orphans {
            println!("orphan {relative}");
        }
    }
    Ok(report)
}

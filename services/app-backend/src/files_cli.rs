//! One-off maintenance commands for the file storage, run instead of the server:
//!
//!   app-backend files-migrate          copy files still held in the database to disk (idempotent)
//!   app-backend files-verify           check every stored file is readable and matches the database
//!   app-backend files-clear-db         null the database copy of files that are verified on disk
//!   app-backend files-gc [--delete]    list (or delete) files on disk that no row refers to
//!
//! `files-migrate` never removes anything from the database, and `files-clear-db` only clears a copy
//! after reading the file back from disk and comparing it byte for byte. Run them in that order.

use std::{env, error::Error, time::Duration};

use sqlx::PgPool;
use ulid::Ulid;

use crate::{file_maintenance::sweep_orphans, file_store::FileStore};

type CliResult = Result<(), Box<dyn Error>>;

/// Tables with a profile photo, and the folder/extension their files use.
const PHOTO_TABLES: [&str; 2] = ["applicants", "admins"];

/// Files younger than this are never garbage-collected: an upload writes its file before its
/// database transaction commits.
const GC_MIN_AGE: Duration = Duration::from_secs(60 * 60);

pub(crate) async fn run(command: &str, pool: &PgPool, files: &FileStore) -> CliResult {
    println!("storage dir: {}", files.root().display());
    match command {
        "files-migrate" => migrate(pool, files).await,
        "files-verify" => verify(pool, files).await,
        "files-clear-db" => clear_database_copies(pool, files).await,
        "files-gc" => garbage_collect(pool, files, env::args().any(|arg| arg == "--delete")).await,
        other => Err(format!(
            "unknown command {other:?}; use files-migrate, files-verify, files-clear-db or files-gc [--delete]"
        )
        .into()),
    }
}

async fn migrate(pool: &PgPool, files: &FileStore) -> CliResult {
    for doc_table in ["application_documents", "applicant_documents"] {
        let mut copied = 0usize;
        let ids = sqlx::query_scalar::<_, i64>(&format!(
            "SELECT id FROM {doc_table} WHERE content IS NOT NULL AND storage_path IS NULL ORDER BY id"
        ))
        .fetch_all(pool)
        .await?;
        for id in ids {
            let Some(content) = sqlx::query_scalar::<_, Option<Vec<u8>>>(&format!(
                "SELECT content FROM {doc_table} WHERE id = $1 AND storage_path IS NULL"
            ))
            .bind(id)
            .fetch_optional(pool)
            .await?
            .flatten() else {
                continue;
            };
            let relative = format!("documents/{}.pdf", Ulid::new());
            files.write_at(&relative, &content)?;
            if files.read_blocking(&relative)? != content {
                files.delete_blocking(&relative);
                return Err(format!("{doc_table} {id}: file does not match, aborting").into());
            }
            let updated = sqlx::query(&format!(
                "UPDATE {doc_table} SET storage_path = $1 WHERE id = $2 AND storage_path IS NULL"
            ))
            .bind(&relative)
            .bind(id)
            .execute(pool)
            .await?
            .rows_affected();
            if updated == 0 {
                files.delete_blocking(&relative);
            } else {
                copied += 1;
            }
        }
        println!("{doc_table}: {copied} copied to disk");
    }

    for table in PHOTO_TABLES {
        let mut copied = 0usize;
        let ids = sqlx::query_scalar::<_, i64>(&format!(
            "SELECT id FROM {table} WHERE profile_photo IS NOT NULL AND profile_photo_path IS NULL ORDER BY id"
        ))
        .fetch_all(pool)
        .await?;
        for id in ids {
            let Some(content) = sqlx::query_scalar::<_, Option<Vec<u8>>>(&format!(
                "SELECT profile_photo FROM {table} WHERE id = $1 AND profile_photo_path IS NULL"
            ))
            .bind(id)
            .fetch_optional(pool)
            .await?
            .flatten() else {
                continue;
            };
            let relative = format!("avatars/{}.img", Ulid::new());
            files.write_at(&relative, &content)?;
            if files.read_blocking(&relative)? != content {
                files.delete_blocking(&relative);
                return Err(format!("{table} {id}: file does not match, aborting").into());
            }
            let updated = sqlx::query(&format!(
                "UPDATE {table} SET profile_photo_path = $1 WHERE id = $2 AND profile_photo_path IS NULL"
            ))
            .bind(&relative)
            .bind(id)
            .execute(pool)
            .await?
            .rows_affected();
            if updated == 0 {
                files.delete_blocking(&relative);
            } else {
                copied += 1;
            }
        }
        println!("{table} profile photos: {copied} copied to disk");
    }
    println!("done. The database copies were NOT touched; run files-verify next.");
    Ok(())
}

async fn verify(pool: &PgPool, files: &FileStore) -> CliResult {
    let mut problems = 0usize;
    let mut checked = 0usize;

    for doc_table in ["application_documents", "applicant_documents"] {
        let documents = sqlx::query_as::<_, (i64, Option<String>, i32)>(&format!(
            "SELECT id, storage_path, file_size FROM {doc_table} ORDER BY id"
        ))
        .fetch_all(pool)
        .await?;
        for (id, storage_path, file_size) in documents {
            let Some(path) = storage_path else {
                println!("{doc_table} {id}: not on disk yet (database copy only)");
                continue;
            };
            checked += 1;
            match files.read_blocking(&path) {
                Err(error) => {
                    problems += 1;
                    println!("{doc_table} {id}: {path} unreadable: {error}");
                }
                Ok(bytes) => {
                    if i32::try_from(bytes.len()).ok() != Some(file_size)
                        || !bytes.starts_with(b"%PDF-")
                    {
                        problems += 1;
                        println!("{doc_table} {id}: {path} has the wrong size or is not a PDF");
                    } else if let Some(copy) = sqlx::query_scalar::<_, Option<Vec<u8>>>(&format!(
                        "SELECT content FROM {doc_table} WHERE id = $1"
                    ))
                    .bind(id)
                    .fetch_one(pool)
                    .await?
                    {
                        if copy != bytes {
                            problems += 1;
                            println!("{doc_table} {id}: {path} differs from the database copy");
                        }
                    }
                }
            }
        }
    }

    for table in PHOTO_TABLES {
        let photos = sqlx::query_as::<_, (i64, Option<String>)>(&format!(
            "SELECT id, profile_photo_path FROM {table} WHERE profile_photo_path IS NOT NULL OR profile_photo IS NOT NULL ORDER BY id"
        ))
        .fetch_all(pool)
        .await?;
        for (id, path) in photos {
            let Some(path) = path else {
                println!("{table} {id}: photo not on disk yet (database copy only)");
                continue;
            };
            checked += 1;
            match files.read_blocking(&path) {
                Err(error) => {
                    problems += 1;
                    println!("{table} {id}: {path} unreadable: {error}");
                }
                Ok(bytes) => {
                    if let Some(copy) = sqlx::query_scalar::<_, Option<Vec<u8>>>(&format!(
                        "SELECT profile_photo FROM {table} WHERE id = $1"
                    ))
                    .bind(id)
                    .fetch_one(pool)
                    .await?
                    {
                        if copy != bytes {
                            problems += 1;
                            println!("{table} {id}: {path} differs from the database copy");
                        }
                    }
                }
            }
        }
    }

    println!("{checked} files checked, {problems} problems");
    if problems > 0 {
        return Err("verification failed".into());
    }
    Ok(())
}

async fn clear_database_copies(pool: &PgPool, files: &FileStore) -> CliResult {
    let mut cleared = 0usize;
    let mut skipped = 0usize;

    for doc_table in ["application_documents", "applicant_documents"] {
        let documents = sqlx::query_as::<_, (i64, String)>(&format!(
            "SELECT id, storage_path FROM {doc_table} WHERE storage_path IS NOT NULL AND content IS NOT NULL ORDER BY id"
        ))
        .fetch_all(pool)
        .await?;
        for (id, path) in documents {
            let copy = sqlx::query_scalar::<_, Option<Vec<u8>>>(&format!(
                "SELECT content FROM {doc_table} WHERE id = $1"
            ))
            .bind(id)
            .fetch_one(pool)
            .await?;
            if copy.is_some() && files.read_blocking(&path).ok() == copy {
                sqlx::query(&format!(
                    "UPDATE {doc_table} SET content = NULL WHERE id = $1"
                ))
                .bind(id)
                .execute(pool)
                .await?;
                cleared += 1;
            } else {
                skipped += 1;
                println!("{doc_table} {id}: file missing or different, database copy kept");
            }
        }
    }

    for table in PHOTO_TABLES {
        let photos = sqlx::query_as::<_, (i64, String)>(&format!(
            "SELECT id, profile_photo_path FROM {table} WHERE profile_photo_path IS NOT NULL AND profile_photo IS NOT NULL ORDER BY id"
        ))
        .fetch_all(pool)
        .await?;
        for (id, path) in photos {
            let copy = sqlx::query_scalar::<_, Option<Vec<u8>>>(&format!(
                "SELECT profile_photo FROM {table} WHERE id = $1"
            ))
            .bind(id)
            .fetch_one(pool)
            .await?;
            if copy.is_some() && files.read_blocking(&path).ok() == copy {
                sqlx::query(&format!(
                    "UPDATE {table} SET profile_photo = NULL WHERE id = $1"
                ))
                .bind(id)
                .execute(pool)
                .await?;
                cleared += 1;
            } else {
                skipped += 1;
                println!("{table} {id}: file missing or different, database copy kept");
            }
        }
    }
    println!("{cleared} database copies cleared, {skipped} kept");
    Ok(())
}

async fn garbage_collect(pool: &PgPool, files: &FileStore, delete: bool) -> CliResult {
    // Manual run: no safety guard (the operator is looking), shorter minimum age than the automatic sweep.
    let report = sweep_orphans(pool, files, GC_MIN_AGE, delete, false)
        .await
        .map_err(|error| error.to_string())?;
    println!(
        "{} files on disk, {} orphans{}, {} rows refer to a missing file",
        report.total_files,
        report.orphans,
        if delete {
            format!(" ({} deleted)", report.deleted)
        } else {
            " (dry run; pass --delete to remove them)".to_owned()
        },
        report.missing
    );
    Ok(())
}

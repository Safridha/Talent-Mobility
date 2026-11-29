//! File storage on disk for uploaded documents and profile photos.
//!
//! Files live under `FILE_STORAGE_DIR` (a Docker volume in production). The database only keeps a
//! relative path (`application_documents.storage_path`, `applicants.profile_photo_path`, ...). Rows
//! written before this module existed still carry their bytes in the database (`content` /
//! `profile_photo`); readers fall back to those, so old and new rows work side by side until
//! `app-backend files-migrate` has copied the old ones to disk.

use std::{
    env, fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use ulid::Ulid;

#[derive(Clone, Debug)]
pub(crate) struct FileStore {
    root: Arc<PathBuf>,
    keep_db_copy: bool,
}

impl FileStore {
    pub(crate) fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: Arc::new(root.into()),
            keep_db_copy: true,
        }
    }

    /// `FILE_STORAGE_DIR` (default `./storage`; the Docker image sets `/app/storage`) and
    /// `KEEP_DB_COPY` (default `true`).
    ///
    /// While `KEEP_DB_COPY` is true every new upload is written to disk AND kept in the database, so
    /// rolling back to an older image keeps working. Once the file volume is backed up and the new
    /// version has proven itself, set it to `false` and new uploads live on disk only.
    pub(crate) fn from_env() -> Self {
        let mut store =
            Self::new(env::var("FILE_STORAGE_DIR").unwrap_or_else(|_| "./storage".to_owned()));
        store.keep_db_copy = !matches!(
            env::var("KEEP_DB_COPY").as_deref().map(str::trim),
            Ok("false" | "0" | "no")
        );
        store
    }

    pub(crate) fn keep_db_copy(&self) -> bool {
        self.keep_db_copy
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// Maps a stored relative path to a location inside the root. Rejects anything that could escape
    /// it (absolute paths, `..`, drive prefixes) even though paths are server-generated.
    fn resolve(&self, relative: &str) -> io::Result<PathBuf> {
        let path = Path::new(relative);
        let safe = !relative.is_empty()
            && path
                .components()
                .all(|component| matches!(component, Component::Normal(_)));
        if !safe {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid storage path",
            ));
        }
        Ok(self.root.join(path))
    }

    /// Writes `content` as `<folder>/<ulid>.<extension>` and returns the relative path. The bytes go
    /// to a temporary file that is flushed and renamed, so a crash never leaves a half-written file
    /// under its final name.
    pub(crate) async fn save(
        &self,
        folder: &'static str,
        extension: &'static str,
        content: Vec<u8>,
    ) -> io::Result<String> {
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            let relative = format!("{folder}/{}.{extension}", Ulid::new());
            store.write_at(&relative, &content)?;
            Ok(relative)
        })
        .await
        .map_err(io::Error::other)?
    }

    /// Writes to a known relative path (used by the migration command, which is idempotent).
    pub(crate) fn write_at(&self, relative: &str, content: &[u8]) -> io::Result<()> {
        let target = self.resolve(relative)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let temporary = target.with_extension("partial");
        {
            let mut file = fs::File::create(&temporary)?;
            file.write_all(content)?;
            file.sync_all()?;
        }
        fs::rename(&temporary, &target)
    }

    pub(crate) async fn read(&self, relative: &str) -> io::Result<Vec<u8>> {
        let store = self.clone();
        let relative = relative.to_owned();
        tokio::task::spawn_blocking(move || fs::read(store.resolve(&relative)?))
            .await
            .map_err(io::Error::other)?
    }

    /// The bytes of a stored file: from disk when the row has a storage path, otherwise (or when the
    /// file is unreadable) from the copy still held in the database. Fails only when neither exists.
    pub(crate) async fn load(
        &self,
        storage_path: Option<&str>,
        database_copy: Option<Vec<u8>>,
    ) -> io::Result<Vec<u8>> {
        if let Some(relative) = storage_path {
            match self.read(relative).await {
                Ok(content) => return Ok(content),
                Err(error) => {
                    tracing::error!(?error, relative, "stored file unreadable");
                    if database_copy.is_none() {
                        return Err(error);
                    }
                }
            }
        }
        database_copy.ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no file content"))
    }

    pub(crate) fn read_blocking(&self, relative: &str) -> io::Result<Vec<u8>> {
        fs::read(self.resolve(relative)?)
    }

    /// Deletes a file; a file that is already gone counts as success.
    pub(crate) fn try_delete_blocking(&self, relative: &str) -> io::Result<()> {
        match self.resolve(relative).and_then(fs::remove_file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }

    /// Best-effort delete; a missing file is not an error.
    pub(crate) fn delete_blocking(&self, relative: &str) {
        match self.resolve(relative).and_then(fs::remove_file) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => tracing::warn!(?error, relative, "could not delete stored file"),
        }
    }

    /// Every stored file as a relative path with `/` separators (for `files-gc`).
    pub(crate) fn list_blocking(&self) -> io::Result<Vec<String>> {
        let mut found = Vec::new();
        let mut pending = vec![self.root.to_path_buf()];
        while let Some(directory) = pending.pop() {
            let entries = match fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            for entry in entries {
                let entry = entry?;
                let path = entry.path();
                if entry.file_type()?.is_dir() {
                    pending.push(path);
                } else if let Ok(relative) = path.strip_prefix(&*self.root) {
                    found.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        Ok(found)
    }
}

/// Deletes the files it holds when dropped, unless `keep` was called. Used while a request writes
/// files before its database transaction commits: if the transaction fails, nothing stays behind.
pub(crate) struct PendingFiles {
    store: FileStore,
    paths: Vec<String>,
}

impl PendingFiles {
    pub(crate) fn new(store: &FileStore) -> Self {
        Self {
            store: store.clone(),
            paths: Vec::new(),
        }
    }

    pub(crate) fn add(&mut self, relative: String) {
        self.paths.push(relative);
    }

    pub(crate) fn keep(mut self) {
        self.paths.clear();
    }
}

impl Drop for PendingFiles {
    fn drop(&mut self) {
        for relative in &self.paths {
            self.store.delete_blocking(relative);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_store() -> FileStore {
        let root = env::temp_dir().join(format!("file-store-test-{}", Ulid::new()));
        FileStore::new(root)
    }

    #[tokio::test]
    async fn saved_files_can_be_read_back_and_deleted() {
        let store = temporary_store();
        let relative = store
            .save("documents", "pdf", b"%PDF-1.4 hello".to_vec())
            .await
            .unwrap();
        assert!(relative.starts_with("documents/") && relative.ends_with(".pdf"));
        assert_eq!(store.read(&relative).await.unwrap(), b"%PDF-1.4 hello");
        assert_eq!(store.list_blocking().unwrap(), vec![relative.clone()]);
        store.delete_blocking(&relative);
        store.delete_blocking(&relative); // second delete is fine
        assert!(store.read(&relative).await.is_err());
        let _ = fs::remove_dir_all(store.root());
    }

    #[tokio::test]
    async fn paths_that_escape_the_root_are_rejected() {
        let store = temporary_store();
        for bad in [
            "",
            "../x",
            "a/../../x",
            "/etc/passwd",
            "C:\\x",
            "a/./b/../c",
        ] {
            assert!(store.read(bad).await.is_err(), "{bad:?} should be rejected");
        }
    }

    #[tokio::test]
    async fn pending_files_are_removed_unless_kept() {
        let store = temporary_store();
        let dropped = store.save("documents", "pdf", b"a".to_vec()).await.unwrap();
        let kept = store.save("documents", "pdf", b"b".to_vec()).await.unwrap();
        let mut guard = PendingFiles::new(&store);
        guard.add(dropped.clone());
        drop(guard);
        assert!(store.read(&dropped).await.is_err());
        let mut guard = PendingFiles::new(&store);
        guard.add(kept.clone());
        guard.keep();
        assert_eq!(store.read(&kept).await.unwrap(), b"b");
        let _ = fs::remove_dir_all(store.root());
    }
}

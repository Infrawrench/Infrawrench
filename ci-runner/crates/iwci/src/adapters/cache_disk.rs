//! A copy of job caches on the runner's own disk, in front of the store.
//!
//! Every `cache:` and `task-cache:` restore used to download its entry
//! from the store, every run. A runner whose network is slower than the
//! store (ci-1's 1 Gbit port, 835 Mbit/s for eight downloads at once
//! against 2.8 Gbit/s on ci-2) spent much of a warm run waiting for the
//! same bytes it had saved or read a minute before. This keeps what was
//! last read or written here, and reads it again only when it changed:
//!
//! - **An entry object** (`…/<key>.zst`) is mutable: the next save of the
//!   key replaces it. Its copy is kept with the store's tag of that
//!   version and revalidated on every read with a conditional GET
//!   ([`ObjectStore::get_if_changed`]); `Unchanged` reads the disk, a new
//!   version replaces the copy, and a missing object (evicted, cleared,
//!   expired) removes it. So nothing is ever restored that the store no
//!   longer has, and a cleared cache is a miss on every runner at once.
//! - **A part of a split entry** (`….<nonce>-<n>`) is immutable: a new
//!   save writes new parts under a new nonce. Its copy is read without
//!   asking the store; it is only ever reached through an entry object
//!   that was just revalidated and names it.
//! - **A save** writes through: the runner that saved a cache restores it
//!   from its disk next time.
//!
//! Every copy carries its SHA-256, checked on every read; a torn or
//! rotted file is a miss that is read from the store again. Files are
//! named by the SHA-256 of the key, so no key reaches a path. What is kept
//! is held to a byte budget, least recently used first, and nothing is
//! written while the file system is under [`MIN_FREE`] free.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use iwci_store::{ObjectStore, Revalidated, StoreError};
use sha2::{Digest, Sha256};

/// Below this share of the file system free, nothing new is kept.
pub const MIN_FREE: f64 = 0.10;

/// The budget when none is given: a quarter of the file system the copies
/// live on, at most 256 GiB.
pub fn default_budget(dir: &Path) -> u64 {
    const MOST: u64 = 256 << 30;
    fs_space(dir).map_or(32 << 30, |(total, _)| (total / 4).min(MOST))
}

/// The copies, in one directory.
pub struct CacheDisk {
    dir: PathBuf,
    budget: u64,
    /// Bytes of data files kept, as written and removed here.
    used: AtomicU64,
    /// Held while evicting, so two saves do not both scan and delete.
    evicting: Mutex<()>,
}

impl std::fmt::Debug for CacheDisk {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CacheDisk")
            .field("dir", &self.dir)
            .field("budget", &self.budget)
            .field("used", &self.used.load(Ordering::Relaxed))
            .finish()
    }
}

/// What a copy's sidecar says: the store's tag of the version it is (empty
/// for an immutable part) and the SHA-256 of its bytes.
struct Meta {
    etag: String,
    sha256: String,
}

impl CacheDisk {
    /// Copies in `dir` (made if missing), held to `budget` bytes.
    pub fn open(dir: impl Into<PathBuf>, budget: u64) -> std::io::Result<Self> {
        let dir = dir.into();
        std::fs::create_dir_all(&dir)?;
        // Leftovers of a write cut short.
        let mut used = 0;
        for entry in std::fs::read_dir(&dir)?.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with(".tmp-") {
                let _ = std::fs::remove_file(entry.path());
            } else if !name.ends_with(".meta")
                && let Ok(m) = entry.metadata()
            {
                used += m.len();
            }
        }
        Ok(CacheDisk {
            dir,
            budget,
            used: AtomicU64::new(used),
            evicting: Mutex::new(()),
        })
    }

    /// Bytes kept now.
    pub fn used(&self) -> u64 {
        self.used.load(Ordering::Relaxed)
    }

    fn paths(&self, key: &str) -> (PathBuf, PathBuf) {
        let name = hex::encode(Sha256::digest(key.as_bytes()));
        (self.dir.join(&name), self.dir.join(format!("{name}.meta")))
    }

    /// `key` from the copy here when the store says it has not changed
    /// (or, `immutable`, without asking), else from the store, keeping what
    /// it answers.
    pub fn get(
        &self,
        store: &dyn ObjectStore,
        key: &str,
        immutable: bool,
    ) -> Result<Option<Vec<u8>>, StoreError> {
        let kept = self.read(key);
        if immutable && let Some((bytes, _)) = kept {
            return Ok(Some(bytes));
        }
        let tag = kept
            .as_ref()
            .map(|(_, m)| m.etag.as_str())
            .filter(|t| !t.is_empty());
        match store.get_if_changed(key, tag)? {
            Revalidated::Unchanged => match kept {
                Some((bytes, _)) => Ok(Some(bytes)),
                // Asked with no copy: cannot happen, but read it whole.
                None => store.get(key),
            },
            Revalidated::Missing => {
                self.forget(key);
                Ok(None)
            }
            Revalidated::Changed { bytes, etag } => {
                match (immutable, etag) {
                    (true, _) => self.keep(key, &bytes, ""),
                    (false, Some(etag)) => self.keep(key, &bytes, &etag),
                    // A version the store gave no tag for cannot be
                    // revalidated, so it is not kept.
                    (false, None) => self.forget(key),
                }
                Ok(Some(bytes))
            }
        }
    }

    /// Writes `key` to the store and keeps a copy of it here.
    pub fn put(
        &self,
        store: &dyn ObjectStore,
        key: &str,
        bytes: &[u8],
        content_type: &str,
        immutable: bool,
    ) -> Result<(), StoreError> {
        // The copy goes first: a reader that finds the store's new version
        // before the copy is replaced revalidates against the old tag and
        // reads the new one, never the old bytes.
        self.forget(key);
        let etag = store.put_tagged(key, bytes, content_type)?;
        match (immutable, etag) {
            (true, _) => self.keep(key, bytes, ""),
            (false, Some(etag)) => self.keep(key, bytes, &etag),
            (false, None) => {}
        }
        Ok(())
    }

    /// The copy of `key` and what it says, if there is one and its bytes
    /// are what it says they are. Its use is the time it is ordered by for
    /// eviction.
    fn read(&self, key: &str) -> Option<(Vec<u8>, Meta)> {
        let (data, meta) = self.paths(key);
        let text = std::fs::read_to_string(&meta).ok()?;
        let (etag, sha256) = text.split_once('\n')?;
        let meta_read = Meta {
            etag: etag.to_string(),
            sha256: sha256.trim().to_string(),
        };
        let bytes = std::fs::read(&data).ok()?;
        if hex::encode(Sha256::digest(&bytes)) != meta_read.sha256 {
            self.forget(key);
            return None;
        }
        if let Ok(file) = std::fs::File::options().write(true).open(&data) {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
        Some((bytes, meta_read))
    }

    /// Keeps `bytes` as the copy of `key`, the version `etag` names.
    fn keep(&self, key: &str, bytes: &[u8], etag: &str) {
        if fs_space(&self.dir).is_some_and(|(total, free)| (free as f64) < total as f64 * MIN_FREE)
            || bytes.len() as u64 > self.budget / 4
        {
            return;
        }
        self.forget(key);
        let (data, meta) = self.paths(key);
        let sha = hex::encode(Sha256::digest(bytes));
        let written = (|| -> std::io::Result<()> {
            let tmp = self.dir.join(format!(".tmp-{}", unique()));
            let mut f = std::fs::File::create(&tmp)?;
            f.write_all(bytes)?;
            f.sync_data()?;
            drop(f);
            std::fs::rename(&tmp, &data)?;
            let tmp = self.dir.join(format!(".tmp-{}", unique()));
            std::fs::write(&tmp, format!("{etag}\n{sha}"))?;
            std::fs::rename(&tmp, &meta)?;
            Ok(())
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&data);
            let _ = std::fs::remove_file(&meta);
            return;
        }
        if self.used.fetch_add(bytes.len() as u64, Ordering::Relaxed) + bytes.len() as u64
            > self.budget
        {
            self.evict();
        }
    }

    /// Drops the copy of `key`, if any.
    pub fn forget(&self, key: &str) {
        let (data, meta) = self.paths(key);
        let _ = std::fs::remove_file(&meta);
        if let Ok(m) = std::fs::metadata(&data)
            && std::fs::remove_file(&data).is_ok()
        {
            let _ = self
                .used
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |u| {
                    Some(u.saturating_sub(m.len()))
                });
        }
    }

    /// Removes the least recently used copies until a tenth of the budget
    /// is free.
    fn evict(&self) {
        let Ok(_held) = self.evicting.try_lock() else {
            return;
        };
        let Ok(entries) = std::fs::read_dir(&self.dir) else {
            return;
        };
        let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
            .flatten()
            .filter(|e| {
                let n = e.file_name();
                let n = n.to_string_lossy();
                !n.ends_with(".meta") && !n.starts_with(".tmp-")
            })
            .filter_map(|e| {
                let m = e.metadata().ok()?;
                Some((m.modified().ok()?, m.len(), e.path()))
            })
            .collect();
        let mut used: u64 = files.iter().map(|(_, len, _)| len).sum();
        self.used.store(used, Ordering::Relaxed);
        let target = self.budget / 10 * 9;
        files.sort_by_key(|(at, _, _)| *at);
        for (_, len, path) in files {
            if used <= target {
                break;
            }
            // `<sha256>` beside `<sha256>.meta`.
            let _ = std::fs::remove_file(path.with_extension("meta"));
            if std::fs::remove_file(&path).is_ok() {
                used = used.saturating_sub(len);
            }
        }
        self.used.store(used, Ordering::Relaxed);
    }
}

/// A name no other write of this process or another has.
fn unique() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos())
    )
}

/// The total and free bytes of the file system `dir` is on.
fn fs_space(dir: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is a valid C string and `st` a valid out-pointer.
    if unsafe { libc::statvfs(path.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let block = st.f_frsize as u64;
    Some((st.f_blocks as u64 * block, st.f_bavail as u64 * block))
}

#[cfg(test)]
mod tests {
    use super::*;
    use iwci_store::LocalStore;
    use std::sync::atomic::AtomicUsize;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("iwci-cache-disk-{name}-{}", unique()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// A local store that counts the bodies it sends.
    struct Counted {
        inner: LocalStore,
        bodies: AtomicUsize,
    }

    impl ObjectStore for Counted {
        fn get(&self, key: &str) -> Result<Option<Vec<u8>>, StoreError> {
            self.bodies.fetch_add(1, Ordering::SeqCst);
            self.inner.get(key)
        }
        fn get_if_changed(&self, key: &str, etag: Option<&str>) -> Result<Revalidated, StoreError> {
            let r = self.inner.get_if_changed(key, etag)?;
            if matches!(r, Revalidated::Changed { .. }) {
                self.bodies.fetch_add(1, Ordering::SeqCst);
            }
            Ok(r)
        }
        fn put_tagged(
            &self,
            key: &str,
            bytes: &[u8],
            content_type: &str,
        ) -> Result<Option<String>, StoreError> {
            self.inner.put_tagged(key, bytes, content_type)
        }
        fn head(&self, key: &str) -> Result<Option<iwci_store::ObjectMeta>, StoreError> {
            self.inner.head(key)
        }
        fn put(&self, key: &str, bytes: &[u8], ct: &str) -> Result<(), StoreError> {
            self.inner.put(key, bytes, ct)
        }
        fn put_if_absent(&self, key: &str, bytes: &[u8], ct: &str) -> Result<bool, StoreError> {
            self.inner.put_if_absent(key, bytes, ct)
        }
        fn list(&self, prefix: &str) -> Result<Vec<String>, StoreError> {
            self.inner.list(prefix)
        }
        fn delete(&self, key: &str) -> Result<(), StoreError> {
            self.inner.delete(key)
        }
    }

    fn counted(name: &str) -> (PathBuf, Counted) {
        let dir = scratch(name);
        let store = Counted {
            inner: LocalStore::new(dir.join("store")).unwrap(),
            bodies: AtomicUsize::new(0),
        };
        (dir, store)
    }

    const KEY: &str = "caches/o/r/b-1/k.zst";

    #[test]
    fn an_unchanged_entry_is_read_from_disk_and_a_changed_one_again() {
        let (dir, store) = counted("revalidate");
        let disk = CacheDisk::open(dir.join("disk"), 1 << 30).unwrap();
        store.inner.put(KEY, b"first", "x").unwrap();
        assert_eq!(disk.get(&store, KEY, false).unwrap().unwrap(), b"first");
        assert_eq!(store.bodies.load(Ordering::SeqCst), 1);
        // Unchanged: the store sends no body.
        assert_eq!(disk.get(&store, KEY, false).unwrap().unwrap(), b"first");
        assert_eq!(store.bodies.load(Ordering::SeqCst), 1);
        // Another runner saves a new version: it is read, once.
        store.inner.put(KEY, b"second", "x").unwrap();
        assert_eq!(disk.get(&store, KEY, false).unwrap().unwrap(), b"second");
        assert_eq!(disk.get(&store, KEY, false).unwrap().unwrap(), b"second");
        assert_eq!(store.bodies.load(Ordering::SeqCst), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_cleared_entry_is_a_miss_and_its_copy_goes() {
        let (dir, store) = counted("cleared");
        let disk = CacheDisk::open(dir.join("disk"), 1 << 30).unwrap();
        store.inner.put(KEY, b"entry", "x").unwrap();
        disk.get(&store, KEY, false).unwrap();
        let used = disk.used();
        assert!(used > 0);
        store.inner.delete(KEY).unwrap();
        assert_eq!(disk.get(&store, KEY, false).unwrap(), None);
        assert_eq!(disk.used(), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_save_is_restored_from_disk_and_a_part_never_asks() {
        let (dir, store) = counted("write-through");
        let disk = CacheDisk::open(dir.join("disk"), 1 << 30).unwrap();
        disk.put(&store, KEY, b"saved", "x", false).unwrap();
        assert_eq!(disk.get(&store, KEY, false).unwrap().unwrap(), b"saved");
        assert_eq!(store.bodies.load(Ordering::SeqCst), 0);
        let part = "caches/o/r/b-1/k.zst.0123456789abcdef-1";
        disk.put(&store, part, b"part", "x", true).unwrap();
        store.inner.delete(part).unwrap();
        // Immutable: read from disk without asking.
        assert_eq!(disk.get(&store, part, true).unwrap().unwrap(), b"part");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_rotted_copy_is_read_again() {
        let (dir, store) = counted("rot");
        let disk = CacheDisk::open(dir.join("disk"), 1 << 30).unwrap();
        store.inner.put(KEY, b"good", "x").unwrap();
        disk.get(&store, KEY, false).unwrap();
        let (data, _) = disk.paths(KEY);
        std::fs::write(&data, b"bad!").unwrap();
        assert_eq!(disk.get(&store, KEY, false).unwrap().unwrap(), b"good");
        assert_eq!(store.bodies.load(Ordering::SeqCst), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_least_recently_used_copies_go_past_the_budget() {
        let (dir, store) = counted("evict");
        let disk = CacheDisk::open(dir.join("disk"), 4000).unwrap();
        for i in 0..6 {
            let key = format!("caches/o/r/b-1/k{i}.zst");
            disk.put(&store, &key, &[i as u8; 900], "x", false).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(disk.used() <= 4000, "{}", disk.used());
        // The newest is still there; the oldest is not.
        assert!(disk.read("caches/o/r/b-1/k5.zst").is_some());
        assert!(disk.read("caches/o/r/b-1/k0.zst").is_none());
        let _ = std::fs::remove_dir_all(dir);
    }
}

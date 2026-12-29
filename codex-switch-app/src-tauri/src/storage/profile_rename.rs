//! Recover directory/index renames before exposing profile metadata to readers.
use super::{private_file, profile_files::ProfileFiles};
use crate::{safe_profile_name, Db, ProfileMeta, PROFILE_INDEX_LOCK};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Component, Path},
};
use uuid::Uuid;

const JOURNAL: &str = ".rename-recovery.json";

#[derive(Serialize, Deserialize)]
struct RenameRecord {
    old_name: String,
    new_name: String,
    source_folder: String,
    original: ProfileMeta,
    active: Option<String>,
    digest: String,
}

pub(crate) fn pending(directory: &Path) -> bool {
    directory.join(JOURNAL).exists()
}

fn leaf(name: &str) -> bool {
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
        && !name.contains(['/', '\\', ':'])
        && !matches!(name, "." | ".." | JOURNAL)
}

fn regular_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
}

impl RenameRecord {
    fn updated(&self) -> ProfileMeta {
        let mut updated = self.original.clone();
        updated.name = self.new_name.clone();
        updated
    }
    fn new_active(&self) -> Option<String> {
        self.active.as_ref().map(|n| {
            if n == &self.old_name {
                self.new_name.clone()
            } else {
                n.clone()
            }
        })
    }
    fn persist(&self, directory: &Path) -> Result<(), String> {
        let temporary = directory.join(format!(".rename-{}.tmp", Uuid::new_v4().simple()));
        let result = (|| -> Result<(), String> {
            let mut file = private_file(&temporary).map_err(|e| e.to_string())?;
            let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
            file.write_all(&bytes)
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            drop(file);
            fs::rename(&temporary, directory.join(JOURNAL)).map_err(|e| e.to_string())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }
}

// Caller holds PROFILE_INDEX_LOCK. Never infer ownership from directory names alone.
pub(crate) fn recover(directory: &Path, db: &Db) -> Result<(), String> {
    let raw = match fs::read(directory.join(JOURNAL)) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    let record: RenameRecord = serde_json::from_slice(&raw).map_err(|_| {
        "档案改名恢复记录损坏，原文件已保留 / Invalid rename recovery record.".to_string()
    })?;
    if !leaf(&record.old_name)
        || !leaf(&record.new_name)
        || !leaf(&record.source_folder)
        || record.source_folder == record.new_name
        || record.old_name == record.new_name
        || record.original.name != record.old_name
    {
        return Err("Invalid rename recovery paths.".into());
    }
    let old_index = db.profiles.get(&record.old_name) == Some(&record.original)
        && !db.profiles.contains_key(&record.new_name)
        && db.active == record.active;
    let new_index = !db.profiles.contains_key(&record.old_name)
        && db.profiles.get(&record.new_name) == Some(&record.updated())
        && db.active == record.new_active();
    if !old_index && !new_index {
        return Err(
            "档案索引已变化，改名恢复已暂停 / Profile index changed during rename recovery.".into(),
        );
    }
    let old = directory.join(&record.source_folder);
    let new = directory.join(&record.new_name);
    let (present, destination) = match (old.exists(), new.exists()) {
        (true, false) if regular_dir(&old) => (&old, if new_index { Some(&new) } else { None }),
        (false, true) if regular_dir(&new) => (&new, if old_index { Some(&old) } else { None }),
        _ => {
            return Err(
                "档案目录冲突或缺失，已保留恢复记录 / Rename recovery folder conflict.".into(),
            )
        }
    };
    if ProfileFiles::read(present)?.digest() != record.digest {
        return Err(
            "档案文件已变化，改名恢复已暂停 / Profile files changed during rename recovery.".into(),
        );
    }
    if let Some(destination) = destination {
        fs::rename(present, destination).map_err(|e| e.to_string())?;
    }
    fs::remove_file(directory.join(JOURNAL)).map_err(|e| e.to_string())
}

pub(crate) fn rename(
    directory: &Path,
    db: &mut Db,
    old_name: &str,
    proposed: &str,
    save: impl FnOnce(&Db) -> Result<(), String>,
) -> Result<String, String> {
    let _guard = PROFILE_INDEX_LOCK
        .lock()
        .map_err(|_| "Profile index lock unavailable.")?;
    if pending(directory) {
        return Err("请先恢复未完成的改名 / Pending profile rename recovery.".into());
    }
    let name = proposed.trim();
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if name.is_empty()
        || name.chars().count() > 100
        || safe_profile_name(name) != name
        || !leaf(name)
        || name.chars().any(char::is_control)
        || name.ends_with('.')
        || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    {
        return Err(
            "名称须为 1–100 个字符，不能包含路径或系统保留字符 / Invalid profile name.".into(),
        );
    }
    if !leaf(old_name) {
        return Err("Invalid source profile name.".into());
    }
    let original = db
        .profiles
        .get(old_name)
        .cloned()
        .ok_or("Profile not found.")?;
    if name == old_name {
        return Ok(name.into());
    }
    let folded = name.to_lowercase();
    if directory.join(name).exists()
        || db.profiles.keys().any(|key| key.to_lowercase() == folded)
        || fs::read_dir(directory)
            .map_err(|e| e.to_string())?
            .any(|entry| {
                entry.is_ok_and(|e| e.file_name().to_string_lossy().to_lowercase() == folded)
            })
    {
        return Err("此名称已存在，请使用其他名称 / Profile name already exists.".into());
    }
    let raw = directory.join(old_name);
    let source = if raw.exists() {
        raw
    } else {
        directory.join(safe_profile_name(old_name))
    };
    if !regular_dir(&source) {
        return Err("Cannot rename a missing or linked profile folder.".into());
    }
    let record = RenameRecord {
        old_name: old_name.into(),
        new_name: name.into(),
        source_folder: source
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid profile folder.")?
            .into(),
        original,
        active: db.active.clone(),
        digest: ProfileFiles::read(&source)?.digest(),
    };
    // Persist intent before moving the folder. Every DB read recovers it while holding the index lock.
    record.persist(directory)?;
    fs::rename(&source, directory.join(name)).map_err(|e| e.to_string())?;
    db.profiles.remove(old_name);
    db.profiles.insert(name.into(), record.updated());
    db.active = record.new_active();
    if let Err(error) = save(db) {
        db.profiles.remove(name);
        db.profiles.insert(old_name.into(), record.original.clone());
        db.active = record.active.clone();
        fs::rename(directory.join(name), &source).map_err(|_| {
            "Failed to save name and restore folder; rename recovery record retained.".to_string()
        })?;
        // Retain the journal until the next read verifies the actual on-disk index.
        return Err(error);
    }
    fs::remove_file(directory.join(JOURNAL)).map_err(|e| e.to_string())?;
    Ok(name.into())
}

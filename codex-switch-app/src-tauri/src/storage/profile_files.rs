//! The two desktop files are a single unit. Absence is significant, especially
//! for relay profiles. Do not implement Debug: both files may contain secrets.
use super::{private_dir, private_file};
use crate::{AUTH_FILE, CONFIG_FILE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};
use uuid::Uuid;

#[derive(Default, PartialEq, Eq)]
pub(crate) struct ProfileFiles {
    pub(crate) auth: Option<Vec<u8>>,
    pub(crate) config: Option<Vec<u8>>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct SwitchBackup {
    folder: String,
    digest: String,
}

fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => fs::read(path).map(Some).map_err(|e| e.to_string()),
        Ok(_) => Err("A managed profile file is not a regular file.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn replace(dir: &Path, name: &str, bytes: Option<&[u8]>) -> Result<(), String> {
    let path = dir.join(name);
    let Some(bytes) = bytes else {
        return match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    };
    let temp = dir.join(format!(".{name}-{}.tmp", Uuid::new_v4().simple()));
    let result = (|| {
        let mut file = private_file(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(|e: std::io::Error| e.to_string())
}

impl ProfileFiles {
    pub(crate) fn read(dir: &Path) -> Result<Self, String> {
        Ok(Self {
            auth: read_optional(&dir.join(AUTH_FILE))?,
            config: read_optional(&dir.join(CONFIG_FILE))?,
        })
    }

    pub(crate) fn config_text(&self) -> Result<&str, String> {
        std::str::from_utf8(self.config.as_deref().unwrap_or_default())
            .map_err(|_| "Cannot read config.toml as UTF-8.".into())
    }

    pub(crate) fn digest(&self) -> String {
        let mut hash = Sha256::new();
        for content in [&self.auth, &self.config] {
            match content {
                Some(bytes) => {
                    hash.update([1]);
                    hash.update((bytes.len() as u64).to_be_bytes());
                    hash.update(bytes);
                }
                None => hash.update([0]),
            }
        }
        format!("{:x}", hash.finalize())
    }

    pub(crate) fn backup(&self, root: &Path, reason: &str) -> Result<SwitchBackup, String> {
        let folder = format!(
            "{}_{}-{}",
            crate::now_stamp(),
            reason,
            Uuid::new_v4().simple()
        );
        let dir = root.join(&folder);
        private_dir(&dir).map_err(|e| e.to_string())?;
        self.write(&dir)?;
        Ok(SwitchBackup {
            folder,
            digest: self.digest(),
        })
    }

    fn write(&self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let old = Self::read(dir)?;
        // Drop desktop OAuth before installing a relay config. In the opposite
        // direction install the official config before exposing its credentials.
        if self.auth.is_none() && old.auth.is_some() {
            replace(dir, AUTH_FILE, None)?;
        }
        if self.config != old.config {
            replace(dir, CONFIG_FILE, self.config.as_deref())?;
        }
        if self.auth.is_some() && self.auth != old.auth {
            replace(dir, AUTH_FILE, self.auth.as_deref())?;
        }
        if Self::read(dir)? != *self {
            return Err("Profile files changed during deployment.".into());
        }
        Ok(())
    }

    pub(crate) fn install(&self, dir: &Path, before: &Self) -> Result<(), String> {
        self.install_with(dir, before, |target, dir| target.write(dir))
    }

    fn install_with(
        &self,
        dir: &Path,
        before: &Self,
        write: impl FnOnce(&Self, &Path) -> Result<(), String>,
    ) -> Result<(), String> {
        let live = Self::read(dir)?;
        // A process may have stopped after detaching OAuth or after replacing
        // config.toml. Resume only on bytes belonging to this transaction.
        if (live.auth != before.auth && live.auth != self.auth)
            || (live.config != before.config && live.config != self.config)
        {
            return Err(
                "文件已被外部修改，切换已停止 / Desktop files changed during switching.".into(),
            );
        }
        if let Err(error) = write(self, dir) {
            before.write(dir).map_err(|rollback| {
                format!("Profile deployment failed ({error}). Recovery required ({rollback}).")
            })?;
            return Err(error);
        }
        Ok(())
    }
}

impl SwitchBackup {
    pub(crate) fn path(&self, root: &Path) -> Result<std::path::PathBuf, String> {
        if !self.folder.starts_with(|ch: char| ch.is_ascii_digit())
            || self.folder.contains(['/', '\\', ':'])
        {
            return Err("Invalid profile backup location.".into());
        }
        Ok(root.join(&self.folder))
    }

    pub(crate) fn read(&self, root: &Path) -> Result<ProfileFiles, String> {
        let dir = self.path(root)?;
        if !dir.is_dir() {
            return Err("找不到档案备份 / Missing profile backup.".into());
        }
        let files = ProfileFiles::read(&dir)?;
        if self.digest != files.digest() {
            return Err("备份校验失败，切换已停止 / Profile backup is missing or damaged.".into());
        }
        Ok(files)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_after_detaching_auth_restores_both_files_and_damaged_backup_is_rejected() {
        let root = std::env::temp_dir().join(format!("csw-rollback-{}", Uuid::new_v4()));
        let dir = root.join("desktop");
        let original = ProfileFiles {
            auth: Some(b"original".to_vec()),
            config: Some(b"official".to_vec()),
        };
        original.write(&dir).unwrap();
        let backup = original.backup(&root, "test").unwrap();
        let relay = ProfileFiles {
            auth: None,
            config: Some(b"relay".to_vec()),
        };
        let result = relay.install_with(&dir, &backup.read(&root).unwrap(), |_, dir| {
            fs::remove_file(dir.join(AUTH_FILE)).unwrap();
            Err("simulated config write failure".into())
        });
        assert!(result.is_err());
        assert!(ProfileFiles::read(&dir).unwrap() == original);
        fs::remove_file(backup.path(&root).unwrap().join(AUTH_FILE)).unwrap();
        assert!(backup.read(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn interrupted_switch_resumes_without_overwriting_unrelated_external_changes() {
        let dir = std::env::temp_dir().join(format!("csw-resume-{}", Uuid::new_v4()));
        let original = ProfileFiles {
            auth: Some(b"original".to_vec()),
            config: None,
        };
        let relay = ProfileFiles {
            auth: None,
            config: Some(b"relay".to_vec()),
        };
        original.write(&dir).unwrap();
        fs::write(dir.join(AUTH_FILE), b"unexpected").unwrap();
        assert!(relay.install(&dir, &original).is_err());
        assert_eq!(fs::read(dir.join(AUTH_FILE)).unwrap(), b"unexpected");
        fs::remove_file(dir.join(AUTH_FILE)).unwrap();
        relay.install(&dir, &original).unwrap();
        assert!(ProfileFiles::read(&dir).unwrap() == relay);
        original.install(&dir, &relay).unwrap();
        assert!(ProfileFiles::read(&dir).unwrap() == original);
        fs::remove_dir_all(dir).unwrap();
    }
}

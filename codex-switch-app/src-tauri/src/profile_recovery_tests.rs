use super::*;
use std::sync::mpsc::RecvTimeoutError;

fn spawn_test(name: &str, root: &Path, phase: &str) -> std::process::ExitStatus {
    Command::new(env::current_exe().unwrap())
        .args(["--exact", name])
        .env("CSW_RECOVERY_TEST_PHASE", phase)
        .env("CODEX_HOME", root.join("desktop"))
        .env("CODEX_SWITCH_DATA_DIR", root.join("data"))
        .status()
        .unwrap()
}

#[test]
fn rename_recovers_after_process_exit() {
    const NAME: &str = "profile_recovery_tests::rename_recovers_after_process_exit";
    let Ok(phase) = env::var("CSW_RECOVERY_TEST_PHASE") else {
        for phase in ["before-commit", "after-commit"] {
            let root = env::temp_dir().join(format!("csw-rename-exit-{}", Uuid::new_v4()));
            let status = spawn_test(NAME, &root, phase);
            assert_eq!(
                status.code(),
                Some(if phase == "before-commit" { 73 } else { 74 })
            );
            assert!(spawn_test(NAME, &root, &format!("verify-{phase}")).success());
            fs::remove_dir_all(root).unwrap();
        }
        return;
    };
    const OLD: &str = "中转1";
    const NEW: &str = "恢复后名称";
    let expected_path = locate_data_dir().join("expected-meta.json");
    if !phase.starts_with("verify-") {
        let mut db = load_db().unwrap();
        let name =
            install_relay_profile(&profiles_dir(), &mut db, "model='synthetic'", save_db).unwrap();
        assert_eq!(name, OLD);
        db.active = Some(name);
        save_db(&db).unwrap();
        fs::write(
            profile_path(OLD).join(AUTH_FILE),
            b"synthetic-auth-original",
        )
        .unwrap();
        fs::write(
            &expected_path,
            serde_json::to_vec(&db.profiles[OLD]).unwrap(),
        )
        .unwrap();
        let _ = rename_profile_in(&profiles_dir(), &mut db, OLD, NEW, |db| {
            // Exit bypasses all stack cleanup and rollback code.
            if phase == "before-commit" {
                std::process::exit(73);
            }
            save_db_unlocked(db)?;
            std::process::exit(74)
        });
        panic!("The worker must exit inside the rename transaction");
    }
    // This is a fresh process, using exactly the production reader/recovery path.
    assert!(storage::profile_rename::pending(&profiles_dir()));
    let index = fs::read(db_path()).unwrap();
    fs::remove_file(db_path()).unwrap();
    assert!(load_existing_db().is_err());
    assert!(load_db().is_err());
    assert!(!db_path().exists()); // never invent an empty index over a pending rename
    fs::write(db_path(), index).unwrap();
    let db = load_db().unwrap();
    let selected = if phase == "verify-before-commit" {
        OLD
    } else {
        NEW
    };
    let absent = if selected == OLD { NEW } else { OLD };
    assert_eq!(db.active.as_deref(), Some(selected));
    assert!(!db.profiles.contains_key(absent));
    assert!(!profiles_dir().join(absent).exists());
    let mut expected: ProfileMeta =
        serde_json::from_slice(&fs::read(expected_path).unwrap()).unwrap();
    expected.name = selected.into();
    assert!(db.profiles[selected] == expected);
    assert_eq!(
        fs::read(profile_path(selected).join(AUTH_FILE)).unwrap(),
        b"synthetic-auth-original"
    );
    assert_eq!(
        fs::read_to_string(profile_path(selected).join(CONFIG_FILE)).unwrap(),
        "model='synthetic'"
    );
    assert!(!storage::profile_rename::pending(&profiles_dir()));
    assert!(load_db().unwrap().profiles[selected] == expected); // repeat startup is idempotent
}

#[test]
fn rename_recovery_checks_intent_conflicts_and_file_digest() {
    let root = env::temp_dir().join(format!("csw-rename-cases-{}", Uuid::new_v4()));
    let mut db = Db::default();
    let old = install_relay_profile(&root, &mut db, "model='synthetic'", |_| Ok(())).unwrap();
    db.active = Some(old.clone());
    let journal = root.join(".rename-recovery.json");
    let original = ProfileFiles::read(&root.join(&old)).unwrap();
    let record = serde_json::json!({
        "old_name": old, "new_name": "New", "source_folder": old,
        "original": db.profiles[&old], "active": db.active, "digest": original.digest()
    });
    let write_record = || fs::write(&journal, serde_json::to_vec(&record).unwrap()).unwrap();
    // Exit after intent is saved but before directory movement leaves the old name intact.
    write_record();
    storage::profile_rename::recover(&root, &db).unwrap();
    assert!(root.join(&old).is_dir());
    assert!(!journal.exists());
    // Do not overwrite a conflicting destination directory.
    write_record();
    fs::create_dir(root.join("New")).unwrap();
    fs::write(root.join("New/keep.txt"), b"unrelated").unwrap();
    assert!(storage::profile_rename::recover(&root, &db).is_err());
    assert_eq!(fs::read(root.join("New/keep.txt")).unwrap(), b"unrelated");
    assert!(journal.is_file() && root.join(&old).is_dir());
    fs::remove_dir_all(root.join("New")).unwrap();
    // An external edit after the crash pauses recovery with the journal retained.
    fs::rename(root.join(&old), root.join("New")).unwrap();
    fs::write(root.join("New").join(CONFIG_FILE), b"model='external'").unwrap();
    assert!(storage::profile_rename::recover(&root, &db).is_err());
    assert!(journal.exists());
    assert_eq!(
        fs::read(root.join("New").join(CONFIG_FILE)).unwrap(),
        b"model='external'"
    );
    // A malformed journal cannot turn into an instruction to move arbitrary files.
    fs::write(&journal, b"invalid JSON").unwrap();
    assert!(storage::profile_rename::recover(&root, &db).is_err());
    assert!(root.join("New").is_dir());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn deletion_waits_for_subscription_writeback_and_refresh_cannot_resurrect_it() {
    const NAME: &str = "profile_recovery_tests::deletion_waits_for_subscription_writeback_and_refresh_cannot_resurrect_it";
    if env::var("CSW_RECOVERY_TEST_PHASE").is_err() {
        let root = env::temp_dir().join(format!("csw-delete-race-{}", Uuid::new_v4()));
        assert!(spawn_test(NAME, &root, "delete-race").success());
        fs::remove_dir_all(root).unwrap();
        return;
    }
    let mut db = load_db().unwrap();
    let deleted = install_relay_profile(&profiles_dir(), &mut db, "model='A'", save_db).unwrap();
    let other = install_relay_profile(&profiles_dir(), &mut db, "model='B'", save_db).unwrap();
    for name in [&deleted, &other] {
        db.profiles.get_mut(name).unwrap().source = None;
    }
    save_db(&db).unwrap();
    fs::create_dir_all(codex_dir()).unwrap();
    fs::write(current_file(AUTH_FILE), b"live-auth-preserve").unwrap();
    fs::write(current_file(CONFIG_FILE), b"live-config-preserve").unwrap();
    let live = ProfileFiles::read(&codex_dir()).unwrap();
    let lock = Arc::new(Mutex::new(()));
    // The usage command holds this same lock throughout subscription network I/O/writeback.
    let refresh_guard = lock.lock().unwrap();
    let mut in_flight_snapshot = load_db().unwrap();
    let (started_tx, started_rx) = mpsc::channel();
    let (finished_tx, finished_rx) = mpsc::channel();
    let worker_lock = lock.clone();
    let target = deleted.clone();
    let worker = thread::spawn(move || {
        started_tx.send(()).unwrap();
        let result = delete_profile_with_lock(&worker_lock, &target, || Ok(()));
        finished_tx.send(result).unwrap();
    });
    started_rx.recv().unwrap();
    assert_eq!(
        finished_rx.recv_timeout(Duration::from_millis(150)),
        Err(RecvTimeoutError::Timeout)
    );
    // Complete a stale subscription read while deletion is queued. Both its
    // target update and another account's update must finish before deletion reads.
    in_flight_snapshot
        .profiles
        .get_mut(&deleted)
        .unwrap()
        .subscription_checked_at = Some("updated-A".into());
    in_flight_snapshot
        .profiles
        .get_mut(&other)
        .unwrap()
        .subscription_checked_at = Some("updated-B".into());
    save_db(&in_flight_snapshot).unwrap();
    drop(refresh_guard);
    finished_rx
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    worker.join().unwrap();
    let db = load_db().unwrap();
    assert!(!db.profiles.contains_key(&deleted));
    assert_eq!(
        db.profiles[&other].subscription_checked_at.as_deref(),
        Some("updated-B")
    );
    assert!(!profile_path(&deleted).exists());
    assert!(fs::read_dir(trash_dir()).unwrap().any(|e| e
        .unwrap()
        .path()
        .join(CONFIG_FILE)
        .is_file()));
    // Reverse ordering: start a refresh while deletion owns the lock. It must
    // read the post-delete index, never a cached pre-delete snapshot.
    let target = other.clone();
    let delete_lock = lock.clone();
    let (held_tx, held_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let deleter = thread::spawn(move || {
        delete_profile_with_lock(&delete_lock, &target, || {
            held_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            Ok(())
        })
    });
    held_rx.recv().unwrap();
    let (read_tx, read_rx) = mpsc::channel();
    let refresh_lock = lock.clone();
    let refresher = thread::spawn(move || {
        let _guard = refresh_lock.lock().unwrap();
        let db = load_db().unwrap();
        read_tx.send(db.profiles.contains_key(&other)).unwrap();
    });
    assert_eq!(
        read_rx.recv_timeout(Duration::from_millis(150)),
        Err(RecvTimeoutError::Timeout)
    );
    release_tx.send(()).unwrap();
    deleter.join().unwrap().unwrap();
    assert!(!read_rx.recv_timeout(Duration::from_secs(5)).unwrap());
    refresher.join().unwrap();
    assert!(load_db().unwrap().profiles.is_empty());
    assert!(ProfileFiles::read(&codex_dir()).unwrap() == live);
}

#[test]
fn index_reader_waits_until_live_rename_finishes() {
    const NAME: &str = "profile_recovery_tests::index_reader_waits_until_live_rename_finishes";
    if env::var("CSW_RECOVERY_TEST_PHASE").is_err() {
        let root = env::temp_dir().join(format!("csw-rename-reader-{}", Uuid::new_v4()));
        assert!(spawn_test(NAME, &root, "rename-reader").success());
        fs::remove_dir_all(root).unwrap();
        return;
    }
    let mut db = load_db().unwrap();
    let old =
        install_relay_profile(&profiles_dir(), &mut db, "model='synthetic'", save_db).unwrap();
    let (saved_tx, saved_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let writer = thread::spawn(move || {
        rename_profile_in(&profiles_dir(), &mut db, &old, "New", |db| {
            saved_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            save_db_unlocked(db)
        })
    });
    saved_rx.recv().unwrap();
    let (reader_tx, reader_rx) = mpsc::channel();
    let reader = thread::spawn(move || {
        reader_tx
            .send(load_db().unwrap().profiles.contains_key("New"))
            .unwrap();
    });
    assert_eq!(
        reader_rx.recv_timeout(Duration::from_millis(150)),
        Err(RecvTimeoutError::Timeout)
    );
    release_tx.send(()).unwrap();
    assert_eq!(writer.join().unwrap().unwrap(), "New");
    assert!(reader_rx.recv_timeout(Duration::from_secs(5)).unwrap());
    reader.join().unwrap();
    assert!(!storage::profile_rename::pending(&profiles_dir()));
}

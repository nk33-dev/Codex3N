use codex_plus_core::models::{DeleteStatus, SessionRef};
use codex_plus_data::{BackupStore, SQLiteStorageAdapter, delete_local_from_paths};
use rusqlite::Connection;
use serde_json::json;
use std::fs;
use std::path::Path;
use tempfile::tempdir;

fn session(id: &str, title: &str) -> SessionRef {
    SessionRef::new(id, title).unwrap()
}

fn create_supported_db(path: &Path) {
    let db = Connection::open(path).unwrap();
    db.execute(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL)",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, body TEXT NOT NULL)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO sessions (id, title) VALUES ('s1', 'First')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO messages (session_id, body) VALUES ('s1', 'hello')",
        [],
    )
    .unwrap();
}

fn create_codex_thread_db(path: &Path, rollout_path: &Path) {
    let db = Connection::open(path).unwrap();
    db.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, cwd TEXT, archived INTEGER, archived_at INTEGER, updated_at INTEGER, updated_at_ms INTEGER)", []).unwrap();
    db.execute(
        "CREATE TABLE thread_dynamic_tools (thread_id TEXT NOT NULL, tool_name TEXT NOT NULL)",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE thread_goals (thread_id TEXT NOT NULL, goal TEXT NOT NULL)",
        [],
    )
    .unwrap();
    db.execute("CREATE TABLE thread_spawn_edges (parent_thread_id TEXT NOT NULL, child_thread_id TEXT NOT NULL, status TEXT NOT NULL)", []).unwrap();
    db.execute(
        "CREATE TABLE stage1_outputs (thread_id TEXT NOT NULL, output TEXT NOT NULL)",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE agent_job_items (id TEXT PRIMARY KEY, assigned_thread_id TEXT)",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO threads (id, rollout_path, title, cwd, archived, archived_at, updated_at, updated_at_ms) VALUES ('t1', ?1, 'Codex Thread', '/old/project', 0, NULL, 100, 100000)", [rollout_path.to_string_lossy().to_string()]).unwrap();
    db.execute(
        "INSERT INTO thread_dynamic_tools (thread_id, tool_name) VALUES ('t1', 'Read')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO thread_goals (thread_id, goal) VALUES ('t1', 'delete me')",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id, status) VALUES ('t1', 'child', 'running')", []).unwrap();
    db.execute("INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id, status) VALUES ('parent', 't1', 'done')", []).unwrap();
    db.execute(
        "INSERT INTO stage1_outputs (thread_id, output) VALUES ('t1', 'cached')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO agent_job_items (id, assigned_thread_id) VALUES ('job1', 't1')",
        [],
    )
    .unwrap();
}

fn create_thread_catalog_db(path: &Path) {
    let db = Connection::open(path).unwrap();
    db.execute(
        "CREATE TABLE local_thread_catalog_hosts (host_id TEXT PRIMARY KEY, host_kind TEXT NOT NULL)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO local_thread_catalog_hosts VALUES ('local', 'local')",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE local_thread_catalog (host_id TEXT NOT NULL, thread_id TEXT NOT NULL, display_title TEXT, PRIMARY KEY (host_id, thread_id))",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO local_thread_catalog VALUES ('local', 't1', 'Codex Thread')",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE local_thread_catalog_scan_entries (host_id TEXT NOT NULL, thread_id TEXT NOT NULL, removed INTEGER NOT NULL, PRIMARY KEY (host_id, thread_id))",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO local_thread_catalog_scan_entries VALUES ('local', 't1', 0)",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE thread_timeline_ledger (host_id TEXT NOT NULL, thread_id TEXT NOT NULL, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (host_id, thread_id, sequence))",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO thread_timeline_ledger VALUES ('local', 't1', 1, 'record-1', '{}')",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE local_thread_catalog_metadata (id INTEGER PRIMARY KEY, catalog_revision INTEGER NOT NULL)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO local_thread_catalog_metadata VALUES (1, 0)",
        [],
    )
    .unwrap();
}

fn thread_count(path: &Path, id: &str) -> i64 {
    let db = Connection::open(path).unwrap();
    db.query_row("SELECT COUNT(*) FROM threads WHERE id = ?1", [id], |row| {
        row.get::<_, i64>(0)
    })
    .unwrap()
}

#[test]
fn backup_store_writes_reads_and_sanitizes_tokens() {
    let tmp = tempdir().unwrap();
    let store = BackupStore::new(tmp.path());

    let token = store
        .write_backup(
            "s1",
            Path::new("C:/state/codex.sqlite"),
            json!({"sessions": [{"id": "s1", "title": "Hello"}]}),
        )
        .unwrap();
    let backup = store.read_backup(&token).unwrap();

    assert_eq!(backup["session_id"], "s1");
    assert_eq!(backup["source_db"], "C:/state/codex.sqlite");
    assert_eq!(backup["tables"]["sessions"][0]["title"], "Hello");
    assert_eq!(
        store.path_for("../bad token!").file_name().unwrap(),
        "badtoken.json"
    );
    assert!(store.read_backup("missing").is_err());
}

#[test]
fn delete_local_session_creates_backup_and_undo_restores_rows() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("codex.sqlite");
    create_supported_db(&db_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let deleted = adapter.delete_local(&session("s1", "First"));

    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    assert_eq!(deleted.message, "已从本地存储删除");
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM sessions", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM messages", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    drop(db);

    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());

    assert_eq!(restored.status, DeleteStatus::Undone);
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT title FROM sessions WHERE id = 's1'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        "First"
    );
    assert_eq!(
        db.query_row(
            "SELECT body FROM messages WHERE session_id = 's1'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "hello"
    );
}

#[test]
fn undo_fails_on_existing_db_row_conflict_without_overwriting_new_row() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("codex.sqlite");
    create_supported_db(&db_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));
    let deleted = adapter.delete_local(&session("s1", "First"));
    let token = deleted.undo_token.as_deref().unwrap();
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "INSERT INTO sessions (id, title) VALUES ('s1', 'New Session')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO messages (session_id, body) VALUES ('s1', 'new body')",
        [],
    )
    .unwrap();
    drop(db);

    let restored = adapter.undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert_eq!(restored.undo_token.as_deref(), Some(token));
    assert!(restored.message.to_lowercase().contains("restore conflict"));
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT title FROM sessions WHERE id = 's1'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        "New Session"
    );
    assert_eq!(
        db.query_row(
            "SELECT body FROM messages WHERE session_id = 's1'",
            [],
            |row| { row.get::<_, String>(0) }
        )
        .unwrap(),
        "new body"
    );
}

#[test]
fn undo_fails_on_existing_rollout_file_conflict_without_overwriting_new_file() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(&rollout_path, "old rollout\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));
    let deleted = adapter.delete_local(&session("t1", "Codex Thread"));
    let token = deleted.undo_token.as_deref().unwrap();
    fs::write(&rollout_path, "new rollout\n").unwrap();

    let restored = adapter.undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert_eq!(restored.undo_token.as_deref(), Some(token));
    assert!(restored.message.to_lowercase().contains("restore conflict"));
    assert_eq!(fs::read_to_string(&rollout_path).unwrap(), "new rollout\n");
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM threads WHERE id = 't1'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
}

#[test]
fn undo_fails_for_unknown_backup_table_without_executing_it() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("codex.sqlite");
    create_supported_db(&db_path);
    let backup_store = BackupStore::new(tmp.path().join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, backup_store.clone());
    let deleted = adapter.delete_local(&session("s1", "First"));
    let token = deleted.undo_token.as_deref().unwrap();
    let backup_path = backup_store.path_for(token);
    let mut backup: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&backup_path).unwrap()).unwrap();
    backup["tables"]["evil_table"] = json!([{"id": "owned"}]);
    fs::write(&backup_path, serde_json::to_string_pretty(&backup).unwrap()).unwrap();

    let restored = adapter.undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert_eq!(restored.undo_token.as_deref(), Some(token));
    assert!(
        restored
            .message
            .to_lowercase()
            .contains("unknown restore table")
    );
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'evil_table'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM sessions WHERE id = 's1'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
}

#[test]
fn undo_rejects_backup_file_paths_outside_thread_rollouts() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    let outside_path = tmp.path().join("outside.txt");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let backup_store = BackupStore::new(tmp.path().join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, backup_store.clone());
    let deleted = adapter.delete_local(&session("t1", "Codex Thread"));
    let token = deleted.undo_token.as_deref().unwrap();
    let backup_path = backup_store.path_for(token);
    let mut backup: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&backup_path).unwrap()).unwrap();
    backup["tables"]["__files"] = json!([{
        "path": outside_path.to_string_lossy().to_string(),
        "content_b64": "b3duZWQ="
    }]);
    fs::write(&backup_path, serde_json::to_string_pretty(&backup).unwrap()).unwrap();

    let restored = adapter.undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert_eq!(restored.undo_token.as_deref(), Some(token));
    assert!(
        restored
            .message
            .to_lowercase()
            .contains("unexpected backup file path")
    );
    assert!(!outside_path.exists());
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM threads WHERE id = 't1'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
}

#[test]
fn generic_delete_rolls_back_when_later_delete_fails() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("codex.sqlite");
    create_supported_db(&db_path);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "CREATE TRIGGER fail_session_delete BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'boom'); END",
        [],
    )
    .unwrap();
    drop(db);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let result = adapter.delete_local(&session("s1", "First"));

    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.undo_token.is_some());
    assert!(result.backup_path.is_some());
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM sessions WHERE id = 's1'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM messages WHERE session_id = 's1'",
            [],
            |row| { row.get::<_, i64>(0) }
        )
        .unwrap(),
        1
    );
}

#[test]
fn delete_codex_thread_schema_removes_related_rows_file_and_undo_restores_everything() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let deleted = adapter.delete_local(&session("local:t1", "Codex Thread"));

    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    assert!(!rollout_path.exists());
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM threads WHERE id = 't1'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row(
            "SELECT assigned_thread_id FROM agent_job_items WHERE id = 'job1'",
            [],
            |row| row.get::<_, Option<String>>(0)
        )
        .unwrap(),
        None
    );
    drop(db);

    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());

    assert_eq!(restored.status, DeleteStatus::Undone);
    assert_eq!(
        fs::read_to_string(&rollout_path).unwrap(),
        "{\"type\":\"message\"}\n"
    );
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT title FROM threads WHERE id = 't1'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        "Codex Thread"
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM thread_spawn_edges WHERE parent_thread_id = 't1' OR child_thread_id = 't1'", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        db.query_row(
            "SELECT assigned_thread_id FROM agent_job_items WHERE id = 'job1'",
            [],
            |row| row.get::<_, Option<String>>(0)
        )
        .unwrap(),
        Some("t1".to_string())
    );
}

#[test]
fn codex_delete_and_undo_include_only_owned_generated_files() {
    let tmp = tempdir().unwrap();
    let home = tmp.path();
    let id = "01a2bd44-eea6-7481-88ca-7bbd7e1e172f";
    let other = "01a2bd44-eea6-7481-88ca-7bbd7e1e172e";
    let db_path = home.join("state_5.sqlite");
    let rollout = home.join("rollout.jsonl");
    fs::write(&rollout, "{}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout);
    Connection::open(&db_path)
        .unwrap()
        .execute("UPDATE threads SET id = ?1", [id])
        .unwrap();
    let owned = [
        home.join(format!(
            "visualizations/2026/12/28/{id}/chart/out/index.html"
        )),
        home.join(format!("visualizations/2026/12/29/{id}/result.svg")),
        home.join(format!("generated_images/{id}/image.png")),
    ];
    let untouched = [
        home.join(format!("visualizations/2026/12/28/{other}/result.svg")),
        home.join(format!("attachments/{id}/uploaded.txt")),
        home.join(format!("out/{id}/output.txt")),
        home.join("project/out/output.txt"),
    ];
    for path in owned.iter().chain(&untouched) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "fixture").unwrap();
    }
    let store = BackupStore::new(home.join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, store.clone()).with_codex_home(home);
    let deletion = adapter.delete_local(&session(id, "Codex Thread"));
    assert_eq!(
        deletion.status,
        DeleteStatus::LocalDeleted,
        "{}",
        deletion.message
    );
    assert!(owned.iter().all(|path| !path.exists()));
    assert!(untouched.iter().all(|path| path.is_file()));
    assert!(
        !home
            .join(format!("visualizations/2026/12/28/{id}"))
            .exists()
    );

    let token = deletion.undo_token.unwrap();
    let manifest = store.path_for(&token);
    let original = fs::read(&manifest).unwrap();
    let mut changed: serde_json::Value = serde_json::from_slice(&original).unwrap();
    let file = changed["tables"]["__files"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|file| file["path"].as_str().map(Path::new) == Some(owned[0].as_path()))
        .unwrap();
    file["path"] = json!(home.join(format!("visualizations/2026/12/28/{other}/new.svg")));
    fs::write(&manifest, serde_json::to_vec(&changed).unwrap()).unwrap();
    let failed = adapter.undo(&token);
    assert!(
        failed.message.contains("unexpected backup file path"),
        "{}",
        failed.message
    );
    assert!(owned.iter().all(|path| !path.exists()));
    assert!(!rollout.exists());

    fs::write(&manifest, original).unwrap();
    let restored = adapter.undo(&token);
    assert_eq!(
        restored.status,
        DeleteStatus::Undone,
        "{}",
        restored.message
    );
    for path in owned.iter().chain(&untouched) {
        assert_eq!(fs::read_to_string(path).unwrap(), "fixture");
    }
}

#[test]
fn delete_codex_thread_removes_session_index_entry_and_undo_restores_it() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    let index_path = tmp.path().join("session_index.jsonl");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let index_lines = [
        "{\"id\":\"t1\",\"thread_name\":\"Codex Thread\",\"updated_at\":\"2026-08-18T00:00:00Z\"}",
        "{\"id\":\"other\",\"thread_name\":\"Keep me\",\"updated_at\":\"2026-08-18T00:00:01Z\"}",
    ];
    fs::write(&index_path, index_lines.join("\n") + "\n").unwrap();
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")))
        .with_codex_home(tmp.path());

    let deleted = adapter.delete_local(&session("local:t1", "Codex Thread"));

    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    let index_text = fs::read_to_string(&index_path).unwrap();
    assert!(index_text.contains("\"id\":\"other\""));
    assert!(!index_text.contains("\"id\":\"t1\""));

    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());

    assert_eq!(restored.status, DeleteStatus::Undone);
    let index_text = fs::read_to_string(&index_path).unwrap();
    assert!(index_text.contains("\"id\":\"t1\""));
    assert_eq!(index_text.matches("\"id\":\"t1\"").count(), 1);
    assert_eq!(index_text.matches("\"id\":\"other\"").count(), 1);
}

#[test]
fn delete_codex_thread_sqlite_dir_layout_removes_session_index_entry_and_undo_restores_it() {
    let tmp = tempdir().unwrap();
    let home = tmp.path();
    let sqlite_dir = home.join("sqlite");
    fs::create_dir_all(&sqlite_dir).unwrap();
    let db_path = sqlite_dir.join("codex-dev.db");
    let rollout_path = home.join("rollout.jsonl");
    let index_path = home.join("session_index.jsonl");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let index_lines = [
        "{\"id\":\"t1\",\"thread_name\":\"Codex Thread\",\"updated_at\":\"2026-08-18T00:00:00Z\"}",
        "{\"id\":\"other\",\"thread_name\":\"Keep me\",\"updated_at\":\"2026-08-18T00:00:01Z\"}",
    ];
    fs::write(&index_path, index_lines.join("\n") + "\n").unwrap();
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")))
        .with_codex_home(home);

    let deleted = adapter.delete_local(&session("local:t1", "Codex Thread"));

    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    let index_text = fs::read_to_string(&index_path).unwrap();
    assert!(index_text.contains("\"id\":\"other\""));
    assert!(!index_text.contains("\"id\":\"t1\""));
    assert_eq!(thread_count(&db_path, "t1"), 0);
    assert!(!rollout_path.exists());

    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());

    assert_eq!(restored.status, DeleteStatus::Undone);
    let index_text = fs::read_to_string(&index_path).unwrap();
    assert!(index_text.contains("\"id\":\"t1\""));
    assert_eq!(index_text.matches("\"id\":\"t1\"").count(), 1);
    assert_eq!(index_text.matches("\"id\":\"other\"").count(), 1);
    assert_eq!(thread_count(&db_path, "t1"), 1);
}

#[test]
fn delete_local_from_paths_removes_catalog_residue_and_undo_restores_it() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("codex-home");
    let sqlite_dir = home.join("sqlite");
    fs::create_dir_all(&sqlite_dir).unwrap();
    let state_db = home.join("state_5.sqlite");
    let catalog_db = sqlite_dir.join("codex-dev.db");
    let rollout_path = home.join("rollout.jsonl");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&state_db, &rollout_path);
    create_thread_catalog_db(&catalog_db);
    let backups = BackupStore::new(tmp.path().join("backups"));

    let deleted = delete_local_from_paths(
        vec![state_db.clone()],
        backups.clone(),
        &session("t1", "Codex Thread"),
        Some(&home),
    );

    assert_eq!(
        deleted.status,
        DeleteStatus::LocalDeleted,
        "{}",
        deleted.message
    );
    let catalog = Connection::open(&catalog_db).unwrap();
    for table in [
        "local_thread_catalog",
        "local_thread_catalog_scan_entries",
        "thread_timeline_ledger",
    ] {
        assert_eq!(
            catalog
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE thread_id = 't1'"),
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            0,
            "{table} 中不应残留被删除的会话"
        );
    }
    assert_eq!(
        catalog
            .query_row(
                "SELECT catalog_revision FROM local_thread_catalog_metadata WHERE id = 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
        1
    );
    drop(catalog);

    let adapter = SQLiteStorageAdapter::new(&state_db, backups).with_codex_home(&home);
    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());

    assert_eq!(
        restored.status,
        DeleteStatus::Undone,
        "{}",
        restored.message
    );
    let catalog = Connection::open(&catalog_db).unwrap();
    for table in [
        "local_thread_catalog",
        "local_thread_catalog_scan_entries",
        "thread_timeline_ledger",
    ] {
        assert_eq!(
            catalog
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE thread_id = 't1'"),
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            1,
            "撤销后应恢复 {table}"
        );
    }
    assert_eq!(
        catalog
            .query_row(
                "SELECT catalog_revision FROM local_thread_catalog_metadata WHERE id = 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
        2
    );
}

#[test]
fn delete_local_from_paths_succeeds_when_only_catalog_residue_exists() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("codex-home");
    let sqlite_dir = home.join("sqlite");
    fs::create_dir_all(&sqlite_dir).unwrap();
    let state_db = home.join("state_5.sqlite");
    let catalog_db = sqlite_dir.join("codex-dev.db");
    let unrelated_rollout = home.join("unrelated.jsonl");
    fs::write(&unrelated_rollout, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&state_db, &unrelated_rollout);
    Connection::open(&state_db)
        .unwrap()
        .execute("DELETE FROM threads WHERE id = 't1'", [])
        .unwrap();
    create_thread_catalog_db(&catalog_db);

    let deleted = delete_local_from_paths(
        vec![state_db],
        BackupStore::new(tmp.path().join("backups")),
        &session("t1", "Codex Thread"),
        Some(&home),
    );

    assert_eq!(
        deleted.status,
        DeleteStatus::LocalDeleted,
        "{}",
        deleted.message
    );
    assert_eq!(
        Connection::open(catalog_db)
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM local_thread_catalog WHERE thread_id = 't1'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
        0
    );
}

/// 删除成功后必须一并清 session_index.jsonl，否则重启后 UI 从索引读，
/// 会话又冒出来、再删再冒（#1979）。
///
/// 三种 schema 里原先只有 delete_codex_thread 清了索引，这条覆盖 generic
/// sessions 那条路径。
#[test]
fn delete_codex_thread_clears_sidebar_global_state_and_catalog_cache() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join(".codex");
    let sqlite_dir = home.join("sqlite");
    let rollout = home.join("sessions/rollout-t1.jsonl");
    fs::create_dir_all(rollout.parent().unwrap()).unwrap();
    fs::create_dir_all(&sqlite_dir).unwrap();
    let compressed_rollout = rollout.with_extension("jsonl.zst");
    fs::write(&compressed_rollout, b"compressed history").unwrap();
    let state_db = home.join("state_5.sqlite");
    create_codex_thread_db(&state_db, &rollout);
    let keep_id = "keep";
    fs::write(
        home.join(".codex-global-state.json"),
        json!({
            "projectless-thread-ids": ["local:t1", "t1", keep_id],
            "thread-projectless-output-directories": {"t1": "C:/out", "keep": "C:/keep"},
            "thread-workspace-root-hints": {"local:t1": "C:/workspace", "keep": "C:/keep"},
            "thread-writable-roots": {"t1": ["C:/work"], "keep": ["C:/keep"]},
            "thread-project-assignments": {"t1": {"projectId": "P"}, "keep": {"projectId": "P"}},
            "thread-project-membership-host-ids": {"t1": "local", "keep": "local"},
            "electron-renderer-content-owner": "signed-out",
            "electron-owner-value:thread-workspace-root-hints:signed-out": {"t1": "C:/work"},
            "electron-owner-value:thread-workspace-root-hints:other-owner": {"t1": "C:/other"},
            "electron-persisted-atom-state": {
                "thread-client-id-v1:t1": "client",
                "thread-reference-capability:local%3At1": "capability",
                "thread-client-id-v1:keep": "keep-client",
                "sidebar-width": 296
            }
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        home.join("session_index.jsonl"),
        "{\"id\":\"t1\"}\n{\"id\":\"keep\"}\n",
    )
    .unwrap();
    let catalog_db = Connection::open(sqlite_dir.join("codex-dev.db")).unwrap();
    catalog_db
        .execute(
            "CREATE TABLE local_thread_catalog (thread_id TEXT PRIMARY KEY)",
            [],
        )
        .unwrap();
    catalog_db
        .execute("CREATE TABLE thread_timeline_ledger (thread_id TEXT)", [])
        .unwrap();
    catalog_db
        .execute(
            "CREATE TABLE local_thread_catalog_scan_entries (thread_id TEXT)",
            [],
        )
        .unwrap();
    catalog_db
        .execute(
            "INSERT INTO local_thread_catalog VALUES ('t1'), ('keep')",
            [],
        )
        .unwrap();
    catalog_db
        .execute(
            "INSERT INTO thread_timeline_ledger VALUES ('t1'), ('keep')",
            [],
        )
        .unwrap();
    catalog_db
        .execute(
            "INSERT INTO local_thread_catalog_scan_entries VALUES ('t1'), ('keep')",
            [],
        )
        .unwrap();
    drop(catalog_db);

    let deleted =
        SQLiteStorageAdapter::new(&state_db, BackupStore::new(tmp.path().join("backups")))
            .with_codex_home(&home)
            .delete_local(&session("local:t1", "Codex Thread"));
    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    assert!(!compressed_rollout.exists());
    let state: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home.join(".codex-global-state.json")).unwrap())
            .unwrap();
    assert_eq!(state["projectless-thread-ids"], json!([keep_id]));
    assert!(
        state["thread-projectless-output-directories"]
            .get("t1")
            .is_none()
    );
    assert!(
        state["thread-workspace-root-hints"]
            .get("local:t1")
            .is_none()
    );
    assert!(state["thread-writable-roots"].get("t1").is_none());
    assert_eq!(
        state["thread-project-assignments"],
        json!({"keep": {"projectId": "P"}})
    );
    assert_eq!(
        state["thread-project-membership-host-ids"],
        json!({"keep": "local"})
    );
    assert_eq!(
        state["electron-owner-value:thread-workspace-root-hints:signed-out"],
        json!({})
    );
    assert_eq!(
        state["electron-owner-value:thread-workspace-root-hints:other-owner"]["t1"],
        "C:/other"
    );
    assert!(
        state["electron-persisted-atom-state"]
            .get("thread-client-id-v1:t1")
            .is_none()
    );
    assert!(
        state["electron-persisted-atom-state"]
            .get("thread-client-id-v1:keep")
            .is_some()
    );
    let catalog_db = Connection::open(sqlite_dir.join("codex-dev.db")).unwrap();
    for table in [
        "local_thread_catalog",
        "thread_timeline_ledger",
        "local_thread_catalog_scan_entries",
    ] {
        let count: i64 = catalog_db
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE thread_id = 't1'"),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }

    let restored =
        SQLiteStorageAdapter::new(&state_db, BackupStore::new(tmp.path().join("backups")))
            .with_codex_home(&home)
            .undo(deleted.undo_token.as_deref().unwrap());
    assert_eq!(restored.status, DeleteStatus::Undone);
    assert_eq!(
        fs::read(&compressed_rollout).unwrap(),
        b"compressed history"
    );
    let state: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home.join(".codex-global-state.json")).unwrap())
            .unwrap();
    assert_eq!(
        state["projectless-thread-ids"],
        json!([keep_id, "local:t1", "t1"])
    );
    assert_eq!(
        state["thread-projectless-output-directories"]["t1"],
        "C:/out"
    );
    assert_eq!(state["thread-project-assignments"]["t1"]["projectId"], "P");
    assert_eq!(
        state["electron-owner-value:thread-workspace-root-hints:signed-out"]["t1"],
        "C:/work"
    );
    assert_eq!(
        state["electron-persisted-atom-state"]["thread-client-id-v1:t1"],
        "client"
    );
    let catalog_db = Connection::open(sqlite_dir.join("codex-dev.db")).unwrap();
    for table in [
        "local_thread_catalog",
        "thread_timeline_ledger",
        "local_thread_catalog_scan_entries",
    ] {
        let count: i64 = catalog_db
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE thread_id = 't1'"),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "{table}");
    }
}

#[test]
fn delete_local_clears_the_session_index_for_generic_sessions() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("codex-home");
    fs::create_dir_all(&home).unwrap();
    let db_path = tmp.path().join("generic.sqlite");
    create_supported_db(&db_path);
    fs::write(
        home.join("session_index.jsonl"),
        "{\"id\":\"s1\",\"thread_name\":\"A\",\"updated_at\":\"2026-08-26T00:00:00Z\"}\n\
{\"id\":\"keep\",\"thread_name\":\"B\",\"updated_at\":\"2026-08-26T00:00:00Z\"}\n",
    )
    .unwrap();

    let result = SQLiteStorageAdapter::new(db_path, BackupStore::new(tmp.path().join("backups")))
        .with_codex_home(&home)
        .delete_local(&session("s1", "Session"));

    assert_eq!(
        result.status,
        DeleteStatus::LocalDeleted,
        "{}",
        result.message
    );
    let index_text = fs::read_to_string(home.join("session_index.jsonl")).unwrap();
    assert!(!index_text.contains("\"s1\""), "删除后索引里不该还有该会话");
    assert!(index_text.contains("keep"), "其它会话不该被误删");
}

/// 纯 API 模式（model_provider = "custom"）下 threads 表是空的，删除会话时每个
/// 数据库都查不到记录，于是报「Thread not found in local storage」而会话行仍留在
/// 列表里——因为 UI 读的是 session_index.jsonl，那条记录没人清（#1998）。
///
/// 数据库里没有不代表索引里没有：能从索引清掉就算删除成功。
#[test]
fn delete_local_from_paths_falls_back_to_session_index_when_no_database_row_exists() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("codex-home");
    fs::create_dir_all(&home).unwrap();
    // 空库：模拟 API 密钥模式下 threads 表没有记录
    let empty_db = tmp.path().join("empty.sqlite");
    let unrelated_rollout = tmp.path().join("unrelated.jsonl");
    fs::write(&unrelated_rollout, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&empty_db, &unrelated_rollout);
    // 但索引里有这条会话
    fs::write(
        home.join("session_index.jsonl"),
        "{\"id\":\"api-only\",\"thread_name\":\"A\",\"updated_at\":\"2026-08-26T00:00:00Z\"}\n\
{\"id\":\"keep\",\"thread_name\":\"B\",\"updated_at\":\"2026-08-26T00:00:00Z\"}\n",
    )
    .unwrap();

    let result = delete_local_from_paths(
        vec![empty_db.clone()],
        BackupStore::new(tmp.path().join("backups")),
        &session("api-only", "Codex Thread"),
        Some(home.as_path()),
    );

    assert_eq!(
        result.status,
        DeleteStatus::LocalDeleted,
        "{}",
        result.message
    );
    let index_text = fs::read_to_string(home.join("session_index.jsonl")).unwrap();
    assert!(!index_text.contains("api-only"), "目标会话应从索引移除");
    assert!(index_text.contains("keep"), "其它会话不该被误删");
}

/// 数据库和索引里都没有，才是真的找不到——不能因为加了兜底就把所有失败都吞掉。
#[test]
fn delete_local_from_paths_still_fails_when_neither_database_nor_index_has_the_thread() {
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("codex-home");
    fs::create_dir_all(&home).unwrap();
    let empty_db = tmp.path().join("empty.sqlite");
    let unrelated_rollout = tmp.path().join("unrelated.jsonl");
    fs::write(&unrelated_rollout, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&empty_db, &unrelated_rollout);
    fs::write(
        home.join("session_index.jsonl"),
        "{\"id\":\"other\",\"thread_name\":\"C\",\"updated_at\":\"2026-08-26T00:00:00Z\"}\n",
    )
    .unwrap();

    let result = delete_local_from_paths(
        vec![empty_db],
        BackupStore::new(tmp.path().join("backups")),
        &session("missing", "Codex Thread"),
        Some(home.as_path()),
    );

    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(
        fs::read_to_string(home.join("session_index.jsonl"))
            .unwrap()
            .contains("other")
    );
}

#[test]
fn delete_local_from_paths_removes_duplicate_threads_from_all_databases() {
    let tmp = tempdir().unwrap();
    let first_db = tmp.path().join("first.sqlite");
    let second_db = tmp.path().join("second.sqlite");
    let first_rollout = tmp.path().join("first.jsonl");
    let second_rollout = tmp.path().join("second.jsonl");
    fs::write(&first_rollout, "{\"type\":\"message\"}\n").unwrap();
    fs::write(&second_rollout, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&first_db, &first_rollout);
    create_codex_thread_db(&second_db, &second_rollout);

    let result = delete_local_from_paths(
        vec![first_db.clone(), second_db.clone()],
        BackupStore::new(tmp.path().join("backups")),
        &session("t1", "Codex Thread"),
        None,
    );

    assert_eq!(result.status, DeleteStatus::LocalDeleted);
    assert!(result.message.starts_with("已从 2 个本地存储删除；备份："));
    let tokens: Vec<String> = serde_json::from_str(result.undo_token.as_deref().unwrap()).unwrap();
    assert_eq!(tokens.len(), 2);
    for token in tokens {
        assert!(result.message.contains(&format!("{token}.json")));
    }
    assert_eq!(thread_count(&first_db, "t1"), 0);
    assert_eq!(thread_count(&second_db, "t1"), 0);
    assert!(!first_rollout.exists());
    assert!(!second_rollout.exists());
}

#[test]
fn delete_local_from_paths_undo_restores_duplicate_threads_and_shared_rollout_to_source_databases()
{
    let tmp = tempdir().unwrap();
    let home = tmp.path().join("codex-home");
    let sqlite_dir = home.join("sqlite");
    fs::create_dir_all(&sqlite_dir).unwrap();
    let old_db = sqlite_dir.join("state_5.sqlite");
    let new_db = home.join("state_5.sqlite");
    let rollout = home.join("rollout.jsonl");
    let rollout_text = "{\"type\":\"message\",\"payload\":\"original\"}\n";
    fs::write(&rollout, rollout_text).unwrap();
    create_codex_thread_db(&old_db, &rollout);
    create_codex_thread_db(&new_db, &rollout);
    let db = Connection::open(&new_db).unwrap();
    db.execute("ALTER TABLE threads ADD COLUMN recency_at INTEGER", [])
        .unwrap();
    db.execute("UPDATE threads SET recency_at = 42 WHERE id = 't1'", [])
        .unwrap();
    drop(db);

    let backups = BackupStore::new(tmp.path().join("backups"));
    let deleted = delete_local_from_paths(
        vec![old_db.clone(), new_db.clone()],
        backups.clone(),
        &session("t1", "Codex Thread"),
        None,
    );
    let token = deleted.undo_token.as_deref().unwrap();

    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    assert!(deleted.message.starts_with("已从 2 个本地存储删除；备份："));
    let tokens: Vec<String> = serde_json::from_str(token).unwrap();
    assert_eq!(tokens.len(), 2);
    for token in tokens {
        assert!(deleted.message.contains(&format!("{token}.json")));
    }
    assert_eq!(thread_count(&old_db, "t1"), 0);
    assert_eq!(thread_count(&new_db, "t1"), 0);
    assert!(!rollout.exists());

    let restored = SQLiteStorageAdapter::new(&old_db, backups)
        .with_allowed_db_paths(vec![old_db.clone(), new_db.clone()])
        .undo(token);

    assert_eq!(restored.status, DeleteStatus::Undone);
    assert_eq!(restored.undo_token.as_deref(), Some(token));
    assert_eq!(thread_count(&old_db, "t1"), 1);
    assert_eq!(thread_count(&new_db, "t1"), 1);
    assert_eq!(fs::read_to_string(&rollout).unwrap(), rollout_text);
    let db = Connection::open(&new_db).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT recency_at FROM threads WHERE id = 't1'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        42
    );
}

#[test]
fn grouped_undo_preflights_all_databases_before_restoring_any() {
    let tmp = tempdir().unwrap();
    let first_db = tmp.path().join("first.sqlite");
    let second_db = tmp.path().join("second.sqlite");
    let rollout = tmp.path().join("rollout.jsonl");
    fs::write(&rollout, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&first_db, &rollout);
    create_codex_thread_db(&second_db, &rollout);
    let backups = BackupStore::new(tmp.path().join("backups"));
    let deleted = delete_local_from_paths(
        vec![first_db.clone(), second_db.clone()],
        backups.clone(),
        &session("t1", "Codex Thread"),
        None,
    );
    let token = deleted.undo_token.as_deref().unwrap();
    Connection::open(&second_db)
        .unwrap()
        .execute(
            "ALTER TABLE threads RENAME COLUMN title TO renamed_title",
            [],
        )
        .unwrap();

    let restored = SQLiteStorageAdapter::new(&first_db, backups)
        .with_allowed_db_paths(vec![first_db.clone(), second_db.clone()])
        .undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert!(restored.message.contains("no column named title"));
    assert_eq!(thread_count(&first_db, "t1"), 0);
    assert_eq!(thread_count(&second_db, "t1"), 0);
    assert!(!rollout.exists());
}

#[test]
fn undo_rejects_source_database_outside_allowed_paths() {
    let tmp = tempdir().unwrap();
    let allowed_dir = tmp.path().join("home").join("sqlite");
    let outside_dir = tmp.path().join("outside");
    fs::create_dir_all(&allowed_dir).unwrap();
    fs::create_dir_all(&outside_dir).unwrap();
    let allowed_db = allowed_dir.join("codex.sqlite");
    let outside_db = outside_dir.join("codex.sqlite");
    create_supported_db(&allowed_db);
    create_supported_db(&outside_db);
    let backups = BackupStore::new(tmp.path().join("backups"));
    let deleted = SQLiteStorageAdapter::new(&outside_db, backups.clone())
        .delete_local(&session("s1", "First"));
    let token = deleted.undo_token.as_deref().unwrap();

    let restored = SQLiteStorageAdapter::new(&allowed_db, backups).undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert!(
        restored
            .message
            .contains("not an allowed local storage path")
    );
    let outside = Connection::open(&outside_db).unwrap();
    assert_eq!(
        outside
            .query_row("SELECT COUNT(*) FROM sessions", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn list_local_sessions_reads_codex_threads_ordered_by_update_time() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let backup = BackupStore::new(tmp.path().join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, backup);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, cwd TEXT, model_provider TEXT, archived INTEGER, updated_at_ms INTEGER)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads VALUES ('t1', 'r1.jsonl', 'First', 'C:/a', 'openai', 0, 100)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads VALUES ('t2', 'r2.jsonl', 'Second', 'C:/b', 'custom', 1, 300)",
        [],
    )
    .unwrap();
    drop(db);

    let sessions = adapter.list_local_sessions().unwrap();

    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].id, "t2");
    assert_eq!(sessions[0].title, "Second");
    assert_eq!(sessions[0].model_provider, "custom");
    assert!(sessions[0].archived);
    assert_eq!(sessions[1].id, "t1");
    assert_eq!(adapter.list_local_session_ids().unwrap(), ["t1", "t2"]);

    let first_page = adapter.list_local_sessions_limited(1).unwrap();
    assert_eq!(first_page.len(), 1);
    assert_eq!(first_page[0].id, "t2");
}

#[test]
fn list_local_sessions_hides_spawned_subagent_threads() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let backup = BackupStore::new(tmp.path().join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, backup);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at_ms INTEGER)",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads VALUES ('parent', 'parent.jsonl', 'Parent', 'C:/a', 0, 100)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads VALUES ('child', 'child.jsonl', 'The following is the Codex agent history', 'C:/a', 0, 200)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO thread_spawn_edges VALUES ('parent', 'child')",
        [],
    )
    .unwrap();
    drop(db);

    let sessions = adapter.list_local_sessions().unwrap();

    assert_eq!(
        sessions
            .iter()
            .map(|session| session.id.as_str())
            .collect::<Vec<_>>(),
        ["parent"]
    );
    assert_eq!(adapter.list_local_session_ids().unwrap(), ["parent"]);
}

#[test]
fn list_local_sessions_reads_codex_automation_runs_schema() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("codex-dev.db");
    let backup = BackupStore::new(tmp.path().join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, backup);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "CREATE TABLE automation_runs (
            thread_id TEXT PRIMARY KEY,
            status TEXT,
            thread_title TEXT,
            source_cwd TEXT,
            created_at INTEGER,
            updated_at INTEGER
        )",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO automation_runs VALUES ('t1', 'running', 'First', 'C:/a', 100, 200)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO automation_runs VALUES ('t2', 'archived', 'Second', 'C:/b', 300, 400)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO automation_runs VALUES ('', 'running', 'No thread', 'C:/c', 500, 600)",
        [],
    )
    .unwrap();
    drop(db);

    let sessions = adapter.list_local_sessions().unwrap();

    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].id, "t2");
    assert_eq!(sessions[0].title, "Second");
    assert_eq!(sessions[0].cwd, "C:/b");
    assert!(sessions[0].archived);
    assert_eq!(sessions[0].db_path, db_path.to_string_lossy());
    assert_eq!(sessions[1].id, "t1");
    assert_eq!(adapter.list_local_session_ids().unwrap(), ["t1", "t2"]);
}

#[test]
fn delete_local_session_removes_codex_automation_run_and_inbox_items() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("codex-dev.db");
    let backup = BackupStore::new(tmp.path().join("backups"));
    let adapter = SQLiteStorageAdapter::new(&db_path, backup);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "CREATE TABLE automation_runs (thread_id TEXT PRIMARY KEY, thread_title TEXT)",
        [],
    )
    .unwrap();
    db.execute(
        "CREATE TABLE inbox_items (id TEXT PRIMARY KEY, thread_id TEXT, title TEXT)",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO automation_runs VALUES ('t1', 'First')", [])
        .unwrap();
    db.execute("INSERT INTO inbox_items VALUES ('i1', 't1', 'Inbox')", [])
        .unwrap();
    drop(db);

    let result = adapter.delete_local(&session("t1", "First"));

    assert_eq!(result.status, DeleteStatus::LocalDeleted);
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM automation_runs WHERE thread_id = 't1'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM inbox_items WHERE thread_id = 't1'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        0
    );
}

#[test]
fn undo_codex_thread_delete_fails_when_agent_job_was_reassigned() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let deleted = adapter.delete_local(&session("local:t1", "Codex Thread"));

    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    let token = deleted.undo_token.as_deref().unwrap();
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "INSERT INTO threads (id, rollout_path, title, cwd, archived, archived_at, updated_at, updated_at_ms) VALUES ('t2', NULL, 'Other Thread', '/new/project', 0, NULL, 200, 200000)",
        [],
    )
    .unwrap();
    db.execute(
        "UPDATE agent_job_items SET assigned_thread_id = 't2' WHERE id = 'job1'",
        [],
    )
    .unwrap();
    drop(db);

    let restored = adapter.undo(token);

    assert_eq!(restored.status, DeleteStatus::Failed);
    assert_eq!(restored.undo_token.as_deref(), Some(token));
    assert!(restored.message.to_lowercase().contains("restore conflict"));
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT assigned_thread_id FROM agent_job_items WHERE id = 'job1'",
            [],
            |row| row.get::<_, Option<String>>(0)
        )
        .unwrap(),
        Some("t2".to_string())
    );
}

#[test]
fn codex_delete_rolls_back_when_related_delete_fails() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(&rollout_path, "{\"type\":\"message\"}\n").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "CREATE TRIGGER fail_goals_delete BEFORE DELETE ON thread_goals BEGIN SELECT RAISE(ABORT, 'boom'); END",
        [],
    )
    .unwrap();
    drop(db);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let result = adapter.delete_local(&session("t1", "Codex Thread"));

    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.undo_token.is_some());
    assert!(rollout_path.exists());
    let db = Connection::open(&db_path).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM threads WHERE id = 't1'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM thread_dynamic_tools WHERE thread_id = 't1'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM thread_goals WHERE thread_id = 't1'",
            [],
            |row| { row.get::<_, i64>(0) }
        )
        .unwrap(),
        1
    );
}

#[test]
fn missing_db_and_unsupported_schema_return_failed_results() {
    let tmp = tempdir().unwrap();
    let missing = tmp.path().join("missing.sqlite");
    let adapter = SQLiteStorageAdapter::new(&missing, BackupStore::new(tmp.path().join("backups")));

    let result = adapter.delete_local(&session("s1", "First"));

    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.message.contains("Database not found"));

    let db_path = tmp.path().join("unknown.sqlite");
    let db = Connection::open(&db_path).unwrap();
    db.execute("CREATE TABLE unrelated (id TEXT PRIMARY KEY)", [])
        .unwrap();
    drop(db);
    let adapter =
        SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups2")));

    let result = adapter.delete_local(&session("s1", "First"));

    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.message.contains("Unsupported"));
}

#[test]
fn archived_lookup_matches_expected_shape() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(
        &rollout_path,
        "{\"type\":\"session_meta\",\"payload\":{\"id\":\"t1\",\"cwd\":\"/old/project\",\"title\":\"Codex Thread\"}}\n{\"type\":\"session_meta\",\"payload\":{\"id\":\"other\",\"cwd\":\"/old/project\"}}\n",
    )
    .unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let db = Connection::open(&db_path).unwrap();
    db.execute(
        "UPDATE threads SET archived = 1, archived_at = 123 WHERE id = 't1'",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO threads (id, rollout_path, title, cwd, archived, archived_at, updated_at, updated_at_ms) VALUES ('t2', ?1, 'Second', '/other/project', 0, NULL, 200, 200000)", [rollout_path.to_string_lossy().to_string()]).unwrap();
    drop(db);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    assert_eq!(
        adapter.find_archived_thread_by_title("Codex Thread 2026年5月9日，1:19 · RustGUI"),
        Some(session("t1", "Codex Thread"))
    );

    assert_eq!(
        adapter.codex_thread_usage_history(&session("local:t1", "Codex Thread")),
        json!({
            "status": "ok",
            "session_id": "t1",
            "rollout_path": rollout_path.to_string_lossy().to_string(),
            "history": []
        })
    );
}

#[test]
fn thread_usage_history_reads_rollout_token_count_events() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(
        &rollout_path,
        concat!(
            "{\"type\":\"turn_context\",\"payload\":{\"turn_id\":\"turn-1\"}}\n",
            "{\"timestamp\":\"2026-06-02T05:00:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":5000,\"cached_input_tokens\":1500,\"output_tokens\":500,\"total_tokens\":5500},\"last_token_usage\":{\"input_tokens\":1200,\"cached_input_tokens\":900,\"output_tokens\":120,\"total_tokens\":1320},\"model_context_window\":258400}}}\n",
            "{\"timestamp\":\"2026-06-02T05:00:01Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"agent_message\",\"message\":\"ignore\"}}\n",
            "{\"type\":\"turn_context\",\"payload\":{\"turn_id\":\"turn-2\"}}\n",
            "{\"timestamp\":\"2026-06-02T05:01:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":7000,\"cached_input_tokens\":2500,\"output_tokens\":750,\"total_tokens\":7750},\"last_token_usage\":{\"input_tokens\":2000,\"cached_input_tokens\":1200,\"output_tokens\":250,\"total_tokens\":2250},\"model_context_window\":258400}}}\n"
        ),
    )
    .unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    assert_eq!(
        adapter.codex_thread_usage_history(&session("local:t1", "Codex Thread")),
        json!({
            "status": "ok",
            "session_id": "t1",
            "rollout_path": rollout_path.to_string_lossy().to_string(),
            "history": [
                {
                    "source": "rollout-history",
                    "conversation_id": "local:t1",
                    "turn_id": "turn-1",
                    "observed_at": "2026-06-02T05:00:00Z",
                    "usage": {
                        "inputTokens": 1200,
                        "outputTokens": 120,
                        "totalTokens": 1320,
                        "cachedTokens": 900,
                        "cacheReadTokens": 0,
                        "cacheCreationTokens": 0,
                        "contextUsed": 5500,
                        "contextLimit": 258400,
                        "hasBreakdown": true
                    }
                },
                {
                    "source": "rollout-history",
                    "conversation_id": "local:t1",
                    "turn_id": "turn-2",
                    "observed_at": "2026-06-02T05:01:00Z",
                    "usage": {
                        "inputTokens": 2000,
                        "outputTokens": 250,
                        "totalTokens": 2250,
                        "cachedTokens": 1200,
                        "cacheReadTokens": 0,
                        "cacheCreationTokens": 0,
                        "contextUsed": 7750,
                        "contextLimit": 258400,
                        "hasBreakdown": true
                    }
                }
            ]
        })
    );
}

#[test]
fn thread_usage_live_reads_only_the_tail_of_the_rollout() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    let mut lines = String::new();
    // 前面垫足够多的无关大行，把早期 token 事件挤出尾部窗口：状态栏只关心最新几条。
    for index in 0..4000 {
        lines.push_str(&format!(
            "{{\"timestamp\":\"2026-06-02T04:00:00Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"text\":\"{}\"}}}}\n",
            "x".repeat(200 + index % 7)
        ));
    }
    lines.push_str(concat!(
        "{\"timestamp\":\"2026-06-02T05:00:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":5000,\"cached_input_tokens\":1500,\"output_tokens\":500,\"total_tokens\":5500},\"last_token_usage\":{\"input_tokens\":1200,\"cached_input_tokens\":900,\"output_tokens\":120,\"reasoning_output_tokens\":40,\"total_tokens\":1320},\"model_context_window\":258400}}}\n",
        "{\"timestamp\":\"2026-06-02T05:00:10Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":7000,\"cached_input_tokens\":2500,\"output_tokens\":750,\"total_tokens\":7750},\"last_token_usage\":{\"input_tokens\":2000,\"cached_input_tokens\":1200,\"output_tokens\":250,\"reasoning_output_tokens\":60,\"total_tokens\":2250},\"model_context_window\":258400}}}\n"
    ));
    fs::write(&rollout_path, lines).unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let value = adapter.codex_thread_usage_live(&session("local:t1", "Codex Thread"));
    assert_eq!(value["status"], json!("ok"));
    assert_eq!(value["session_id"], json!("t1"));
    assert_eq!(
        value["rollout_path"],
        json!(rollout_path.to_string_lossy().to_string())
    );
    assert_eq!(
        value["events"],
        json!([
            {
                "t": "2026-06-02T05:00:00Z",
                "input_tokens": 1200,
                "cached_input_tokens": 900,
                "output_tokens": 120,
                "reasoning_output_tokens": 40,
                "total_tokens": 1320,
                "context_window": 258400,
                "turn_output_tokens": 500
            },
            {
                "t": "2026-06-02T05:00:10Z",
                "input_tokens": 2000,
                "cached_input_tokens": 1200,
                "output_tokens": 250,
                "reasoning_output_tokens": 60,
                "total_tokens": 2250,
                "context_window": 258400,
                "turn_output_tokens": 750
            }
        ])
    );
}

fn live_usage_token_event(
    output_tokens: i64,
    input_tokens: i64,
    cached_input_tokens: i64,
) -> serde_json::Value {
    json!({
        "timestamp": "2026-10-20T05:00:00Z",
        "type": "event_msg",
        "payload": {
            "type": "token_count",
            "info": {
                "total_token_usage": { "output_tokens": output_tokens },
                "last_token_usage": {
                    "input_tokens": input_tokens,
                    "cached_input_tokens": cached_input_tokens,
                    "output_tokens": 100,
                    "total_tokens": input_tokens + 100
                },
                "model_context_window": 100000
            }
        }
    })
}

fn live_usage_from_records(records: &[serde_json::Value]) -> serde_json::Value {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    let lines = records
        .iter()
        .map(|record| format!("{record}\n"))
        .collect::<String>();
    fs::write(&rollout_path, lines).unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));
    let value = adapter.codex_thread_usage_live(&session("local:t1", "Codex Thread"));
    assert_eq!(value["status"], "ok");
    value
}

#[test]
fn thread_usage_live_marks_real_turns_with_monotonic_session_totals() {
    let value = live_usage_from_records(&[
        json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}),
        live_usage_token_event(100, 1000, 1000),
        json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"turn-1"}}),
        json!({"type":"turn_context","payload":{"turn_id":"turn-2"}}),
        live_usage_token_event(200, 100, 0),
        // 同一轮重新写上下文，不能因此拆散本轮的多次调用。
        json!({"type":"turn_context","payload":{"turn_id":"turn-2"}}),
        live_usage_token_event(300, 900, 810),
        json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"turn-2"}}),
    ]);
    let events = value["events"].as_array().unwrap();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0]["turn_id"], "turn-1");
    assert_eq!(events[1]["turn_id"], "turn-2");
    assert_eq!(events[2]["turn_id"], "turn-2");
    assert_eq!(events[0]["turn_output_tokens"], 100);
    assert_eq!(events[1]["turn_output_tokens"], 200);
    assert_eq!(events[2]["turn_output_tokens"], 300);
    assert_eq!(events[1]["cached_input_tokens"], 0);
    assert_eq!(events[2]["cached_input_tokens"], 810);
}

#[test]
fn thread_usage_live_recovers_turn_from_completion_when_start_is_outside_tail() {
    let value = live_usage_from_records(&[
        json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}),
        json!({"type":"response_item","payload":{"type":"function_call_output","output":"x".repeat(600_000)}}),
        live_usage_token_event(100, 100, 0),
        live_usage_token_event(200, 900, 810),
        json!({"type":"event_msg","payload":{"type":"turn_complete","turn_id":"turn-1"}}),
        json!({"type":"event_msg","payload":{"type":"turn_started","turn_id":"turn-2"}}),
        // 旧版上下文没有 id，仍要保留 task_started/turn_started 确定的本轮 id。
        json!({"type":"turn_context","payload":{}}),
        live_usage_token_event(300, 1000, 0),
    ]);
    let events = value["events"].as_array().unwrap();
    assert_eq!(events[0]["turn_id"], "turn-1");
    assert_eq!(events[1]["turn_id"], "turn-1");
    assert_eq!(events[2]["turn_id"], "turn-2");
}

#[test]
fn thread_usage_live_expands_tail_to_find_an_active_turn_boundary() {
    let value = live_usage_from_records(&[
        json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}),
        // 两条 token 记录已在初始窗口内，也要继续向前找被大工具输出挤出的轮边界。
        json!({"type":"response_item","payload":{"type":"function_call_output","output":"x".repeat(600_000)}}),
        live_usage_token_event(100, 100, 0),
        live_usage_token_event(200, 900, 810),
    ]);
    let events = value["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["turn_id"], "turn-1");
    assert_eq!(events[1]["turn_id"], "turn-1");
}

#[test]
fn thread_usage_live_does_not_inherit_a_previous_turn_id_when_new_start_has_none() {
    let value = live_usage_from_records(&[
        json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}),
        live_usage_token_event(100, 1000, 1000),
        json!({"type":"event_msg","payload":{"type":"task_started"}}),
        live_usage_token_event(200, 1000, 0),
    ]);
    let events = value["events"].as_array().unwrap();
    assert_eq!(events[0]["turn_id"], "turn-1");
    assert!(events[1].get("turn_id").is_none());
}

#[test]
fn thread_usage_finds_rollout_in_another_allowed_database() {
    for scenario in [
        "absent",
        "missing-thread",
        "empty-path",
        "missing-rollout",
        "unsupported",
        "unreadable",
    ] {
        let tmp = tempdir().unwrap();
        let primary = tmp.path().join("primary.sqlite");
        let fallback = tmp.path().join("fallback.sqlite");
        let rollout = tmp.path().join("rollout.jsonl");
        fs::write(&rollout, "").unwrap();
        create_codex_thread_db(&fallback, &rollout);
        match scenario {
            "absent" => {}
            "unsupported" => create_supported_db(&primary),
            "unreadable" => fs::write(&primary, "invalid sqlite").unwrap(),
            _ => {
                create_codex_thread_db(&primary, &tmp.path().join("missing.jsonl"));
                let db = Connection::open(&primary).unwrap();
                if scenario == "missing-thread" {
                    db.execute("DELETE FROM threads", []).unwrap();
                } else if scenario == "empty-path" {
                    db.execute("UPDATE threads SET rollout_path = ''", [])
                        .unwrap();
                }
            }
        }
        let adapter =
            SQLiteStorageAdapter::new(&primary, BackupStore::new(tmp.path().join("backups")))
                .with_allowed_db_paths([fallback.clone()]);
        let thread = session("local:t1", "Codex Thread");
        for result in [
            adapter.codex_thread_usage_live(&thread),
            adapter.codex_thread_usage_history(&thread),
        ] {
            assert_eq!(result["status"], json!("ok"), "{scenario}: {result}");
            assert_eq!(result["rollout_path"], json!(rollout.to_string_lossy()));
        }
        if scenario == "absent" {
            assert!(!primary.exists(), "只读查询不能创建缺失的数据库");
        }
    }
}

#[test]
fn thread_usage_keeps_primary_database_precedence() {
    let tmp = tempdir().unwrap();
    let primary = tmp.path().join("primary.sqlite");
    let fallback = tmp.path().join("fallback.sqlite");
    let rollout = tmp.path().join("primary.jsonl");
    let other = tmp.path().join("fallback.jsonl");
    fs::write(&rollout, "").unwrap();
    fs::write(&other, "").unwrap();
    create_codex_thread_db(&primary, &rollout);
    create_codex_thread_db(&fallback, &other);
    let adapter = SQLiteStorageAdapter::new(&primary, BackupStore::new(tmp.path().join("backups")))
        .with_allowed_db_paths([fallback]);
    let result = adapter.codex_thread_usage_live(&session("local:t1", "Codex Thread"));
    assert_eq!(result["rollout_path"], json!(rollout.to_string_lossy()));
}

#[test]
fn thread_usage_live_reports_missing_sessions_without_history_payload() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(&rollout_path, "").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));

    let value = adapter.codex_thread_usage_live(&session("local:missing", "Missing"));
    assert_eq!(value["status"], json!("failed"));
    assert_eq!(value["session_id"], json!("missing"));
    assert_eq!(value["events"], json!([]));
    assert!(value.get("history").is_none());
}

#[test]
fn thread_usage_live_reuses_rollout_path_without_reopening_database() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state_5.sqlite");
    let rollout_path = tmp.path().join("rollout.jsonl");
    fs::write(&rollout_path, "").unwrap();
    create_codex_thread_db(&db_path, &rollout_path);
    let adapter = SQLiteStorageAdapter::new(&db_path, BackupStore::new(tmp.path().join("backups")));
    let thread = session("local:t1", "Codex Thread");
    assert_eq!(
        adapter.codex_thread_usage_live(&thread)["status"],
        json!("ok")
    );

    // 库被换成坏文件：命中缓存的路径不能再去开库。
    fs::write(&db_path, "not a sqlite database").unwrap();
    assert_eq!(
        adapter.codex_thread_usage_live(&thread)["status"],
        json!("ok")
    );

    // rollout 文件消失后必须回落查库，不能一直报旧路径。
    fs::remove_file(&rollout_path).unwrap();
    assert_eq!(
        adapter.codex_thread_usage_live(&thread)["status"],
        json!("failed")
    );
}

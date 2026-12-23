import sqlite3

import models
from sqlmodel import create_engine


def test_old_database_gains_new_columns(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    engine = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(models, "engine", engine)
    models.create_db()
    db = sqlite3.connect(path)
    db.execute("INSERT INTO organisation (id, name, slug, created_at) VALUES (1, 'O', 'o', '2026-01-01')")
    db.execute("INSERT INTO attendee (org_id, event_id, eventbrite_attendee_id, data, source, cancelled, printed, print_count, "
               "checked_in, created_at, synced_at) VALUES (1, 'e', 'x', '{}', 'csv', 0, 0, 0, 1, '2026-01-01', '2026-01-01')")
    db.execute("INSERT INTO user (id, email, name, is_verified, token_version, created_at) VALUES (1, 'a@example.com', 'A', 1, 0, '2026-01-01')")
    db.execute("ALTER TABLE user DROP COLUMN token_version")
    db.execute("ALTER TABLE attendee DROP COLUMN edited_json")
    db.execute("ALTER TABLE attendee DROP COLUMN print_count")
    db.commit()
    engine.dispose()  # a real upgrade starts with a fresh connection
    assert models._migrate() == {"attendee.edited_json", "attendee.print_count", "user.token_version"}
    assert db.execute("SELECT checked_in, print_count, edited_json FROM attendee").fetchall() == [(1, 0, None)]
    assert db.execute("SELECT token_version FROM user").fetchall() == [(0,)]

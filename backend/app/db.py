import json
import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

STANDALONE_MODE = os.getenv("STANDALONE_MODE", "0").lower() in {"1", "true", "yes"}
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "sqlite:////data/aegis.db" if STANDALONE_MODE else "postgresql://aegis:aegis_dev_password@postgres:5432/aegis_forensics",
)

_sqlite_lock = threading.Lock()


def _is_sqlite() -> bool:
    return DATABASE_URL.startswith("sqlite:")


def _sqlite_path() -> Path:
    raw = DATABASE_URL
    if raw.startswith("sqlite:////"):
        return Path("/" + raw[len("sqlite:////"):])
    if raw.startswith("sqlite:///"):
        return Path(raw[len("sqlite:///"):])
    if raw.startswith("sqlite://"):
        return Path(raw[len("sqlite://"):])
    return Path(os.getenv("SQLITE_PATH", "/data/aegis.db"))


def _connect_sqlite() -> sqlite3.Connection:
    path = _sqlite_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


def init_db() -> None:
    if _is_sqlite():
        with _sqlite_lock, _connect_sqlite() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS forensic_reports (
                    report_id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    media_sha256 TEXT NOT NULL,
                    verdict TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    signature_hex TEXT NOT NULL,
                    public_key_hex TEXT NOT NULL,
                    algorithm TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
            """)
            conn.commit()
        return

    import psycopg

    with psycopg.connect(DATABASE_URL) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS forensic_reports (
                    report_id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    media_sha256 TEXT NOT NULL,
                    verdict TEXT NOT NULL,
                    payload_json JSONB NOT NULL,
                    signature_hex TEXT NOT NULL,
                    public_key_hex TEXT NOT NULL,
                    algorithm TEXT NOT NULL,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );
            """)
        conn.commit()


def save_report(
    report_id: str,
    filename: str,
    media_sha256: str,
    verdict: str,
    payload: dict,
    sig_hex: str,
    pub_hex: str,
    alg: str,
) -> None:
    payload_str = json.dumps(payload, sort_keys=True)
    if _is_sqlite():
        created_at = datetime.now(timezone.utc).isoformat()
        with _sqlite_lock, _connect_sqlite() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO forensic_reports
                    (report_id, filename, media_sha256, verdict, payload_json, signature_hex, public_key_hex, algorithm, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                (report_id, filename, media_sha256, verdict, payload_str, sig_hex, pub_hex, alg, created_at),
            )
            conn.commit()
        return

    import psycopg

    with psycopg.connect(DATABASE_URL) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO forensic_reports
                    (report_id, filename, media_sha256, verdict, payload_json, signature_hex, public_key_hex, algorithm)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s)
                ON CONFLICT (report_id) DO NOTHING;
                """,
                (report_id, filename, media_sha256, verdict, payload_str, sig_hex, pub_hex, alg),
            )
        conn.commit()


def get_report(report_id: str) -> dict | None:
    if _is_sqlite():
        with _sqlite_lock, _connect_sqlite() as conn:
            row = conn.execute(
                """
                SELECT report_id, filename, media_sha256, verdict, payload_json,
                       signature_hex, public_key_hex, algorithm, created_at
                FROM forensic_reports WHERE report_id = ?;
                """,
                (report_id,),
            ).fetchone()
        if not row:
            return None
        return {
            "report_id": row[0],
            "filename": row[1],
            "media_sha256": row[2],
            "verdict": row[3],
            "payload": json.loads(row[4]),
            "signature_hex": row[5],
            "public_key_hex": row[6],
            "algorithm": row[7],
            "created_at": row[8],
        }

    import psycopg

    with psycopg.connect(DATABASE_URL) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT report_id, filename, media_sha256, verdict, payload_json,
                       signature_hex, public_key_hex, algorithm, created_at
                FROM forensic_reports WHERE report_id = %s;
                """,
                (report_id,),
            )
            row = cur.fetchone()
            if not row:
                return None
            return {
                "report_id": row[0],
                "filename": row[1],
                "media_sha256": row[2],
                "verdict": row[3],
                "payload": row[4],
                "signature_hex": row[5],
                "public_key_hex": row[6],
                "algorithm": row[7],
                "created_at": row[8].isoformat(),
            }

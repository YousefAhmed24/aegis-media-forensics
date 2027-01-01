import json
import os
import psycopg

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://aegis:aegis_dev_password@postgres:5432/aegis_forensics")

def init_db() -> None:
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

def save_report(report_id: str, filename: str, media_sha256: str, verdict: str, payload: dict, sig_hex: str, pub_hex: str, alg: str) -> None:
    with psycopg.connect(DATABASE_URL) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO forensic_reports
                    (report_id, filename, media_sha256, verdict, payload_json, signature_hex, public_key_hex, algorithm)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s)
                ON CONFLICT (report_id) DO NOTHING;
                """,
                (report_id, filename, media_sha256, verdict, json.dumps(payload, sort_keys=True), sig_hex, pub_hex, alg),
            )
        conn.commit()

def get_report(report_id: str) -> dict | None:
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

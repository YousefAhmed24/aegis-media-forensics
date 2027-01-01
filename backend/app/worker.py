import json
import os
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from app.audio_engine import AudioEngine
from app.db import init_db, save_report
from app.demuxer import demux_media
from app.fusion import fuse_results
from app.model_loader import ensure_models
from app.pqc_signer import sign_payload
from app.vision_engine import VisionEngine

REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
QUEUE_NAME = "aegis:jobs"


def set_status(r, job_id: str, data: dict) -> None:
    r.setex(f"aegis:status:{job_id}", 86400, json.dumps(data))


def process_job(
    job: dict,
    vision_engine: VisionEngine,
    audio_engine: AudioEngine,
    status_callback: Callable[[str, dict], None],
) -> None:
    """Shared forensics pipeline used by both the Redis worker and standalone mode."""
    job_id = job["job_id"]
    file_path = Path(job["file_path"])
    t0 = time.perf_counter()

    try:
        status_callback(job_id, {"job_id": job_id, "status": "processing"})
        with tempfile.TemporaryDirectory() as tmp:
            frames, wav_path = demux_media(file_path, Path(tmp), fps=2.0)
            vision_res = vision_engine.analyze(frames)
            audio_res = audio_engine.analyze(wav_path)

        fusion = fuse_results(vision_res, audio_res)
        elapsed = round(time.perf_counter() - t0, 3)

        payload = {
            "report_id": job_id,
            "filename": job["filename"],
            "media_sha256": job["media_sha256"],
            "processing_time_sec": elapsed,
            "fusion": fusion,
            "vision": vision_res,
            "audio": audio_res,
        }
        sig_info = sign_payload(payload)
        save_report(
            report_id=job_id,
            filename=job["filename"],
            media_sha256=job["media_sha256"],
            verdict=fusion["verdict"],
            payload=payload,
            sig_hex=sig_info["signature_hex"],
            pub_hex=sig_info["public_key_hex"],
            alg=sig_info["algorithm"],
        )
        status_callback(
            job_id,
            {"job_id": job_id, "status": "completed", "report": payload, "pqc_signature": sig_info},
        )
        print(f"[worker] Finished {job_id} -> {fusion['verdict']} ({elapsed}s)")
    except Exception as exc:
        status_callback(job_id, {"job_id": job_id, "status": "failed", "error": str(exc)})
        print(f"[worker] Failed {job_id}: {exc}")
    finally:
        if file_path.exists():
            file_path.unlink(missing_ok=True)


def main() -> None:
    import redis

    print("[worker] Initializing database & downloading ONNX models...")
    init_db()
    vision_onnx, audio_onnx = ensure_models()
    vision_engine = VisionEngine(vision_onnx)
    audio_engine = AudioEngine(audio_onnx)
    r = redis.from_url(REDIS_URL, decode_responses=True)
    print("[worker] Ready and listening on Redis queue...")

    while True:
        item = r.blpop(QUEUE_NAME, timeout=5)
        if not item:
            continue
        job = json.loads(item[1])
        process_job(
            job,
            vision_engine,
            audio_engine,
            lambda jid, data: set_status(r, jid, data),
        )


if __name__ == "__main__":
    main()

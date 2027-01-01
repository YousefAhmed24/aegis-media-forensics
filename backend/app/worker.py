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
from app.model_loader import get_audio_model_path, get_scene_model_path, get_vision_model_path
from app.pqc_signer import sign_payload
from app.scene_engine import SceneEngine
from app.vision_engine import VisionEngine

REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
QUEUE_NAME = "aegis:jobs"
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
AUDIO_EXT = {".wav", ".mp3", ".flac", ".m4a"}


def _empty_vision() -> dict:
    return {"available": False, "faces_detected": 0, "mean_prob": None, "timeline": []}


def _empty_scene() -> dict:
    return {
        "available": False,
        "scene_fake_prob": None,
        "max_prob": None,
        "frames_analyzed": 0,
        "flagged_scene_timestamps_sec": [],
        "scene_timeline": [],
    }


def _empty_audio() -> dict:
    return {"available": False, "windows": 0, "mean_prob": None, "timeline": []}


def _infer_media_type(job: dict, file_path: Path) -> str:
    mt = job.get("media_type")
    if mt in {"image", "video", "audio"}:
        return mt
    ext = file_path.suffix.lower()
    if ext in IMAGE_EXT:
        return "image"
    if ext in AUDIO_EXT:
        return "audio"
    return "video"


def set_status(r, job_id: str, data: dict) -> None:
    r.setex(f"aegis:status:{job_id}", 86400, json.dumps(data))


def process_job(
    job: dict,
    vision_engine: VisionEngine,
    scene_engine: SceneEngine,
    audio_engine: AudioEngine,
    status_callback: Callable[[str, dict], None],
) -> None:
    """Shared 3-model forensics pipeline used by both the Redis worker and standalone mode."""
    job_id = job["job_id"]
    file_path = Path(job["file_path"])
    media_type = _infer_media_type(job, file_path)
    t0 = time.perf_counter()

    try:
        status_callback(job_id, {"job_id": job_id, "status": "processing"})

        if media_type == "image":
            scene_res = scene_engine.analyze_image(file_path)
            vision_res = vision_engine.analyze([(0.0, file_path)])
            audio_res = _empty_audio()
        elif media_type == "audio":
            with tempfile.TemporaryDirectory() as tmp:
                _, wav_path = demux_media(file_path, Path(tmp), fps=2.0)
                audio_res = audio_engine.analyze(wav_path)
            vision_res = _empty_vision()
            scene_res = _empty_scene()
        else:
            with tempfile.TemporaryDirectory() as tmp:
                frames, wav_path = demux_media(file_path, Path(tmp), fps=2.0)
                vision_res = vision_engine.analyze(frames)
                scene_res = scene_engine.analyze_frames([fp for _, fp in frames], fps=2.0, max_frames=16)
                audio_res = audio_engine.analyze(wav_path)

        fusion = fuse_results(vision_res, audio_res, scene_res)
        elapsed = round(time.perf_counter() - t0, 3)

        payload = {
            "report_id": job_id,
            "filename": job["filename"],
            "media_type": media_type,
            "media_sha256": job["media_sha256"],
            "processing_time_sec": elapsed,
            "fusion": fusion,
            "vision": vision_res,
            "scene": scene_res,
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
        print(f"[worker] Finished {job_id} ({media_type}) -> {fusion['verdict']} ({elapsed}s)")
    except Exception as exc:
        status_callback(job_id, {"job_id": job_id, "status": "failed", "error": str(exc)})
        print(f"[worker] Failed {job_id}: {exc}")
    finally:
        if file_path.exists():
            file_path.unlink(missing_ok=True)


def main() -> None:
    import redis

    print("[worker] Initializing database & loading 3 FP32 ONNX models...")
    init_db()
    print("[worker] Downloading / loading Face model (1/3)...")
    vision_engine = VisionEngine(Path(get_vision_model_path()))
    print("[worker] Downloading / loading Full-Frame AI model (2/3)...")
    scene_engine = SceneEngine(Path(get_scene_model_path()))
    print("[worker] Downloading / loading Audio model (3/3)...")
    audio_engine = AudioEngine(Path(get_audio_model_path()))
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
            scene_engine,
            audio_engine,
            lambda jid, data: set_status(r, jid, data),
        )


if __name__ == "__main__":
    main()

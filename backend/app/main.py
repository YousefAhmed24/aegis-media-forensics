import json
import os
import queue
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.db import get_report, init_db
from app.limiter import RateLimiter, get_client_ip, stream_save_with_limit
from app.pqc_signer import verify_payload

STATIC_DIR = Path(__file__).resolve().parent / "static"
REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", "/uploads"))

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
VIDEO_EXT = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
AUDIO_EXT = {".wav", ".mp3", ".flac", ".m4a"}
ALLOWED_EXT = IMAGE_EXT | VIDEO_EXT | AUDIO_EXT
QUEUE_NAME = "aegis:jobs"

STANDALONE_MODE = os.getenv("STANDALONE_MODE", "0").lower() in {"1", "true", "yes"}
MAX_UPLOAD_MB = max(1, int(os.getenv("MAX_UPLOAD_MB", "50")))
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
MULTIPART_OVERHEAD_BYTES = 2 * 1024 * 1024
RATE_LIMIT_PER_MIN = max(0, int(os.getenv("RATE_LIMIT_PER_MIN", "10")))
MAX_QUEUE_DEPTH = max(0, int(os.getenv("MAX_QUEUE_DEPTH", "20")))
TRUST_PROXY_HEADERS = os.getenv("TRUST_PROXY_HEADERS", "0").lower() in {"1", "true", "yes"}
STATUS_TTL_SEC = max(60, int(os.getenv("STATUS_TTL_SEC", "86400")))
MAX_STATUS_ENTRIES = 500

r = None
if not STANDALONE_MODE:
    import redis

    r = redis.from_url(REDIS_URL, decode_responses=True)

rate_limiter = RateLimiter(max_requests=RATE_LIMIT_PER_MIN, window_sec=60, redis_client=r)

# Real model readiness state (compose mode assumes worker container manages loading)
_readiness_lock = threading.Lock()
_models_ready = not STANDALONE_MODE
_loading_stage = "Ready" if not STANDALONE_MODE else "Initializing forensics worker..."
_init_error: str | None = None

# Standalone single-container state (used only when STANDALONE_MODE=1)
_standalone_lock = threading.Lock()
_standalone_status: dict[str, tuple[float, dict]] = {}
_standalone_queue: queue.Queue[dict] = queue.Queue(maxsize=MAX_QUEUE_DEPTH or 0)
_worker_stop = threading.Event()
_worker_thread: threading.Thread | None = None


def _detect_media_type(ext: str) -> str:
    if ext in IMAGE_EXT:
        return "image"
    if ext in AUDIO_EXT:
        return "audio"
    return "video"


def _set_readiness(ready: bool, stage: str, error: str | None = None) -> None:
    global _models_ready, _loading_stage, _init_error
    with _readiness_lock:
        _models_ready = ready
        _loading_stage = stage
        _init_error = error


def _get_readiness() -> dict:
    with _readiness_lock:
        return {
            "status": "ok" if _models_ready else "loading",
            "models_ready": _models_ready,
            "loading_stage": _loading_stage,
            "init_error": _init_error,
        }


def _set_standalone_status(job_id: str, data: dict) -> None:
    now = time.time()
    cutoff = now - STATUS_TTL_SEC
    with _standalone_lock:
        if len(_standalone_status) >= MAX_STATUS_ENTRIES:
            expired = [k for k, (ts, _) in _standalone_status.items() if ts < cutoff]
            for k in expired:
                del _standalone_status[k]
            while len(_standalone_status) >= MAX_STATUS_ENTRIES:
                oldest_key = next(iter(_standalone_status))
                del _standalone_status[oldest_key]
        _standalone_status[job_id] = (now, data)


def _get_standalone_status(job_id: str) -> dict | None:
    with _standalone_lock:
        entry = _standalone_status.get(job_id)
        if not entry:
            return None
        ts, data = entry
        if time.time() - ts > STATUS_TTL_SEC:
            del _standalone_status[job_id]
            return None
        return data


def _standalone_worker_loop() -> None:
    """Background daemon thread loading all 3 models and running the shared pipeline."""
    print("[standalone] Starting embedded 3-model forensics worker...")
    vision_engine = None
    scene_engine = None
    audio_engine = None
    init_error: str | None = None

    try:
        from app.audio_engine import AudioEngine
        from app.model_loader import get_audio_model_path, get_scene_model_path, get_vision_model_path
        from app.scene_engine import SceneEngine
        from app.vision_engine import VisionEngine

        _set_readiness(False, "Downloading / loading Face model (1/3)...", None)
        print("[standalone] Downloading / loading Face model (1/3)...")
        vision_engine = VisionEngine(Path(get_vision_model_path()))

        _set_readiness(False, "Downloading / loading Full-Frame AI model (2/3)...", None)
        print("[standalone] Downloading / loading Full-Frame AI model (2/3)...")
        scene_engine = SceneEngine(Path(get_scene_model_path()))

        _set_readiness(False, "Downloading / loading Audio model (3/3)...", None)
        print("[standalone] Downloading / loading Audio model (3/3)...")
        audio_engine = AudioEngine(Path(get_audio_model_path()))

        _set_readiness(True, "Ready", None)
        print("[standalone] Embedded worker ready (3/3 models loaded).")
    except Exception as exc:
        init_error = f"Model initialization failed: {exc}"
        _set_readiness(False, "Failed", init_error)
        print(f"[standalone] {init_error}")

    from app.worker import process_job

    while not _worker_stop.is_set():
        try:
            job = _standalone_queue.get(timeout=0.5)
        except queue.Empty:
            continue
        try:
            if init_error is not None:
                Path(job["file_path"]).unlink(missing_ok=True)
                _set_standalone_status(
                    job["job_id"],
                    {"job_id": job["job_id"], "status": "failed", "error": init_error},
                )
            else:
                process_job(job, vision_engine, scene_engine, audio_engine, _set_standalone_status)
        finally:
            _standalone_queue.task_done()


def _queue_depth() -> int:
    if STANDALONE_MODE:
        return _standalone_queue.qsize()
    try:
        return int(r.llen(QUEUE_NAME))
    except Exception:
        return 0


@asynccontextmanager
async def lifespan(_: FastAPI):
    global _worker_thread
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    init_db()
    if STANDALONE_MODE:
        _set_readiness(False, "Initializing forensics worker...", None)
        _worker_stop.clear()
        _worker_thread = threading.Thread(target=_standalone_worker_loop, name="aegis-worker", daemon=True)
        _worker_thread.start()
    yield
    if STANDALONE_MODE:
        _worker_stop.set()


app = FastAPI(title="Aegis Media Forensics Gateway", version="2.0.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.middleware("http")
async def enforce_content_length_limit(request: Request, call_next):
    if request.method == "POST" and request.url.path == "/v1/analyze":
        cl = request.headers.get("content-length")
        if cl and cl.isdigit() and int(cl) > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES:
            return JSONResponse(
                status_code=413,
                content={"detail": f"File exceeds the maximum upload size of {MAX_UPLOAD_MB} MB."},
            )
    return await call_next(request)


@app.get("/v1/health")
def health():
    return _get_readiness()


@app.get("/v1/limits")
def limits():
    return {
        "max_upload_mb": MAX_UPLOAD_MB,
        "rate_limit_per_min": RATE_LIMIT_PER_MIN,
        "max_queue_depth": MAX_QUEUE_DEPTH,
        "mode": "standalone" if STANDALONE_MODE else "compose",
    }


@app.post("/v1/analyze", status_code=202)
async def analyze_media(request: Request, file: UploadFile = File(...)):
    safe_filename = Path(file.filename or "upload").name[:255]
    ext = Path(safe_filename).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(status_code=400, detail=f"Unsupported file type: {ext}")

    readiness = _get_readiness()
    if readiness["init_error"]:
        raise HTTPException(status_code=503, detail=readiness["init_error"])

    client_ip = get_client_ip(request, trust_proxy_headers=TRUST_PROXY_HEADERS)
    allowed, retry_after = rate_limiter.check(client_ip)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit exceeded ({RATE_LIMIT_PER_MIN} uploads/min). Try again in {retry_after}s.",
            headers={"Retry-After": str(retry_after)},
        )

    if MAX_QUEUE_DEPTH > 0 and _queue_depth() >= MAX_QUEUE_DEPTH:
        raise HTTPException(
            status_code=503,
            detail="Server queue is full. Please retry shortly.",
            headers={"Retry-After": "10"},
        )

    media_type = _detect_media_type(ext)
    job_id = str(uuid.uuid4())
    dest = UPLOAD_DIR / f"{job_id}{ext}"
    media_sha256, _ = await stream_save_with_limit(file, dest, MAX_UPLOAD_BYTES, MAX_UPLOAD_MB)

    job = {
        "job_id": job_id,
        "filename": safe_filename,
        "media_type": media_type,
        "file_path": str(dest),
        "media_sha256": media_sha256,
    }
    queued_state = {"job_id": job_id, "status": "queued", "media_sha256": media_sha256}

    if STANDALONE_MODE:
        _set_standalone_status(job_id, queued_state)
        try:
            _standalone_queue.put_nowait(job)
        except queue.Full:
            dest.unlink(missing_ok=True)
            with _standalone_lock:
                _standalone_status.pop(job_id, None)
            raise HTTPException(
                status_code=503,
                detail="Server queue is full. Please retry shortly.",
                headers={"Retry-After": "10"},
            )
    else:
        r.setex(f"aegis:status:{job_id}", STATUS_TTL_SEC, json.dumps(queued_state))
        r.rpush(QUEUE_NAME, json.dumps(job))

    return queued_state


@app.get("/v1/status/{job_id}")
def get_status(job_id: str):
    if STANDALONE_MODE:
        state = _get_standalone_status(job_id)
        if state is not None:
            return state
    else:
        raw = r.get(f"aegis:status:{job_id}")
        if raw:
            return json.loads(raw)

    report = get_report(job_id)
    if report:
        return {"job_id": job_id, "status": "completed", "report": report["payload"]}
    raise HTTPException(status_code=404, detail="Job not found")


@app.get("/v1/verify/{report_id}")
def verify_report(report_id: str):
    rec = get_report(report_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Report not found")
    valid = verify_payload(rec["payload"], rec["signature_hex"], rec["public_key_hex"])
    return {
        "report_id": rec["report_id"],
        "verdict": rec["verdict"],
        "media_sha256": rec["media_sha256"],
        "algorithm": rec["algorithm"],
        "signature_valid": valid,
        "signature_bytes": len(bytes.fromhex(rec["signature_hex"])),
        "public_key_bytes": len(bytes.fromhex(rec["public_key_hex"])),
        "created_at": rec["created_at"],
    }


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")

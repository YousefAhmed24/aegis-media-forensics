import hashlib
import json
import os
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import redis
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import HTMLResponse

from app.db import get_report, init_db
from app.pqc_signer import verify_payload

REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", "/uploads"))
ALLOWED_EXT = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".wav", ".mp3", ".flac", ".m4a"}
QUEUE_NAME = "aegis:jobs"

r = redis.from_url(REDIS_URL, decode_responses=True)

@asynccontextmanager
async def lifespan(_: FastAPI):
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    init_db()
    yield

app = FastAPI(title="Aegis Media Forensics Gateway", version="1.0.0", lifespan=lifespan)

@app.get("/v1/health")
def health():
    return {"status": "ok"}

@app.post("/v1/analyze", status_code=202)
async def analyze_media(file: UploadFile = File(...)):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(status_code=400, detail=f"Unsupported file type: {ext}")

    job_id = str(uuid.uuid4())
    dest = UPLOAD_DIR / f"{job_id}{ext}"
    hasher = hashlib.sha256()

    with dest.open("wb") as out:
        while chunk := await file.read(1024 * 1024):
            hasher.update(chunk)
            out.write(chunk)

    media_sha256 = hasher.hexdigest()
    job = {
        "job_id": job_id,
        "filename": file.filename,
        "file_path": str(dest),
        "media_sha256": media_sha256,
    }
    r.setex(f"aegis:status:{job_id}", 86400, json.dumps({"job_id": job_id, "status": "queued", "media_sha256": media_sha256}))
    r.rpush(QUEUE_NAME, json.dumps(job))
    return {"job_id": job_id, "status": "queued", "media_sha256": media_sha256}

@app.get("/v1/status/{job_id}")
def get_status(job_id: str):
    raw = r.get(f"aegis:status:{job_id}")
    if not raw:
        report = get_report(job_id)
        if report:
            return {"job_id": job_id, "status": "completed", "report": report["payload"]}
        raise HTTPException(status_code=404, detail="Job not found")
    return json.loads(raw)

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

@app.get("/", response_class=HTMLResponse)
def index():
    return """
    <!doctype html>
    <html>
    <head>
      <meta charset="utf-8"><title>Aegis Media Forensics</title>
      <style>
        body { font-family: system-ui, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; background: #0f1117; color: #e6edf3; }
        .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 24px; }
        button { background: #2f81f7; color: #fff; border: 0; padding: 10px 18px; border-radius: 8px; cursor: pointer; font-weight: 600; }
        pre { background: #0d1117; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 13px; }
      </style>
    </head>
    <body>
      <div class="card">
        <h2>Aegis Media Forensics Gateway</h2>
        <p>Upload an <code>.mp4</code> or <code>.wav</code> to run multimodal deepfake detection + ML-DSA-65 signing.</p>
        <input type="file" id="fileInput" accept=".mp4,.mov,.avi,.mkv,.webm,.wav,.mp3,.flac,.m4a" />
        <button onclick="upload()">Analyze</button>
        <p id="status"></p>
        <pre id="output"></pre>
      </div>
      <script>
        async function upload() {
          const f = document.getElementById('fileInput').files[0];
          if (!f) return alert('Pick a file first');
          document.getElementById('status').textContent = 'Uploading...';
          const fd = new FormData(); fd.append('file', f);
          const res = await fetch('/v1/analyze', { method: 'POST', body: fd });
          const data = await res.json();
          const jobId = data.job_id;
          document.getElementById('status').textContent = 'Queued: ' + jobId;
          const poll = setInterval(async () => {
            const sr = await (await fetch('/v1/status/' + jobId)).json();
            document.getElementById('status').textContent = 'Status: ' + sr.status;
            if (sr.status === 'completed' || sr.status === 'failed') {
              clearInterval(poll);
              let verify = null;
              if (sr.status === 'completed') verify = await (await fetch('/v1/verify/' + jobId)).json();
              document.getElementById('output').textContent = JSON.stringify({ status: sr.status, verdict: sr.report?.fusion, verification: verify, error: sr.error }, null, 2);
            }
          }, 1500);
        }
      </script>
    </body>
    </html>
    """

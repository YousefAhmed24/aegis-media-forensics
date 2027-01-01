# How to Run Aegis Media Forensics Gateway

There are three ways to run Aegis depending on your setup:

1. [Option 1: Docker Compose (Recommended — Full 4-Service Stack)](#option-1-docker-compose-recommended)
2. [Option 2: Single-Container Docker (`STANDALONE_MODE=1`)](#option-2-single-container-docker)
3. [Option 3: Without Docker (Python 3.11 + FFmpeg)](#option-3-without-docker-python-311--ffmpeg)

No API keys are required for any option. On first startup, Aegis automatically downloads the 3 FP32 ONNX models (**~515 MB total**: Face `30.8 MB`, Full-Frame AI `106.20 MB`, Audio `378 MB`) from [`Neg4w4tt/aegis-forensics-models`](https://huggingface.co/Neg4w4tt/aegis-forensics-models) and caches them locally.

> Want to understand what Aegis does and how it works? Read [README.md](./README.md).

---

## Option 1: Docker Compose (Recommended)

Runs the full 4-service stack (`api`, `worker`, `redis`, `postgres`) with zero manual dependency installation.

**Prerequisite:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (running) or Docker Engine with Docker Compose.

```bash
git clone https://github.com/YousefAhmed24/aegis-media-forensics.git
cd aegis-media-forensics
docker compose up --build
```

Open:
- **Web UI:** http://localhost:8000
- **API Docs (Swagger):** http://localhost:8000/docs
- **Health Check:** http://localhost:8000/v1/health
- **Active Limits:** http://localhost:8000/v1/limits

To stop the stack:
```bash
docker compose down
```

---

## Option 2: Single-Container Docker

Runs everything inside **one** container using SQLite (`/data/aegis.db`) and an embedded background worker thread — no Redis or PostgreSQL needed. Best for lightweight local runs or deploying to single-container hosts like **Hugging Face Spaces (Docker)**, **Render**, **Railway**, or **Fly.io**.

### PowerShell (Windows)
```powershell
git clone https://github.com/YousefAhmed24/aegis-media-forensics.git
cd aegis-media-forensics

docker build -t aegis-forensics ./backend
docker run --rm -p 7860:7860 `
  -e PORT=7860 `
  -e STANDALONE_MODE=1 `
  -e TRUST_PROXY_HEADERS=1 `
  -e MAX_UPLOAD_MB=50 `
  -e RATE_LIMIT_PER_MIN=10 `
  -v aegis_models:/models `
  -v aegis_keys:/keys `
  -v aegis_data:/data `
  aegis-forensics
```

### Bash (macOS / Linux)
```bash
git clone https://github.com/YousefAhmed24/aegis-media-forensics.git
cd aegis-media-forensics

docker build -t aegis-forensics ./backend
docker run --rm -p 7860:7860 \
  -e PORT=7860 \
  -e STANDALONE_MODE=1 \
  -e TRUST_PROXY_HEADERS=1 \
  -e MAX_UPLOAD_MB=50 \
  -e RATE_LIMIT_PER_MIN=10 \
  -v aegis_models:/models \
  -v aegis_keys:/keys \
  -v aegis_data:/data \
  aegis-forensics
```

Open **http://localhost:7860**.

*Notes:*
- Allocate at least **2–4 GB RAM** on cloud hosts for FP32 `ConvNeXt-Tiny` + `Wav2Vec2-base` + MediaPipe inference.
- **Run with a single worker (`--workers 1`, the default for `uvicorn`):** in standalone mode, the job queue, model-readiness state, and rate limiter live in process memory. Do not pass `--workers > 1` with `STANDALONE_MODE=1`.
- Jobs execute sequentially on one embedded worker thread.

---

## Option 3: Without Docker (Python 3.11 + FFmpeg)

Use this if you don't want to install Docker. Runs in `STANDALONE_MODE=1` with SQLite and the embedded worker thread.

### Prerequisites
- **Python 3.11** (required — pinned packages such as `mediapipe==0.10.18` and `numpy<2.0.0` are built for Python 3.11, not 3.13/3.14). *If you only have Python 3.13/3.14 installed, use the `uv` command below — it downloads Python 3.11 automatically without touching your system Python.*
- **`ffmpeg`** available on your `PATH` *(required for video & audio analysis; image uploads `.jpg`/`.jpeg`/`.png`/`.webp` work even without `ffmpeg`)*:
  - **Windows:** `winget install Gyan.FFmpeg` *(then open a new terminal so `PATH` refreshes)*
  - **macOS:** `brew install ffmpeg`
  - **Ubuntu / Debian:** `sudo apt update && sudo apt install -y ffmpeg libsndfile1`

*(Verify with `ffmpeg -version`, and either `uv --version` or `py -3.11 --version` / `python3.11 --version`.)*

### Windows (PowerShell)
```powershell
git clone https://github.com/YousefAhmed24/aegis-media-forensics.git
cd aegis-media-forensics\backend

# Option A (easiest if Python 3.11 isn't installed — auto-fetches Python 3.11):
uv venv --python 3.11 .venv
uv pip install --python .\.venv\Scripts\python.exe -r requirements.txt
.\.venv\Scripts\Activate.ps1

# Option B (if Python 3.11 is already installed):
# py -3.11 -m venv .venv
# .\.venv\Scripts\Activate.ps1
# pip install -r requirements.txt

$env:STANDALONE_MODE="1"
$env:DATABASE_URL="sqlite:///./aegis-data/aegis.db"
$env:MODEL_DIR="./aegis-data/models"
$env:UPLOAD_DIR="./aegis-data/uploads"
$env:KEY_DIR="./aegis-data/keys"

uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

### macOS / Linux (Bash)
```bash
git clone https://github.com/YousefAhmed24/aegis-media-forensics.git
cd aegis-media-forensics/backend

# Option A (auto-fetches Python 3.11 via uv):
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -r requirements.txt
source .venv/bin/activate

# Option B (if Python 3.11 is already installed):
# python3.11 -m venv .venv
# source .venv/bin/activate
# pip install -r requirements.txt

STANDALONE_MODE=1 \
DATABASE_URL="sqlite:///./aegis-data/aegis.db" \
MODEL_DIR="./aegis-data/models" \
UPLOAD_DIR="./aegis-data/uploads" \
KEY_DIR="./aegis-data/keys" \
uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

Open **http://127.0.0.1:8000**. Keep **`--workers 1`** (the default) because standalone mode holds the job queue, model-readiness state, and in-memory rate limiter inside the single FastAPI process.

`aegis-data/` and `.venv/` are already listed in `.gitignore`, so downloaded models, SQLite reports, and signing keys won't pollute git status.

> **There is no `npm run dev` step** — the frontend is plain HTML, CSS, and vanilla JavaScript served directly by FastAPI from `backend/app/static/`.

---

## Configuration & Security Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `STANDALONE_MODE` | `0` | Set `1` to run without Redis/PostgreSQL (SQLite + embedded worker thread). |
| `PORT` | `8000` | Port `uvicorn` binds to inside Docker. |
| `MAX_UPLOAD_MB` | `50` | Maximum file size per upload (`413 Payload Too Large` enforced on both `Content-Length` and streaming bytes). |
| `RATE_LIMIT_PER_MIN` | `10` | Per-client-IP sliding-window limit on `POST /v1/analyze` (`429 Too Many Requests` + `Retry-After`). Set `0` to disable. |
| `MAX_QUEUE_DEPTH` | `20` | Max queued jobs before returning `503 Service Unavailable` (`Retry-After: 10`). Set `0` to disable. |
| `TRUST_PROXY_HEADERS` | `0` | Set `1` only behind a trusted reverse proxy (HF Spaces, Render, Railway, nginx) to read `X-Forwarded-For` / `X-Real-IP`. |
| `POSTGRES_PASSWORD` | `aegis_dev_password` | Override default Postgres password in `docker-compose.yml` before exposing services. |
| `DATABASE_URL` | mode-dependent | `postgresql://...` in Compose mode, or `sqlite:////data/aegis.db` in standalone mode. |
| `REDIS_URL` | `redis://redis:6379/0` | Redis connection URL (Compose mode only). |
| `MODEL_DIR` | `/models` | Cache directory for downloaded ONNX models. |
| `UPLOAD_DIR` | `/uploads` | Ephemeral upload directory (files are deleted after each job finishes). |
| `KEY_DIR` | `/keys` | Directory storing the auto-generated `mldsa65.seed` key (`chmod 600`). |
| `HF_MODEL_REPO` | `Neg4w4tt/aegis-forensics-models` | Hugging Face repo hosting the FP32 ONNX weights. |
| `HF_TOKEN` | *(empty)* | Optional Hugging Face token if you hit rate limits or use a private mirror. |

---

## Quick Verification

1. Visit `http://localhost:8000/v1/health` (or port `7860` in Option 2) — returns `{"status":"loading","models_ready":false,"loading_stage":"...","init_error":null}` while warming up, then `{"status":"ok","models_ready":true,"loading_stage":"Ready","init_error":null}` once all 3 models are loaded.
2. In the Web UI, wait for the model-loading banner to complete until the top-right badge turns green (**Gateway Ready**).
3. Drag and drop any `.jpg`, `.jpeg`, `.png`, `.webp`, `.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.wav`, `.mp3`, `.flac`, or `.m4a` file under `50 MB` and click **Run Forensic Analysis**.
4. After the 4-step pipeline finishes, inspect the verdict banner, **Face Deepfake** / **Full-Frame AI** / **Audio Spoof** gauges, overlaid visual & audio timelines, and the **Post-Quantum Chain of Custody** card.
5. Click **Open in Verifier** (or switch to the **Verify Report ID** tab) to re-verify the report's `ML-DSA-65` signature live via `GET /v1/verify/{report_id}`.

---

## Troubleshooting

- **First run feels slow or shows "Loading Models…":** Aegis is downloading ~515 MB of FP32 ONNX weights (3 models) from Hugging Face once. Subsequent restarts load from cache in seconds.
- **`failed to connect to the docker API`:** Start Docker Desktop and wait until the engine reports running before invoking `docker compose up --build`.
- **`Import "redis" could not be resolved` in your editor:** Expected if your editor is pointed at a global Python without `backend/requirements.txt` installed. Docker installs all dependencies inside the image.
- **Dependency install fails or `py -3.11` reports "No suitable Python runtime found":** You likely only have Python 3.13/3.14 installed. Either install Python 3.11 or use `uv venv --python 3.11 .venv` (Option A above), which downloads Python 3.11 automatically.
- **Audio/video fails with `ffmpeg is not installed or not on PATH` (Option 3):** Install `ffmpeg` (e.g. `winget install Gyan.FFmpeg` on Windows), open a **new** terminal so `PATH` updates, and confirm `ffmpeg -version` works before launching `uvicorn`. *(Image uploads `.jpg`/`.jpeg`/`.png`/`.webp` still work without `ffmpeg`.)*
- **Upload returns `413`, `429`, or `503`:** You hit `MAX_UPLOAD_MB` (default `50 MB`), `RATE_LIMIT_PER_MIN` (default `10/min`), or `MAX_QUEUE_DEPTH` (default `20`). Adjust the corresponding env var if needed.

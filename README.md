# Aegis Media Forensics Gateway

A containerized, portable multimodal deepfake detection and post-quantum cryptographic chain-of-custody service. Run the full stack locally on Windows, macOS, or Linux with a single `docker compose up --build` command — zero API keys required.

## Overview & Architecture

Aegis runs a 6-step asynchronous forensics pipeline orchestrated across four Docker services (`api`, `worker`, `redis`, `postgres`):

```mermaid
flowchart LR
    A["1. FastAPI Gateway<br/>POST /v1/analyze"] --> B["2. Redis Queue<br/>aegis:jobs"]
    B --> C["3. FFmpeg Demuxer<br/>2 FPS frames + 16 kHz WAV"]
    C --> D1["4a. Vision ONNX<br/>MediaPipe + EfficientNet-B2"]
    C --> D2["4b. Audio ONNX<br/>3.0s windows + Wav2Vec2-base"]
    D1 --> E["5. Late Fusion<br/>4-State Verdict + Timestamps"]
    D2 --> E
    E --> F["6. ML-DSA-65 Signing<br/>+ PostgreSQL Persistence"]
```

1. **FastAPI Gateway** — Validates uploads (`.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.wav`, `.mp3`, `.flac`, `.m4a`), computes the raw media `SHA-256` digest, saves the upload to a shared ephemeral volume, and enqueues the job.
2. **Redis Queue** (`redis:7-alpine`) — Decouples HTTP intake from inference via `aegis:jobs` and stores live job state under `aegis:status:{job_id}` (24h TTL).
3. **FFmpeg Demuxer** — Extracts video frames at 2 FPS and a 16 kHz mono PCM WAV audio track into a temporary directory (gracefully skipping absent video or audio streams).
4. **Multimodal ONNX Inference** — Runs parity-verified FP32 ONNX models automatically fetched once from the public Hugging Face repo [`Neg4w4tt/aegis-forensics-models`](https://huggingface.co/Neg4w4tt/aegis-forensics-models) (cached in the `model_cache` volume):
   - **Vision:** MediaPipe Face Detection (20% margin, 224×224 crops) → `EfficientNet-B2` (`vision_effnet_b2_fp32.onnx`, 30.8 MB).
   - **Audio:** 3.0 s sliding windows (1.5 s hop, per-window normalization) → `Wav2Vec2-base` (`audio_wav2vec2_fp32.onnx`, 378 MB).
5. **4-State Late Fusion** — Combines modality mean probabilities against threshold `0.5` to produce `AUTHENTIC`, `VISUAL_MANIPULATION`, `AUDIO_SPOOF`, `FULL_SYNTHETIC`, or `UNANALYZABLE`, along with flagged visual timestamps and audio spans.
6. **ML-DSA-65 Signing & PostgreSQL Persistence** — Signs the canonical JSON report payload (including `media_sha256`) using NIST FIPS 204 `ML-DSA-65` (`cryptography>=48.0.0`, 3,309-byte signature, 1,952-byte public key), persists the signed record in PostgreSQL 16 (`forensic_reports`), and purges temporary and uploaded media files.

## Quick Start

Requires Docker with Docker Compose.

```bash
docker compose up --build
```

- **Web UI:** http://localhost:8000
- **Interactive API Docs (Swagger):** http://localhost:8000/docs
- **Health Check:** http://localhost:8000/v1/health

No API keys are required. On first startup, the worker automatically downloads the FP32 ONNX weights from `Neg4w4tt/aegis-forensics-models` and caches them in the persistent `model_cache` volume. You can optionally pass `HF_TOKEN` in your environment if you hit Hugging Face rate limits or swap in a private mirror via `HF_MODEL_REPO`.

## Single-Container Mode (No Redis or PostgreSQL Required)

To deploy Aegis as a single live website (e.g., **Hugging Face Spaces Docker**, Render, Railway, or Fly.io) or run it locally with only Python 3.11 + `ffmpeg`, enable `STANDALONE_MODE=1`. This switches persistence to SQLite (`/data/aegis.db`) and runs the exact same inference & `ML-DSA-65` signing pipeline on an embedded background worker thread — keeping `docker-compose.yml` unchanged for full multi-service deployments.

```bash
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

*Note: On public hosts, allocate at least 2–4 GB RAM for FP32 `Wav2Vec2-base` + MediaPipe inference. In standalone mode, jobs execute sequentially on one embedded worker.*

## Upload Limits, Rate Limiting & Config

| Env Variable | Default | Purpose |
| --- | --- | --- |
| `STANDALONE_MODE` | `0` | Set `1` to run single-container mode (SQLite + embedded worker thread) without Redis or PostgreSQL. |
| `PORT` | `8000` | Listening port used by `uvicorn` inside the container. |
| `MAX_UPLOAD_MB` | `50` | Maximum allowed upload size per request; enforced via `Content-Length` pre-check and streaming byte cap (`413 Payload Too Large`). |
| `RATE_LIMIT_PER_MIN` | `10` | Sliding-window `POST /v1/analyze` cap per client IP (`429 Too Many Requests` with `Retry-After`). Set `0` to disable. |
| `MAX_QUEUE_DEPTH` | `20` | Maximum pending jobs before returning `503 Service Unavailable` (`Retry-After: 10`). Set `0` to disable. |
| `TRUST_PROXY_HEADERS` | `0` | Set `1` only behind a trusted reverse proxy (HF Spaces, Render, Railway, nginx) to read `X-Forwarded-For` / `X-Real-IP`. |
| `POSTGRES_PASSWORD` | `aegis_dev_password` | Override default Postgres password in `docker-compose.yml` before exposing services. |
| `DATABASE_URL` | mode-dependent | `postgresql://...` in compose mode, or `sqlite:////data/aegis.db` in standalone mode. |

## Subject-Disjoint Model Evaluation

| Modality | Architecture | Size | Dataset | Test AUC | Test EER |
| --- | --- | --- | --- | ---: | ---: |
| Vision | `EfficientNet-B2` (FP32 ONNX) | 30.8 MB | FakeAVCeleb (in-domain) | `0.9996` | `0.0008` |
| Vision | `EfficientNet-B2` (FP32 ONNX) | 30.8 MB | Celeb-DF v2 (cross-dataset) | `0.7137` | `0.3511` |
| Audio | `Wav2Vec2-base` (FP32 ONNX) | 378 MB | FakeAVCeleb (in-domain) | `1.0000` | `0.0029` |
| Audio | `Wav2Vec2-base` (FP32 ONNX) | 378 MB | ASVspoof 2019 LA | `0.9383` | `0.1250` |

*Audio model trained on FakeAVCeleb + ASVspoof 2019 LA.*

> **Engineering Note — Quantization Parity:** Dynamic INT8 quantization was evaluated and rejected after parity testing caught severe logit sign-flip corruption (`-3.56` → `+3.34`) on convolutional layers. Both production models are standardized on parity-verified FP32 ONNX (`max diff <= 2e-5` against PyTorch reference outputs).

## REST API Contract

| Method & Path | Description |
| --- | --- |
| `GET /v1/health` | Liveness check returning `{"status": "ok"}`. |
| `GET /v1/limits` | Returns active `max_upload_mb`, `rate_limit_per_min`, `max_queue_depth`, and `mode` (`compose` or `standalone`). |
| `POST /v1/analyze` | Accepts `multipart/form-data` with field `file`. Returns `202 Accepted` with `job_id`, `status: "queued"`, and `media_sha256` (`400` invalid/empty, `413` too large, `429` rate-limited, `503` queue full). |
| `GET /v1/status/{job_id}` | Returns current state (`queued`, `processing`, `failed`, or `completed` with full `report` and `pqc_signature`). Falls back to PostgreSQL after Redis TTL expiry. |
| `GET /v1/verify/{report_id}` | Re-verifies the stored NIST FIPS 204 `ML-DSA-65` signature against the canonical PostgreSQL payload and returns `signature_valid`. |

## Repository Structure

```text
aegis-media-forensics/
├── docker-compose.yml            # 4-service local orchestration (api, worker, redis, postgres)
└── backend/
    ├── Dockerfile                # Python 3.11-slim + ffmpeg + libsndfile1
    ├── requirements.txt          # FastAPI, ONNX Runtime, MediaPipe, OpenCV, cryptography>=48
    └── app/
        ├── main.py               # FastAPI REST endpoints, limits & static UI mount
        ├── limiter.py            # Streaming upload size cap & sliding-window rate limiter
        ├── static/               # Web UI (HTML, CSS, vanilla JS + Chart.js)
        ├── worker.py             # Shared forensics pipeline & Redis queue consumer
        ├── model_loader.py       # One-time HF Hub download & caching
        ├── demuxer.py            # FFmpeg frame (2 FPS) & audio (16 kHz mono) extractor
        ├── vision_engine.py      # MediaPipe face cropping + EfficientNet-B2 ONNX
        ├── audio_engine.py       # 3.0s sliding window + Wav2Vec2-base ONNX
        ├── fusion.py             # 4-state late fusion + flagged timestamp extraction
        ├── pqc_signer.py         # NIST FIPS 204 ML-DSA-65 keygen, sign, and verify
        └── db.py                 # PostgreSQL / SQLite forensic_reports persistence
```

## Post-Quantum Chain of Custody & Data Handling

- Signing keys are generated automatically in the persistent `pqc_keys` Docker volume (`mldsa65.seed`, mode `0600`) and excluded from version control via `.gitignore`.
- Signatures are computed over canonical JSON (`sort_keys=True, separators=(",", ":")`) binding the forensic verdict, modality timelines, and original media `SHA-256` digest.
- Uploaded media files and intermediate extracted frames/WAVs are deleted in a `finally` block as soon as each job completes or fails.

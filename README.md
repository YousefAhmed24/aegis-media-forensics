# Aegis Media Forensics Gateway

A self-hosted, multimodal deepfake detection and post-quantum cryptographic chain-of-custody service. Upload a video or audio clip, inspect frame- and window-level manipulation probabilities in the browser, and receive a tamper-evident forensic report signed with NIST FIPS 204 `ML-DSA-65` — with zero external API keys required.

> **Ready to run it?** Follow the step-by-step guide in **[HOW_TO_RUN.md](./HOW_TO_RUN.md)** (Docker Compose, single-container Docker, or no-Docker Python 3.11 + FFmpeg).

---

## What It Does

Modern deepfakes rarely stop at just face swaps or just voice clones. Aegis evaluates **both modalities independently** and combines the results into a clear verdict backed by a post-quantum digital signature:

- **Detects visual manipulation** by sampling frames at 2 FPS, cropping faces with MediaPipe, and scoring each crop with `EfficientNet-B2`.
- **Detects audio spoofing** by slicing the audio track into overlapping 3.0-second windows (1.5 s hop) and scoring each window with `Wav2Vec2-base`.
- **Explains *where* manipulation happened** with interactive risk timelines and clickable flagged timestamps/spans plotted against the `0.50` decision threshold.
- **Proves the report hasn't been tampered with** by hashing the original file (`SHA-256`) and signing the canonical JSON report payload using **NIST FIPS 204 `ML-DSA-65`**, a post-quantum signature algorithm.
- **Protects privacy** by deleting uploaded media and temporary extracted frames/audio immediately after each job finishes or fails.

---

## How the Pipeline Works

```mermaid
flowchart LR
    A["1. FastAPI Gateway<br/>POST /v1/analyze"] --> B["2. Job Queue<br/>Redis or Embedded Thread"]
    B --> C["3. FFmpeg Demuxer<br/>2 FPS frames + 16 kHz WAV"]
    C --> D1["4a. Vision ONNX<br/>MediaPipe + EfficientNet-B2"]
    C --> D2["4b. Audio ONNX<br/>3.0s windows + Wav2Vec2-base"]
    D1 --> E["5. Late Fusion<br/>Verdict + Flagged Timestamps"]
    D2 --> E
    E --> F["6. ML-DSA-65 Signing<br/>+ PostgreSQL / SQLite"]
```

1. **FastAPI Gateway** — Validates extension (`.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.wav`, `.mp3`, `.flac`, `.m4a`), enforces upload size (`MAX_UPLOAD_MB`), per-IP rate limiting (`RATE_LIMIT_PER_MIN`), and queue depth caps (`MAX_QUEUE_DEPTH`), streams the file while computing its `SHA-256` digest, and enqueues the job (`202 Accepted`).
2. **Job Queue** — Uses **Redis 7** (`aegis:jobs`) in standard Docker Compose mode, or an embedded background worker thread in single-container `STANDALONE_MODE=1`.
3. **FFmpeg Demuxer** — Extracts video frames at 2 FPS and a 16 kHz mono PCM WAV track into a temporary directory (gracefully skipping absent video or audio streams).
4. **Multimodal ONNX Inference** — Runs parity-verified FP32 ONNX weights automatically fetched once from [`Neg4w4tt/aegis-forensics-models`](https://huggingface.co/Neg4w4tt/aegis-forensics-models):
   - **Vision:** MediaPipe Face Detection (20% margin, 224×224 crops) → `EfficientNet-B2` (`vision_effnet_b2_fp32.onnx`, 30.8 MB).
   - **Audio:** 3.0 s sliding windows (1.5 s hop, per-window normalization) → `Wav2Vec2-base` (`audio_wav2vec2_fp32.onnx`, 378 MB).
5. **Late Fusion** — Compares each available modality's mean fake probability against threshold `0.50` and assigns one of five verdicts:
   - `AUTHENTIC` — available modalities scored below `0.50`.
   - `VISUAL_MANIPULATION` — vision scored `>= 0.50`; audio was below `0.50` or unavailable.
   - `AUDIO_SPOOF` — audio scored `>= 0.50`; vision was below `0.50` or unavailable.
   - `FULL_SYNTHETIC` — both vision and audio scored `>= 0.50`.
   - `UNANALYZABLE` — neither a detectable face nor a usable audio stream was found.
6. **ML-DSA-65 Signing & Persistence** — Signs the canonical JSON payload (`sort_keys=True, separators=(",", ":")`) binding the verdict, timelines, and `media_sha256` with NIST FIPS 204 `ML-DSA-65` (`cryptography>=48.0.0`, 3,309-byte signature, 1,952-byte public key), persists the report in **PostgreSQL 16** (or **SQLite** in standalone mode), and deletes the uploaded and temporary media files.

---

## Models & Subject-Disjoint Evaluation

| Modality | Architecture | Size | Dataset | Test AUC | Test EER |
| --- | --- | --- | --- | ---: | ---: |
| Vision | `EfficientNet-B2` (FP32 ONNX) | 30.8 MB | FakeAVCeleb (in-domain) | `0.9996` | `0.0008` |
| Vision | `EfficientNet-B2` (FP32 ONNX) | 30.8 MB | Celeb-DF v2 (cross-dataset) | `0.7137` | `0.3511` |
| Audio | `Wav2Vec2-base` (FP32 ONNX) | 378 MB | FakeAVCeleb (in-domain) | `1.0000` | `0.0029` |
| Audio | `Wav2Vec2-base` (FP32 ONNX) | 378 MB | ASVspoof 2019 LA | `0.9383` | `0.1250` |

*Audio model trained on FakeAVCeleb + ASVspoof 2019 LA.*

> **Engineering Note — Quantization Parity:** Dynamic INT8 quantization was tested and rejected after parity checks caught severe logit sign-flip corruption (`-3.56` → `+3.34`) on convolutional layers. Both production models are standardized on parity-verified FP32 ONNX (`max diff <= 2e-5` against PyTorch reference outputs).

---

## Web UI Features

Served directly by FastAPI from `backend/app/static/` (no Node/npm build step):

- Drag-and-drop upload zone with extension/size validation and local video/audio preview.
- Live 4-step pipeline progress tracker (`Uploading` with real % → `Queued` → `Demuxing & Running ONNX` → `Signed & Verified`).
- Color-coded verdict banner with side-by-side Vision & Audio probability gauges (gracefully handling audio-only or no-face clips).
- Interactive temporal risk timelines (Chart.js with an offline SVG fallback) plotted against the `0.50` threshold line; click any point, bar, or flagged chip to seek the preview player.
- Post-quantum chain-of-custody card with copyable `report_id` / `media_sha256`, hex inspector, JSON report download, and a standalone **Verify Report ID** tab backed by `GET /v1/verify/{report_id}`.
- Collapsible syntax-highlighted raw JSON drawer.

---

## Post-Quantum Chain of Custody & Privacy

- A signing seed (`mldsa65.seed`, mode `0600`) is auto-generated on first sign and stored in the persistent `pqc_keys` volume (or `KEY_DIR`) — never committed to git.
- Verification (`GET /v1/verify/{report_id}`) re-reads the stored canonical JSON from PostgreSQL/SQLite and validates the `ML-DSA-65` signature in real time.
- Raw uploaded media and intermediate frames/WAVs are deleted in a `finally` block as soon as each job completes or fails.

---

## REST API Contract

| Method & Path | Description |
| --- | --- |
| `GET /v1/health` | Liveness check returning `{"status": "ok"}`. |
| `GET /v1/limits` | Returns active `max_upload_mb`, `rate_limit_per_min`, `max_queue_depth`, and `mode` (`compose` or `standalone`). |
| `POST /v1/analyze` | Accepts `multipart/form-data` with field `file`. Returns `202 Accepted` with `job_id`, `status: "queued"`, and `media_sha256` (`400` invalid/empty, `413` too large, `429` rate-limited, `503` queue full). |
| `GET /v1/status/{job_id}` | Returns `queued`, `processing`, `failed`, or `completed` (with full `report` and `pqc_signature`). Falls back to DB after status TTL expiry. |
| `GET /v1/verify/{report_id}` | Re-verifies the stored NIST FIPS 204 `ML-DSA-65` signature against the canonical DB payload and returns `signature_valid`. |

Interactive OpenAPI docs are available at `/docs` when the server is running.

---

## Repository Structure

```text
aegis-media-forensics/
├── README.md                     # Project overview & architecture (this file)
├── HOW_TO_RUN.md                 # Setup guides (Docker Compose, standalone Docker, no-Docker)
├── docker-compose.yml            # 4-service orchestration (api, worker, redis, postgres)
└── backend/
    ├── Dockerfile                # Python 3.11-slim + ffmpeg + libsndfile1
    ├── requirements.txt          # FastAPI, ONNX Runtime, MediaPipe, OpenCV, cryptography>=48
    └── app/
        ├── main.py               # FastAPI REST endpoints, limits, standalone mode & UI mount
        ├── limiter.py            # Streaming upload size cap & sliding-window rate limiter
        ├── static/               # Web UI (HTML, CSS, vanilla JS + Chart.js)
        ├── worker.py             # Shared forensics pipeline & Redis queue consumer
        ├── model_loader.py       # One-time HF Hub download & caching
        ├── demuxer.py            # FFmpeg frame (2 FPS) & audio (16 kHz mono) extractor
        ├── vision_engine.py      # MediaPipe face cropping + EfficientNet-B2 ONNX
        ├── audio_engine.py       # 3.0s sliding window + Wav2Vec2-base ONNX
        ├── fusion.py             # 5-state late fusion + flagged timestamp extraction
        ├── pqc_signer.py         # NIST FIPS 204 ML-DSA-65 keygen, sign, and verify
        └── db.py                 # PostgreSQL / SQLite forensic_reports persistence
```

---

## Known Limitations

- **Cross-dataset vision generalization:** As shown above, the vision model drops from `0.9996` AUC on in-domain FakeAVCeleb to `0.7137` AUC on unseen Celeb-DF v2 manipulations — treat probabilities as decision-support signals rather than definitive proof.
- **No built-in user authentication:** Rate limiting, upload size caps, and queue depth caps protect against accidental overload, but add auth/WAF before exposing a public instance at scale.
- **Standalone concurrency:** `STANDALONE_MODE=1` processes jobs sequentially on a single embedded worker thread; use `docker-compose.yml` for multi-worker scaling.

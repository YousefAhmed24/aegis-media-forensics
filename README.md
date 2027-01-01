# Aegis Media Forensics Gateway (v2)

A self-hosted, 3-model multimodal deepfake and AI-media detection service with post-quantum cryptographic chain of custody. Upload an **image, video, or audio clip**, inspect face, full-frame AI, and audio probabilities in the browser, and receive a tamper-evident forensic report signed with NIST FIPS 204 `ML-DSA-65` — with zero external API keys required.

> **Ready to run it?** Follow the step-by-step guide in **[HOW_TO_RUN.md](./HOW_TO_RUN.md)** (Docker Compose, single-container Docker, or no-Docker Python 3.11 + FFmpeg).

---

## What It Does

Modern synthetic media spans face swaps, fully AI-generated images/animations, and cloned voices. Aegis v2 evaluates **three specialized detectors independently** and fuses them into a single verdict backed by a post-quantum digital signature:

- **Face Deepfake Detection** — samples video frames at 2 FPS (or inspects uploaded images), crops faces with MediaPipe, and scores each crop with `EfficientNet-B2`.
- **Full-Frame AI Image & Animation Detection (New in v2)** — scores full frames with `ConvNeXt-Tiny` fine-tuned on `ComplexDataLab/OpenFake` (handles faceless AI scenes, anime/illustrations, Sora/Wan/Veo clips, and `.jpg`/`.png`/`.webp` images).
- **Audio Spoof Detection** — slices audio into overlapping 3.0-second windows (1.5 s hop) and scores each window with `Wav2Vec2-base`.
- **Explains *where* manipulation happened** with interactive risk timelines and clickable flagged timestamps/spans plotted against the `0.50` decision threshold.
- **Proves the report hasn't been tampered with** by hashing the original file (`SHA-256`) and signing the canonical JSON report payload using **NIST FIPS 204 `ML-DSA-65`**.
- **Protects privacy** by deleting uploaded media and temporary extracted frames/audio immediately after each job finishes or fails.

---

## How the Pipeline Works

```mermaid
flowchart LR
    A["1. FastAPI Gateway<br/>POST /v1/analyze"] --> B["2. Job Queue<br/>Redis or In-Process Thread"]
    B --> C["3. Media Routing<br/>Image direct · Video/Audio FFmpeg"]
    C --> D1["4a. Face ONNX<br/>MediaPipe + EfficientNet-B2"]
    C --> D2["4b. Full-Frame AI ONNX<br/>ConvNeXt-Tiny (384×384)"]
    C --> D3["4c. Audio ONNX<br/>3.0s windows + Wav2Vec2-base"]
    D1 --> E["5. 3-Model Late Fusion<br/>Verdict + Timelines"]
    D2 --> E
    D3 --> E
    E --> F["6. ML-DSA-65 Signing<br/>+ PostgreSQL / SQLite"]
```

1. **FastAPI Gateway** — Validates extension (`.jpg`, `.jpeg`, `.png`, `.webp`, `.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.wav`, `.mp3`, `.flac`, `.m4a`), enforces upload size (`MAX_UPLOAD_MB`), per-IP rate limiting (`RATE_LIMIT_PER_MIN`), and queue depth caps (`MAX_QUEUE_DEPTH`), computes `SHA-256`, and enqueues the job (`202 Accepted`).
2. **Job Queue** — Uses **Redis 7** (`aegis:jobs`) in standard Docker Compose mode, or an embedded background worker thread in single-container `STANDALONE_MODE=1`.
3. **Media Routing & Demuxing** — Routes uploaded images directly to the visual detectors (skipping FFmpeg and audio). For video/audio, extracts 2 FPS JPEG frames and/or a 16 kHz mono PCM WAV track via FFmpeg.
4. **3-Model FP32 ONNX Inference** — Auto-downloads and caches all 3 models (`~515 MB` total) from [`Neg4w4tt/aegis-forensics-models`](https://huggingface.co/Neg4w4tt/aegis-forensics-models):
   - **Face:** MediaPipe Face Detection (20% margin, 224×224 crops) → `vision/vision_effnet_b2_fp32.onnx` (`30.8 MB`).
   - **Full-Frame AI:** Shortest-edge resize to `422` + center crop `384×384` (ImageNet norm, up to 16 uniformly sampled video frames, **top-30% frame mean**) → `scene/scene_convnext_tiny_fp32.onnx` (`106.20 MB`).
   - **Audio:** 3.0 s sliding windows (1.5 s hop, per-window normalization) → `audio/audio_wav2vec2_fp32.onnx` (`378 MB`).
5. **Late Fusion** — Applies threshold `0.50` across available modalities (`visual_fake = face_fake or scene_fake`):
   - `UNANALYZABLE` — all three scores (`vision`, `scene`, `audio`) are `null`.
   - `FULL_SYNTHETIC` — `visual_fake` and `audio_fake` are both true.
   - `VISUAL_MANIPULATION` — `visual_fake` is true (face and/or full-frame AI flagged).
   - `AUDIO_SPOOF` — `audio_fake` is true while visual stayed below threshold or unavailable.
   - `AUTHENTIC` — all available modalities stayed below `0.50`.
6. **ML-DSA-65 Signing & Persistence** — Signs the canonical JSON payload (`sort_keys=True, separators=(",", ":")`) binding the verdict, `scene_timeline`, timelines, and `media_sha256` with NIST FIPS 204 `ML-DSA-65` (`cryptography>=48.0.0`, 3,309-byte signature, 1,952-byte public key), persists the report in **PostgreSQL 16** (or **SQLite** in standalone mode), and deletes the uploaded and temporary media files.

---

## Models & Evaluation Benchmarks

All three production models are hosted publicly at [`Neg4w4tt/aegis-forensics-models`](https://huggingface.co/Neg4w4tt/aegis-forensics-models) (`~515 MB` total, FP32 ONNX):

| Modality | Model File | Architecture | Size | Dataset / Split | AUC | EER | Acc |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: |
| Face | `vision/vision_effnet_b2_fp32.onnx` | `EfficientNet-B2` | 30.8 MB | FakeAVCeleb (in-domain test) | `0.9996` | `0.0008` | — |
| Face | `vision/vision_effnet_b2_fp32.onnx` | `EfficientNet-B2` | 30.8 MB | Celeb-DF v2 (cross-dataset) | `0.7137` | `0.3511` | — |
| Full-Frame AI | `scene/scene_convnext_tiny_fp32.onnx` | `convnext_tiny.fb_in22k_ft_in1k_384` | 106.20 MB | OpenFake Val (core v2.0) | `0.9800` | `0.0685` | `93.25%` |
| Full-Frame AI | `scene/scene_convnext_tiny_fp32.onnx` | `convnext_tiny.fb_in22k_ft_in1k_384` | 106.20 MB | OpenFake Held-Out Test* | `0.9021` | `0.1710` | `83.85%` |
| Audio | `audio/audio_wav2vec2_fp32.onnx` | `Wav2Vec2-base` | 378 MB | FakeAVCeleb (in-domain test) | `1.0000` | `0.0029` | — |
| Audio | `audio/audio_wav2vec2_fp32.onnx` | `Wav2Vec2-base` | 378 MB | ASVspoof 2019 LA test | `0.9383` | `0.1250` | — |

*\*OpenFake held-out test Real FPR: `7.70%`. Audio model trained on FakeAVCeleb + ASVspoof 2019 LA.*

**OpenFake Held-Out Per-Generator Detection Highlights (`ConvNeXt-Tiny`):**

| Generator | Detection Rate |
| --- | ---: |
| Illustrious | `99.3%` |
| Wan-Video-2.5 | `92.6%` |
| GPT-Image-2 | `90.0%` |
| Sora-2 | `86.7%` |
| GPT-Image-1.5 | `82.9%` |
| Midjourney-7 | `71.6%` |
| Veo-3 | `66.7%` |

> **Engineering Note — ONNX Parity:** Dynamic INT8 quantization was rejected after parity checks caught logit sign-flip corruption (`-3.56` → `+3.34`) on convolutional layers. Production uses parity-verified FP32 ONNX (`max diff <= 2e-5` on face/audio, and `2.38e-07` max diff vs. PyTorch on `scene_convnext_tiny_fp32.onnx`).

---

## Web UI Features

Served directly by FastAPI from `backend/app/static/` (no Node/npm build step):

- **Real-time model-loading screen** driven by `GET /v1/health` (`models_ready`, `loading_stage`, `init_error`) — disables **Run Forensic Analysis** until all 3 models finish loading.
- **Drag-and-drop upload zone** supporting images (`.jpg`, `.jpeg`, `.png`, `.webp`), video, and audio, with local `<img>`/`<video>`/`<audio>` preview.
- **Live 4-step pipeline progress tracker** (`Uploading` with real % → `Queued` → `Running ONNX Inference` → `Signed & Verified`), dynamically adapting labels between Compose (`Redis` / `PostgreSQL`) and Standalone (`In-process queue` / `SQLite`).
- **3-modality verdict dashboard** with side-by-side semicircular SVG gauges for **Face Deepfake**, **Full-Frame AI**, and **Audio Spoof** (graceful `N/A` on single-image or no-face clips).
- **Overlaid visual timeline chart** (Face + Full-Frame AI on a shared seconds axis) and Audio bar timeline (Chart.js with offline SVG fallback), plotted against `τ = 0.50` with click-to-seek.
- **Post-quantum chain-of-custody card** with copyable `report_id` / `media_sha256`, hex inspector, JSON download, standalone **Verify Report ID** tab, and syntax-highlighted raw JSON drawer.

---

## Post-Quantum Chain of Custody & Privacy

- A signing seed (`mldsa65.seed`, mode `0600`) is auto-generated on first sign and stored in the persistent `pqc_keys` volume (or `KEY_DIR`) — never committed to git.
- Verification (`GET /v1/verify/{report_id}`) re-reads the stored canonical JSON from PostgreSQL/SQLite and validates the `ML-DSA-65` signature in real time.
- Raw uploaded media and intermediate frames/WAVs are deleted in a `finally` block as soon as each job completes or fails.

---

## REST API Contract

| Method & Path | Description |
| --- | --- |
| `GET /v1/health` | Returns `{"status": "ok"\|"loading", "models_ready": bool, "loading_stage": str, "init_error": str\|null}`. |
| `GET /v1/limits` | Returns active `max_upload_mb`, `rate_limit_per_min`, `max_queue_depth`, and `mode` (`compose` or `standalone`). |
| `POST /v1/analyze` | Accepts `multipart/form-data` with field `file` (image, video, or audio). Returns `202 Accepted` with `job_id`, `status: "queued"`, and `media_sha256` (`400` invalid/empty, `413` too large, `429` rate-limited, `503` queue full / init error). |
| `GET /v1/status/{job_id}` | Returns `queued`, `processing`, `failed`, or `completed` (with full `report` including `fusion.scene_fake_prob` & `fusion.scene_timeline`, plus `pqc_signature`). Falls back to DB after status TTL expiry. |
| `GET /v1/verify/{report_id}` | Re-verifies the stored NIST FIPS 204 `ML-DSA-65` signature against the canonical DB payload and returns `signature_valid`. |

Interactive OpenAPI docs are available at `/docs` when the server is running.

---

## Repository Structure

```text
aegis-media-forensics/
├── README.md                     # Project overview & benchmarks (this file)
├── HOW_TO_RUN.md                 # Setup guides (Docker Compose, standalone Docker, no-Docker)
├── docker-compose.yml            # 4-service orchestration (api, worker, redis, postgres)
└── backend/
    ├── Dockerfile                # Python 3.11-slim + ffmpeg + libsndfile1
    ├── requirements.txt          # FastAPI, ONNX Runtime, MediaPipe, OpenCV, cryptography>=48
    └── app/
        ├── main.py               # FastAPI endpoints, readiness state, limits & UI mount
        ├── limiter.py            # Streaming upload size cap & sliding-window rate limiter
        ├── static/               # Web UI (HTML, CSS, vanilla JS + Chart.js)
        ├── worker.py             # Shared 3-model pipeline & Redis queue consumer
        ├── model_loader.py       # HF Hub download & caching (face, scene, audio)
        ├── demuxer.py            # FFmpeg frame (2 FPS) & audio (16 kHz mono) extractor
        ├── vision_engine.py      # MediaPipe face cropping + EfficientNet-B2 ONNX
        ├── scene_engine.py       # Full-frame AI detector (ConvNeXt-Tiny ONNX)
        ├── audio_engine.py       # 3.0s sliding window + Wav2Vec2-base ONNX
        ├── fusion.py             # 3-model late fusion + flagged timestamps
        ├── pqc_signer.py         # NIST FIPS 204 ML-DSA-65 keygen, sign, and verify
        └── db.py                 # PostgreSQL / SQLite forensic_reports persistence
```

---

## Known Limitations

- **Cross-dataset generalization:** The face model drops from `0.9996` AUC on FakeAVCeleb to `0.7137` AUC on Celeb-DF v2, and the full-frame AI model shows lower recall on newer photorealistic video generators such as Veo-3 (`66.7%`) and Midjourney-7 (`71.6%`). Treat probabilities as decision-support signals rather than definitive proof.
- **No built-in user authentication:** Upload caps, rate limiting, and queue depth caps guard against accidental overload, but add auth/WAF before exposing a public instance at scale.
- **Standalone single-worker constraint:** `STANDALONE_MODE=1` runs on a single process (`--workers 1`) and processes jobs sequentially; use `docker-compose.yml` for multi-worker scaling.

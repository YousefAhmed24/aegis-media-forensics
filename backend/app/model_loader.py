import os
from pathlib import Path
from huggingface_hub import hf_hub_download

MODEL_DIR = Path(os.getenv("MODEL_DIR", "/models"))
HF_MODEL_REPO = os.getenv("HF_MODEL_REPO", "Neg4w4tt/aegis-forensics-models")
HF_TOKEN = os.getenv("HF_TOKEN") or None

VISION_FILE = "vision/vision_effnet_b2_fp32.onnx"
AUDIO_FILE = "audio/audio_wav2vec2_fp32.onnx"

def ensure_models() -> tuple[Path, Path]:
    """Downloads ONNX models from Hugging Face once and caches them in MODEL_DIR."""
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    vision_path = Path(
        hf_hub_download(
            repo_id=HF_MODEL_REPO,
            filename=VISION_FILE,
            local_dir=str(MODEL_DIR),
            token=HF_TOKEN,
        )
    )
    audio_path = Path(
        hf_hub_download(
            repo_id=HF_MODEL_REPO,
            filename=AUDIO_FILE,
            local_dir=str(MODEL_DIR),
            token=HF_TOKEN,
        )
    )
    return vision_path, audio_path

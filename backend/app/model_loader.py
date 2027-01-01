import os
from pathlib import Path

from huggingface_hub import hf_hub_download

MODEL_DIR = Path(os.getenv("MODEL_DIR", "/models"))
HF_MODEL_REPO = os.getenv("HF_MODEL_REPO", "Neg4w4tt/aegis-forensics-models")
HF_TOKEN = os.getenv("HF_TOKEN") or None

VISION_FILE = "vision/vision_effnet_b2_fp32.onnx"
SCENE_FILE = "scene/scene_convnext_tiny_fp32.onnx"
AUDIO_FILE = "audio/audio_wav2vec2_fp32.onnx"


def _download_model(filename: str) -> Path:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    return Path(
        hf_hub_download(
            repo_id=HF_MODEL_REPO,
            filename=filename,
            local_dir=str(MODEL_DIR),
            token=HF_TOKEN,
        )
    )


def get_vision_model_path() -> str:
    return str(_download_model(VISION_FILE))


def get_scene_model_path() -> str:
    return str(_download_model(SCENE_FILE))


def get_audio_model_path() -> str:
    return str(_download_model(AUDIO_FILE))


def ensure_models() -> tuple[Path, Path, Path]:
    """Downloads all 3 ONNX models from Hugging Face once and caches them in MODEL_DIR."""
    vision_path = Path(get_vision_model_path())
    scene_path = Path(get_scene_model_path())
    audio_path = Path(get_audio_model_path())
    return vision_path, scene_path, audio_path

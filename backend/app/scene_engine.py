from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

SHORT_SIDE = int(384 * 1.1)  # 422 — matches OpenFake eval_transform
CROP_SIZE = 384
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def _sigmoid(logits: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(logits, -60.0, 60.0)))


class SceneEngine:
    """Full-frame AI image & animation detector (ConvNeXt-Tiny FP32 ONNX)."""

    def __init__(self, onnx_path: str | Path):
        self.session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
        inputs = self.session.get_inputs()
        outputs = self.session.get_outputs()
        self.input_name = "pixel_values" if any(i.name == "pixel_values" for i in inputs) else inputs[0].name
        self.output_name = "logits" if any(o.name == "logits" for o in outputs) else outputs[0].name

    def _preprocess_bgr(self, bgr: np.ndarray) -> np.ndarray:
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        h, w, _ = rgb.shape
        if h <= 0 or w <= 0:
            raise ValueError("Invalid image dimensions.")
        if h < w:
            new_h = SHORT_SIDE
            new_w = max(CROP_SIZE, int(round(w * (SHORT_SIDE / h))))
        else:
            new_w = SHORT_SIDE
            new_h = max(CROP_SIZE, int(round(h * (SHORT_SIDE / w))))
        resized = cv2.resize(rgb, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
        y0 = (new_h - CROP_SIZE) // 2
        x0 = (new_w - CROP_SIZE) // 2
        crop = resized[y0 : y0 + CROP_SIZE, x0 : x0 + CROP_SIZE].astype(np.float32) / 255.0
        norm = (crop - MEAN) / STD
        return np.transpose(norm, (2, 0, 1))

    def _run_batches(self, tensors: list[np.ndarray], batch_size: int = 4) -> list[float]:
        probs: list[float] = []
        for i in range(0, len(tensors), batch_size):
            batch = np.stack(tensors[i : i + batch_size], axis=0).astype(np.float32)
            logits = self.session.run([self.output_name], {self.input_name: batch})[0].reshape(-1)
            probs.extend(_sigmoid(logits).tolist())
        return probs

    def analyze_image(self, image_path: str | Path, threshold: float = 0.5) -> dict:
        img = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError(f"Could not decode image: {Path(image_path).name}")
        tensor = self._preprocess_bgr(img)
        prob = round(float(self._run_batches([tensor], batch_size=1)[0]), 4)
        score_entry = [{"t": 0.0, "prob": prob}]
        return {
            "available": True,
            "scene_fake_prob": prob,
            "max_prob": prob,
            "frames_analyzed": 1,
            "frame_scores": score_entry,
            "flagged_scene_timestamps_sec": [0.0] if prob >= threshold else [],
            "scene_timeline": score_entry,
        }

    def analyze_frames(
        self,
        frame_paths: list[str | Path],
        fps: float = 2.0,
        max_frames: int = 16,
        batch_size: int = 4,
        threshold: float = 0.5,
    ) -> dict:
        if not frame_paths:
            return {
                "available": False,
                "scene_fake_prob": None,
                "max_prob": None,
                "frames_analyzed": 0,
                "flagged_scene_timestamps_sec": [],
                "scene_timeline": [],
            }

        total = len(frame_paths)
        if total > max_frames:
            indices = [int(i) for i in np.linspace(0, total - 1, max_frames, dtype=int)]
        else:
            indices = list(range(total))

        tensors: list[np.ndarray] = []
        timestamps: list[float] = []
        safe_fps = fps if fps > 0 else 2.0

        for idx in indices:
            img = cv2.imread(str(frame_paths[idx]), cv2.IMREAD_COLOR)
            if img is None:
                continue
            tensors.append(self._preprocess_bgr(img))
            timestamps.append(round(idx / safe_fps, 2))

        if not tensors:
            return {
                "available": False,
                "scene_fake_prob": None,
                "max_prob": None,
                "frames_analyzed": 0,
                "flagged_scene_timestamps_sec": [],
                "scene_timeline": [],
            }

        probs = self._run_batches(tensors, batch_size=batch_size)
        arr = np.array(probs, dtype=np.float32)

        # Mean of top 30% highest-scoring frames (or overall mean if < 4 frames)
        if len(arr) < 4:
            agg_prob = float(np.mean(arr))
        else:
            top_k = max(2, int(np.ceil(len(arr) * 0.30)))
            agg_prob = float(np.mean(np.sort(arr)[-top_k:]))

        timeline = [{"t": ts, "prob": round(float(p), 4)} for ts, p in zip(timestamps, probs)]
        flagged_sec = [item["t"] for item in timeline if item["prob"] >= threshold]

        return {
            "available": True,
            "scene_fake_prob": round(agg_prob, 4),
            "max_prob": round(float(np.max(arr)), 4),
            "frames_analyzed": len(probs),
            "flagged_scene_timestamps_sec": flagged_sec,
            "scene_timeline": timeline,
        }

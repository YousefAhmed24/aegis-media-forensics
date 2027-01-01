from pathlib import Path
import cv2
import mediapipe as mp
import numpy as np
import onnxruntime as ort

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

class VisionEngine:
    def __init__(self, onnx_path: Path):
        providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
        self.session = ort.InferenceSession(str(onnx_path), providers=providers)
        self.input_name = self.session.get_inputs()[0].name
        self.fd = mp.solutions.face_detection.FaceDetection(model_selection=0, min_detection_confidence=0.5)

    def _crop_face(self, bgr: np.ndarray) -> np.ndarray | None:
        h, w, _ = bgr.shape
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        res = self.fd.process(rgb)
        if not res.detections:
            return None
        box = res.detections[0].location_data.relative_bounding_box
        bw, bh = box.width * w, box.height * h
        cx, cy = (box.xmin * w) + bw / 2, (box.ymin * h) + bh / 2
        side = max(bw, bh) * 1.2
        x1, y1 = max(0, int(cx - side / 2)), max(0, int(cy - side / 2))
        x2, y2 = min(w, int(cx + side / 2)), min(h, int(cy + side / 2))
        if x2 <= x1 or y2 <= y1:
            return None
        crop = cv2.resize(rgb[y1:y2, x1:x2], (224, 224)).astype(np.float32) / 255.0
        crop = (crop - MEAN) / STD
        return np.transpose(crop, (2, 0, 1))

    def analyze(self, frames: list[tuple[float, Path]], batch_size: int = 32) -> dict:
        tensors, timestamps = [], []
        for ts, fp in frames:
            img = cv2.imread(str(fp))
            if img is None:
                continue
            t = self._crop_face(img)
            if t is not None:
                tensors.append(t)
                timestamps.append(ts)

        if not tensors:
            return {"available": False, "faces_detected": 0, "mean_prob": None, "timeline": []}

        probs = []
        for i in range(0, len(tensors), batch_size):
            batch = np.stack(tensors[i : i + batch_size], axis=0).astype(np.float32)
            logits = self.session.run(None, {self.input_name: batch})[0].reshape(-1)
            probs.extend((1.0 / (1.0 + np.exp(-logits))).tolist())

        timeline = [{"time_sec": ts, "fake_prob": round(p, 4)} for ts, p in zip(timestamps, probs)]
        return {
            "available": True,
            "faces_detected": len(probs),
            "mean_prob": round(float(np.mean(probs)), 4),
            "max_prob": round(float(np.max(probs)), 4),
            "timeline": timeline,
        }

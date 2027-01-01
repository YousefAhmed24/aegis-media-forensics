from pathlib import Path
import numpy as np
import onnxruntime as ort
import soundfile as sf

SR = 16000
WIN_LEN = 3 * SR      # 48,000 samples (3.0s)
HOP_LEN = int(1.5 * SR)

class AudioEngine:
    def __init__(self, onnx_path: Path):
        providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
        self.session = ort.InferenceSession(str(onnx_path), providers=providers)
        self.input_name = self.session.get_inputs()[0].name

    def analyze(self, wav_path: Path | None, batch_size: int = 8) -> dict:
        if wav_path is None or not wav_path.exists():
            return {"available": False, "windows": 0, "mean_prob": None, "timeline": []}

        wav, _ = sf.read(str(wav_path), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        if len(wav) == 0:
            return {"available": False, "windows": 0, "mean_prob": None, "timeline": []}

        starts = list(range(0, max(1, len(wav) - WIN_LEN + 1), HOP_LEN))
        windows, spans = [], []
        for st in starts:
            seg = wav[st : st + WIN_LEN]
            if len(seg) < WIN_LEN:
                seg = np.pad(seg, (0, WIN_LEN - len(seg)))
            seg = ((seg - seg.mean()) / (seg.std() + 1e-6)).astype(np.float32)
            windows.append(seg)
            spans.append((round(st / SR, 2), round((st + WIN_LEN) / SR, 2)))

        probs = []
        for i in range(0, len(windows), batch_size):
            batch = np.stack(windows[i : i + batch_size], axis=0)
            logits = self.session.run(None, {self.input_name: batch})[0].reshape(-1)
            probs.extend((1.0 / (1.0 + np.exp(-logits))).tolist())

        timeline = [
            {"start_sec": s, "end_sec": e, "fake_prob": round(p, 4)}
            for (s, e), p in zip(spans, probs)
        ]
        return {
            "available": True,
            "windows": len(probs),
            "mean_prob": round(float(np.mean(probs)), 4),
            "max_prob": round(float(np.max(probs)), 4),
            "timeline": timeline,
        }

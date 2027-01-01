import subprocess
from pathlib import Path

def demux_media(input_path: Path, work_dir: Path, fps: float = 2.0) -> tuple[list[tuple[float, Path]], Path | None]:
    """Extracts video frames at `fps` and a 16 kHz mono WAV track into `work_dir`."""
    frames_dir = work_dir / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)

    # Extract video frames (silently skips if audio-only file)
    try:
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error", "-i", str(input_path),
                "-vf", f"fps={fps}", "-q:v", "2", str(frames_dir / "frame_%05d.jpg"),
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(
            "ffmpeg is not installed or not on PATH. Install ffmpeg (see HOW_TO_RUN.md) to analyze video or audio files."
        ) from exc
    frame_paths = sorted(frames_dir.glob("frame_*.jpg"))
    timestamped_frames = [(round(i / fps, 2), fp) for i, fp in enumerate(frame_paths)]

    # Extract 16 kHz mono PCM WAV (silently skips if video has no audio track)
    wav_path = work_dir / "audio_16k.wav"
    res = subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error", "-i", str(input_path),
            "-vn", "-ac", "1", "-ar", "16000", "-acodec", "pcm_s16le", str(wav_path),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    audio_out = wav_path if (res.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 1024) else None
    return timestamped_frames, audio_out

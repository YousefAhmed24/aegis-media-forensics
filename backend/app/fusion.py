def fuse_results(
    vision: dict | None,
    audio: dict | None,
    scene: dict | None = None,
    threshold: float = 0.5,
) -> dict:
    v_avail = bool(vision and vision.get("available") and vision.get("mean_prob") is not None)
    s_avail = bool(scene and scene.get("scene_fake_prob") is not None)
    a_avail = bool(audio and audio.get("available") and audio.get("mean_prob") is not None)

    vision_fake_prob = vision["mean_prob"] if v_avail else None
    scene_fake_prob = scene["scene_fake_prob"] if s_avail else None
    audio_fake_prob = audio["mean_prob"] if a_avail else None

    face_fake = vision_fake_prob is not None and vision_fake_prob >= threshold
    scene_fake = scene_fake_prob is not None and scene_fake_prob >= threshold
    visual_fake = face_fake or scene_fake
    audio_fake = audio_fake_prob is not None and audio_fake_prob >= threshold

    if vision_fake_prob is None and scene_fake_prob is None and audio_fake_prob is None:
        verdict = "UNANALYZABLE"
    elif visual_fake and audio_fake:
        verdict = "FULL_SYNTHETIC"
    elif visual_fake:
        verdict = "VISUAL_MANIPULATION"
    elif audio_fake:
        verdict = "AUDIO_SPOOF"
    else:
        verdict = "AUTHENTIC"

    v_timeline = vision.get("timeline", []) if vision else []
    s_timeline = scene.get("scene_timeline", []) if scene else []
    a_timeline = audio.get("timeline", []) if audio else []

    flagged_visual_sec = [x["time_sec"] for x in v_timeline if x["fake_prob"] >= threshold]
    flagged_scene_sec = (
        list(scene["flagged_scene_timestamps_sec"])
        if (scene and "flagged_scene_timestamps_sec" in scene)
        else [x["t"] for x in s_timeline if x["prob"] >= threshold]
    )
    flagged_audio_spans = [
        [x["start_sec"], x["end_sec"]] for x in a_timeline if x["fake_prob"] >= threshold
    ]

    return {
        "verdict": verdict,
        "threshold": threshold,
        "vision_fake_prob": vision_fake_prob,
        "scene_fake_prob": scene_fake_prob,
        "audio_fake_prob": audio_fake_prob,
        "flagged_visual_timestamps_sec": flagged_visual_sec,
        "flagged_scene_timestamps_sec": flagged_scene_sec,
        "flagged_audio_spans_sec": flagged_audio_spans,
        "scene_timeline": s_timeline,
    }

def fuse_results(vision: dict, audio: dict, threshold: float = 0.5) -> dict:
    v_avail, a_avail = vision["available"], audio["available"]
    v_fake = v_avail and (vision["mean_prob"] >= threshold)
    a_fake = a_avail and (audio["mean_prob"] >= threshold)

    if v_avail and a_avail:
        if v_fake and a_fake:
            verdict = "FULL_SYNTHETIC"
        elif v_fake:
            verdict = "VISUAL_MANIPULATION"
        elif a_fake:
            verdict = "AUDIO_SPOOF"
        else:
            verdict = "AUTHENTIC"
    elif v_avail:
        verdict = "VISUAL_MANIPULATION" if v_fake else "AUTHENTIC"
    elif a_avail:
        verdict = "AUDIO_SPOOF" if a_fake else "AUTHENTIC"
    else:
        verdict = "UNANALYZABLE"

    flagged_visual_sec = [x["time_sec"] for x in vision["timeline"] if x["fake_prob"] >= threshold]
    flagged_audio_spans = [
        [x["start_sec"], x["end_sec"]] for x in audio["timeline"] if x["fake_prob"] >= threshold
    ]

    return {
        "verdict": verdict,
        "threshold": threshold,
        "vision_fake_prob": vision["mean_prob"],
        "audio_fake_prob": audio["mean_prob"],
        "flagged_visual_timestamps_sec": flagged_visual_sec,
        "flagged_audio_spans_sec": flagged_audio_spans,
    }

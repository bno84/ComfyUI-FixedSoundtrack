"""MiniMax H3: plan one clip that is synced to a section of the song and loops around it.

The section is picked in the node's waveform widget (web/loop_window.js). Snapping happens there, while
dragging the end; the stored start and end are used as they are. snap, beats_per_bar and bpm are inputs so the
widget can read them, a linked bpm included.
"""

import math

FPS = 24
MAX_FRAMES = 3600
SNAP = ("off", "beat", "bar")


def h3_length(frames):
    """Smallest H3 clip length on its 17k + 5 frame grid with at least `frames` frames."""
    return 5 + max(0, math.ceil((frames - 5) / 17)) * 17


def song_seconds(audio):
    return audio["waveform"].shape[-1] / audio["sample_rate"]


class H3LoopWindow:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "audio": ("AUDIO", {"tooltip": "The whole song. The waveform above picks the section in it."}),
            "loop_start_seconds": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 100000.0, "step": 0.001,
                                             "tooltip": "Start of the synced section. Never snapped. "
                                                        "Rounded to the 24 fps frame grid."}),
            "loop_end_seconds": ("FLOAT", {"default": 5.0, "min": 0.0, "max": 100000.0, "step": 0.001,
                                           "tooltip": "End of the synced section: the loop repeats every "
                                                      "end - start seconds, rounded to whole frames."}),
            "snap": (list(SNAP), {"default": "bar",
                                  "tooltip": "Dragging the end in the waveform steps it by whole beats or bars "
                                             "after the start. Needs bpm. Turn off for final tuning by ear."}),
            "beats_per_bar": ("INT", {"default": 4, "min": 1, "max": 32, "tooltip": "For snap bar."}),
            "closing_offset_frames": ("INT", {"default": 0, "min": 0, "max": 3600,
                                              "tooltip": "Place the closing guide this many frames after the loop's "
                                                         "cut instead of on it, so the clip does not hold the pose "
                                                         "at the cut. The extra frames are generated and dropped."}),
        }, "optional": {
            "bpm": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1000.0, "step": 0.01,
                              "tooltip": "Tempo for snapping in the waveform, e.g. from Embed YuE2 Kit song. "
                                         "A linked bpm reaches the waveform when this node runs."}),
        }}

    RETURN_TYPES = ("INT", "INT", "INT", "FLOAT", "STRING", "INT")
    RETURN_NAMES = ("length", "loop_frames", "anchor_frame", "source_offset_seconds", "report", "closing_frame")
    OUTPUT_TOOLTIPS = (
        "Frames to generate, on H3's 17k + 5 grid: the H3 latent or Ref2VA length.",
        "Loop period in frames: the loop cuts here, dropping this frame and every frame after.",
        "Song frame where the loop's first frame plays, for Fixed Soundtrack Loop.",
        "anchor_frame in seconds, for H3 Audio Timeline Slice.",
        "The plan, one value per line.",
        "frame_idx for the closing guide: loop_frames + closing_offset_frames.",
    )
    FUNCTION = "run"
    # An output node, so the selection toolbox's run button can run it alone to load the waveform and bpm.
    OUTPUT_NODE = True
    CATEGORY = "video/H3"
    DESCRIPTION = ("Plan one H3 clip that is synced to a section of the song and repeats before and after it. "
                   "Pick the section in the waveform and audition the loop. Guide the same image at frame 0 and "
                   "at closing_frame so the clip closes on itself.")

    def run(self, audio, loop_start_seconds, loop_end_seconds, snap, beats_per_bar, closing_offset_frames,
            bpm=0.0):
        if snap not in SNAP:
            raise ValueError(f"snap must be one of {', '.join(SNAP)}")
        result = self.plan(loop_start_seconds, loop_end_seconds, closing_offset_frames, song_seconds(audio))
        from comfy_api.latest import ui
        preview = ui.PreviewAudio(audio).values[0]
        info = {"audio": dict(preview), "bpm": bpm or 0.0, "seconds": song_seconds(audio)}
        return {"ui": {"loop_window": [info]}, "result": result}

    def plan(self, loop_start_seconds, loop_end_seconds, closing_offset_frames=0, song=None):
        start, end = loop_start_seconds, loop_end_seconds
        if not all(math.isfinite(value) for value in (start, end)):
            raise ValueError("loop_start_seconds and loop_end_seconds must be finite")
        if start < 0 or closing_offset_frames < 0:
            raise ValueError("loop_start_seconds and closing_offset_frames must be nonnegative")
        if end <= start:
            raise ValueError("loop_end_seconds must be after loop_start_seconds")
        if song is not None and end > song:
            raise ValueError(f"The section ends at {end:.3f} s, after the song ({song:.3f} s)")
        anchor = round(start * FPS)
        period = round((end - start) * FPS)
        if period < 2:
            raise ValueError("The loop must last at least 2 frames")
        closing = period + closing_offset_frames
        length = h3_length(closing + 1)
        if length > MAX_FRAMES:
            raise ValueError(f"A closing guide at frame {closing} needs a {length} frame clip; "
                             f"H3 allows at most {MAX_FRAMES}")
        lines = [
            f"section  {start:.3f}–{end:.3f} s ({end - start:.3f} s)",
            f"loop     frames {anchor}–{anchor + period - 1} ({period} frames, {period / FPS:.3f} s)",
            f"rounding {(period / FPS - (end - start)) * 1000:+.1f} ms per repeat",
            f"clip     {length} frames, guides at 0 and {closing}, frames {period}–{length - 1} dropped",
        ]
        if not 124 <= length <= 362:
            lines.append("clip     outside H3's trained 124–362 frames")
        return (length, period, anchor, anchor / FPS, "\n".join(lines), closing)

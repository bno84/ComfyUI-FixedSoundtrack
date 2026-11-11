"""Loop planning and tiling, checked against core H3 latents and the audio slice.

Needs ComfyUI on PYTHONPATH.
"""

import importlib.util
from pathlib import Path
import sys
import unittest

import torch
import comfy.options

# Select ComfyUI's CPU mode before model management probes for a GPU.
comfy.options.enable_args_parsing()
_argv, sys.argv = sys.argv, [sys.argv[0], "--cpu"]
import comfy.cli_args  # noqa: E402,F401
sys.argv = _argv

from comfy_extras.nodes_minimax_h3 import EmptyMiniMaxH3LatentAV  # noqa: E402


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


PACK = Path(__file__).resolve().parent.parent
h3_loop = load("fixedsoundtrack_h3_loop", PACK / "h3_loop.py")
loop = load("fixedsoundtrack_loop", PACK / "loop.py")
h3_audio = load("fixedsoundtrack_h3_audio_for_loop", PACK / "h3_audio.py")


def plan(start, end, offset=0, song=None):
    return h3_loop.H3LoopWindow().plan(start, end, offset, song)


class LoopWindowTests(unittest.TestCase):
    def test_length_is_on_the_h3_grid_and_holds_the_closing_frame(self):
        for start, end in [(12, 17), (0, 0.2), (3.3, 8.45), (1, 16)]:
            length, period, anchor, offset, _, closing = plan(start, end)
            self.assertEqual(period, round((end - start) * 24))
            self.assertEqual(anchor, round(start * 24))
            self.assertEqual(closing, period)
            self.assertAlmostEqual(offset, anchor / 24)
            self.assertEqual(length % 17, 5)
            self.assertGreater(length, period)
            self.assertLessEqual(length - 17, period)
            latent = EmptyMiniMaxH3LatentAV.execute(64, 64, length).result[0]
            video = latent["samples"].tensors[0]
            self.assertEqual((video.shape[2] - 2) // 5 * 17 + 5, length)

    def test_stored_values_are_used_as_they_are_whatever_the_snap_settings(self):
        audio = {"waveform": torch.zeros(1, 2, 30 * 100), "sample_rate": 100}
        for snap, bpm in [("bar", 120), ("beat", 120), ("off", 120), ("bar", 0)]:
            result = h3_loop.H3LoopWindow().run(audio, 12.3, 17.0, snap, 4, 0, bpm=bpm)["result"]
            self.assertEqual(result[1], round(4.7 * 24))

    def test_report_is_values_only(self):
        report = plan(10, 17.5, offset=20)[4]
        keys = [line.split()[0] for line in report.splitlines()]
        self.assertEqual(keys, ["section", "loop", "rounding", "clip"])
        self.assertIn("+0.0 ms per repeat", report)
        self.assertIn("-13.3 ms per repeat", plan(10, 17.68)[4])     # 184.32 frames → 184

    def test_closing_offset_moves_the_guide_past_the_cut(self):
        length, period, anchor, _, report, closing = plan(12, 17, offset=20)
        self.assertEqual((period, anchor, closing, length), (120, 288, 140, 141))
        self.assertIn("guides at 0 and 140", report)
        self.assertIn("frames 120–140 dropped", report)
        with self.assertRaisesRegex(ValueError, "at most"):
            plan(0, 149, offset=50)   # 3576 + 50 frames

    def test_rejects_bad_windows_and_sections_past_the_song(self):
        for args in [(5, 5), (5, 4), (-1, 2), (0, float("nan")), (0, 0.05)]:
            with self.assertRaises(ValueError):
                plan(*args)
        with self.assertRaisesRegex(ValueError, "at most"):
            plan(0, 151)
        with self.assertRaisesRegex(ValueError, "after the song"):
            plan(28, 31, song=30.0)
        with self.assertRaisesRegex(ValueError, "snap"):
            h3_loop.H3LoopWindow().run({"waveform": torch.zeros(1, 2, 3000), "sample_rate": 100},
                                       1, 2, "bars", 4, 0)

    def test_run_previews_the_song_and_bpm_for_the_widget(self):
        audio = {"waveform": torch.zeros(1, 2, 30 * 100), "sample_rate": 100}
        out = h3_loop.H3LoopWindow().run(audio, 12, 17, "bar", 4, 0, bpm=120)
        info = out["ui"]["loop_window"][0]
        self.assertEqual(info["bpm"], 120)
        self.assertEqual(info["audio"]["type"], "temp")
        self.assertTrue(info["audio"]["filename"].endswith(".flac"))
        self.assertEqual(out["result"][1], 120)

    def test_offset_feeds_the_audio_slice(self):
        length, _, _, offset, _, _ = plan(12, 17)
        latent = EmptyMiniMaxH3LatentAV.execute(64, 64, length).result[0]
        master = torch.arange(2000, dtype=torch.float32).view(1, 1, 1, -1).expand(1, 32, 2, -1)
        audio, _ = h3_audio.H3AudioTimelineSlice().slice_audio({"samples": master}, latent, 0, 0, offset)
        self.assertEqual(audio["samples"].shape[-1], latent["samples"].tensors[1].shape[-1])
        self.assertEqual(audio["samples"][0, 0, 0, 0].item(), 480)   # 12 s at 40 Hz


def clip(frames, fps=24):
    """A tensor VIDEO whose frame i has value i."""
    from fractions import Fraction
    from comfy_api.latest import InputImpl, Types
    images = torch.arange(frames, dtype=torch.float32).view(frames, 1, 1, 1).expand(frames, 2, 2, 3)
    return InputImpl.VideoFromComponents(Types.VideoComponents(images=images, frame_rate=Fraction(fps)))


class LoopTests(unittest.TestCase):
    def song(self, seconds, rate=100):
        return {"waveform": torch.ones(1, 2, round(seconds * rate)), "sample_rate": rate}

    def test_anchor_frame_plays_clip_frame_zero_and_the_closing_frame_is_dropped(self):
        video, report = loop.FixedSoundtrackLoop().loop(clip(11), self.song(30 / 24), 10, 12)
        components = video.get_components()
        values = components.images[:, 0, 0, 0].tolist()
        self.assertEqual(len(values), 30)
        self.assertEqual(values[12:22], list(range(10)))
        self.assertEqual(values[:12], [8, 9, *range(10)])
        self.assertEqual(values[22:], list(range(8)))
        self.assertNotIn(10.0, values)
        self.assertEqual(components.audio["waveform"].shape[-1], 125)
        self.assertEqual(components.frame_rate, 24)
        self.assertIn("from song frame 12", report)

    def test_the_clip_frame_rate_sets_the_length(self):
        video, _ = loop.FixedSoundtrackLoop().loop(clip(4, fps=30), self.song(1.0, rate=48000), 4, 0)
        components = video.get_components()
        self.assertEqual(components.images.shape[0], 30)
        self.assertEqual(components.frame_rate, 30)

    def test_audio_is_cut_or_padded_to_whole_frames(self):
        video, _ = loop.FixedSoundtrackLoop().loop(clip(4), self.song(1.01, rate=48000), 4, 0)
        components = video.get_components()
        self.assertEqual(components.images.shape[0], 24)
        self.assertEqual(components.audio["waveform"].shape[-1], 48000)
        video, _ = loop.FixedSoundtrackLoop().loop(clip(4), self.song(0.99, rate=48000), 4, 0)
        waveform = video.get_components().audio["waveform"]
        self.assertEqual(waveform.shape[-1], 48000)
        self.assertEqual(waveform[..., -1].abs().sum().item(), 0)

    def test_rejects_short_clips_and_late_anchors(self):
        node = loop.FixedSoundtrackLoop()
        with self.assertRaisesRegex(ValueError, "loop needs"):
            node.loop(clip(4), self.song(1), 5, 0)
        with self.assertRaisesRegex(ValueError, "anchor_frame"):
            node.loop(clip(4), self.song(1), 4, 24)


if __name__ == "__main__":
    unittest.main()

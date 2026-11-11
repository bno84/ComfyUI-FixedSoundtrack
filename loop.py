"""Repeat one clip over a whole song, with a chosen clip frame at a chosen song frame."""

import math

import torch


class FixedSoundtrackLoop:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO", {"tooltip": "The clip, e.g. a saver's video passthrough so it is saved first. "
                                           "Its frame rate is kept; its audio is replaced by the song. "
                                           "Frames from loop_frames on are dropped."}),
            "audio": ("AUDIO", {"tooltip": "The whole song; it sets the output length."}),
            "loop_frames": ("INT", {"default": 120, "min": 1, "max": 1000000,
                                    "tooltip": "Loop period in frames, from H3 Loop Window."}),
            "anchor_frame": ("INT", {"default": 0, "min": 0, "max": 100000000,
                                     "tooltip": "Song frame where the clip's first frame plays, from H3 Loop Window."}),
        }}

    RETURN_TYPES = ("VIDEO", "STRING")
    RETURN_NAMES = ("video", "report")
    OUTPUT_TOOLTIPS = (
        "The looped clip for the whole song, with the song as its soundtrack. Its frames are held in memory.",
        "The assembly, one value per line.",
    )
    FUNCTION = "loop"
    CATEGORY = "video"
    DESCRIPTION = ("Repeat one clip before and after its synced section to fill the whole song. Frame i of the "
                   "output is clip frame (i - anchor_frame) mod loop_frames.")

    def loop(self, video, audio, loop_frames, anchor_frame):
        from comfy_api.latest import InputImpl, Types
        components = video.get_components()
        images, rate = components.images, components.frame_rate
        if images.ndim != 4:
            raise ValueError("The video has no frames")
        if images.shape[0] < loop_frames:
            raise ValueError(f"The clip has {images.shape[0]} frames; the loop needs {loop_frames}")
        fps = float(rate)
        waveform, sample_rate = audio["waveform"], audio["sample_rate"]
        total = round(waveform.shape[-1] / sample_rate * fps)
        if total < 1:
            raise ValueError("The song is shorter than one frame")
        if anchor_frame >= total:
            raise ValueError(f"anchor_frame {anchor_frame} is past the song's last frame ({total - 1})")
        index = torch.remainder(torch.arange(total) - anchor_frame, loop_frames)
        frames = images.index_select(0, index.to(images.device))
        samples = round(total / fps * sample_rate)
        waveform = waveform[..., :samples]
        if waveform.shape[-1] < samples:
            waveform = torch.nn.functional.pad(waveform, (0, samples - waveform.shape[-1]))
        song = {"waveform": waveform.contiguous(), "sample_rate": sample_rate}
        before = math.ceil(anchor_frame / loop_frames)
        after = max((total - anchor_frame) / loop_frames - 1, 0)
        size = frames.numel() * frames.element_size() / 2 ** 30
        report = "\n".join([
            f"song     {total} frames ({total / fps:.3f} s at {fps:g} fps)",
            f"loop     {loop_frames} frames from song frame {anchor_frame}",
            f"repeats  {before} before, {after:.2f} after",
            f"memory   {size:.2f} GiB",
        ])
        looped = InputImpl.VideoFromComponents(
            Types.VideoComponents(images=frames, frame_rate=rate, audio=song),
            bit_depth=getattr(video, "get_bit_depth", lambda: 8)(),
            color_space=getattr(video, "get_color_space", lambda: "sRGB")(),
        )
        return (looped, report)

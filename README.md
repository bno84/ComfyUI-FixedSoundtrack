<!--
Describe the pack as it is now: key features, usage and caveats.
This is not a changelog. Replace outdated text instead of appending to it.
-->

# Fixed Soundtrack for ComfyUI

Generate continuous, multi-clip MiniMax H3 video over a song you already have.
The song is encoded once and held fixed during sampling; the original audio
is used as the final soundtrack.

## Install

- **ComfyUI-Manager:** search for _Fixed Soundtrack_ (`comfyui-fixedsoundtrack`).
- **comfy-cli:** `comfy node install comfyui-fixedsoundtrack`.

Requires ComfyUI **0.38.0+**,
[Video Finish](https://github.com/bno84/ComfyUI-VideoFinish) (`comfyui-videofinish`) for saving, and
[ComfyUI-Minimax-H3-Continuation](https://github.com/ttulttul/ComfyUI-Minimax-H3-Continuation)
**0.6.3+**. Install the continuation pack from Git or choose _nightly_ in
ComfyUI-Manager ([Registry version issue](https://github.com/ttulttul/ComfyUI-Minimax-H3-Continuation/issues/3)).
Tested at `e1768d5`.

## Template: H3 Ref2VA, three clips

Open **FixedSoundtrack - H3 Ref2VA 3 clips** under **ComfyUI-FixedSoundtrack**
in the template browser. Load your song and reference images, then write each
clip's prompt.

- Clips continue the previous latent, with one final video decode.
- Each clip accepts two reference images and an optional third. References
  can be shared across clips.
- Clip N uses `seed + N − 1` from the shared seed.
- `use_original_soundtrack` defaults on. Turn it off to use the decoded audio
  latent instead of the trimmed source song.

## H3 Audio Timeline Slice

Slices the encoded song on a continuous timeline and carries the previous
clip's audio tail through the hidden overlap. It validates timing without
encoding or sampling. Follow it with **Set Latent Noise Mask** (zero) and
**LTXV Concat AV Latent**, as shown in the template.

## Looping one synced clip

Generate one clip that is synced to a section of the song, and repeat it
before and after that section to fill the song. For example, in a 30 s song
synced at 12–17 s, the clip plays from 2 s into it at 0 s and is back at its
first frame at 12 s.

1. **H3 Loop Window**: connect the song and drag the section's start and end
   on its waveform. The start never snaps. With `snap` on and a `bpm`, e.g. the
   tempo from Embed YuE2 Kit song, dragging the end, or its buttons, steps it by
   whole beats or bars after the start. The tempo only approximates generated
   audio, so turn `snap` off to fine-tune the end by ear with the millisecond
   buttons. The node uses the stored start and end as they are.
   - Click the waveform to place the cursor; **▶ Song** plays from it. **Start
     here** and **End here** set the start or end where the song is playing,
     or at the cursor when stopped. Position the section by ear, then refine it.
   - **▶ Loop** plays the section repeating exactly as the video repeats it,
     rounded to whole frames. **▶ Seam** starts 2 s before the cut. Edits apply
     on the next pass.
   - Scroll to zoom, drag the background to pan, double-click to fit the
     section. **All** shows the whole song.
   - A `bpm` linked from Embed YuE2 Kit song is read from its stored score.
     Other linked values reach the waveform when the node runs. It is an
     output node, so selecting it and pressing ▶ in its toolbox runs only it
     and the song. Playback stops when a run starts.
2. Generate `length` frames, with `source_offset_seconds` into
   **H3 Audio Timeline Slice** (start frame 0, no overlap).
3. Chain two **Add Guide for MiniMax H3** nodes with the same image, at
   `frame_idx` 0 and `closing_frame`, so the clip ends where it starts. Use that
   image as the only Ref2VA reference too. In a clip this short, extra
   references compete with the guides.
   `closing_frame` is `loop_frames` plus `closing_offset_frames` (default 0). If
   the clip freezes in the pose before the cut, an offset lets it keep moving
   towards the pose through the cut instead.
4. Save the decoded clip, e.g. with Create Video and **Save Video
   (VideoFinish)**, to check its seam.
5. **Fixed Soundtrack Loop**: connect the saver's `video` passthrough, the whole
   song, `loop_frames` and `anchor_frame`. Taking the clip through the saver
   makes the clip save run before the long loop branch. The clip's frame rate
   is kept and the song becomes the soundtrack. Output frame *i* is clip frame
   (*i* − `anchor_frame`) mod `loop_frames`. Frame `loop_frames` and every frame
   after it are dropped, so the seam does not repeat a frame. Save its `video`.

Outside the section the motion follows other parts of the song. This suits
dancing, pulsing or camera moves, not lip sync. The looped frames for the
whole song are held in memory: about 4.6 MB per frame at 704×544, or 3.3 GB
for 30 s.

## Saving

The template saves with **Save Video (VideoFinish)** from
[Video Finish](https://github.com/bno84/ComfyUI-VideoFinish): H.265 CRF 18 and
Opus 128 kbit/s in MP4. Choose FLAC for lossless 24-bit audio, e.g. for a
working copy. To upscale or interpolate the result, connect the saver's
`video` output to Video Finish's **process and save** node, as its README
shows.

Version 0.2.0 removed **Save Video (Fixed Soundtrack)**
(`FixedSoundtrackSaveVideo`); its encoder moved to Video Finish. In a workflow
from 0.1.0, replace that node with Save Video (VideoFinish). The settings
carry over, and the new node adds `suffix` and `preset` widgets.

## Development

With ComfyUI on `PYTHONPATH` and the continuation pack beside this pack in
`custom_nodes/` (or at `H3_CONTINUATION_PATH`):

```bash
PYTHONPATH=/path/to/ComfyUI python -m unittest discover -s tests -v
```

Edit workflows directly in ComfyUI and commit the exported JSON to
`example_workflows/`.

"""Fixed Soundtrack: generate video over audio you already have."""

from .h3_audio import H3AudioTimelineSlice
from .h3_loop import H3LoopWindow
from .loop import FixedSoundtrackLoop

# The H3 Loop Window waveform widget.
WEB_DIRECTORY = "./web"

# Node IDs are stable; saved workflows refer to them. Model-specific nodes
# carry their model's prefix, model-independent ones the pack's.
NODE_CLASS_MAPPINGS = {
    "H3AudioTimelineSlice": H3AudioTimelineSlice,
    "H3LoopWindow": H3LoopWindow,
    "FixedSoundtrackLoop": FixedSoundtrackLoop,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "H3AudioTimelineSlice": "H3 Audio Timeline Slice",
    "H3LoopWindow": "H3 Loop Window",
    "FixedSoundtrackLoop": "Fixed Soundtrack Loop",
}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

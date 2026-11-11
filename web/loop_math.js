// Loop window math shared by the waveform widget and its tests. Mirrors h3_loop.py: the start never snaps,
// the end snaps to whole beats or bars after it, and both are rounded to H3's 24 fps frames like Python does.

export const FPS = 24;
export const MIN_FRAMES = 2;

// Python's round(): halves go to the even neighbour.
export function roundHalfEven(x) {
  const floor = Math.floor(x);
  const fraction = x - floor;
  if (Math.abs(fraction - 0.5) > 1e-9) return Math.round(x);
  return floor % 2 === 0 ? floor : floor + 1;
}

// Seconds per snap step, or null when not snapping.
export function snapUnit(snap, bpm, beatsPerBar) {
  if (snap === "off" || !(bpm > 0)) return null;
  return (60 / bpm) * (snap === "bar" ? beatsPerBar : 1);
}

// The end at a whole number of steps after the start, at least one.
export function snappedEnd(start, end, unit) {
  if (unit == null) return end;
  return start + Math.max(1, Math.floor((end - start) / unit + 0.5)) * unit;
}

// What actually loops: the anchor and period in whole frames, and their times.
export function framePlan(start, end, closingOffsetFrames = 0) {
  const anchor = roundHalfEven(start * FPS);
  const period = roundHalfEven((end - start) * FPS);
  return {
    anchor, period,
    loopStart: anchor / FPS,
    loopEnd: (anchor + period) / FPS,
    closing: (anchor + period + closingOffsetFrames) / FPS,
  };
}

// Quarter notes per minute from an ABC score's first Q: field, like YuE2-Kit's tempo(): "Q:3/8=60" is 90.
export function abcTempo(abc) {
  const field = /^Q:(.*)$/m.exec(String(abc ?? ""));
  const match = field && /(?:(\d+)\/(\d+)\s*=\s*)?(\d+(?:\.\d+)?)/.exec(field[1]);
  if (!match) return null;
  const beat = match[1] ? Number(match[1]) / Number(match[2]) : 1 / 4;
  return Number(match[3]) * beat * 4;
}

// A file choice such as "song.flac", "sub/song.flac" or "song.flac [output]" as /view parameters.
export function parseFileValue(value, type = "input") {
  const match = /^(.*?)(?: \[(input|output|temp)\])?$/.exec(String(value).trim());
  const path = match[1];
  const cut = path.lastIndexOf("/");
  return {
    filename: cut >= 0 ? path.slice(cut + 1) : path,
    subfolder: cut >= 0 ? path.slice(0, cut) : "",
    type: match[2] ?? type,
  };
}

// Readable time with milliseconds: 75.042 → "1:15.042".
export function clock(seconds) {
  const sign = seconds < 0 ? "-" : "";
  const total = Math.abs(seconds);
  const minutes = Math.floor(total / 60);
  return `${sign}${minutes}:${(total - minutes * 60).toFixed(3).padStart(6, "0")}`;
}

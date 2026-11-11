// H3 Loop Window: pick the synced section on the song's waveform and audition the loop.
//
// Click the waveform to place the cursor, play the song from it, and set the start or end at the playhead to
// position the section by ear. Drag the start (never snaps) and the end. While snap is on and a bpm is known, dragging the end or its buttons
// step it by whole beats or bars after the start; the stored values are used as they are. Turn snap off to
// fine-tune the end by ear with the millisecond buttons. Playback loops exactly what the video repeats:
// frame-rounded start and period.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
  FPS, MIN_FRAMES, abcTempo, clock, framePlan, parseFileValue, snapUnit, snappedEnd,
} from "./loop_math.js";

const NODE = "H3LoopWindow";
const HEIGHT = 280;
const HIT = 7;          // marker grab distance, CSS pixels
const SEAM_LEAD = 2;    // seconds played before the seam
const COLORS = {
  background: "#1b1d22", wave: "#7d8a9c", waveSelected: "#c9d4e4", selection: "#3b5b8a55",
  start: "#4caf7a", end: "#e0913a", closing: "#e0913a", axis: "#ffffff99", playhead: "#ffffff", cursor: "#ffffffaa",
};

function styles() {
  if (document.getElementById("fs-loop-style")) return;
  const style = document.createElement("style");
  style.id = "fs-loop-style";
  style.textContent = `
.fs-loop {box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;gap:4px;padding:2px 6px;
  color:var(--input-text,#ddd);font:12px/1.4 sans-serif;}
.fs-loop .row {display:flex;gap:4px;align-items:center;flex-wrap:wrap;}
.fs-loop button {background:var(--comfy-input-bg,#2a2a2a);color:inherit;border:1px solid #ffffff22;border-radius:4px;
  padding:1px 7px;font:inherit;cursor:pointer;}
.fs-loop button:hover {border-color:#ffffff66;}
.fs-loop button.on {border-color:${COLORS.end};}
.fs-loop canvas {width:100%;flex:1;min-height:90px;border-radius:4px;cursor:crosshair;touch-action:none;}
.fs-loop .label {opacity:.7;}
.fs-loop .nudge-label {width:3em;}
.fs-loop .readout {font-variant-numeric:tabular-nums;white-space:pre;}
.fs-loop .status {opacity:.75;}
.fs-loop .spacer {flex:1;}
`;
  document.head.append(style);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, title, onClick) {
  const node = element("button", undefined, text);
  node.title = title;
  node.addEventListener("click", (event) => { event.stopPropagation(); onClick(); });
  return node;
}

const viewUrl = (file) => api.apiURL(`/view?${new URLSearchParams(file)}`);

class LoopPicker {
  constructor(node) {
    this.node = node;
    this.view = null;            // [t0, t1] seconds shown
    this.buffer = null;          // decoded song
    this.url = null;
    this.loading = null;
    this.play = null;
    this.cursor = null;          // seconds; where ▶ Song starts
    this.key = null;

    this.root = element("div", "fs-loop");
    const transport = element("div", "row");
    this.loopButton = button("▶ Loop", "Play the section on repeat, exactly as the video repeats it", () => this.toggle("loop"));
    this.seamButton = button("▶ Seam", `Play the last ${SEAM_LEAD} s of the section into its start, on repeat`, () => this.toggle("seam"));
    this.songButton = button("▶ Song", "Play the song from the cursor (click the waveform to place it)", () => this.toggle("song"));
    transport.append(this.songButton, this.loopButton, this.seamButton,
      button("Start here", "Set the start at the playhead, or at the cursor when stopped", () => this.markAt("start")),
      button("End here", "Set the end at the playhead, or at the cursor when stopped; snaps when snap is on",
        () => this.markAt("end")),
      element("span", "spacer"),
      button("Fit", "Zoom to the section", () => this.fit()), button("All", "Show the whole song", () => this.all()));

    this.canvas = element("canvas");
    this.readout = element("div", "readout");

    const startRow = element("div", "row");
    startRow.append(element("span", "label nudge-label", "start"),
      ...[["−10 ms", -0.01], ["−1 ms", -0.001], ["+1 ms", 0.001], ["+10 ms", 0.01]].map(([text, amount]) =>
        button(text, `start ${text}`, () => this.nudge("start", amount))));
    const endRow = element("div", "row");
    this.endNudges = element("span", "row");
    endRow.append(element("span", "label nudge-label", "end"), this.endNudges);
    this.status = element("div", "status");
    this.root.append(transport, this.canvas, this.readout, startRow, endRow, this.status);

    this.canvas.addEventListener("pointerdown", (event) => this.pointerDown(event));
    this.canvas.addEventListener("pointermove", (event) => this.pointerMove(event));
    this.canvas.addEventListener("pointerup", (event) => this.pointerUp(event));
    this.canvas.addEventListener("pointercancel", () => this.endDrag());
    this.canvas.addEventListener("lostpointercapture", () => this.endDrag());
    this.canvas.addEventListener("wheel", (event) => this.wheel(event), { passive: false });
    this.canvas.addEventListener("dblclick", (event) => { event.stopPropagation(); this.fit(); });

    this.widget = node.addDOMWidget("loop_picker", "loop_picker", this.root, {
      serialize: false, hideInPanel: true, hideOnZoom: false, getMinHeight: () => HEIGHT,
    });
    this.widget.serialize = false;
    this.timer = setInterval(() => { if (this.root.isConnected) this.update(); }, 200);
    // Fall silent when a run starts, so generation does not play over the song.
    this.onRunStart = () => this.stop();
    api.addEventListener("execution_start", this.onRunStart);
  }

  remove() {
    clearInterval(this.timer);
    api.removeEventListener("execution_start", this.onRunStart);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.stop();
    this.audioContext?.close();
  }

  value(name) {
    return this.node.widgets?.find((w) => w.name === name)?.value;
  }

  // commit: run the widget's callback and redraw the graph. Drags write silently and commit once on release.
  setValue(name, value, commit = true) {
    const widget = this.node.widgets?.find((w) => w.name === name);
    if (!widget) return;
    widget.value = value;
    if (commit) widget.callback?.(value, app.canvas, this.node);
  }

  requestRender() {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      this.render();
    });
  }

  // bpm: the widget's value; when linked, the tempo of the upstream song's stored score (Embed YuE2 Kit song) or a
  // primitive's value, otherwise the last run's.
  bpm() {
    const slot = this.node.inputs?.findIndex((i) => i.name === "bpm");
    if (slot >= 0 && this.node.inputs[slot].link != null) {
      const upstream = this.node.getInputNode?.(slot);
      const score = upstream?.widgets?.find((w) => w.name === "song_abc")?.value;
      const fromScore = score ? abcTempo(score) : null;
      if (fromScore > 0) return { bpm: fromScore, source: "the song's score" };
      const primitive = upstream?.widgets?.find((w) => w.name === "value" && typeof w.value === "number")?.value;
      if (primitive > 0) return { bpm: primitive, source: "the linked value" };
      const bpm = this.node.properties?.loop_window?.bpm;
      return bpm > 0 ? { bpm, source: "the last run" } : { bpm: null, source: "linked" };
    }
    const bpm = this.value("bpm");
    return { bpm: bpm > 0 ? bpm : null, source: null };
  }

  // The song: the upstream node's file choice when it has one (Load Audio, Embed YuE2 Kit song), otherwise the
  // copy saved by this node's last run.
  source() {
    const slot = this.node.inputs?.findIndex((i) => i.name === "audio");
    if (slot >= 0 && this.node.inputs[slot].link != null) {
      const upstream = this.node.getInputNode?.(slot);
      const choice = upstream?.widgets?.find((w) => w.name === "audio" && typeof w.value === "string" && w.value);
      if (choice) return viewUrl(parseFileValue(choice.value));
    }
    const saved = this.node.properties?.loop_window?.audio;
    return saved ? viewUrl(saved) : null;
  }

  settings() {
    const { bpm, source } = this.bpm();
    const snap = this.value("snap") ?? "off";
    const beatsPerBar = this.value("beats_per_bar") ?? 4;
    const unit = snapUnit(snap, bpm, beatsPerBar);
    const start = this.value("loop_start_seconds") ?? 0;
    const end = this.value("loop_end_seconds") ?? start + 1;
    const offset = this.value("closing_offset_frames") ?? 0;
    return { bpm, source, snap, beatsPerBar, unit, start, end, offset, plan: framePlan(start, end, offset) };
  }

  context() {
    this.audioContext ??= new AudioContext();
    return this.audioContext;
  }

  async load(url) {
    this.url = url;
    this.buffer = null;
    this.peaks = null;
    if (!url) return;
    const request = this.loading = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`cannot load the song (${response.status})`);
        return response.arrayBuffer();
      })
      .then((data) => this.context().decodeAudioData(data));
    try {
      const buffer = await request;
      if (this.loading !== request) return;
      this.buffer = buffer;
      this.peaks = blockPeaks(buffer);
      this.error = null;
      if (!this.view) this.fit();
    } catch (error) {
      if (this.loading === request) this.error = error.message;
    }
    this.layerKey = null;
    this.requestRender();
  }

  // Poll for outside changes (typed values, another song, a resize); interactions render directly.
  update() {
    const url = this.source();
    if (url !== this.url) this.load(url);
    const s = this.settings();
    const key = JSON.stringify([this.url, !!this.buffer, this.error, this.canvas.clientWidth,
      this.canvas.clientHeight, this.view, s]);
    if (key !== this.key) {
      this.key = key;
      this.requestRender();
    }
  }

  render() {
    const s = this.settings();
    if (this.play) {
      this.retune(s);
      this.requestRender();
    }
    const width = Math.round(this.canvas.clientWidth * devicePixelRatio);
    const height = Math.round(this.canvas.clientHeight * devicePixelRatio);
    if (!width || !height) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.draw(s);
    this.text(s);
  }

  text(s) {
    const { plan } = s;
    const steps = s.unit ? +((s.end - s.start) / s.unit).toFixed(2) : null;
    const readout = [
      `start ${clock(s.start)}   end ${clock(s.end)}   ${(s.end - s.start).toFixed(3)} s`
        + (steps ? `   ${steps} ${s.snap}${steps === 1 ? "" : "s"}` : ""),
      `loop  ${plan.period} frames from frame ${plan.anchor}   closing guide at ${plan.period + s.offset}`,
    ].join("\n");
    if (this.readout.textContent !== readout) this.readout.textContent = readout;
    const unitName = s.unit ? `1 ${s.snap}` : null;
    const amounts = unitName
      ? [[`−${unitName}`, -1], [`+${unitName}`, 1]]
      : [["−10 ms", -0.01], ["−1 ms", -0.001], ["+1 ms", 0.001], ["+10 ms", 0.01]];
    const labels = amounts.map(([t]) => t).join("|");
    if (this.endNudges.dataset.labels !== labels) {
      this.endNudges.dataset.labels = labels;
      this.endNudges.replaceChildren(...amounts.map(([text, amount]) =>
        button(text, `end ${text}`, () => this.nudge("end", amount))));
    }
    let status;
    if (this.error) status = `Song: ${this.error}.`;
    else if (!this.url) status = "No song: connect Load Audio or Embed YuE2 Kit song, or run this node.";
    else if (!this.buffer) status = "Loading the song…";
    else if (this.cursor == null && !this.play) status = "Click the waveform to place the cursor, then ▶ Song.";
    else if (s.snap === "off") status = "Snap off: the end moves freely.";
    else if (!s.bpm && s.source) status = "Snap waits for the linked bpm: select this node and run it (▶).";
    else if (!s.bpm) status = "Snap needs a bpm.";
    else status = `Dragging the end snaps to ${s.snap}s at ${+s.bpm.toFixed(2)} BPM${s.source ? ` from ${s.source}` : ""}.`;
    if (this.status.textContent !== status) this.status.textContent = status;
    for (const [mode, node] of [["song", this.songButton], ["loop", this.loopButton], ["seam", this.seamButton]]) {
      const label = `${this.play?.mode === mode ? "■" : "▶"} ${mode[0].toUpperCase()}${mode.slice(1)}`;
      if (node.textContent !== label) {
        node.textContent = label;
        node.classList.toggle("on", this.play?.mode === mode);
      }
    }
  }

  duration() {
    return this.buffer?.duration ?? Math.max(this.settings().end + 2, 10);
  }

  fit() {
    const s = this.settings();
    const pad = Math.max(0.5, (s.end - s.start) * 0.15);
    this.view = [Math.max(0, s.start - pad), Math.min(this.duration(), s.plan.closing + pad)];
    this.requestRender();
  }

  all() {
    this.view = [0, this.duration()];
    this.requestRender();
  }

  // Canvas pixels for drawing.
  x(time) {
    const [t0, t1] = this.view ?? [0, this.duration()];
    return ((time - t0) / (t1 - t0)) * this.canvas.width;
  }

  // Pointer positions, against the on-screen box: the graph's zoom scales the widget with a CSS transform.
  time(clientX) {
    const rect = this.canvas.getBoundingClientRect();
    const [t0, t1] = this.view ?? [0, this.duration()];
    return t0 + ((clientX - rect.left) / rect.width) * (t1 - t0);
  }

  // Which marker is within HIT screen pixels of the pointer, the closer one first.
  hit(clientX) {
    const rect = this.canvas.getBoundingClientRect();
    const [t0, t1] = this.view ?? [0, this.duration()];
    const s = this.settings();
    const screen = (time) => rect.left + ((time - t0) / (t1 - t0)) * rect.width;
    const distances = [["start", Math.abs(screen(s.start) - clientX)], ["end", Math.abs(screen(s.end) - clientX)]]
      .filter(([, d]) => d <= HIT).sort((a, b) => a[1] - b[1]);
    return distances[0]?.[0] ?? null;
  }

  // The waveform and time axis for the current view and size, drawn once into an offscreen layer.
  layer() {
    const { width, height } = this.canvas;
    const view = this.view ?? [0, this.duration()];
    const key = JSON.stringify([this.url, !!this.buffer, width, height, view]);
    if (this.layerKey === key) return this.layerCanvas;
    this.layerKey = key;
    this.layerCanvas ??= document.createElement("canvas");
    const layer = this.layerCanvas;
    layer.width = width;
    layer.height = height;
    const g = layer.getContext("2d");
    const [t0, t1] = view;
    const dpr = devicePixelRatio;
    const bottom = height - 14 * dpr, middle = bottom / 2, scale = bottom / 2 - 2;
    g.fillStyle = COLORS.background;
    g.fillRect(0, 0, width, height);
    if (this.buffer) {
      const rate = this.buffer.sampleRate;
      const perPixel = ((t1 - t0) * rate) / width;
      g.beginPath();
      for (let px = 0; px < width; px++) {
        const a = Math.floor(t0 * rate + px * perPixel);
        const b = Math.max(a + 1, Math.floor(t0 * rate + (px + 1) * perPixel));
        const [low, high] = this.range(a, b, perPixel);
        if (low > high) continue;
        const y0 = middle - high * scale;
        g.rect(px, y0, 1, Math.max(1, middle - low * scale - y0));
      }
      g.fillStyle = COLORS.wave;
      g.fill();
    }
    g.fillStyle = COLORS.axis;
    g.font = `${10 * dpr}px sans-serif`;
    const span = t1 - t0;
    const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60].find((v) => span / v <= 8) ?? 120;
    const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
      const x = ((t - t0) / span) * width;
      g.fillRect(Math.round(x), bottom, dpr, 3 * dpr);
      g.fillText(`${t.toFixed(decimals)}s`, x + 2 * dpr, height - 2 * dpr);
    }
    return layer;
  }

  // Each frame: the cached layer, then the section, markers and playhead.
  draw(s) {
    const g = this.canvas.getContext("2d");
    const { width, height } = this.canvas;
    const [t0, t1] = this.view ?? [0, this.duration()];
    const dpr = devicePixelRatio;
    const bottom = height - 14 * dpr;
    g.drawImage(this.layer(), 0, 0);

    g.fillStyle = COLORS.selection;
    g.fillRect(this.x(s.start), 0, this.x(s.end) - this.x(s.start), bottom);

    const marker = (time, color, label, dashed) => {
      const x = Math.round(this.x(time));
      g.strokeStyle = color;
      g.lineWidth = 2 * dpr;
      g.setLineDash(dashed ? [4 * dpr, 4 * dpr] : []);
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, bottom);
      g.stroke();
      if (label) {
        g.fillStyle = color;
        g.font = `${11 * dpr}px sans-serif`;
        g.fillText(label, x + 3 * dpr, 12 * dpr);
      }
    };
    if (s.offset) marker(s.plan.closing, COLORS.closing, "", true);
    g.setLineDash([]);
    marker(s.start, COLORS.start, "start");
    marker(s.end, COLORS.end, "end");

    const at = this.position();
    if (at != null && at >= t0 && at <= t1) {
      g.fillStyle = COLORS.playhead;
      g.fillRect(Math.round(this.x(at)), 0, dpr, bottom);
    } else if (at == null && this.cursor != null && this.cursor >= t0 && this.cursor <= t1) {
      g.strokeStyle = COLORS.cursor;
      g.lineWidth = dpr;
      g.setLineDash([2 * dpr, 3 * dpr]);
      g.beginPath();
      g.moveTo(Math.round(this.x(this.cursor)) + 0.5, 0);
      g.lineTo(Math.round(this.x(this.cursor)) + 0.5, bottom);
      g.stroke();
      g.setLineDash([]);
    }
  }

  // Min and max of the mono mix over samples [a, b): from the block peaks when zoomed out.
  range(a, b, perPixel) {
    const { peaks } = this;
    if (perPixel >= BLOCK && peaks) {
      let low = Infinity, high = -Infinity;
      for (let i = Math.floor(a / BLOCK); i < Math.min(peaks.low.length, Math.ceil(b / BLOCK)); i++) {
        if (peaks.low[i] < low) low = peaks.low[i];
        if (peaks.high[i] > high) high = peaks.high[i];
      }
      return [low, high];
    }
    let low = Infinity, high = -Infinity;
    const end = Math.min(b, this.mono.length);
    for (let i = Math.max(0, a); i < end; i++) {
      const v = this.mono[i];
      if (v < low) low = v;
      if (v > high) high = v;
    }
    return [low, high];
  }

  get mono() {
    return this.peaks?.mono ?? new Float32Array();
  }

  // Dragging: a marker when grabbed, otherwise the view.
  pointerDown(event) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.drag = { grab: this.hit(event.clientX) ?? "view", time: this.time(event.clientX), x: event.clientX, moved: false };
    this.canvas.setPointerCapture(event.pointerId);
  }

  pointerMove(event) {
    if (!this.drag) {
      this.canvas.style.cursor = this.hit(event.clientX) ? "ew-resize" : "grab";
      return;
    }
    event.stopPropagation();
    if (Math.abs(event.clientX - this.drag.x) > 3) this.drag.moved = true;
    if (!this.drag.moved) return;
    const s = this.settings();
    const minimum = MIN_FRAMES / FPS;
    if (this.drag.grab === "view") {
      const [t0, t1] = this.view ?? [0, this.duration()];
      const span = t1 - t0;
      const shift = this.time(event.clientX) - this.drag.time;
      const start = Math.min(Math.max(0, t0 - shift), Math.max(0, this.duration() - span));
      this.view = [start, start + span];
      this.drag.time = this.time(event.clientX);
      this.requestRender();
    } else if (this.drag.grab === "start") {
      this.write(Math.min(Math.max(0, this.time(event.clientX)), s.end - minimum), s.end, false);
    } else {
      const end = Math.min(this.duration(), Math.max(this.time(event.clientX), s.start + minimum));
      this.write(s.start, s.unit ? Math.min(snappedEnd(s.start, end, s.unit), this.lastStep(s)) : end, false);
    }
  }

  // The last whole step that still fits in the song.
  lastStep(s) {
    return s.start + Math.max(1, Math.floor((this.duration() - s.start) / s.unit)) * s.unit;
  }

  pointerUp(event) {
    if (!this.drag) return;
    event.stopPropagation();
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    // A click without dragging places the cursor, also on a marker.
    if (!this.drag.moved) {
      this.drag = null;
      this.seek(this.time(event.clientX));
      return;
    }
    this.endDrag();
  }

  // Place the cursor; a playing song continues from there.
  seek(time) {
    this.cursor = Math.min(Math.max(0, time), this.duration());
    if (this.play?.mode === "song") {
      this.stop();
      this.toggle("song");
    }
    this.requestRender();
  }

  // Set the start or end where the song is playing, or at the cursor when stopped.
  markAt(which) {
    const at = this.position() ?? this.cursor;
    if (at == null) return;
    const s = this.settings();
    const minimum = MIN_FRAMES / FPS;
    if (which === "start") {
      // Past the end, the section moves along and keeps its length.
      this.write(at, at < s.end - minimum ? s.end : at + (s.end - s.start));
    } else if (at > s.start + minimum) {
      this.write(s.start, s.unit ? Math.min(snappedEnd(s.start, at, s.unit), this.lastStep(s)) : at);
    }
  }

  // A marker drag commits its values to the graph once, at the end.
  endDrag() {
    const drag = this.drag;
    this.drag = null;
    if (drag && drag.grab !== "view") {
      const s = this.settings();
      this.write(s.start, s.end);
    }
  }

  wheel(event) {
    event.preventDefault();
    event.stopPropagation();
    const [t0, t1] = this.view ?? [0, this.duration()];
    const at = this.time(event.clientX);
    const factor = Math.exp(event.deltaY * 0.0015);
    const span = Math.min(this.duration(), Math.max(0.05, (t1 - t0) * factor));
    let start = at - ((at - t0) / (t1 - t0)) * span;
    start = Math.min(Math.max(0, start), Math.max(0, this.duration() - span));
    this.view = [start, start + span];
    this.requestRender();
  }

  nudge(which, amount) {
    const s = this.settings();
    if (which === "start") {
      this.write(Math.min(Math.max(0, s.start + amount), s.end - MIN_FRAMES / FPS), s.end);
    } else if (s.unit) {
      // Step from the nearest whole step, so a hand-tuned end lands back on the grid.
      const steps = Math.max(1, Math.round((s.end - s.start) / s.unit) + amount);
      this.write(s.start, s.start + steps * s.unit);
    } else {
      this.write(s.start, Math.max(s.start + MIN_FRAMES / FPS, s.end + amount));
    }
  }

  write(start, end, commit = true) {
    const ms = (v) => Math.round(v * 1000) / 1000;
    this.setValue("loop_start_seconds", ms(start), commit);
    this.setValue("loop_end_seconds", ms(end), commit);
    if (commit) this.node.setDirtyCanvas?.(true, true);
    this.requestRender();
  }

  // Playback.
  toggle(mode) {
    if (this.play?.mode === mode) {
      if (mode === "song") this.cursor = this.position();
      return this.stop();
    }
    if (!this.buffer) return;
    this.stop();
    const context = this.context();
    context.resume();
    const s = this.settings();
    const source = context.createBufferSource();
    source.buffer = this.buffer;
    source.connect(context.destination);
    let offset;
    if (mode === "song") {
      offset = Math.min(this.cursor ?? (this.view ?? [0])[0], this.buffer.duration);
      source.onended = () => {
        if (this.play?.source !== source) return;
        this.cursor = this.position();
        this.stop();
      };
    } else {
      source.loop = true;
      source.loopStart = s.plan.loopStart;
      source.loopEnd = s.plan.loopEnd;
      offset = mode === "seam" ? Math.max(s.plan.loopStart, s.plan.loopEnd - SEAM_LEAD) : s.plan.loopStart;
    }
    source.start(0, offset);
    this.play = { mode, source, offset, began: context.currentTime, loopStart: source.loopStart, loopEnd: source.loopEnd };
    this.requestRender();
  }

  // Follow edits while looping: the next pass uses the new section.
  retune(s) {
    const play = this.play;
    if (play.mode === "song" || (play.loopStart === s.plan.loopStart && play.loopEnd === s.plan.loopEnd)) return;
    const at = this.position();
    play.source.loopStart = play.loopStart = s.plan.loopStart;
    play.source.loopEnd = play.loopEnd = s.plan.loopEnd;
    play.offset = at ?? s.plan.loopStart;
    play.began = this.context().currentTime;
  }

  position() {
    const play = this.play;
    if (!play) return null;
    let at = play.offset + (this.context().currentTime - play.began);
    if (play.mode === "song") return Math.min(at, this.buffer?.duration ?? at);
    if (at >= play.loopEnd && play.loopEnd > play.loopStart) {
      at = play.loopStart + ((at - play.loopStart) % (play.loopEnd - play.loopStart));
    }
    return at;
  }

  stop() {
    if (!this.play) return;
    const { source } = this.play;
    this.play = null;
    try { source.stop(); } catch { /* already stopped */ }
    this.requestRender();
  }
}

const BLOCK = 256;

// Mono mix and its min/max per block of samples, for drawing zoomed-out views quickly.
function blockPeaks(buffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const mono = new Float32Array(buffer.length);
  for (const data of channels) for (let i = 0; i < data.length; i++) mono[i] += data[i] / channels.length;
  const blocks = Math.ceil(mono.length / BLOCK);
  const low = new Float32Array(blocks).fill(Infinity), high = new Float32Array(blocks).fill(-Infinity);
  for (let i = 0; i < mono.length; i++) {
    const b = (i / BLOCK) | 0;
    if (mono[i] < low[b]) low[b] = mono[i];
    if (mono[i] > high[b]) high[b] = mono[i];
  }
  return { mono, low, high };
}

app.registerExtension({
  name: "bno84.FixedSoundtrack.LoopWindow",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE) return;
    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output, ...args) {
      const result = onExecuted?.call(this, output, ...args);
      const info = output?.loop_window?.[0];
      if (info) {
        // Kept in the workflow so a linked bpm and a non-file song survive a reload.
        this.properties ??= {};
        this.properties.loop_window = { bpm: info.bpm, audio: info.audio };
        this.loopPicker?.requestRender();
      }
      return result;
    };
    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function (...args) {
      this.loopPicker?.remove();
      return onRemoved?.apply(this, args);
    };
  },
  nodeCreated(node) {
    if (node.comfyClass !== NODE) return;
    styles();
    node.loopPicker = new LoopPicker(node);
    const [width, height] = node.computeSize();
    node.setSize([Math.max(node.size[0], 520, width), Math.max(node.size[1], height)]);
  },
});

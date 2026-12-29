# syncopath

A music capture & analysis engine for reactive visuals and audio-reactive apps.
Plain ES modules, **zero dependencies**, no build step.

syncopath owns the whole audio pipeline: sources (file playback, microphone,
system loopback, external nodes) → a dual-analyser WebAudio graph → spectrum /
rhythm / section / atmosphere analysis. It exposes the results two ways:

- **pull** — a per-frame feature object from `engine.update()`
- **push** — discrete-moment events (`beat`, `section`, `drop`, `ended`)

Analysis runs on the page's monotonic clock (`performance.now`) so it never
drifts with the render loop; event timestamps and playback position use the
AudioContext timeline (`ctx.currentTime`), the real audio time.

## Install

As a local dependency (a subdirectory of your repo, or a path to a checkout):

```json
{
  "dependencies": {
    "syncopath": "file:./syncopath"
  }
}
```

Once published as its own repository, the import specifier stays `syncopath` —
only the package.json source changes (e.g.
`"syncopath": "github:paradoxxxzero/syncopath"`).

> **Vite users:** add `optimizeDeps: { exclude: ['syncopath'] }` to your
> `vite.config.js` so the library is consumed as source — edits then hot-reload
> instead of requiring a pre-bundle restart.

## Quick start

```js
import { AudioEngine } from 'syncopath';

const engine = new AudioEngine({ sensitivity: 'med' });
await engine.loadUrl('track.mp3');

engine.on('beat', ({ strength, time, ghost }) => { /* ... */ });
engine.on('section', ({ from, to, time }) => { /* ... */ });
engine.on('drop', ({ time }) => { /* ... */ });

function frame() {
  const f = engine.update();   // pull this frame's features
  render(f);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `sensitivity` | `'off' \| 'lo' \| 'med' \| 'hi' \| number` | `'med'` | Beat-detection threshold (std-dev multiplier over the adaptive flux threshold). `off` / `null` disables beat detection. |
| `volume` | `number` | `0.8` | Audible playback volume (0..1). |
| `loop` | `boolean` | `false` | Loop the loaded track. |
| `fftSize` | `number` | `2048` | FFT size for the analysers. |

## Features (pull API)

`engine.update()` returns a plain object — safe to destructure, stable field
names. Renderers consume whatever they need and ignore the rest.

| Field | Type | Description |
|---|---|---|
| `spectrum` | `Uint8Array` | Log-resampled spectrum (0..255), bass → treble. |
| `sub` | `number` | Smoothed sub-bass energy (0..1): 20–60 Hz (kick/sub range). |
| `bass` / `mid` / `treble` | `number` | Smoothed band energies (0..1): 20–250 Hz / 250 Hz–2 kHz / 2–10 kHz. |
| `level` | `number` | Overall RMS (0..1). |
| `brightness` | `number` | Log-scaled spectral centroid (0..1): bright/airy ↔ dark/muffled. |
| `dynamics` | `number` | Crest factor, peak÷RMS (0..1): punchy/percussive ↔ flat/dense. |
| `activity` | `number` | Smoothed onset-flux density (0..1): busy/agitated ↔ calm. |
| `tonality` | `number` | Spectral flatness, inverted (0..1): tonal/harmonic ↔ noisy/atonal. |
| `rolloff` | `number` | Spectral rolloff, 85% of magnitude (0..1): dark/muffled ↔ bright. |
| `percussiveness` | `number` | Amplitude-envelope variability (0..1): smooth/sustained ↔ bursty. |
| `stereoWidth` | `number` | Inter-channel decorrelation (0..1): mono ↔ wide. |
| `panorama` | `number` | L/R power balance (0..1): hard-left ↔ centre ↔ hard-right. |
| `levelL` / `levelR` | `number` | Per-channel energy (0..1): AC RMS of each side — for stereo-as-geometry visuals (e.g. an X-Y scope where L deflects X). |
| `beatStrength` | `number` | Strength of the last beat (0..1). |
| `beatAge` | `number` | Seconds since the last beat (capped at 10). |
| `tempo` | `number \| null` | Beat period in seconds (null = grid not locked). |
| `bpm` | `number \| null` | `60 / tempo`. |
| `tempoConf` | `number` | Tempo confidence (0..1). |
| `beatPhase` | `number \| null` | Phase within the current beat, 0..1 (null = no grid). |
| `section` | `string` | `'groove' \| 'build' \| 'drop' \| 'breakdown'`. |
| `dropEnv` | `number` | Decaying drop-impact envelope (0..1). |
| `buildTension` | `number` | Build-up tension envelope (0..1). |
| `calm` | `number` | Breakdown calm envelope (0..1). |

## Events (push API)

| Event | Payload | Fires when |
|---|---|---|
| `beat` | `{ strength, time, ghost }` | A beat is detected. `ghost: true` = a predicted grid beat with no detected onset. |
| `section` | `{ from, to, time }` | The section changes. |
| `drop` | `{ time }` | A drop (sudden energy jump) is detected. |
| `ended` | `{ time }` | Non-looping playback reaches the end. |

`time` is the AudioContext timestamp (seconds).

## API

### Sources
- `loadUrl(url)` / `loadArrayBuffer(ab)` — fetch/decode and start playback.
- `startMic()` / `stopMic()` — default microphone (analysis-only, inaudible).
- `findSystemDevice()` / `startSystemAudio(deviceId)` / `stopSystemAudio()` —
  system loopback capture. Expose your OS output as a capture device first
  (SOUNDING ships `tools/system_audio.sh` for PipeWire/PulseAudio).
- `connect(node)` / `disconnect(node)` — analyse an external `AudioNode`
  (synth, oscillator, another engine…). Analysis-only tap; connect the node to
  `engine.gainNode` as well to make it audible.

### Transport
- `play()` / `pause()` / `toggle()`
- `seek(t)` — seek to seconds (resets analysis state).
- `setVolume(v)` / `setLoop(b)` / `setSensitivity(k)`

### State (getters)
- Transport: `playing`, `loop`, `volume`, `buffer`, `currentTime`, `duration`
- Capture: `systemActive`, `micActive`
- Rhythm: `tempo`, `bpm`, `tempoConf`, `beatPhase`, `beatStrength`, `beatAge`, `sensitivityK`
- Sections: `section`, `dropEnv`, `buildTension`, `calm`, `eShort`, `eSlow`, `gap`, `gapRate`, `gapRateSlow`
- Spectrum: `level`, `sub`, `bass`, `mid`, `treble`
- Graph: `context` (the `AudioContext`), `gainNode`, `fftSize`

### Lifecycle
- `update(dt?)` — process one frame and return the feature object. `dt` is
  accepted and ignored (the engine derives its own time step).
- `resetAnalysis()` / `reset()` — clear detector state.
- `on(event, cb)` / `off(event, cb)` / `once(event, cb)` — event subscription.

## React integration

Keep the engine in a ref, drive `update()` from a `requestAnimationFrame` loop
in `useEffect`, and subscribe to events. The engine outlives re-renders:

```jsx
import { useEffect, useRef } from 'react';
import { AudioEngine } from 'syncopath';

function useAudioEngine(src, onFeatures) {
  const engineRef = useRef(null);
  if (!engineRef.current) engineRef.current = new AudioEngine();
  const engine = engineRef.current;

  useEffect(() => {
    let raf;
    const loop = () => { onFeatures(engine.update()); raf = requestAnimationFrame(loop); };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [onFeatures]);

  useEffect(() => { if (src) engine.loadUrl(src); }, [src]);
  return engine;
}
```

## Test harness

Serve the repo root over HTTP and open `test/index.html` to exercise the engine
with the bundled test tracks (`test_track.wav`, `section_track.wav`) and watch
the live feature readout + event log.

## Modules

| Module | Role |
|---|---|
| `src/index.js` | `AudioEngine` facade: wires the pipeline, clock and events. |
| `src/graph.js` | AudioContext + analyser graph (render / detect / stereo L-R) + silent mute tap. |
| `src/playback.js` | File transport (decode, BufferSource, seek/loop). |
| `src/capture.js` | Microphone + system loopback capture. |
| `src/spectrum.js` | Log resample, band energies (incl. sub-bass), RMS level, weighted flux. |
| `src/rhythm.js` | Beat detection, tempo (octave-folded IOI histogram), grid + ghost beats. |
| `src/sections.js` | Drop / build / breakdown detection (energy envelope). |
| `src/atmosphere.js` | Brightness / dynamics / activity / tonality / rolloff / percussiveness descriptors. |
| `src/stereo.js` | Stereo width + panorama + per-channel level (L/R) from the split L/R signals. |
| `src/features.js` | Per-frame feature object assembly. |
| `src/events.js` | Minimal event emitter. |
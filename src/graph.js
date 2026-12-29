// AudioContext + analysis graph.
//
// Topology:
//   sources → gain ──→ destination        (audible file path)
//              │
//              ├─→ analyser      (render, smoothing 0.78) ──┐
//              └─→ analyserFast  (detection, smoothing 0.25) ─┤
//   capture sources (mic/system) connect straight to the two  │
//   analysers (inaudible — no feedback loop).                 │
//                                              analyser → mute(0) → destination
// The mute tap keeps the analysers' inputs processed (an
// AnalyserNode only pulls when its chain reaches destination)
// while staying silent.

export class AudioGraph {
  /**
   * @param {{ fftSize?: number, volume?: number }} [options]
   */
  constructor({ fftSize = 2048, volume = 0.8 } = {}) {
    this.fftSize = fftSize;
    this.volume = volume;
    /** @type {AudioContext|null} */
    this.ctx = null;
    /** @type {GainNode|null} audible file path */
    this.gain = null;
    /** @type {GainNode|null} silent tap */
    this.mute = null;
    /** @type {AnalyserNode|null} render analyser */
    this.analyser = null;
    /** @type {AnalyserNode|null} onset-detection analyser */
    this.analyserFast = null;
    /** @type {Uint8Array|null} */ this.freqData = null;
    /** @type {Uint8Array|null} */ this.freqDataFast = null;
    /** @type {Uint8Array|null} */ this.timeData = null;
  }

  /** Create the context + graph on first use; resume if suspended. */
  ensureContext() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;

      this.mute = this.ctx.createGain();
      this.mute.gain.value = 0;
      this.mute.connect(this.ctx.destination);

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = this.fftSize;
      this.analyser.smoothingTimeConstant = 0.78;
      // Full-scale headroom instead of the default -100..-30 dBFS window:
      // electronic bass routinely exceeds -30 dB and clips to 255, pinning
      // the bottom bars at max length. Mapping up to 0 dBFS keeps the bass
      // responsive. Render analyser only — the detection analyser keeps its
      // tuned range.
      this.analyser.minDecibels = -100;
      this.analyser.maxDecibels = 0;
      this.analyser.connect(this.mute);

      // Second, lightly smoothed analyser dedicated to onset detection:
      // sharp spectral flux needs fast magnitude changes the render
      // analyser smears.
      this.analyserFast = this.ctx.createAnalyser();
      this.analyserFast.fftSize = this.fftSize;
      this.analyserFast.smoothingTimeConstant = 0.25;
      this.analyserFast.connect(this.mute);

      // Audible file path + analysis taps.
      this.gain.connect(this.ctx.destination);
      this.gain.connect(this.analyser);
      this.gain.connect(this.analyserFast);

      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.freqDataFast = new Uint8Array(this.analyserFast.frequencyBinCount);
      this.timeData = new Uint8Array(this.fftSize);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  /** Smoothly set the audible volume. */
  setVolume(v) {
    this.volume = v;
    if (this.gain) this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  get sampleRate() { return this.ctx ? this.ctx.sampleRate : 48000; }
  get binCount() { return this.fftSize / 2; }
}
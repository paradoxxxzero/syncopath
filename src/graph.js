// AudioContext + analysis graph.
//
// Topology:
//   sources → gain ──→ destination        (audible file path)
//              │
//              ├─→ analyser      (render, smoothing 0.78) ──┐
//              ├─→ analyserFast  (detection, smoothing 0.25) ─┤
//              └─→ splitter ─┬→ analyserL (L time-domain) ───┤
//                            └→ analyserR (R time-domain) ───┤
//   capture sources (mic/system) connect straight to the two  │
//   mono analysers (inaudible — no feedback loop).            │
//                          all analysers → mute(0) → destination
// The mute tap keeps the analysers' inputs processed (an
// AnalyserNode only pulls when its chain reaches destination)
// while staying silent.
//
// The stereo tap (splitter → analyserL/R) reads the file-playback path only;
// capture sources are analysed in mono (the mono analysers downmix them).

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
    /** @type {ChannelSplitterNode|null} */ this.splitter = null;
    /** @type {AnalyserNode|null} */ this.analyserL = null;
    /** @type {AnalyserNode|null} */ this.analyserR = null;
    /** @type {Uint8Array|null} */ this.timeDataL = null;
    /** @type {Uint8Array|null} */ this.timeDataR = null;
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

      // Stereo tap: split the audible (gain) path into L/R for the width and
      // panorama descriptors. Only the file-playback path is tapped — capture
      // sources are analysed in mono.
      this.splitter = this.ctx.createChannelSplitter(2);
      this.gain.connect(this.splitter);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserL.fftSize = this.fftSize;
      this.analyserR = this.ctx.createAnalyser();
      this.analyserR.fftSize = this.fftSize;
      this.splitter.connect(this.analyserL, 0);  // output 0 = left
      this.splitter.connect(this.analyserR, 1);  // output 1 = right
      this.analyserL.connect(this.mute);
      this.analyserR.connect(this.mute);
      this.timeDataL = new Uint8Array(this.fftSize);
      this.timeDataR = new Uint8Array(this.fftSize);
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
// syncopath — music capture & analysis engine.
//
// One AudioEngine owns the whole pipeline: sources (file playback, mic,
// system loopback, external nodes) → dual-analyser graph → spectrum /
// rhythm / sections / atmosphere analysis → a per-frame feature object
// (pull) plus discrete-moment events (push).
//
//   import { AudioEngine } from 'syncopath';
//
//   const engine = new AudioEngine({ sensitivity: 'med' });
//   await engine.loadUrl('track.mp3');
//   engine.on('beat', ({ strength, time, ghost }) => …);
//   engine.on('section', ({ from, to, time }) => …);
//
//   function frame() {
//     const f = engine.update();   // pull features
//     render(f);
//     requestAnimationFrame(frame);
//   }
//
// The clock is the AudioContext timeline (ctx.currentTime): events carry
// real timestamps and analysis never drifts with the render loop.

import { Emitter } from './events.js';
import { AudioGraph } from './graph.js';
import { SpectrumAnalyzer } from './spectrum.js';
import { RhythmDetector } from './rhythm.js';
import { SectionDetector } from './sections.js';
import { AtmosphereAnalyzer } from './atmosphere.js';
import { StereoAnalyzer } from './stereo.js';
import { Playback } from './playback.js';
import { CaptureManager } from './capture.js';
import { buildFeatures, emptyFeatures } from './features.js';

/** Beat-sensitivity presets: std-dev multiplier for the adaptive threshold. */
export const SENS_PRESETS = { off: null, lo: 3.0, med: 2.2, hi: 1.4 };

export class AudioEngine extends Emitter {
  /**
   * @param {{ sensitivity?: 'off'|'lo'|'med'|'hi'|number, volume?: number,
   *           loop?: boolean, fftSize?: number }} [options]
   */
  constructor(options = {}) {
    super();
    const {
      sensitivity = 'med',
      volume = 0.8,
      loop = false,
      fftSize = 2048,
    } = options;

    /** @type {AudioGraph} context + analyser graph */
    this.graph = new AudioGraph({ fftSize, volume });
    /** @type {Playback} file transport */
    this.playback = new Playback(this.graph, { onEnded: () => this._onEnded() });
    /** @type {CaptureManager} mic + system sources */
    this.capture = new CaptureManager(this.graph);
    /** @type {SpectrumAnalyzer} */
    this.spectrum = new SpectrumAnalyzer(fftSize);
    /** @type {RhythmDetector} */
    this.rhythm = new RhythmDetector(this._resolveSens(sensitivity));
    /** @type {SectionDetector} */
    this.sections = new SectionDetector();
    /** @type {AtmosphereAnalyzer} */
    this.atmosphere = new AtmosphereAnalyzer();
    /** @type {StereoAnalyzer} */
    this.stereo = new StereoAnalyzer();

    this.playback.loop = loop;
    /** @type {AudioNode[]} externally connected sources */
    this._externalNodes = [];
    this._lastPerf = 0;
    this._clockStarted = false;
    this._weightsReady = false;
  }

  _resolveSens(s) {
    return typeof s === 'number' ? s : (SENS_PRESETS[s] ?? SENS_PRESETS.med);
  }

  // --- context / graph access (advanced use) ---

  /** @returns {AudioContext|null} */
  get context() { return this.graph.ctx; }
  /** Audible output gain — connect nodes here to make them audible. */
  get gainNode() { return this.graph.gain; }
  get fftSize() { return this.graph.fftSize; }

  _ensureWeights() {
    if (!this._weightsReady && this.graph.ctx) {
      this.spectrum.computeFluxWeights(this.graph.sampleRate);
      this._weightsReady = true;
    }
  }

  _onEnded() {
    this.resetAnalysis();
    this.emit('ended', { time: this.graph.ctx ? this.graph.ctx.currentTime : 0 });
  }

  // --- sources ---

  /** Decode an ArrayBuffer and start playback. */
  async loadArrayBuffer(ab) {
    await this.playback.loadArrayBuffer(ab);
    this.resetAnalysis();
  }

  /** Fetch + decode a URL and start playback. */
  async loadUrl(url) {
    await this.playback.loadUrl(url);
    this.resetAnalysis();
  }

  /** Start capturing the default microphone. */
  async startMic() { return this.capture.startMic(); }
  /** Stop microphone capture. */
  stopMic() { this.capture.stopMic(); }

  /**
   * Find the system loopback device (see tools/system_audio.sh).
   * @returns {Promise<MediaDeviceInfo|null>}
   */
  async findSystemDevice() { return this.capture.findSystemDevice(); }
  /** Start capturing the system loopback. */
  async startSystemAudio(deviceId) { return this.capture.startSystemAudio(deviceId); }
  /** Stop system capture. */
  stopSystemAudio() { this.capture.stopSystemAudio(); }

  /**
   * Connect an external AudioNode (synth, oscillator, another engine's
   * output…) for analysis. Analysis-only (inaudible tap); connect the node
   * to `engine.gainNode` as well to make it audible.
   * @param {AudioNode} node
   */
  connect(node) {
    this.graph.ensureContext();
    node.connect(this.graph.analyser);
    node.connect(this.graph.analyserFast);
    this._externalNodes.push(node);
  }

  /** Disconnect a previously connected external node. */
  disconnect(node) {
    const i = this._externalNodes.indexOf(node);
    if (i >= 0) this._externalNodes.splice(i, 1);
    node.disconnect();
  }

  // --- transport ---

  play() { this.playback.play(); }
  pause() { this.playback.pause(); }
  toggle() { this.playback.toggle(); }

  /** Seek to time t (s); resets analysis state. */
  seek(t) {
    this.playback.seek(t);
    this.resetAnalysis();
  }

  /** Smoothly set the audible volume (0..1). */
  setVolume(v) { this.graph.setVolume(v); }
  setLoop(b) { this.playback.setLoop(b); }

  /**
   * Beat sensitivity: a preset name ('off'|'lo'|'med'|'hi') or a raw
   * std-dev multiplier (number); null disables beat detection.
   * @param {'off'|'lo'|'med'|'hi'|number|null} k
   */
  setSensitivity(k) {
    this.rhythm.setSensitivity(typeof k === 'number' || k === null ? k : this._resolveSens(k));
  }

  // --- state getters (UI / debug / tests) ---

  get playing() { return this.playback.playing; }
  get loop() { return this.playback.loop; }
  get volume() { return this.graph.volume; }
  /** @returns {AudioBuffer|null} */
  get buffer() { return this.playback.buffer; }
  get currentTime() { return this.playback.currentTime; }
  get duration() { return this.playback.duration; }
  get systemActive() { return this.capture.systemActive; }
  get micActive() { return this.capture.micActive; }

  get tempo() { return this.rhythm.tempo; }
  get bpm() { return this.rhythm.tempo !== null ? 60 / this.rhythm.tempo : null; }
  get tempoConf() { return this.rhythm.tempoConf; }
  get beatPhase() { return this.rhythm.phase(this._now()); }
  get beatStrength() { return this.rhythm.beatStrength; }
  get beatAge() { return this.rhythm.beatAge; }
  get sensitivityK() { return this.rhythm.sensitivityK; }

  get section() { return this.sections.section; }
  get dropEnv() { return this.sections.dropEnv; }
  get buildTension() { return this.sections.buildTension; }
  get calm() { return this.sections.calm; }
  get eShort() { return this.sections.eShort; }
  get eSlow() { return this.sections.eSlow; }
  get gap() { return this.sections.eShort - this.sections.eSlow; }
  get gapRate() { return this.sections.gapRate; }
  get gapRateSlow() { return this.sections.gapRateSlow; }

  get level() { return this.spectrum.level; }
  get sub() { return this.spectrum.sub; }
  get bass() { return this.spectrum.bass; }
  get mid() { return this.spectrum.mid; }
  get treble() { return this.spectrum.treble; }

  get stereoWidth() { return this.stereo.width; }
  get panorama() { return this.stereo.panorama; }
  get levelL() { return this.stereo.levelL; }
  get levelR() { return this.stereo.levelR; }

  _now() { return this.graph.ctx ? this.graph.ctx.currentTime : 0; }

  /** Clear tempo/grid + section state (mirrors the old resetBeatState). */
  resetAnalysis() {
    this.rhythm.resetGrid();
    this.sections.reset();
  }

  /** Full reset of every detector. */
  reset() {
    this.resetAnalysis();
    this.rhythm.reset();
    this.spectrum.reset();
    this.atmosphere.reset();
    this.stereo.reset();
  }

  // --- main loop ---

  /**
   * Process one frame and return the feature object.
   *
   * The frame delta is derived from the page's monotonic clock
   * (performance.now), not from the caller — `dt` is accepted (and ignored)
   * for backward compatibility with render loops that already compute one.
   *
   * @param {number} [dt] ignored; kept for API compatibility
   * @returns {import('./features.js').Features}
   */
  update(dt) {
    const ctx = this.graph.ctx;
    if (!ctx) return emptyFeatures(this.spectrum.spectrum);

    // Analysis time step comes from performance.now(), NOT ctx.currentTime.
    // The audio-thread clock is quantized to render quanta (~2.7 ms at 48 kHz)
    // and updated asynchronously, so its frame-to-frame deltas jitter by
    // several ms (measured sd ~5 ms vs ~0.4 ms for rAF) — enough to push the
    // section detector's gap-rate signal across the build gate and cause
    // false build flicker. It also stalls when no source is playing, which
    // would freeze the idle decay. performance.now() is smooth and always
    // advances. ctx.currentTime is still the time base for event timestamps,
    // the beat grid and playback position (real audio time).
    const now = ctx.currentTime;
    const perfNow = performance.now() / 1000;
    let frameDt;
    if (!this._clockStarted) {
      this._clockStarted = true;
      this._lastPerf = perfNow;
      frameDt = 0;
    } else {
      frameDt = perfNow - this._lastPerf;
      this._lastPerf = perfNow;
    }
    if (!(frameDt > 0)) frameDt = 0;
    if (frameDt > 0.1) frameDt = 0.1; // guard against tab-switch / lag spikes

    const active = this.playback.playing || this.capture.systemActive ||
                   this.capture.micActive || this._externalNodes.length > 0;

    this._ensureWeights();

    if (active) {
      const g = this.graph;
      g.analyser.getByteFrequencyData(g.freqData);
      g.analyser.getByteTimeDomainData(g.timeData);
      g.analyserFast.getByteFrequencyData(g.freqDataFast);
      g.analyserL.getByteTimeDomainData(g.timeDataL);
      g.analyserR.getByteTimeDomainData(g.timeDataR);

      const sp = this.spectrum.process({
        freqData: g.freqData, timeData: g.timeData, freqDataFast: g.freqDataFast,
        sampleRate: g.sampleRate, dt: frameDt,
      });

      const rh = this.rhythm.process({ flux: sp.flux, level: sp.level, now, dt: frameDt });
      if (rh.beatFired) {
        this.emit('beat', { strength: rh.strength, time: now, ghost: rh.ghost });
      }

      const sec = this.sections.process({ level: sp.level, now, dt: frameDt });
      if (sec.dropFired) this.emit('drop', { time: now });
      if (sec.sectionChanged) {
        this.emit('section', { from: sec.from, to: sec.to, time: now });
      }

      this.atmosphere.process({
        freqData: g.freqData, timeData: g.timeData, flux: sp.flux,
        sampleRate: g.sampleRate, fftSize: g.fftSize,
        minDecibels: g.analyser.minDecibels, maxDecibels: g.analyser.maxDecibels,
        dt: frameDt,
      });

      this.stereo.process({ timeDataL: g.timeDataL, timeDataR: g.timeDataR, dt: frameDt });

      this.rhythm.beatAge = Math.min(this.rhythm.beatAge + frameDt, 10);

      return buildFeatures({
        spectrum: sp.spectrum,
        sub: sp.sub,
        bass: sp.bass, mid: sp.mid, treble: sp.treble, level: sp.level,
        brightness: this.atmosphere.brightness,
        dynamics: this.atmosphere.dynamics,
        activity: this.atmosphere.activity,
        tonality: this.atmosphere.tonality,
        rolloff: this.atmosphere.rolloff,
        percussiveness: this.atmosphere.percussiveness,
        stereoWidth: this.stereo.width,
        panorama: this.stereo.panorama,
        levelL: this.stereo.levelL,
        levelR: this.stereo.levelR,
        beatStrength: this.rhythm.beatStrength,
        beatAge: this.rhythm.beatAge,
        tempo: this.rhythm.tempo,
        tempoConf: this.rhythm.tempoConf,
        beatPhase: this.rhythm.phase(now),
        section: this.sections.section,
        dropEnv: this.sections.dropEnv,
        buildTension: this.sections.buildTension,
        calm: this.sections.calm,
      });
    }

    // idle: everything decays, bars sink
    this.spectrum.decayIdle(frameDt);
    this.rhythm.decayIdle(frameDt);
    this.rhythm.resetGrid();
    this.sections.reset();
    this.atmosphere.decayIdle(frameDt);
    this.stereo.decayIdle(frameDt);
    this.rhythm.beatAge = Math.min(this.rhythm.beatAge + frameDt, 10);

    return buildFeatures({
      spectrum: this.spectrum.spectrum,
      sub: this.spectrum.sub,
      bass: this.spectrum.bass, mid: this.spectrum.mid, treble: this.spectrum.treble,
      level: this.spectrum.level,
      brightness: this.atmosphere.brightness,
      dynamics: this.atmosphere.dynamics,
      activity: this.atmosphere.activity,
      tonality: this.atmosphere.tonality,
      rolloff: this.atmosphere.rolloff,
      percussiveness: this.atmosphere.percussiveness,
      stereoWidth: this.stereo.width,
      panorama: this.stereo.panorama,
      levelL: this.stereo.levelL,
      levelR: this.stereo.levelR,
      beatStrength: this.rhythm.beatStrength,
      beatAge: this.rhythm.beatAge,
      tempo: this.rhythm.tempo,
      tempoConf: this.rhythm.tempoConf,
      beatPhase: null,
      section: this.sections.section,
      dropEnv: this.sections.dropEnv,
      buildTension: this.sections.buildTension,
      calm: this.sections.calm,
    });
  }
}

export { Emitter } from './events.js';
export { AudioGraph } from './graph.js';
export { SpectrumAnalyzer } from './spectrum.js';
export { RhythmDetector } from './rhythm.js';
export { SectionDetector } from './sections.js';
export { AtmosphereAnalyzer } from './atmosphere.js';
export { StereoAnalyzer } from './stereo.js';
export { Playback } from './playback.js';
export { CaptureManager } from './capture.js';
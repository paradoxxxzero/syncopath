// Atmosphere descriptors: the "ambiance/mood" palette for reactive visuals.
//
//   brightness     — log-scaled spectral centroid: bright/airy vs dark/muffled
//   dynamics       — crest factor (peak ÷ RMS): punchy/percussive vs flat/dense
//   activity       — smoothed onset-flux density: how busy/agitated the texture is
//   tonality       — spectral flatness (inverted): noisy/atonal vs tonal/harmonic
//   rolloff        — spectral rolloff (85% of magnitude): dark/muffled vs bright
//   percussiveness — amplitude-envelope variability: smooth/sustained vs bursty
//
// All are normalized to 0..1 and EMA-smoothed. The normalization constants
// below are calibrated against the test tracks; adjust them deliberately if
// the source material changes character.
//
// Tonality and rolloff run on linear magnitudes reconstructed from the
// analyser's dB→byte mapping: with minDecibels at −100 even quiet bins map to
// byte ~30–50, and that noise floor would otherwise swamp the cumulative
// (rolloff) and geometric-mean (tonality) statistics.

const BRIGHT_TAU = 0.3;    // brightness EMA time constant (s)
const DYN_TAU = 0.5;       // dynamics EMA time constant (s)
const ACT_TAU = 0.4;       // activity EMA time constant (s)
const TONAL_TAU = 0.4;     // tonality EMA time constant (s)
const ROLLOFF_TAU = 0.4;   // rolloff EMA time constant (s)
const PERC_TAU = 0.3;      // percussiveness EMA time constant (s)

const CREST_FLOOR = 1.2;   // dense/sustained material maps to ~0
const CREST_RANGE = 2.8;   // crest span mapped onto 0..1 (peak ≈ 4.0)
const FLUX_GAIN = 25;      // raw flux → 0..1 activity scale
const PERC_WINDOWS = 8;    // envelope sub-windows for percussiveness
const PERC_RANGE = 0.6;    // envelope CV mapped onto 0..1 (calibrated)
const ROLLOFF_FMIN = 30;   // Hz, rolloff log-scale floor (matches brightness)
const TONAL_GATE = 0.02;   // tonality: only bins above this fraction of the peak

export class AtmosphereAnalyzer {
  constructor() {
    this.brightness = 0;
    this.dynamics = 0;
    this.activity = 0;
    this.tonality = 0;
    this.rolloff = 0;
    this.percussiveness = 0;
    /** @type {Float32Array|null} scratch for linear magnitudes */
    this._mag = null;
    /** @type {Float32Array|null} byte → linear-magnitude LUT */
    this._magLut = null;
    this._lutMin = null;
    this._lutMax = null;
  }

  /**
   * @param {{ freqData: Uint8Array, timeData: Uint8Array, flux: number,
   *           sampleRate: number, fftSize: number, minDecibels: number,
   *           maxDecibels: number, dt: number }} input
   */
  process({ freqData, timeData, flux, sampleRate, fftSize, minDecibels, maxDecibels, dt }) {
    // Brightness: log-scaled spectral centroid over the linear FFT.
    const binHz = sampleRate / fftSize;
    let num = 0, den = 0;
    for (let i = 1; i < freqData.length; i++) {  // skip DC
      const m = freqData[i];
      if (m > 0) { num += m * (i * binHz); den += m; }
    }
    // Digital silence (no non-zero bins) → target 0 (dark), matching how
    // dynamics falls to 0 when RMS ≈ 0, instead of freezing at the last value.
    let brightTarget = 0;
    if (den > 0) {
      const fMin = 30;
      const fMax = Math.min(16000, sampleRate * 0.45);
      const centroid = Math.max(fMin, Math.min(fMax, num / den));
      brightTarget = Math.log(centroid / fMin) / Math.log(fMax / fMin);
    }
    this.brightness += (brightTarget - this.brightness) * (1 - Math.exp(-dt / BRIGHT_TAU));

    // Dynamics: crest factor (peak ÷ RMS) over the frame.
    let peak = 0, sumSq = 0;
    for (let i = 0; i < timeData.length; i++) {
      const v = Math.abs((timeData[i] - 128) / 128);
      if (v > peak) peak = v;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / timeData.length);
    const crest = rms > 1e-4 ? peak / rms : 0;
    const dynTarget = Math.max(0, Math.min(1, (crest - CREST_FLOOR) / CREST_RANGE));
    this.dynamics += (dynTarget - this.dynamics) * (1 - Math.exp(-dt / DYN_TAU));

    // Activity: smoothed flux density.
    const actTarget = Math.max(0, Math.min(1, flux * FLUX_GAIN));
    this.activity += (actTarget - this.activity) * (1 - Math.exp(-dt / ACT_TAU));

    // Reconstruct linear magnitudes from the analyser's dB→byte mapping so the
    // distribution-based descriptors below aren't dominated by the noise floor
    // (with minDecibels = −100, quiet bins still map to byte ~30–50). The
    // constant reference factor cancels in the flatness ratio and the rolloff
    // percentile. Byte → magnitude is a fixed 256-entry LUT (rebuilt only if
    // the dB range changes); magnitudes land in a cached scratch array.
    if (this._lutMin !== minDecibels || this._lutMax !== maxDecibels) {
      this._lutMin = minDecibels;
      this._lutMax = maxDecibels;
      this._magLut = new Float32Array(256);
      const dbPerByte = (maxDecibels - minDecibels) / 255;
      for (let b = 0; b < 256; b++) {
        this._magLut[b] = Math.pow(10, (minDecibels + b * dbPerByte) / 20);
      }
    }
    const lut = this._magLut;
    const mag = (this._mag && this._mag.length === freqData.length)
      ? this._mag : (this._mag = new Float32Array(freqData.length));
    // Digital silence (frame RMS ≈ 0) leaves every bin at the floor, which
    // would read as "flat spectrum" — drive the distribution descriptors to 0
    // instead, matching brightness/dynamics.
    const silent = rms <= 1e-4;
    let magTotal = 0, maxMag = 0;
    for (let i = 1; i < freqData.length; i++) {  // skip DC
      const m = lut[freqData[i]];
      mag[i] = m;
      magTotal += m;
      if (m > maxMag) maxMag = m;
    }

    // Tonality: spectral flatness (Wiener entropy) — geometric ÷ arithmetic
    // mean of the linear magnitudes, gated to bins carrying real signal (above
    // TONAL_GATE of the peak) so the noise floor doesn't drag the geometric
    // mean down. ≈1 flatness for noise, ≈0 for a pure tone; exposed inverted
    // so 1 = tonal/harmonic, 0 = noisy.
    let logSum = 0, magSum = 0, binCount = 0;
    const gate = maxMag * TONAL_GATE;
    for (let i = 1; i < freqData.length; i++) {
      const m = mag[i];
      if (m > gate) { logSum += Math.log(m); magSum += m; binCount++; }
    }
    let tonalTarget = 0;
    if (!silent && binCount > 1 && magSum > 0) {
      const flatness = Math.exp(logSum / binCount) / (magSum / binCount);
      tonalTarget = Math.max(0, Math.min(1, 1 - flatness));
    }
    this.tonality += (tonalTarget - this.tonality) * (1 - Math.exp(-dt / TONAL_TAU));

    // Spectral rolloff: the frequency below which 85% of the spectral
    // magnitude accumulates — a smoother, more robust cousin of the centroid.
    // Log-scaled onto 0..1 like brightness.
    let rolloffTarget = 0;  // silence → dark, matching brightness
    if (!silent && magTotal > 0) {
      const target = 0.85 * magTotal;
      let accum = 0;
      let rolloffHz = ROLLOFF_FMIN;
      for (let i = 1; i < freqData.length; i++) {
        accum += mag[i];
        if (accum >= target) { rolloffHz = i * binHz; break; }
      }
      const fMax = Math.min(16000, sampleRate * 0.45);
      rolloffHz = Math.max(ROLLOFF_FMIN, Math.min(fMax, rolloffHz));
      rolloffTarget = Math.log(rolloffHz / ROLLOFF_FMIN) / Math.log(fMax / ROLLOFF_FMIN);
    }
    this.rolloff += (rolloffTarget - this.rolloff) * (1 - Math.exp(-dt / ROLLOFF_TAU));

    // Percussiveness: variability of the short-term amplitude envelope within
    // the frame. Split into sub-windows; the coefficient of variation of their
    // RMS values is ≈0 for sustained/smooth material and rises for bursty /
    // percussive material. Distinct from dynamics (raw crest factor): this
    // measures envelope fluctuation, not the peak-to-RMS ratio.
    let percTarget = 0;
    const winSize = Math.floor(timeData.length / PERC_WINDOWS);
    if (winSize > 0) {
      let rmsSum = 0, rmsSqSum = 0;
      for (let w = 0; w < PERC_WINDOWS; w++) {
        let sumSq = 0;
        const start = w * winSize;
        for (let i = start; i < start + winSize; i++) {
          const v = (timeData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / winSize);
        rmsSum += rms;
        rmsSqSum += rms * rms;
      }
      const meanRms = rmsSum / PERC_WINDOWS;
      if (meanRms > 1e-4) {
        const variance = Math.max(0, rmsSqSum / PERC_WINDOWS - meanRms * meanRms);
        const cv = Math.sqrt(variance) / meanRms;
        percTarget = Math.min(1, cv / PERC_RANGE);
      }
    }
    this.percussiveness += (percTarget - this.percussiveness) * (1 - Math.exp(-dt / PERC_TAU));
  }

  /** Idle: fade all descriptors toward zero. */
  decayIdle(dt) {
    const decay = Math.exp(-dt * 3);
    this.brightness *= decay;
    this.dynamics *= decay;
    this.activity *= decay;
    this.tonality *= decay;
    this.rolloff *= decay;
    this.percussiveness *= decay;
  }

  reset() {
    this.brightness = 0;
    this.dynamics = 0;
    this.activity = 0;
    this.tonality = 0;
    this.rolloff = 0;
    this.percussiveness = 0;
  }
}
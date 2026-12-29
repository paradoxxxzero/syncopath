// Atmosphere descriptors: the "ambiance/mood" palette for reactive visuals.
//
//   brightness — log-scaled spectral centroid: bright/airy vs dark/muffled
//   dynamics   — crest factor (peak ÷ RMS): punchy/percussive vs flat/dense
//   activity   — smoothed onset-flux density: how busy/agitated the texture is
//
// All three are normalized to 0..1 and EMA-smoothed. The normalization
// constants below are calibrated against the test tracks; adjust them
// deliberately if the source material changes character.

const BRIGHT_TAU = 0.3;    // brightness EMA time constant (s)
const DYN_TAU = 0.5;       // dynamics EMA time constant (s)
const ACT_TAU = 0.4;       // activity EMA time constant (s)

const CREST_FLOOR = 1.2;   // dense/sustained material maps to ~0
const CREST_RANGE = 2.8;   // crest span mapped onto 0..1 (peak ≈ 4.0)
const FLUX_GAIN = 25;      // raw flux → 0..1 activity scale

export class AtmosphereAnalyzer {
  constructor() {
    this.brightness = 0;
    this.dynamics = 0;
    this.activity = 0;
  }

  /**
   * @param {{ freqData: Uint8Array, timeData: Uint8Array, flux: number,
   *           sampleRate: number, fftSize: number, dt: number }} input
   */
  process({ freqData, timeData, flux, sampleRate, fftSize, dt }) {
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
  }

  /** Idle: fade all descriptors toward zero. */
  decayIdle(dt) {
    const decay = Math.exp(-dt * 3);
    this.brightness *= decay;
    this.dynamics *= decay;
    this.activity *= decay;
  }

  reset() {
    this.brightness = 0;
    this.dynamics = 0;
    this.activity = 0;
  }
}
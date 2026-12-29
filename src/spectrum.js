// FFT → render spectrum (log-resampled, faded), band energies, RMS level,
// and the low-pass-weighted spectral flux that feeds beat detection.
//
// All smoothing constants are tuned; change them deliberately.

const BAND_SMOOTH_TAU = 1 / 14;  // bass/mid/treble EMA
const LEVEL_SMOOTH_TAU = 1 / 8;  // RMS level EMA
const FADE_TAU = 1 / 6;          // spectrum fade-in/out
const LEVEL_GAIN = 1.4;          // RMS → 0..1 headroom

export class SpectrumAnalyzer {
  /** @param {number} fftSize */
  constructor(fftSize) {
    this.fftSize = fftSize;
    /** Log-resampled render spectrum (0..255), bass → treble. */
    this.spectrum = new Uint8Array(fftSize / 2);
    this.rawRender = new Uint8Array(fftSize / 2);
    this.rawSpectrum = new Uint8Array(fftSize / 2);
    this.prevSpectrum = new Uint8Array(fftSize / 2);
    /** @type {Float32Array|null} per-log-bin kick-focused flux weights */
    this.fluxWeights = null;
    this.spectrumFade = 0;
    this.sub = 0;
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.level = 0;
  }

  /**
   * Per-bin weights for spectral flux: full weight on kick/bass fundamentals,
   * suppressed treble so hi-hat chatter doesn't register as beats.
   * @param {number} sampleRate
   */
  computeFluxWeights(sampleRate) {
    const N = this.fftSize / 2;
    const fMin = 30;
    const fMax = Math.min(16000, sampleRate * 0.45);
    const ratio = fMax / fMin;
    this.fluxWeights = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const fc = fMin * Math.pow(ratio, (i + 0.5) / N);
      this.fluxWeights[i] = 1 / (1 + Math.pow(fc / 550, 2));
    }
  }

  /** Average magnitude over a frequency band (0..1). */
  bandAvg(src, loHz, hiHz, binHz) {
    const lo = Math.max(1, Math.floor(loHz / binHz));
    const hi = Math.min(src.length - 1, Math.ceil(hiHz / binHz));
    let sum = 0;
    for (let i = lo; i <= hi; i++) sum += src[i];
    return sum / ((hi - lo + 1) * 255);
  }

  /**
   * Resample linear FFT bins onto a log-frequency axis (30 Hz .. ~16 kHz) so
   * energy spreads by perceived pitch instead of clustering in the first few
   * percent. Writes raw magnitudes (no fade) into dst.
   */
  resampleLog(src, dst, sampleRate) {
    const N = dst.length;
    const binHz = sampleRate / this.fftSize;
    const fMin = 30;
    const fMax = Math.min(16000, sampleRate * 0.45);
    const ratio = fMax / fMin;
    const bins = src.length;
    for (let i = 0; i < N; i++) {
      const f0 = fMin * Math.pow(ratio, i / N);
      const f1 = fMin * Math.pow(ratio, (i + 1) / N);
      const b0 = Math.max(0, Math.min(bins - 1, Math.floor(f0 / binHz)));
      const b1 = Math.max(b0 + 1, Math.min(bins, Math.ceil(f1 / binHz)));
      let sum = 0;
      for (let b = b0; b < b1; b++) sum += src[b];
      dst[i] = sum / (b1 - b0);
    }
  }

  /**
   * Process one frame of FFT data.
   * @param {{ freqData: Uint8Array, timeData: Uint8Array,
   *           freqDataFast: Uint8Array, sampleRate: number, dt: number }} input
   * @returns {{ spectrum: Uint8Array, sub: number, bass: number, mid: number,
   *             treble: number, level: number, flux: number }}
   */
  process({ freqData, timeData, freqDataFast, sampleRate, dt }) {
    const binHz = sampleRate / this.fftSize;
    // sub (20–60 Hz) is the kick/sub range, a low subset of the bass band
    // (20–250 Hz); kept separate so visuals can react to sub swells apart
    // from the bassline.
    const subRaw = this.bandAvg(freqData, 20, 60, binHz);
    const bassRaw = this.bandAvg(freqData, 20, 250, binHz);
    const midRaw = this.bandAvg(freqData, 250, 2000, binHz);
    const trebRaw = this.bandAvg(freqData, 2000, 10000, binHz);

    let sum = 0;
    for (let i = 0; i < timeData.length; i++) {
      const v = (timeData[i] - 128) / 128;
      sum += v * v;
    }
    const levelRaw = Math.min(1, Math.sqrt(sum / timeData.length) * LEVEL_GAIN);

    const k = 1 - Math.exp(-dt / BAND_SMOOTH_TAU);
    this.sub += (subRaw - this.sub) * k;
    this.bass += (bassRaw - this.bass) * k;
    this.mid += (midRaw - this.mid) * k;
    this.treble += (trebRaw - this.treble) * k;
    this.level += (levelRaw - this.level) * (1 - Math.exp(-dt / LEVEL_SMOOTH_TAU));

    // Render spectrum with fade-in/out, log-frequency resampled.
    this.spectrumFade += (1 - this.spectrumFade) * (1 - Math.exp(-dt / FADE_TAU));
    this.resampleLog(freqData, this.rawRender, sampleRate);
    for (let i = 0; i < this.spectrum.length; i++) {
      this.spectrum[i] = this.rawRender[i] * this.spectrumFade;
    }

    // Detection spectrum (fast analyser) + weighted spectral flux: positive
    // magnitude change on the log axis (kick-focused).
    this.resampleLog(freqDataFast, this.rawSpectrum, sampleRate);
    let flux = 0;
    for (let i = 0; i < this.rawSpectrum.length; i++) {
      const d = this.rawSpectrum[i] - this.prevSpectrum[i];
      if (d > 0) flux += this.fluxWeights[i] * d;
    }
    flux /= this.rawSpectrum.length * 255;
    this.prevSpectrum.set(this.rawSpectrum);

    return {
      spectrum: this.spectrum,
      sub: this.sub,
      bass: this.bass, mid: this.mid, treble: this.treble, level: this.level,
      flux,
    };
  }

  /** Idle: everything decays, bars sink. */
  decayIdle(dt) {
    const decay = Math.exp(-dt * 3);
    this.sub *= decay;
    this.bass *= decay;
    this.mid *= decay;
    this.treble *= decay;
    this.level *= decay;
    this.spectrumFade *= Math.exp(-dt * 2);
    for (let i = 0; i < this.spectrum.length; i++) {
      this.spectrum[i] *= this.spectrumFade;
    }
    this.prevSpectrum.fill(0);
  }

  reset() {
    this.spectrumFade = 0;
    this.sub = this.bass = this.mid = this.treble = this.level = 0;
    this.prevSpectrum.fill(0);
    this.spectrum.fill(0);
  }
}
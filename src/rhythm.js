// Beat detection, tempo estimation and the beat grid.
//
// Tempo: inter-onset intervals are folded by octaves into the felt-beat range
// (80–200 BPM), histogrammed, and the dominant period wins. The grid
// re-anchors on tempo changes and dies when confidence drops or onsets go
// stale (breakdowns).

const IOI_LO = 0.30;
const IOI_HI = 0.75;
const IOI_BIN = 0.015;
const IOI_BINS = Math.round((IOI_HI - IOI_LO) / IOI_BIN);
const GRID_CONF = 0.35;  // min histogram-peak confidence to run the grid
const SNAP_TOL = 0.10;   // max onset-to-grid distance that snaps the phase
// Period refinement: average the actual (folded) IOI values within this
// window of the histogram peak. Real values beat bin centers — the peak bin
// plus parabolic interpolation is biased 2–3% by quantization + onset jitter.
const IOI_WINDOW = 0.05;

const REFRACTORY = 0.30;   // s between beat firings (gates eighth notes)
const FLUX_HIST = 90;      // ~1.5 s of flux history for the adaptive threshold
const ONSET_HIST = 24;     // recent onsets kept for tempo estimation
const BEAT_HIST = 64;      // recent beat firings kept (debug/analysis)

export class RhythmDetector {
  /**
   * @param {number|null} sensitivityK std-dev multiplier for the adaptive
   *   threshold; null disables beat detection.
   */
  constructor(sensitivityK = 2.2) {
    this.sensitivityK = sensitivityK;
    this.beatStrength = 0;   // strength of the last beat (0..1)
    this.beatAge = 10;       // seconds since last beat (large = none recent)
    this.beatCount = 0;
    this.lastBeatAt = -10;
    /** @type {number[]} */ this.fluxHist = [];
    /** @type {number[]} */ this.onsetTimes = [];
    /** @type {number[]} */ this.beatTimes = [];
    this.ioiHist = new Float32Array(IOI_BINS);
    this._ioiSmooth = new Float32Array(IOI_BINS);
    /** @type {number[]} */ this._foldedIOIs = [];
    this.tempo = null;       // estimated beat period (seconds)
    this.tempoConf = 0;      // 0..1 histogram-peak confidence
    this.gridNext = null;    // predicted time of the next grid beat
  }

  /** @param {number|null} k */
  setSensitivity(k) { this.sensitivityK = k; }

  /**
   * Process one frame.
   * @param {{ flux: number, level: number, now: number, dt: number }} input
   *   flux: weighted spectral flux; level: RMS (ghost-beat gate);
   *   now: context time (s); dt: frame delta (s).
   * @returns {{ beatFired: boolean, strength: number, ghost: boolean }}
   */
  process({ flux, level, now, dt }) {
    let beatFired = false, strength = 0, ghost = false;

    this.fluxHist.push(flux);
    if (this.fluxHist.length > FLUX_HIST) this.fluxHist.shift();

    if (this.sensitivityK !== null && now - this.lastBeatAt > REFRACTORY) {
      // Robust adaptive threshold: median + K·robust-std over ~1.5 s of
      // history. Median/MAD resist contamination by the beat spikes
      // themselves — mean+std gets pulled up by past kicks and then misses
      // the next ones. The refractory also gates out eighth-note intervals
      // (~0.23 s at 128 BPM), biasing toward the quarter grid.
      const fLen = this.fluxHist.length;
      const sorted = Array.from(this.fluxHist).sort((a, b) => a - b);
      const fMed = sorted[fLen >> 1];
      const devs = Array.from(this.fluxHist, (v) => Math.abs(v - fMed)).sort((a, b) => a - b);
      const fSigma = 1.4826 * devs[fLen >> 1] + 0.002;
      const fThresh = fMed + this.sensitivityK * fSigma + 0.003;

      // Flux-only detection: the log-resampled spectrum spreads each low FFT
      // bin across many log bins, so even pure sub kicks produce strong flux.
      const fluxHit = fLen >= 20 && flux > fThresh && flux > 0.01;

      if (fluxHit) {
        this.lastBeatAt = now;
        // strength: how far the onset exceeds the threshold, relative to it
        const fRatio = Math.max(0, (flux - fThresh) / (fThresh + 0.01));
        this.beatStrength = Math.min(1, 0.30 + 0.70 * fRatio);
        this.beatAge = 0;
        this.beatCount++;
        this.beatTimes.push(now);
        if (this.beatTimes.length > BEAT_HIST) this.beatTimes.shift();

        this.onsetTimes.push(now);
        if (this.onsetTimes.length > ONSET_HIST) this.onsetTimes.shift();
        this.updateTempo();
        if (this.gridNext !== null) {
          const k = Math.round((now - this.gridNext) / this.tempo);
          const g = this.gridNext + k * this.tempo;
          if (Math.abs(now - g) < SNAP_TOL) this.gridNext = g + this.tempo;
        }
        beatFired = true;
        strength = this.beatStrength;
      }
    }

    // Grid ghost: a predicted grid beat passed without a detected onset —
    // fire a reduced-strength pulse. Recovers kicks the flux threshold
    // missed. Gated by confidence, a level floor, and the refractory.
    if (this.gridNext !== null && this.tempoConf >= GRID_CONF && level > 0.04) {
      if (now - this.gridNext > 2 * this.tempo) {
        this.gridNext = now + this.tempo; // badly stale: resync
      } else if (now >= this.gridNext) {
        if (now - this.lastBeatAt > REFRACTORY) {
          this.lastBeatAt = this.gridNext;
          this.beatStrength = 0.25 + 0.35 * this.tempoConf;
          this.beatAge = 0;
          this.beatCount++;
          this.beatTimes.push(this.gridNext);
          if (this.beatTimes.length > BEAT_HIST) this.beatTimes.shift();
          beatFired = true;
          strength = this.beatStrength;
          ghost = true;
        }
        this.gridNext += this.tempo;
      }
    }

    // stale grid: no onset for a while (breakdown) — drop it
    if (this.gridNext !== null && this.onsetTimes.length &&
        now - this.onsetTimes[this.onsetTimes.length - 1] > 4) {
      this.gridNext = null;
      this.tempoConf = 0;
    }

    return { beatFired, strength, ghost };
  }

  /**
   * Phase within the current beat (0..1), or null when the grid isn't locked.
   * @param {number} now context time (s)
   * @returns {number|null}
   */
  phase(now) {
    if (this.gridNext === null || this.tempo === null) return null;
    const p = 1 - (this.gridNext - now) / this.tempo;
    return p < 0 ? 0 : (p > 1 ? 1 : p);
  }

  /**
   * Estimate the beat period from recent onsets and maintain the beat grid.
   * Inter-onset intervals are folded by octaves into [IOI_LO, IOI_HI) so
   * eighth notes and half notes land in the same bucket as the felt quarter;
   * the smoothed histogram peak localizes the dominant region, then the
   * period is refined by averaging the actual IOI values near that peak.
   */
  updateTempo() {
    const t = this.onsetTimes;
    this.tempoConf = 0;
    if (t.length < 6) { this.gridNext = null; return; }

    const hist = this.ioiHist;
    hist.fill(0);
    const folded = this._foldedIOIs;
    folded.length = 0;
    let pairs = 0;
    for (let i = 1; i < t.length; i++) {
      let d = t[i] - t[i - 1];
      while (d > IOI_HI) d /= 2;
      while (d < IOI_LO) d *= 2;
      const b = Math.floor((d - IOI_LO) / IOI_BIN);
      if (b >= 0 && b < IOI_BINS) { hist[b]++; pairs++; folded.push(d); }
    }
    if (pairs < 5) { this.gridNext = null; return; }

    // [1,2,3,2,1] smoothing; peak bin = dominant inter-onset interval
    const sm = this._ioiSmooth;
    let best = 0, bestVal = -1;
    for (let b = 0; b < IOI_BINS; b++) {
      const h = (i) => (i < 0 || i >= IOI_BINS) ? 0 : hist[i];
      sm[b] = h(b - 2) + 2 * h(b - 1) + 3 * h(b) + 2 * h(b + 1) + h(b + 2);
      if (sm[b] > bestVal) { bestVal = sm[b]; best = b; }
    }
    // normalized so a perfectly periodic onset stream scores 1.0
    this.tempoConf = bestVal / (3 * pairs);
    if (this.tempoConf < GRID_CONF) { this.gridNext = null; return; }

    // Refine the period: average the actual IOI values near the peak bin.
    // The histogram only localizes the dominant region; averaging real values
    // cancels onset jitter and avoids the bin-quantization bias (±IOI_BIN/2).
    const peakCenter = IOI_LO + (best + 0.5) * IOI_BIN;
    let sum = 0, count = 0;
    for (const d of folded) {
      if (Math.abs(d - peakCenter) <= IOI_WINDOW) { sum += d; count++; }
    }
    const period = count >= 3 ? sum / count : peakCenter;

    const changed = this.tempo === null || Math.abs(period - this.tempo) / this.tempo > 0.12;
    if (changed) this.tempo = period;
    if (changed || this.gridNext === null) {
      this.gridNext = t[t.length - 1] + this.tempo;
    }
  }

  /** Idle: decay the beat envelope, clear the flux history. */
  decayIdle(dt) {
    this.beatStrength *= Math.exp(-dt * 4);
    this.fluxHist.length = 0;
  }

  /** Clear tempo/grid/flux state (keeps beat envelope fields). */
  resetGrid() {
    this.onsetTimes.length = 0;
    this.beatTimes.length = 0;
    this.ioiHist.fill(0);
    this.tempo = null;
    this.tempoConf = 0;
    this.gridNext = null;
    this.fluxHist.length = 0;
  }

  /** Full reset including the beat envelope. */
  reset() {
    this.resetGrid();
    this.beatStrength = 0;
    this.beatAge = 10;
    this.beatCount = 0;
    this.lastBeatAt = -10;
  }
}
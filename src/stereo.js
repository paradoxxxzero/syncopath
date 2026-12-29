// Stereo width & panorama from the split L/R time-domain signals.
//
//   width    — inter-channel decorrelation: 0 = mono (L ≡ R), 1 = wide
//   panorama — L/R power balance: 0 = hard left, 0.5 = centre, 1 = hard right
//   levelL/R — per-channel energy: how much each side is driving (for
//              stereo-first visuals, e.g. an X-Y scope where L deflects X)
//
// All are EMA-smoothed into 0..1. The tap is the file-playback (gain) path;
// capture sources are analysed in mono, so these read mono-ish for mic/system.
//
// Width is 1 − correlation. A hard-panned source (one channel silent) has
// correlation ≈ 0 and therefore reads "wide" even though panorama correctly
// reports the extreme balance — combine the two axes to tell the cases apart.

const WIDTH_TAU = 0.4;     // s, width EMA time constant
const PAN_TAU = 0.25;      // s, panorama EMA time constant (balance moves faster)
const LEVEL_TAU = 0.08;    // s, per-channel level EMA (fast — follows the signal)
const LEVEL_GAIN = 2.5;    // scales AC RMS (~0.1–0.4 typical) up toward 0..1
const EPS = 1e-9;

export class StereoAnalyzer {
  constructor() {
    this.width = 0;
    this.panorama = 0.5;   // neutral = centre
    this.levelL = 0;
    this.levelR = 0;
  }

  /**
   * @param {{ timeDataL: Uint8Array, timeDataR: Uint8Array, dt: number }} input
   */
  process({ timeDataL, timeDataR, dt }) {
    const n = timeDataL.length;
    let sumL = 0, sumR = 0;
    for (let i = 0; i < n; i++) {
      sumL += timeDataL[i];
      sumR += timeDataR[i];
    }
    const meanL = sumL / n;
    const meanR = sumR / n;

    // centred second moments + cross moment (÷128 → roughly unit scale)
    let varL = 0, varR = 0, cov = 0;
    for (let i = 0; i < n; i++) {
      const l = (timeDataL[i] - meanL) / 128;
      const r = (timeDataR[i] - meanR) / 128;
      varL += l * l;
      varR += r * r;
      cov += l * r;
    }
    varL /= n; varR /= n; cov /= n;

    // inter-channel correlation, −1..1 (1 = mono, 0 = decorrelated)
    const corr = cov / (Math.sqrt(varL * varR) + EPS);
    let widthTarget = 1 - corr;
    if (widthTarget < 0) widthTarget = 0;
    else if (widthTarget > 1) widthTarget = 1;

    // L/R power balance, −1..1 → 0..1
    const balance = (varR - varL) / (varR + varL + EPS);
    let panTarget = 0.5 + 0.5 * balance;
    if (panTarget < 0) panTarget = 0;
    else if (panTarget > 1) panTarget = 1;

    this.width += (widthTarget - this.width) * (1 - Math.exp(-dt / WIDTH_TAU));
    this.panorama += (panTarget - this.panorama) * (1 - Math.exp(-dt / PAN_TAU));

    // per-channel energy: AC RMS of each side, scaled into 0..1
    const lvlL = Math.min(1, Math.sqrt(varL) * LEVEL_GAIN);
    const lvlR = Math.min(1, Math.sqrt(varR) * LEVEL_GAIN);
    const kLevel = 1 - Math.exp(-dt / LEVEL_TAU);
    this.levelL += (lvlL - this.levelL) * kLevel;
    this.levelR += (lvlR - this.levelR) * kLevel;
  }

  /** Idle: width fades to mono, panorama drifts back to centre, levels fade. */
  decayIdle(dt) {
    const decay = Math.exp(-dt * 3);
    this.width *= decay;
    this.panorama = 0.5 + (this.panorama - 0.5) * decay;
    this.levelL *= decay;
    this.levelR *= decay;
  }

  reset() {
    this.width = 0;
    this.panorama = 0.5;
    this.levelL = 0;
    this.levelR = 0;
  }
}
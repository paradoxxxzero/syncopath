// Section detection: a fast energy EMA (eShort) vs a slow baseline (eSlow).
//
// A drop is a *sudden* jump — detected as a fast rise in the gap (gapRate
// spiking above DROP_RATE). Detecting the rise rate is more robust than a
// level-crossing edge, which only fires if the gap dips below the threshold
// first. Builds and breakdowns are *gradual* gaps. The slow EMA needs ~10 s
// to establish a baseline, hence the warm-up gate: track start would
// otherwise fake a drop as eShort races ahead of a cold eSlow.

const SEC_TAU_SHORT = 1.5;   // fast energy EMA time constant (s)
const SEC_TAU_SLOW = 12;     // slow baseline EMA time constant (s)
const SEC_WARMUP = 8;        // s of playback before sections are trusted
// (covers the start transient: eShort races ahead of a cold eSlow, then the
// gap decays as eSlow converges — the slow rate crosses zero around t≈6.5,
// so detection must start after that or it catches a false build blip)
const DROP_RATE = 0.02;      // gap rise rate (gap/s) marking a sudden drop
const BUILD_GAP = 0.045;     // sustained moderate gap = build-up
const BREAK_GAP = -0.06;     // negative gap = breakdown
const DROP_FLOOR = 0.07;     // min absolute energy to call a drop/build
const DROP_REFRACTORY = 4;   // s between drop triggers
const DROP_HOLD = 3;         // s the 'drop' section persists after the impact
const DROP_DECAY = 0.9;      // drop impact envelope decay time constant (s)

// Build-up tension envelope: rise/decay rates and hysteresis thresholds.
const BUILD_RISE = 0.4;
const BUILD_FALL = 0.7;
const BUILD_ENTER = 0.45;
const BUILD_STAY = 0.15;
const BUILD_RATE_FLOOR = -0.002;
const GAP_RATE_FAST_TAU = 0.5;
const GAP_RATE_SLOW_TAU = 3.5;
const CALM_RISE = 0.3;
const CALM_FALL = 0.7;

export class SectionDetector {
  constructor() {
    this.eShort = 0;           // fast energy EMA
    this.eSlow = 0;            // slow baseline EMA
    this.prevGap = 0;          // previous fast−slow gap (for the rate estimate)
    this.gapRate = 0;          // fast d(gap)/dt — drop trigger (sudden rise)
    this.gapRateSlow = 0;      // slow d(gap)/dt — build gate (sustained trend)
    this.sectionTime = 0;      // s since last reset (warm-up gate)
    this.dropEnv = 0;          // decaying drop-impact envelope (0..1)
    this.dropHold = 0;         // s remaining of the 'drop' section hold
    this.buildTension = 0;     // rising tension during build-ups (0..1)
    this.calm = 0;             // breakdown calm (0..1)
    this.lastDropAt = -10;
    /** @type {'groove'|'build'|'drop'|'breakdown'} */
    this.section = 'groove';
  }

  /**
   * Process one frame.
   * @param {{ level: number, now: number, dt: number }} input
   * @returns {{ sectionChanged: boolean, from: string, to: string,
   *             dropFired: boolean, gap: number }}
   */
  process({ level, now, dt }) {
    this.sectionTime += dt;
    this.eShort += (level - this.eShort) * (1 - Math.exp(-dt / SEC_TAU_SHORT));
    this.eSlow += (level - this.eSlow) * (1 - Math.exp(-dt / SEC_TAU_SLOW));
    const gap = this.eShort - this.eSlow;
    // Two rates of the same d(gap)/dt signal. The fast rate catches a drop's
    // sudden rise; the slow rate tracks the multi-second trend for the build
    // gate. The slow rate needs a long tau (3.5 s): the sidechain ducking
    // makes d(gap)/dt oscillate at beat rate, and at a short tau that ripple
    // (~±0.009) is big enough to push gapRateSlow over the build gate during
    // a steady groove's transient decay — a false build. At tau 3.5 s the
    // ripple (~±0.005) stays under the decay trend, so only a genuine
    // sustained rise charges the build envelope.
    const rawRate = dt > 0 ? (gap - this.prevGap) / dt : 0;
    this.gapRate += (rawRate - this.gapRate) * (1 - Math.exp(-dt / GAP_RATE_FAST_TAU));
    this.gapRateSlow += (rawRate - this.gapRateSlow) * (1 - Math.exp(-dt / GAP_RATE_SLOW_TAU));
    this.prevGap = gap;
    this.dropEnv *= Math.exp(-dt / DROP_DECAY);
    if (this.dropHold > 0) this.dropHold -= dt;

    let dropFired = false;
    const from = this.section;

    if (this.sectionTime > SEC_WARMUP) {
      // Drop: a sudden energy jump. Requires real energy (eShort above the
      // floor) so silence/quiet passages can't register as a drop. The rate
      // spike itself lasts ~1 frame, so the impact envelope (dropEnv) carries
      // the visual and the 'drop' section is held for DROP_HOLD seconds.
      if (this.eShort > DROP_FLOOR && this.gapRate > DROP_RATE &&
          now - this.lastDropAt > DROP_REFRACTORY) {
        this.lastDropAt = now;
        this.dropEnv = 1;
        this.dropHold = DROP_HOLD;
        this.buildTension = 0;
        this.calm = 0;
        dropFired = true;
      }

      if (this.dropHold > 0) {
        this.section = 'drop';
      } else if (gap < BREAK_GAP) {
        // Breakdown: energy below the slow baseline. Breakdowns are quiet by
        // definition, so this is keyed on the gap alone — NOT gated by
        // eShort > DROP_FLOOR, which would swallow a deep breakdown.
        this.section = 'breakdown';
        this.calm = Math.min(1, this.calm + dt * CALM_RISE);
        this.buildTension = Math.max(0, this.buildTension - dt * BUILD_FALL);
      } else if (this.eShort > DROP_FLOOR) {
        // Build-up tension. The raw condition (gap elevated and rising) is
        // noisy on its own: a steady groove's sidechain blips it on ~30% of
        // the time, and its cold-start transient even holds a ~1-2 s
        // *plateau* that looks like a weak build. So charge a tension
        // envelope while the condition holds and let it decay otherwise,
        // then gate the section on the envelope — this makes detection
        // duration-selective. A steady groove net-discharges, and a short
        // transient plateau only charges below the entry threshold. A real
        // build holds the condition >80% for many seconds and charges to 1.0.
        // Hysteresis prevents flicker. The rate floor rejects the
        // cold-start transient's slow decay while passing a real build's
        // rising trend.
        const refractoryOk = now - this.lastDropAt > DROP_REFRACTORY;
        const buildCond = gap > BUILD_GAP && this.gapRateSlow > BUILD_RATE_FLOOR && refractoryOk;
        this.buildTension = buildCond
          ? Math.min(1, this.buildTension + dt * BUILD_RISE)
          : Math.max(0, this.buildTension - dt * BUILD_FALL);
        if (this.buildTension > (this.section === 'build' ? BUILD_STAY : BUILD_ENTER)) {
          this.section = 'build';
          this.calm = Math.max(0, this.calm - dt * CALM_FALL);
        } else {
          this.section = 'groove';
          this.calm = Math.max(0, this.calm - dt * CALM_FALL);
        }
      } else {
        // Quiet but not below baseline (quiet intro / lull): groove, and let
        // the tension envelopes decay rather than freezing.
        this.section = 'groove';
        this.buildTension = Math.max(0, this.buildTension - dt * BUILD_FALL);
        this.calm = Math.max(0, this.calm - dt * CALM_FALL);
      }
    } else {
      this.section = 'groove';
    }

    return {
      sectionChanged: this.section !== from,
      from,
      to: this.section,
      dropFired,
      gap,
    };
  }

  reset() {
    this.eShort = 0;
    this.eSlow = 0;
    this.prevGap = 0;
    this.gapRate = 0;
    this.gapRateSlow = 0;
    this.sectionTime = 0;
    this.dropEnv = 0;
    this.dropHold = 0;
    this.buildTension = 0;
    this.calm = 0;
    this.lastDropAt = -10;
    this.section = 'groove';
  }
}
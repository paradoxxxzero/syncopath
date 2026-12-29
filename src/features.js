// Per-frame feature object assembly.
//
// The feature object is the library's pull API contract: one plain object per
// frame, safe to destructure, with stable field names. Renderers consume
// whatever they need and ignore the rest.

/**
 * @typedef {Object} Features
 * @property {Uint8Array} spectrum   log-resampled spectrum (0..255), bass → treble
 * @property {number} sub            0..1 smoothed sub-bass energy (20–60 Hz)
 * @property {number} bass           0..1 smoothed low-band energy (20–250 Hz)
 * @property {number} mid            0..1 smoothed mid-band energy (250 Hz–2 kHz)
 * @property {number} treble         0..1 smoothed high-band energy (2–10 kHz)
 * @property {number} level          0..1 overall RMS
 * @property {number} brightness     0..1 spectral centroid (bright ↔ dark)
 * @property {number} dynamics       0..1 crest factor (punchy ↔ flat)
 * @property {number} activity       0..1 onset-flux density (busy ↔ calm)
 * @property {number} tonality       0..1 spectral flatness, inverted (noisy ↔ tonal)
 * @property {number} rolloff        0..1 spectral rolloff, 85% energy (dark ↔ bright)
 * @property {number} percussiveness 0..1 amplitude-envelope variability (smooth ↔ bursty)
 * @property {number} stereoWidth    0..1 inter-channel decorrelation (mono ↔ wide)
 * @property {number} panorama       0..1 L/R balance (left ↔ centre ↔ right)
 * @property {number} levelL         0..1 left-channel energy (AC RMS)
 * @property {number} levelR         0..1 right-channel energy (AC RMS)
 * @property {number} beatStrength   0..1 strength of the last beat
 * @property {number} beatAge        s since the last beat (capped at 10)
 * @property {number|null} tempo     beat period in seconds (null = not locked)
 * @property {number|null} bpm       60 / tempo
 * @property {number} tempoConf      0..1 tempo confidence
 * @property {number|null} beatPhase 0..1 phase within the current beat (null = no grid)
 * @property {'groove'|'build'|'drop'|'breakdown'} section
 * @property {number} dropEnv        0..1 decaying drop-impact envelope
 * @property {number} buildTension   0..1 build-up tension
 * @property {number} calm           0..1 breakdown calm
 */

/**
 * Assemble the feature object from the per-module results.
 * @param {Object} p
 * @returns {Features}
 */
export function buildFeatures(p) {
  return {
    spectrum: p.spectrum,
    sub: p.sub,
    bass: p.bass,
    mid: p.mid,
    treble: p.treble,
    level: p.level,
    brightness: p.brightness,
    dynamics: p.dynamics,
    activity: p.activity,
    tonality: p.tonality,
    rolloff: p.rolloff,
    percussiveness: p.percussiveness,
    stereoWidth: p.stereoWidth,
    panorama: p.panorama,
    levelL: p.levelL,
    levelR: p.levelR,
    beatStrength: p.beatStrength,
    beatAge: p.beatAge,
    tempo: p.tempo,
    bpm: p.tempo !== null && p.tempo !== undefined ? 60 / p.tempo : null,
    tempoConf: p.tempoConf,
    beatPhase: p.beatPhase,
    section: p.section,
    dropEnv: p.dropEnv,
    buildTension: p.buildTension,
    calm: p.calm,
  };
}

/** A zeroed feature object (no context / idle). @returns {Features} */
export function emptyFeatures(spectrum) {
  return buildFeatures({
    spectrum,
    sub: 0, bass: 0, mid: 0, treble: 0, level: 0,
    brightness: 0, dynamics: 0, activity: 0,
    tonality: 0, rolloff: 0, percussiveness: 0,
    stereoWidth: 0, panorama: 0.5, levelL: 0, levelR: 0,
    beatStrength: 0, beatAge: 10,
    tempo: null, tempoConf: 0, beatPhase: null,
    section: 'groove', dropEnv: 0, buildTension: 0, calm: 0,
  });
}
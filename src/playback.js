// File playback: decode, BufferSource transport, seek/loop.
// The audible path runs source → graph.gain → destination (+ analysis taps).

export class Playback {
  /**
   * @param {import('./graph.js').AudioGraph} graph
   * @param {{ onEnded?: () => void }} [hooks]
   */
  constructor(graph, { onEnded } = {}) {
    this.graph = graph;
    this.onEnded = onEnded;
    /** @type {AudioBuffer|null} */ this.buffer = null;
    /** @type {AudioBufferSourceNode|null} */ this.source = null;
    this.playing = false;
    this.loop = false;
    this.offset = 0;       // playback position when paused
    this.startedAt = 0;    // ctx.currentTime corresponding to offset 0
  }

  /** Decode an ArrayBuffer and start playback from the beginning. */
  async loadArrayBuffer(ab) {
    this.graph.ensureContext();
    // Decode before touching playback state: if the buffer is corrupt, the
    // currently-playing track keeps going instead of being left half-stopped
    // (stopSource() nulls the source but leaves `playing` set).
    const buffer = await this.graph.ctx.decodeAudioData(ab);
    this.stopSource();
    this.buffer = buffer;
    this.offset = 0;
    this.play();
  }

  /** Fetch a URL, decode and start playback. */
  async loadUrl(url) {
    this.graph.ensureContext();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return this.loadArrayBuffer(await res.arrayBuffer());
  }

  play() {
    if (!this.buffer) return;
    this.graph.ensureContext();
    this.stopSource();
    const ctx = this.graph.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = this.loop;
    src.connect(this.graph.gain);
    src.onended = () => {
      if (this.source === src && !this.loop) {
        this.playing = false;
        this.offset = 0;
        this.source = null;
        if (this.onEnded) this.onEnded();
      }
    };
    const off = Math.min(this.offset, this.buffer.duration);
    src.start(0, off);
    this.source = src;
    this.startedAt = ctx.currentTime - off;
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.currentTime;
    this.stopSource();
    this.playing = false;
  }

  stopSource() {
    if (this.source) {
      this.source.onended = null;
      try { this.source.stop(); } catch { /* already stopped */ }
      this.source.disconnect();
      this.source = null;
    }
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Seek to time t (s), clamped to the buffer. */
  seek(t) {
    if (!this.buffer) return;
    t = Math.max(0, Math.min(t, this.buffer.duration - 0.01));
    if (this.playing) {
      this.offset = t;
      this.play();
    } else {
      this.offset = t;
    }
  }

  setLoop(b) {
    this.loop = b;
    if (this.source) this.source.loop = b;
  }

  /** Current playback position (s). */
  get currentTime() {
    const ctx = this.graph.ctx;
    if (!ctx) return 0;
    return this.playing ? ctx.currentTime - this.startedAt : this.offset;
  }

  get duration() { return this.buffer ? this.buffer.duration : 0; }
}
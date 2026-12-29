// Minimal event emitter (zero deps). Events carry plain data objects.

export class Emitter {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this._listeners = new Map();
  }

  /** Subscribe. Returns this for chaining. */
  on(event, cb) {
    let set = this._listeners.get(event);
    if (!set) { set = new Set(); this._listeners.set(event, set); }
    set.add(cb);
    return this;
  }

  /** Unsubscribe. */
  off(event, cb) {
    const set = this._listeners.get(event);
    if (set) set.delete(cb);
    return this;
  }

  /** Subscribe once. */
  once(event, cb) {
    const wrap = (data) => { this.off(event, wrap); cb(data); };
    return this.on(event, wrap);
  }

  /** Fire all listeners for an event. */
  emit(event, data) {
    const set = this._listeners.get(event);
    if (set) for (const cb of set) cb(data);
    return this;
  }

  /** Drop all listeners (optionally for one event). */
  removeAllListeners(event) {
    if (event) this._listeners.delete(event);
    else this._listeners.clear();
    return this;
  }
}
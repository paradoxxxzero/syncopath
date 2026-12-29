// Live capture sources: microphone + system loopback.
//
// Capture sources connect straight to the two analysers (NOT through the
// audible gain), so monitoring never feeds back.

const CAPTURE_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export class CaptureManager {
  /** @param {import('./graph.js').AudioGraph} graph */
  constructor(graph) {
    this.graph = graph;
    this.systemActive = false;
    /** @type {MediaStream|null} */ this.systemStream = null;
    /** @type {MediaStreamAudioSourceNode|null} */ this.systemSource = null;
    this.micActive = false;
    /** @type {MediaStream|null} */ this.micStream = null;
    /** @type {MediaStreamAudioSourceNode|null} */ this.micSource = null;
  }

  /**
   * Find the loopback device created by tools/system_audio.sh. Device labels
   * are only exposed after mic permission is granted, so if labels are empty
   * we request permission with a throwaway capture first.
   * @returns {Promise<MediaDeviceInfo|null>}
   */
  async findSystemDevice() {
    const find = (devices) =>
      devices.find((d) => d.kind === 'audioinput' && /loopback/i.test(d.label));
    let devices = await navigator.mediaDevices.enumerateDevices();
    let loopback = find(devices);
    if (!loopback && devices.some((d) => d.kind === 'audioinput' && d.label === '')) {
      try {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
        tmp.getTracks().forEach((t) => t.stop());
      } catch {
        return null; // user denied permission
      }
      devices = await navigator.mediaDevices.enumerateDevices();
      loopback = find(devices);
    }
    return loopback || null;
  }

  /**
   * Start capturing the system loopback device.
   * @param {string} [deviceId]
   * @returns {Promise<MediaStream>}
   */
  async startSystemAudio(deviceId) {
    this.graph.ensureContext();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        ...CAPTURE_CONSTRAINTS,
      },
    });
    this.systemStream = stream;
    this.systemSource = this.graph.ctx.createMediaStreamSource(stream);
    this.systemSource.connect(this.graph.analyser);
    this.systemSource.connect(this.graph.analyserFast);
    this.systemActive = true;
    return stream;
  }

  stopSystemAudio() {
    if (this.systemSource) {
      this.systemSource.disconnect();
      this.systemSource = null;
    }
    if (this.systemStream) {
      this.systemStream.getTracks().forEach((t) => t.stop());
      this.systemStream = null;
    }
    this.systemActive = false;
  }

  /**
   * Start capturing the default microphone.
   * @returns {Promise<MediaStream>}
   */
  async startMic() {
    this.graph.ensureContext();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...CAPTURE_CONSTRAINTS } });
    this.micStream = stream;
    this.micSource = this.graph.ctx.createMediaStreamSource(stream);
    this.micSource.connect(this.graph.analyser);
    this.micSource.connect(this.graph.analyserFast);
    this.micActive = true;
    return stream;
  }

  stopMic() {
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    this.micActive = false;
  }
}
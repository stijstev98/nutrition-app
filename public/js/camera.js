import { GLARE, judge, loadReader, measure, problemWith, readFrame, sharpness } from './detector.js';

const PHOTO_EDGE = 2048;
const SAMPLE_MS = 160;
const READ_WIDTH = 1100; // enough for small print, and still about a second to read
const STALE_MS = 800;
const TILE = 280;

const canvasOf = (width, height) => Object.assign(document.createElement('canvas'), { width: Math.round(width), height: Math.round(height) });
const toJpeg = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not save the photo.'))), 'image/jpeg', 0.9);
});

/** Runs the live camera. Reports hints, and calls onphoto(blob) once. */
export class Camera {
  constructor({ video, guide, onstatus, onphoto }) {
    Object.assign(this, { video, guide, onstatus, onphoto, auto: true, reading: false, session: 0 });
    this.reset();
    this.sample = canvasOf(160, 200);
    this.detail = canvasOf(TILE * 4, TILE);
  }

  /** Forgets what was seen so far. */
  reset() {
    this.readings = [];
    this.found = false;
    this.best = null;
  }

  async start() {
    const session = ++this.session;
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotSupportedError');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
    });
    if (session !== this.session) return stream.getTracks().forEach((t) => t.stop()); // left while the prompt was open
    this.stream = stream;
    this.track = stream.getVideoTracks()[0];
    this.video.srcObject = stream;
    await this.video.play();
    const can = this.track.getCapabilities?.() ?? {};
    this.hasTorch = Boolean(can.torch);
    if (can.focusMode?.includes('continuous')) this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    loadReader().catch(() => { this.auto = false; this.unavailable = true; });
    this.reset();
    this.timer = setInterval(() => this.tick(), SAMPLE_MS);
  }

  stop() {
    this.session++;
    clearInterval(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  async torch(on) {
    await this.track?.applyConstraints({ advanced: [{ torch: on }] });
  }

  /** The guide frame in camera pixels; the video fills its box like object-fit: cover. */
  region() {
    const box = this.video.getBoundingClientRect();
    const guide = this.guide.getBoundingClientRect();
    const { videoWidth: w, videoHeight: h } = this.video;
    const scale = Math.max(box.width / w, box.height / h);
    const x = Math.max(0, (guide.left - box.left - (box.width - w * scale) / 2) / scale);
    const y = Math.max(0, (guide.top - box.top - (box.height - h * scale) / 2) / scale);
    return { x, y, width: Math.min(w - x, guide.width / scale), height: Math.min(h - y, guide.height / scale) };
  }

  tick() {
    if (!this.video.videoWidth || document.hidden) return;
    if (!this.auto) {
      this.onstatus({ hint: this.unavailable ? 'Fit the label in the frame and tap the button' : 'Tap the button to take the photo' });
      return;
    }
    const area = this.region();
    const small = this.sample.getContext('2d', { willReadFrequently: true });
    small.drawImage(this.video, area.x, area.y, area.width, area.height, 0, 0, this.sample.width, this.sample.height);
    const light = measure(small.getImageData(0, 0, this.sample.width, this.sample.height));

    // Judge sharpness on the crispest part of a band at full resolution: the middle may well be blank.
    const { width: dw, height: dh } = this.detail;
    const fine = this.detail.getContext('2d', { willReadFrequently: true });
    fine.drawImage(this.video, area.x + (area.width - dw) / 2, area.y + (area.height - dh) / 2, dw, dh, 0, 0, dw, dh);
    const sharp = Math.max(...[0, 1, 2, 3].map((i) => sharpness(fine.getImageData(i * TILE, 0, TILE, dh))));
    const problem = problemWith(light, sharp);

    // Hands always shake a little. While one frame is being read, keep the sharpest of the ones that follow.
    const now = performance.now();
    if (!problem && (!this.best || sharp > this.best.sharp || now - this.best.at > STALE_MS)) {
      this.best = { sharp, at: now, glare: light.glare, photo: this.grab(), text: this.crop(area) };
    }
    if (problem) this.onstatus({ hint: problem, bad: true });
    else if (!this.found) this.onstatus({ hint: 'Looking for a nutrition label' });
    if (this.best && !this.reading) this.examine();
  }

  crop(area) {
    const scale = READ_WIDTH / area.width;
    const canvas = canvasOf(READ_WIDTH, area.height * scale);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(this.video, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  async examine() {
    const { session, best } = this;
    this.reading = true;
    this.best = null;
    try {
      const result = await readFrame(best.text);
      if (session !== this.session || !this.auto) return;
      this.readings = [...this.readings.slice(-2), result];
      const { table, ready } = judge(this.readings);
      this.found = table;
      this.onstatus({
        found: table,
        hint: ready ? 'Got it' : !table ? 'Looking for a nutrition label'
          : best.glare > GLARE ? 'Too much glare. Tilt the package.' : 'Fit the whole table in the frame',
      });
      if (ready) {
        clearInterval(this.timer);
        await new Promise((r) => setTimeout(r, 250)); // long enough to see that it worked
        if (session === this.session) await this.finish(best.photo); // the frame that was just read, so it is legible
      }
    } catch (error) {
      console.error(error);
      this.auto = false;
      this.unavailable = true;
    } finally {
      this.reading = false;
    }
  }

  grab() {
    const { videoWidth: w, videoHeight: h } = this.video;
    const scale = Math.min(1, PHOTO_EDGE / Math.max(w, h));
    const canvas = canvasOf(w * scale, h * scale);
    canvas.getContext('2d').drawImage(this.video, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  async shoot() {
    if (this.video.videoWidth) await this.finish(this.grab());
  }

  async finish(canvas) {
    const { session } = this;
    clearInterval(this.timer);
    const blob = await toJpeg(canvas);
    if (session !== this.session) return;
    this.stop();
    this.onphoto(blob);
  }
}

/** Shrinks a picked photo to what the model can use, upright and as JPEG. */
export async function prepareFile(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Error('This file could not be opened as a photo. Try a JPEG or PNG.');
  });
  const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = canvasOf(bitmap.width * scale, bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return toJpeg(canvas);
}

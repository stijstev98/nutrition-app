import { GLARE, loadReader, measure, problemWith, readFrame, sharpness } from './detector.js';

const PHOTO_EDGE = 2048;
const SAMPLE_MS = 160;

const canvasOf = (width, height) => Object.assign(document.createElement('canvas'), { width: Math.round(width), height: Math.round(height) });
const toJpeg = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not save the photo.'))), 'image/jpeg', 0.9);
});

/** Runs the live camera. Reports hints and found nutrients, and calls onphoto(blob) once. */
export class Camera {
  constructor({ video, guide, onstatus, onphoto }) {
    Object.assign(this, { video, guide, onstatus, onphoto, auto: true, reading: false, steady: 0, streak: 0, session: 0 });
    this.sample = canvasOf(160, 200);
    this.detail = canvasOf(480, 360);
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
    const light = measure(small.getImageData(0, 0, this.sample.width, this.sample.height), this.previous);
    this.previous = light.grey;

    const { width: dw, height: dh } = this.detail;
    const fine = this.detail.getContext('2d', { willReadFrequently: true });
    fine.drawImage(this.video, area.x + (area.width - dw) / 2, area.y + (area.height - dh) / 2, dw, dh, 0, 0, dw, dh);
    const problem = problemWith(light, sharpness(fine.getImageData(0, 0, dw, dh)));

    this.steady = problem ? 0 : this.steady + 1;
    if (problem) this.onstatus({ hint: problem, bad: true });
    else if (!this.reading && !this.found) this.onstatus({ hint: 'Looking for a nutrition label' });
    if (this.steady >= 2 && !this.reading) this.examine(area, light.glare);
  }

  async examine(area, glare) {
    this.reading = true;
    const { session } = this;
    const photo = this.grab();
    const scale = Math.min(2, 1100 / area.width);
    const crop = canvasOf(area.width * scale, area.height * scale);
    const context = crop.getContext('2d');
    context.filter = 'grayscale(1)';
    context.drawImage(this.video, area.x, area.y, area.width, area.height, 0, 0, crop.width, crop.height);
    try {
      const result = await readFrame(crop);
      if (session !== this.session || !this.auto) return;
      const isLabel = result.count >= 2 && result.numbers >= 4;
      this.found = isLabel;
      const enough = result.numbers >= 7 && result.count >= 5;
      this.streak = enough ? this.streak + 1 : 0;
      this.onstatus({
        found: isLabel ? result.found : null,
        hint: !isLabel ? 'Looking for a nutrition label' : enough ? 'Got it, hold still' : glare > GLARE ? 'Too much glare. Tilt the package.' : 'Fit the whole table in the frame',
      });
      // Text recognition misses a word now and then, so five of seven counts if it happens twice in a row.
      if (enough && (result.count >= 6 || this.streak >= 2)) {
        clearInterval(this.timer);
        this.onstatus({ hint: 'Got it', found: result.found });
        await new Promise((r) => setTimeout(r, 500)); // long enough to see what was found
        if (session === this.session) await this.finish(photo);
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

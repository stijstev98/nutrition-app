// Decides when a camera frame is worth sending: first cheap light and sharpness checks,
// then on-device text recognition to confirm that the nutrition rows are really in view.

/** The seven values every European label must carry, with word stems in the languages of the EU. */
export const REQUIRED = [
  ['Energy', /k[jl]\b|kcal|energ|brennwert|enerx/],
  ['Fat', /\bvet|\bfat|\bfett|\bgras|lipid|\bfedt|t[lt]uszcz|\btuk|zsir|\brasva|masc|\briebal|\btauk/],
  ['Saturates', /sat+ur|verzadig|gesat|m[ae]t+[ae][td]e?\b|nasyc|telitet|tyydyt|zasicen|sociuj|piesatin/],
  ['Carbs', /hydrat|hydrate|glucid|carboidr|hidrat|weglowod|sacharid|szenhidr|ugljikohidr|ogljikov|angliavand|oglhidr/],
  ['Sugars', /suiker|sugar|zucker|sucre|zuccher|azucar|acucar|s[uo][ck]+er|cuk[ri]|cukier|cukor|zahar|secer|sladkor|sokeri/],
  ['Protein', /eiwit|protei|eiwei|bialk|bilkov|bielkov|feherje|bjelan|beljak|baltym|olbaltum/],
  ['Salt', /\bzout|\bsalt?\b|\bsalz|\bsel\b|\bsale\b|\bsol\b|\bsare\b|\bsuola|\bso\b|\bdruska|\bsals\b/],
];

export function findRequired(text) {
  const plain = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').replace(/ß/g, 'ss');
  const numbers = plain.match(/\d+/g)?.length ?? 0;
  const found = REQUIRED.map(([, pattern]) => pattern.test(plain));
  return { found, count: found.filter(Boolean).length, numbers };
}

/** Light, glare, contrast and movement on a small greyscale sample. `previous` is the last sample's pixels. */
export function measure({ data, width, height }, previous) {
  const count = width * height;
  const grey = new Float32Array(count);
  const histogram = new Uint32Array(256);
  let sum = 0;
  let moved = 0;
  for (let i = 0; i < count; i++) {
    const v = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    grey[i] = v;
    histogram[v | 0]++;
    sum += v;
    if (previous) moved += Math.abs(v - previous[i]);
  }
  const percentile = (p) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) if ((seen += histogram[v]) >= count * p) return v;
    return 255;
  };
  let blown = 0;
  for (let v = 252; v < 256; v++) blown += histogram[v];
  return { grey, mean: sum / count, contrast: percentile(0.98) - percentile(0.02), glare: blown / count, motion: previous ? moved / count : 99 };
}

/** Variance of the Laplacian: high when edges are crisp. */
export function sharpness({ data, width, height }) {
  const at = (x, y) => data[(y * width + x) * 4 + 1];
  let sum = 0;
  let squares = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const v = 4 * at(x, y) - at(x - 1, y) - at(x + 1, y) - at(x, y - 1) - at(x, y + 1);
      sum += v;
      squares += v * v;
      count++;
    }
  }
  return squares / count - (sum / count) ** 2;
}

/** Above this, blown-out highlights probably hide text. It never blocks a photo, since white paper is bright too. */
export const GLARE = 0.3;

/** Null when the frame is worth reading, otherwise what to fix. */
export function problemWith({ mean, contrast, motion }, sharp) {
  if (mean < 45) return 'Too dark. Find more light.';
  if (motion > 9) return 'Hold still';
  if (contrast < 50) return 'Point at a nutrition label';
  if (sharp < 45) return 'Blurry. Move back a little.';
  return null;
}

let worker;
/** Text recognition runs on the phone; no camera frame leaves it until a photo is taken. */
export function loadReader() {
  worker ??= import('/vendor/tesseract/tesseract.esm.min.js').then(async ({ default: Tesseract }) => {
    const instance = await Tesseract.createWorker('eng', 1, {
      workerPath: '/vendor/tesseract/worker.min.js',
      corePath: '/vendor/tesseract-core',
      langPath: '/vendor/ocr-data',
      workerBlobURL: false,
    });
    await instance.setParameters({ tessedit_pageseg_mode: '6' });
    return instance;
  });
  worker.catch(() => { worker = undefined; });
  return worker;
}

export async function readFrame(canvas) {
  const reader = await loadReader();
  const { data } = await reader.recognize(canvas);
  return findRequired(data.text);
}

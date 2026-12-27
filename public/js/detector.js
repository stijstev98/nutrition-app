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

/**
 * Whether the last few readings show a whole nutrition table. Text recognition misses words in every frame,
 * but rarely the same ones, so words found in earlier frames count too.
 */
export function judge(readings) {
  const recent = readings.slice(-3);
  const last = recent.at(-1);
  const [energy, , saturates, carbs, , protein, salt] = REQUIRED.map((_, i) => recent.some((r) => r.found[i]));
  const total = REQUIRED.filter((_, i) => recent.some((r) => r.found[i])).length;
  // Ingredient lists also mention fat, sugar, protein and salt. These three belong to the table.
  const specific = [energy, saturates, carbs].filter(Boolean).length >= 2;
  const table = last.count >= 3 && last.numbers >= 6 && total >= 4 && specific;
  // Protein and salt are the last rows, so seeing one means the table is not cut off. Do not insist forever.
  const ready = table && (protein || salt || (recent.length === 3 && recent.every((r) => r.count >= 3)));
  return { table, ready };
}

/** Light, glare and contrast on a small sample. */
export function measure({ data, width, height }) {
  const count = width * height;
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    histogram[v | 0]++;
    sum += v;
  }
  const percentile = (p) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) if ((seen += histogram[v]) >= count * p) return v;
    return 255;
  };
  let blown = 0;
  for (let v = 252; v < 256; v++) blown += histogram[v];
  return { mean: sum / count, contrast: percentile(0.98) - percentile(0.02), glare: blown / count };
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

/** Null when the frame is worth reading, otherwise what to fix. Movement only matters if it blurs the text. */
export function problemWith({ mean, contrast }, sharp) {
  if (mean < 45) return 'Too dark. Find more light.';
  if (contrast < 50) return 'Point at a nutrition label';
  if (sharp < 30) return 'Blurry. Hold still or move back a little.';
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
    // Find scattered text rather than one tidy block, and judge ink against its surroundings (Sauvola),
    // so curved packs, columns, glare and shadows do not hide words.
    await instance.setParameters({ tessedit_pageseg_mode: '11', thresholding_method: '2' });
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

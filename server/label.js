// Turns the model's short answer into the label the app stores, and checks whether the numbers add up.
// Writing is slow for a model, so it only sends what is printed. Everything that follows from that is worked out here.

const NAMES = {
  energy: 'Energy', fat: 'Fat', saturates: 'Saturates', monounsaturates: 'Mono-unsaturates', polyunsaturates: 'Polyunsaturates',
  trans_fat: 'Trans fat', cholesterol: 'Cholesterol', carbohydrate: 'Carbohydrate', sugars: 'Sugars', added_sugars: 'Added sugars',
  polyols: 'Polyols', starch: 'Starch', fibre: 'Fibre', protein: 'Protein', salt: 'Salt', sodium: 'Sodium',
  vitamin_a: 'Vitamin A', vitamin_d: 'Vitamin D', vitamin_e: 'Vitamin E', vitamin_k: 'Vitamin K', vitamin_c: 'Vitamin C',
  thiamin: 'Thiamin', riboflavin: 'Riboflavin', niacin: 'Niacin', vitamin_b6: 'Vitamin B6', folate: 'Folic acid', vitamin_b12: 'Vitamin B12',
  biotin: 'Biotin', pantothenic_acid: 'Pantothenic acid', potassium: 'Potassium', chloride: 'Chloride', calcium: 'Calcium',
  phosphorus: 'Phosphorus', magnesium: 'Magnesium', iron: 'Iron', zinc: 'Zinc', copper: 'Copper', manganese: 'Manganese',
  fluoride: 'Fluoride', selenium: 'Selenium', chromium: 'Chromium', molybdenum: 'Molybdenum', iodine: 'Iodine',
};
/** Nutrients that are part of another one: these get "of which", and can never exceed the whole. */
const PART_OF = {
  saturates: 'fat', monounsaturates: 'fat', polyunsaturates: 'fat', trans_fat: 'fat',
  sugars: 'carbohydrate', added_sugars: 'carbohydrate', polyols: 'carbohydrate', starch: 'carbohydrate',
};

const UNITS = {
  kcal: 'kcal', 'ккал': 'kcal', kj: 'kJ', 'кдж': 'kJ', g: 'g', gr: 'g', 'г': 'g', mg: 'mg', 'мг': 'mg',
  'µg': 'µg', 'μg': 'µg', ug: 'µg', mcg: 'µg', 'мкг': 'µg', ml: 'ml', 'мл': 'ml', '%': '%',
};
const UNIT = `(${Object.keys(UNITS).sort((a, b) => b.length - a.length).join('|')})`;
const NUMBER = /(?<![\d.,])\d+(?:[.,]\d+)?/g;
const UNIT_AFTER = new RegExp(`^\\s*${UNIT}(?!\\p{L})`, 'iu');
const UNIT_BEFORE = new RegExp(`${UNIT}\\s*[<≤]?\\s*$`, 'iu');
const UNIT_FIRST = new RegExp(`^[^\\p{L}\\d%]*${UNIT}\\s*[<≤]?\\s*\\d`, 'iu');
const UNIT_WORD = new RegExp(`(?<!\\p{L})${UNIT}(?!\\p{L})`, 'giu');
const LESS_THAN = /(<|≤|less than|under|max\.?|up to)\s*$/i;
const THOUSANDS = /(?<![\d.,])([1-9]\d{0,2})[\s.,](\d{3})(?=\s*(?:kj|kcal)(?!\p{L}))/giu;

const unitOf = (match) => match && UNITS[match[1].toLowerCase()];
const unitsIn = (text = '') => [...text.matchAll(UNIT_WORD)].map(unitOf);

/** "<0,5 g" → 0.5 g, less than. `spare` holds units printed in the row name, for cells with bare numbers. */
export function parseCell(printed, words = [], spare = []) {
  let english = printed;
  for (const word of words) if (word.printed) english = english.replaceAll(word.printed, () => word.english);
  english = english.replace(THOUSANDS, '$1$2').replace(/(\d),(?=\d)/g, '$1.');
  const unitFirst = UNIT_FIRST.test(english);
  const values = [...english.matchAll(NUMBER)].map((match, i) => {
    const before = english.slice(0, match.index);
    const after = english.slice(match.index + match[0].length);
    return {
      amount: Number(match[0]),
      unit: unitOf(unitFirst ? before.match(UNIT_BEFORE) : after.match(UNIT_AFTER)) ?? spare[i] ?? 'other',
      less_than: LESS_THAN.test(before),
    };
  });
  return { printed, english, values };
}

const isValue = (column) => column?.kind === 'per_100' || column?.kind === 'per_portion';

function rowName({ key, indent, english }) {
  const name = NAMES[key];
  if (!name) return english ?? '';
  return indent && PART_OF[key] ? `of which ${name.toLowerCase()}` : name;
}

export function expandLabel({ cell_words: words, ...answer }) {
  const original = (printed) => answer.languages.map(({ code }, i) => ({ lang: code, text: printed[i] })).filter((o) => o.text);
  const translated = ({ english, printed }) => ({ english, original: original(printed) });
  return {
    ...answer,
    title: translated(answer.title),
    columns: answer.columns.map((column) => ({ ...column, header: translated(column.header) })),
    rows: answer.rows.map((row) => ({
      key: row.key,
      indent: row.indent,
      label: { english: rowName(row), original: original(row.printed) },
      cells: row.cells.map((cell, i) => parseCell(cell, words, isValue(answer.columns[i]) ? unitsIn(row.printed[0]) : [])),
    })),
    footnotes: answer.footnotes.map(translated),
  };
}

/**
 * The US label needs only the values, columns and serving, and those come first. This takes what is finished
 * from a half-written answer, so the phone can show it. Null until the columns and the serving are known.
 */
export function partialLabel(text) {
  const open = [];
  let end = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') open.push(c);
    else if (c === '}' || c === ']') {
      open.pop();
      // A finished property, or a finished item of a top-level list: the text can be closed off here.
      if (open.join('') === '{' || open.join('') === '{[') end = i + 1;
    }
  }
  if (!end) return null;
  const head = text.slice(0, end);
  let answer;
  for (const close of ['}', ']}']) {
    try { answer = JSON.parse(head + close); break; } catch { /* cut inside a list, so try the other */ }
  }
  if (answer?.status !== 'ok' || !answer.us_serving) return null;
  const { rows } = expandLabel({ title: { printed: [] }, footnotes: [], rows: [], cell_words: [], ...answer });
  return {
    columns: answer.columns.map(({ header, ...column }) => column),
    net_quantity: answer.net_quantity,
    us_serving: answer.us_serving,
    rows: rows.map(({ key, cells }) => ({ key, cells: cells.map(({ values }) => ({ values })) })),
    complete: 'cell_words' in answer, // what follows the rows
  };
}

const GRAMS = { g: 1, mg: 1e-3, 'µg': 1e-6 };
const REQUIRED = ['energy', 'fat', 'saturates', 'carbohydrate', 'sugars', 'protein', 'salt'];
/** The size of the last printed digit: 0.1 for 4.8, 1 for 19. */
const step = (x) => 10 ** -(String(x).split('.')[1]?.length ?? 0);

/** Reasons to suspect a misread digit. Empty when everything adds up. Expects a normalized label. */
export function findProblems({ columns, rows }) {
  const problems = [];
  const cell = (key, i) => rows.find((r) => r.key === key)?.cells[i];
  const energy = (i, unit) => cell('energy', i)?.values.find((v) => v.unit === unit);
  const grams = (key, i) => {
    const value = cell(key, i)?.values.find((v) => v.unit in GRAMS);
    return value && { value: value.amount * GRAMS[value.unit], lt: value.less_than };
  };

  for (const key of REQUIRED) {
    if (!rows.some((r) => r.key === key || (key === 'salt' && r.key === 'sodium'))) problems.push(`There is no row for ${key}.`);
  }

  columns.forEach((column, i) => {
    if (!isValue(column)) return;
    const where = `in column ${i + 1}`;
    for (const key of REQUIRED) {
      const { values = [], printed } = cell(key, i) ?? {};
      if (values.length && values.every((v) => !(v.unit in GRAMS) && v.unit !== 'kJ' && v.unit !== 'kcal')) problems.push(`"${printed}" for ${key} ${where} has no unit.`);
    }
    for (const [part, whole] of Object.entries(PART_OF)) {
      const a = grams(part, i);
      const b = grams(whole, i);
      if (a && b && !a.lt && a.value > b.value * 1.05 + 0.1) problems.push(`${part} is more than ${whole} ${where}.`);
    }
    const kj = energy(i, 'kJ');
    const kcal = energy(i, 'kcal');
    if (kj && kcal && Math.abs(kj.amount - kcal.amount * 4.184) > kj.amount * 0.08 + 6) problems.push(`${kj.amount} kJ and ${kcal.amount} kcal ${where} do not match.`);

    const [fat, carbs, protein] = ['fat', 'carbohydrate', 'protein'].map((key) => grams(key, i));
    // Sweeteners hold fewer calories than other carbohydrate, so this sum does not work for them.
    if (kcal && fat && carbs && protein && !grams('polyols', i)) {
      const sum = fat.value * 9 + carbs.value * 4 + protein.value * 4 + (grams('fibre', i)?.value ?? 0) * 2;
      if (Math.abs(sum - kcal.amount) > kcal.amount * 0.2 + 15) problems.push(`Fat, carbohydrate and protein ${where} add up to about ${Math.round(sum)} kcal, not ${kcal.amount}.`);
    }
  });

  // The two columns are the same food, so one follows from the other.
  const hundred = columns.findIndex((c) => c.kind === 'per_100');
  const portion = columns.findIndex((c) => c.kind === 'per_portion' && c.amount && c.unit === columns[hundred]?.unit && c.prepared === columns[hundred]?.prepared);
  if (hundred >= 0 && portion >= 0) {
    const factor = columns[portion].amount / (columns[hundred].amount ?? 100);
    for (const row of rows) {
      for (const a of row.cells[hundred].values) {
        const b = row.cells[portion].values.find((v) => v.unit === a.unit);
        if (!b || a.less_than || b.less_than || a.unit === '%' || a.unit === 'other') continue;
        const expected = a.amount * factor;
        if (Math.abs(b.amount - expected) > expected * 0.1 + step(b.amount) + step(a.amount) * factor) {
          problems.push(`${row.label.english}: ${a.amount} ${a.unit} and ${b.amount} ${b.unit} do not match for a portion of ${columns[portion].amount} ${columns[portion].unit}.`);
        }
      }
    }
  }
  return problems;
}

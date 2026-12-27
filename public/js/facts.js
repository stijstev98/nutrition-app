// Turns a transcribed European label into US Nutrition Facts values.
// Rounding and Daily Values follow 21 CFR 101.9(c). No DOM in here, so it runs in tests too.

const GRAMS = { g: 1, mg: 1e-3, 'µg': 1e-6 };
const KJ_PER_KCAL = 4.184;

export const DAILY_VALUES = { fat: 78, saturates: 20, carbohydrate: 275, fibre: 28, added_sugars: 50, sodium: 2.3, cholesterol: 0.3 };

/** US name, unit, US Daily Value and EU reference value (Regulation 1169/2011, Annex XIII), in that unit. */
export const MICROS = {
  vitamin_d: ['Vitamin D', 'mcg', 20, 5],
  calcium: ['Calcium', 'mg', 1300, 800],
  iron: ['Iron', 'mg', 18, 14],
  potassium: ['Potassium', 'mg', 4700, 2000],
  vitamin_a: ['Vitamin A', 'mcg', 900, 800],
  vitamin_c: ['Vitamin C', 'mg', 90, 80],
  vitamin_e: ['Vitamin E', 'mg', 15, 12],
  vitamin_k: ['Vitamin K', 'mcg', 120, 75],
  thiamin: ['Thiamin', 'mg', 1.2, 1.1],
  riboflavin: ['Riboflavin', 'mg', 1.3, 1.4],
  niacin: ['Niacin', 'mg', 16, 16],
  vitamin_b6: ['Vitamin B6', 'mg', 1.7, 1.4],
  folate: ['Folate', 'mcg', 400, 200],
  vitamin_b12: ['Vitamin B12', 'mcg', 2.4, 2.5],
  biotin: ['Biotin', 'mcg', 30, 50],
  pantothenic_acid: ['Pantothenic Acid', 'mg', 5, 6],
  phosphorus: ['Phosphorus', 'mg', 1250, 700],
  iodine: ['Iodine', 'mcg', 150, 150],
  magnesium: ['Magnesium', 'mg', 420, 375],
  zinc: ['Zinc', 'mg', 11, 10],
  selenium: ['Selenium', 'mcg', 55, 55],
  copper: ['Copper', 'mg', 0.9, 1],
  manganese: ['Manganese', 'mg', 2.3, 2],
  chromium: ['Chromium', 'mcg', 35, 40],
  molybdenum: ['Molybdenum', 'mcg', 45, 50],
  chloride: ['Chloride', 'mg', 2300, 800],
};
const MICRO_SCALE = { mg: 1e3, mcg: 1e6 };

const valueColumns = (label) => label.columns
  .map((column, index) => ({ ...column, index }))
  .filter((c) => c.kind === 'per_100' || c.kind === 'per_portion')
  // Per 100 comes first: it is less affected by the maker's rounding.
  .sort((a, b) => (a.prepared - b.prepared) || a.kind.localeCompare(b.kind));

/** The unit the label counts in. Drinks use ml. */
export const baseUnit = (label) => valueColumns(label).find((c) => c.unit)?.unit ?? 'g';
export const isDrink = (label) => baseUnit(label) === 'ml';

function readCell(label, key, index) {
  const row = label.rows.find((r) => r.key === key && r.cells[index]?.values.length);
  if (!row) return null;
  const values = row.cells[index].values;
  if (key === 'energy') {
    const kcal = values.find((v) => v.unit === 'kcal');
    const kj = values.find((v) => v.unit === 'kJ');
    if (kcal) return { value: kcal.amount, lt: kcal.less_than };
    return kj ? { value: kj.amount / KJ_PER_KCAL, lt: kj.less_than } : null;
  }
  const mass = values.find((v) => v.unit in GRAMS);
  return mass ? { value: mass.amount * GRAMS[mass.unit], lt: mass.less_than } : null;
}

/**
 * Amount of a nutrient in a serving: grams, or kcal for energy. Null when the label does not declare it.
 * A serving with a null amount means "one portion" of unknown weight.
 */
export function amountIn(label, key, serving) {
  for (const column of valueColumns(label)) {
    const basis = column.kind === 'per_100' ? (column.amount ?? 100) : column.amount;
    let factor = null;
    if (basis && serving.amount && (column.unit ?? serving.unit) === serving.unit) factor = serving.amount / basis;
    else if (column.kind === 'per_portion' && serving.id === 'portion') factor = 1;
    if (factor === null) continue;
    const cell = readCell(label, key, column.index);
    if (cell) return { value: cell.value * factor, lt: cell.lt };
  }
  return null;
}

/** Serving sizes the user can pick from, best default first. */
export function servingOptions(label) {
  const unit = baseUnit(label);
  const columns = valueColumns(label);
  const options = [];
  const portion = columns.find((c) => c.kind === 'per_portion') ?? label.columns.find((c) => c.kind === 'reference_intake' && c.amount && c.amount !== 100);
  if (portion && (portion.amount || portion.kind === 'per_portion')) {
    options.push({ id: 'portion', amount: portion.amount, unit: portion.unit ?? unit, household: portion.household, name: 'Portion on pack' });
  }
  const scalable = columns.some((c) => c.kind === 'per_100' || c.amount);
  if (scalable) {
    const us = label.us_serving;
    if (us?.amount > 0 && us.unit === unit) options.push({ id: 'us', ...us, name: 'Typical US serving' });
    options.push({ id: 'hundred', amount: 100, unit, household: null, name: `100 ${unit}` });
  }
  return options.filter((o, i) => i === options.findIndex((p) => p.amount === o.amount && p.unit === o.unit));
}

const to = (step, x) => Math.round(x / step + 1e-9) * step;
const clean = (x) => String(Number(x.toFixed(2)));

export const round = {
  calories: (x) => (x < 5 ? 0 : x <= 50 ? to(5, x) : to(10, x)),
  fat: (x) => (x < 0.5 ? 0 : x < 5 ? to(0.5, x) : to(1, x)),
  gram: (x) => (x < 0.5 ? 0 : to(1, x)),
  sodium: (mg) => (mg < 5 ? 0 : mg <= 140 ? to(5, mg) : to(10, mg)),
  cholesterol: (mg) => (mg < 2 ? 0 : to(5, mg)),
  microPercent: (p) => (p < 2 ? 0 : p <= 10 ? to(2, p) : p <= 50 ? to(5, p) : to(10, p)),
};

function show(amount, kind) {
  if (!amount) return null;
  const { value, lt } = amount;
  if (kind === 'fat') {
    const r = round.fat(value);
    return r === 0 ? '0g' : `${lt ? '<' : ''}${clean(r)}g`;
  }
  if (kind === 'gram') {
    if (value < 0.5) return '0g';
    if (value < 1) return '<1g';
    return `${lt ? '<' : ''}${round.gram(value)}g`;
  }
  const mg = round[kind](value * 1000);
  return mg === 0 ? '0mg' : `${lt ? '<' : ''}${mg}mg`;
}

const percent = (key, amount) => Math.round((amount.value / DAILY_VALUES[key]) * 100);

/** Everything the US label prints. `text: null` means the European label does not say. */
export function toUsLabel(label, serving) {
  const get = (key) => amountIn(label, key, serving);
  const energy = get('energy');
  const fat = get('fat');
  const fibre = get('fibre');
  const sugars = get('sugars');
  const salt = get('salt');
  const declaredSodium = get('sodium');
  const carbs = get('carbohydrate');

  const sodium = salt ? { value: salt.value / 2.5, lt: salt.lt } : declaredSodium;
  // EU carbohydrate leaves fibre out; US total carbohydrate includes it.
  const totalCarbs = carbs && { value: carbs.value + (fibre?.value ?? 0), lt: carbs.lt };
  // A part cannot be larger than the whole, so a zero total settles these two.
  const trans = get('trans_fat') ?? (fat && fat.value < 0.5 ? { value: 0 } : null);
  const added = get('added_sugars') ?? (sugars && sugars.value < 0.5 ? { value: 0 } : null);
  const cholesterol = get('cholesterol');

  const row = (key, source, name, amount, kind, { dv, level = 0, optional = false } = {}) => {
    if (optional && !amount) return null;
    const text = show(amount, kind);
    const share = dv && amount ? (/^0m?g$/.test(text) ? 0 : percent(dv, amount)) : null; // "0g" next to "1%" would confuse
    return { key, source, name, level, text, percent: share, hasPercent: Boolean(dv) };
  };

  const rows = [
    row('fat', 'fat', 'Total Fat', fat, 'fat', { dv: 'fat' }),
    row('saturates', 'saturates', 'Saturated Fat', get('saturates'), 'fat', { dv: 'saturates', level: 1 }),
    row('trans_fat', 'trans_fat', 'Trans Fat', trans, 'fat', { level: 1 }),
    row('polyunsaturates', 'polyunsaturates', 'Polyunsaturated Fat', get('polyunsaturates'), 'fat', { level: 1, optional: true }),
    row('monounsaturates', 'monounsaturates', 'Monounsaturated Fat', get('monounsaturates'), 'fat', { level: 1, optional: true }),
    row('cholesterol', 'cholesterol', 'Cholesterol', cholesterol, 'cholesterol', { dv: 'cholesterol' }),
    row('sodium', 'salt', 'Sodium', sodium, 'sodium', { dv: 'sodium' }),
    row('carbohydrate', 'carbohydrate', 'Total Carbohydrate', totalCarbs, 'gram', { dv: 'carbohydrate' }),
    row('fibre', 'fibre', 'Dietary Fiber', fibre, 'gram', { dv: 'fibre', level: 1 }),
    row('sugars', 'sugars', 'Total Sugars', sugars, 'gram', { level: 1 }),
    row('added_sugars', 'added_sugars', 'Added Sugars', added, 'gram', { dv: 'added_sugars', level: 2 }),
    row('polyols', 'polyols', 'Sugar Alcohol', get('polyols'), 'gram', { level: 1, optional: true }),
    row('protein', 'protein', 'Protein', get('protein'), 'gram'),
  ].filter(Boolean);

  const micros = Object.entries(MICROS).map(([key, [name, unit, dv]], index) => {
    const amount = get(key);
    if (!amount && index > 3) return null; // the first four are mandatory in the US
    const value = amount && amount.value * MICRO_SCALE[unit];
    return {
      key, source: key, name,
      text: amount ? `${clean(value >= 10 ? Math.round(value) : Number(value.toPrecision(2)))}${unit}` : null,
      percent: amount ? round.microPercent((value / dv) * 100) : null,
    };
  }).filter(Boolean);

  const net = label.net_quantity;
  const count = net?.amount && serving.amount && net.unit === serving.unit ? net.amount / serving.amount : null;
  return {
    calories: energy ? String(round.calories(energy.value)) : null,
    servings: servingsText(count),
    servingSize: servingText(serving),
    rows,
    micros,
    missing: [...rows, ...micros].some((r) => r.text === null),
  };
}

function servingsText(count) {
  if (!count || count < 0.75) return null;
  // 21 CFR 101.9(b)(8): whole numbers, or halves between 2 and 5.
  const rounded = count >= 2 && count <= 5 ? to(0.5, count) : Math.max(1, Math.round(count));
  const about = Math.abs(rounded - count) > 0.02 ? 'About ' : '';
  return `${about}${clean(rounded)} serving${rounded === 1 ? '' : 's'} per container`;
}

export function servingText({ amount, unit, household }) {
  const metric = amount ? `${clean(amount)}${unit === 'ml' ? 'mL' : 'g'}` : null;
  if (household && metric) return `${household} (${metric})`;
  return household || metric || '1 portion';
}

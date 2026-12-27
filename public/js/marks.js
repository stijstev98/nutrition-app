// Personal warnings and checkmarks. Everything is judged per 100 g or 100 ml, so a mark
// does not come and go with the serving size.
//
// "High" follows the UK front-of-pack traffic lights (Department of Health, 2016), which sit on the
// same EU nutrient definitions. "Source of" follows Regulation (EC) 1924/2006 and, for vitamins and
// minerals, the significant amounts in Regulation (EU) 1169/2011, Annex XIII.

import { MICROS, amountIn, baseUnit, isDrink } from './facts.js';

const LIMITS = { // grams per 100: [food high, food low, drink high, drink low]
  sugars: [22.5, 5, 11.25, 2.5],
  saturates: [5, 1.5, 2.5, 0.75],
  salt: [1.5, 0.3, 0.75, 0.3],
  fat: [17.5, 3, 8.75, 1.5],
};

export const SETTINGS = [
  { group: 'Warn me about', items: [
    ['sugars', 'Sugar'], ['saturates', 'Saturated fat'], ['salt', 'Salt and sodium'], ['fat', 'Total fat'],
  ], options: [['off', 'Off'], ['high', 'High'], ['strict', 'Medium and up']] },
  { group: 'Point out', items: [
    ['fibre', 'Fiber'], ['protein', 'Protein'],
  ], options: [['off', 'Off'], ['good', 'Good source'], ['both', 'Good or low']] },
  { group: null, items: [
    ['micros', 'Vitamins and minerals'], ['low', 'Low sugar, salt and saturated fat'],
  ], options: [['off', 'Off'], ['good', 'Checkmark']] },
];
export const DEFAULTS = { sugars: 'high', saturates: 'high', salt: 'high', fat: 'off', fibre: 'both', protein: 'good', micros: 'good', low: 'off' };

const KEY = 'nutrition-preferences';
export function loadPreferences(storage = globalThis.localStorage) {
  let saved = {};
  try { saved = JSON.parse(storage.getItem(KEY)) ?? {}; } catch { /* first visit, or storage is blocked */ }
  const prefs = { ...DEFAULTS };
  for (const { items, options } of SETTINGS) {
    for (const [key] of items) if (options.some(([value]) => value === saved[key])) prefs[key] = saved[key];
  }
  return prefs;
}
export function savePreferences(prefs, storage = globalThis.localStorage) {
  try { storage.setItem(KEY, JSON.stringify(prefs)); } catch { /* still applies until the page closes */ }
}

const n = (x) => String(Number(x.toFixed(x < 1 ? 2 : 1)));

/** Returns { nutrientKey: { type: 'warn' | 'good', reason } }, keyed like the European rows. */
export function marksFor(label, prefs) {
  const unit = baseUnit(label);
  const drink = isDrink(label);
  const hundred = { id: 'hundred', amount: 100, unit };
  const get = (key) => amountIn(label, key, hundred);
  const per = `per 100 ${unit}`;
  const marks = {};
  const warn = (key, reason) => { marks[key] = { type: 'warn', reason }; };
  const good = (key, reason) => { marks[key] = { type: 'good', reason }; };

  for (const [key, name] of [['sugars', 'sugar'], ['saturates', 'saturated fat'], ['salt', 'salt'], ['fat', 'fat']]) {
    let amount = get(key);
    if (key === 'salt' && !amount) {
      const sodium = get('sodium');
      amount = sodium && { ...sodium, value: sodium.value * 2.5 };
    }
    if (!amount) continue;
    const [high, low] = LIMITS[key].slice(drink ? 2 : 0);
    const { value, lt } = amount;
    const has = `${lt ? 'less than ' : ''}${n(value)} g ${per}`;
    if (prefs[key] !== 'off' && !lt && value > high) warn(key, `High in ${name}: ${has}. High starts above ${n(high)} g.`);
    else if (prefs[key] === 'strict' && !lt && value > low) warn(key, `Medium in ${name}: ${has}. Low is ${n(low)} g or less.`);
    else if (prefs.low === 'good' && key !== 'fat' && value <= low) good(key, `Low in ${name}: ${has}. Low is ${n(low)} g or less.`);
  }

  const kcal = get('energy')?.value;
  const fibre = get('fibre');
  if (fibre && prefs.fibre !== 'off') {
    const source = drink ? 1.5 : 3;
    // Low fiber is only worth a warning where you would expect some: solid, carbohydrate-rich food.
    const expected = !drink && (get('carbohydrate')?.value ?? 0) >= 20;
    if (!fibre.lt && fibre.value >= source) good('fibre', `${fibre.value >= source * 2 ? 'High in' : 'A source of'} fiber: ${n(fibre.value)} g ${per}. A good source starts at ${n(source)} g.`);
    else if (prefs.fibre === 'both' && expected) warn('fibre', `Low in fiber for a carbohydrate-rich food: ${n(fibre.value)} g ${per}. A good source starts at ${n(source)} g.`);
  }

  const protein = get('protein');
  if (protein && kcal > 0 && prefs.protein !== 'off') {
    const share = Math.round((protein.value * 4 * 100) / kcal);
    const enough = protein.value >= (drink ? 2 : 4); // keeps near-zero-calorie foods from qualifying
    if (share >= 20 && enough && !protein.lt) good('protein', `High in protein: it supplies about ${share}% of the calories. High starts at 20%.`);
    else if (prefs.protein === 'both' && share < 12) warn('protein', `Low in protein: it supplies about ${share}% of the calories. A source starts at 12%.`);
  }

  if (prefs.micros === 'good') {
    for (const [key, [name, microUnit, , reference]] of Object.entries(MICROS)) {
      const amount = get(key);
      if (!amount || amount.lt) continue;
      const share = Math.round(((amount.value * (microUnit === 'mg' ? 1e3 : 1e6)) / reference) * 100);
      const needed = drink ? 7.5 : 15;
      if (share >= needed) good(key, `A good source of ${name.replace(/^[A-Z](?=[a-z]+$)/, (c) => c.toLowerCase()).replace(/^Vitamin/, 'vitamin')}: ${share}% of the EU daily reference ${per}. A good source starts at ${needed}%.`);
    }
  }
  return marks;
}

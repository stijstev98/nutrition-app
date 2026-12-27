// The short lesson shown when a line on either label is tapped, worked out with the label's own numbers.
import { DAILY_VALUES, MICROS, amountIn, baseUnit, round } from './facts.js';

const g = (x) => `${Number(x.toFixed(x < 1 ? 3 : 1))} g`;
const NOT_LISTED = (name) => `European labels do not have to list ${name}, and this one does not. The US label shows a dash because the real amount is unknown.`;

export function explain(key, label, serving) {
  const unit = baseUnit(label);
  const at = (k, s = serving) => amountIn(label, k, s);
  const hundred = (k) => at(k, { id: 'hundred', amount: 100, unit });
  const size = serving.amount ? `${serving.amount} ${serving.unit}` : 'one portion';
  const scale = (k) => (hundred(k) && serving.amount && serving.amount !== 100
    ? `${g(hundred(k).value)} per 100 ${unit} × ${serving.amount} ÷ 100 = ${g(at(k).value)} in ${size}.`
    : null);
  const lines = (...parts) => parts.filter(Boolean);
  const value = at(key);

  switch (key) {
    case 'energy': {
      if (!value) return { title: 'Energy and calories', lines: ['No energy value was found on this label.'] };
      const base = hundred('energy');
      return { title: 'Energy and calories', lines: lines(
        'Europe prints energy in kilojoules and kilocalories. A US “Calorie” is one kilocalorie, so read the kcal number.',
        base && serving.amount && serving.amount !== 100 && `${Math.round(base.value)} kcal per 100 ${unit} × ${serving.amount} ÷ 100 = ${Math.round(value.value)}, printed as ${round.calories(value.value)} after US rounding.`) };
    }
    case 'fat': return { title: 'Fat → Total Fat', lines: lines(
      'Both labels count the same thing.', scale('fat'),
      value && `The US Daily Value is ${DAILY_VALUES.fat} g. The European reference intake is 70 g, so the percentages differ slightly.`) };
    case 'saturates': return { title: 'Saturates → Saturated Fat', lines: lines(
      '“Of which saturates” is the saturated part of the fat above it.', scale('saturates'), 'Both systems use 20 g a day as the reference.') };
    case 'trans_fat': return { title: 'Trans fat', lines: value ? lines(scale('trans_fat')) : [NOT_LISTED('trans fat'), 'EU law limits industrial trans fat to 2 g per 100 g of fat.'] };
    case 'cholesterol': return { title: 'Cholesterol', lines: value ? ['Declared voluntarily on this label.'] : [NOT_LISTED('cholesterol')] };
    case 'salt': {
      const salt = at('salt');
      if (!salt) return { title: 'Salt → Sodium', lines: [at('sodium') ? 'This label lists sodium directly.' : 'No salt value was found on this label.'] };
      return { title: 'Salt → Sodium', lines: lines(
        'Europe lists salt, the US lists only the sodium in it. Salt is 2.5 times the sodium.',
        scale('salt'), `${g(salt.value)} salt ÷ 2.5 = ${Math.round(salt.value * 400)} mg sodium.`) };
    }
    case 'carbohydrate': {
      const fibre = at('fibre');
      return { title: 'Carbohydrate → Total Carbohydrate', lines: lines(
        'European carbohydrate leaves fiber out. The US total includes it.',
        value && fibre && `${g(value.value)} carbohydrate + ${g(fibre.value)} fiber = ${g(value.value + fibre.value)} in ${size}.`,
        !fibre && 'This label does not list fiber, so the true US number may be a little higher.') };
    }
    case 'fibre': return { title: 'Fibre → Dietary Fiber', lines: value
      ? lines('Fiber is optional on European labels and required on US ones.', scale('fibre'), `The US Daily Value is ${DAILY_VALUES.fibre} g.`)
      : [NOT_LISTED('fiber')] };
    case 'sugars': return { title: 'Sugars → Total Sugars', lines: lines(
      '“Of which sugars” counts all sugars, both natural and added.', scale('sugars')) };
    case 'added_sugars': return { title: 'Added sugars', lines: value
      ? ['There is no sugar in this serving, so none was added.']
      : ['European labels do not separate added sugar. Check the ingredient list: sugar, syrup or juice concentrate near the front means much of it is added.'] };
    case 'polyols': return { title: 'Polyols → Sugar Alcohol', lines: lines('Sweeteners such as maltitol and xylitol, counted within carbohydrate.', scale('polyols')) };
    case 'protein': return { title: 'Protein', lines: lines('Both labels count the same thing.', scale('protein')) };
    default: {
      const micro = MICROS[key];
      if (!micro) return null;
      const [name, microUnit, us, eu] = micro;
      return { title: name, lines: lines(
        value ? 'Europe allows this only when the food holds a meaningful amount.' : `European labels list ${name.toLowerCase().replace(/ ([a-z])(\d*)$/, (m) => m.toUpperCase())} only when the maker chooses to. The US label shows a dash because the amount is unknown.`,
        us === eu ? `Both systems use ${us} ${microUnit} a day.` : `The daily reference is ${us} ${microUnit} in the US and ${eu} ${microUnit} in Europe, so the percentages differ.`) };
    }
  }
}

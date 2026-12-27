import test from 'node:test';
import assert from 'node:assert/strict';
import { round, servingOptions, toUsLabel } from '../public/js/facts.js';
import { DEFAULTS, loadPreferences, marksFor } from '../public/js/marks.js';
import { findRequired, judge } from '../public/js/detector.js';
import { explain } from '../public/js/explain.js';
import { languageOptions, together } from '../public/js/labels.js';
import { biscuits } from './fixture.js';

const line = (us, key) => [...us.rows, ...us.micros].find((r) => r.key === key);

test('converts a portion to US values', () => {
  const label = biscuits();
  const [portion] = servingOptions(label);
  const us = toUsLabel(label, portion);
  assert.equal(us.calories, '120');
  assert.equal(us.servings, '10 servings per container');
  assert.equal(us.servingSize, '3 cookies (25g)');
  assert.deepEqual([line(us, 'fat').text, line(us, 'fat').percent], ['5g', 6]);
  assert.equal(line(us, 'saturates').text, '2g');
  assert.deepEqual([line(us, 'sodium').text, line(us, 'sodium').percent], ['90mg', 4]); // 0.91 g × 0.25 ÷ 2.5 = 91 mg
  assert.equal(line(us, 'carbohydrate').text, '18g'); // 18.15 + 0.325 fiber
  assert.deepEqual([line(us, 'fibre').text, line(us, 'fibre').percent], ['0g', 0]);
  assert.deepEqual([line(us, 'vitamin_c').text, line(us, 'vitamin_c').percent], ['6mg', 6]);
});

test('never shows zero for something the label does not declare', () => {
  const us = toUsLabel(biscuits(), { id: 'hundred', amount: 100, unit: 'g' });
  for (const key of ['trans_fat', 'cholesterol', 'added_sugars', 'vitamin_d', 'calcium', 'iron', 'potassium']) assert.equal(line(us, key).text, null, key);
  assert.equal(us.missing, true);
});

test('settles added sugar and trans fat when the total is zero', () => {
  const label = biscuits();
  label.rows = label.rows.filter((r) => r.key !== 'sugars' && r.key !== 'fat');
  const zero = { printed: '0 g', english: '0 g', values: [{ amount: 0, unit: 'g', less_than: false }] };
  for (const key of ['fat', 'sugars']) label.rows.push({ key, indent: false, label: { english: key, original: [] }, cells: [zero, zero] });
  const us = toUsLabel(label, servingOptions(label)[0]);
  assert.equal(line(us, 'added_sugars').text, '0g');
  assert.equal(line(us, 'trans_fat').text, '0g');
});

test('handles labels with only a portion of unknown weight', () => {
  const label = biscuits();
  label.columns = [{ ...label.columns[1], amount: null, unit: null }];
  label.rows.forEach((r) => { r.cells = [r.cells[1]]; });
  const options = servingOptions(label);
  assert.deepEqual(options.map((o) => o.id), ['portion']);
  assert.equal(toUsLabel(label, options[0]).calories, '120');
  assert.deepEqual(marksFor(label, DEFAULTS), {});
});

test('falls back to kilojoules', () => {
  const label = biscuits();
  label.rows[0].cells[0].values.pop();
  assert.equal(toUsLabel(label, { id: 'hundred', amount: 100, unit: 'g' }).calories, '490');
});

test('rounds the way 21 CFR 101.9 asks', () => {
  assert.deepEqual([4, 47, 52, 114].map(round.calories), [0, 45, 50, 110]);
  assert.deepEqual([0.4, 0.6, 2.3, 4.8, 5.4].map(round.fat), [0, 0.5, 2.5, 5, 5]);
  assert.deepEqual([4, 91, 143].map(round.sodium), [0, 90, 140]);
  assert.deepEqual([1, 7, 17, 63].map(round.microPercent), [0, 8, 15, 60]);
});

test('marks follow the preferences', () => {
  const label = biscuits();
  const types = (prefs) => Object.fromEntries(Object.entries(marksFor(label, { ...DEFAULTS, ...prefs })).map(([k, m]) => [k, m.type]));
  assert.deepEqual(types({}), { sugars: 'warn', saturates: 'warn', fibre: 'warn', vitamin_c: 'good' });
  assert.equal(types({ salt: 'strict' }).salt, 'warn');
  assert.equal(types({ sugars: 'off' }).sugars, undefined);
  assert.equal(types({ fibre: 'good' }).fibre, undefined);
  label.columns.forEach((c) => { c.unit = 'ml'; });
  assert.equal(types({}).salt, 'warn', 'drinks have stricter limits');
});

test('ignores damaged saved preferences', () => {
  assert.deepEqual(loadPreferences({ getItem: () => '{"sugars":"nonsense","salt":"off"}' }), { ...DEFAULTS, salt: 'off' });
  assert.deepEqual(loadPreferences({ getItem: () => 'nope' }), DEFAULTS);
});

test('offers the label as printed first, then Dutch, then the rest', () => {
  const codes = (...list) => languageOptions({ languages: list.map((code) => ({ code, name: code })) }).map(([code]) => code);
  assert.deepEqual(codes('en', 'fr', 'nl', 'de'), ['all', 'nl', 'fr', 'de', 'en']);
  assert.deepEqual(codes('fr', 'de'), ['all', 'fr', 'de', 'en']);
  assert.deepEqual(codes('nl'), ['nl', 'en']); // one language is already as printed
  assert.deepEqual(codes('en'), ['en']);
});

test('joins translations without repeating shared words', () => {
  assert.equal(together(['3 koekjes (25 g)', '3 biscuits (25 g)', '3 Kekse (25 g)']), '3 koekjes / biscuits / Kekse (25 g)');
  assert.equal(together(['Zout', 'Sel', 'Salz']), 'Zout / Sel / Salz');
  assert.equal(together(['Energie', 'Energie']), 'Energie');
  assert.equal(together(['per 100 g', 'pour 100 g']), 'per / pour 100 g');
  assert.equal(together(['a b', 'a b c']), 'a b / b c');
});

test('recognises the seven values in several languages', () => {
  const samples = [
    'Energie 2046 kJ Vetten 19 g waarvan verzadigde 8 g Koolhydraten 72 g waarvan suikers 38 g Eiwitten 4 g Zout 0,9 g',
    'Énergie 488 kcal Matières grasses 19 dont acides gras saturés 8 Glucides 72 dont sucres 38 Protéines 4 Sel 0,9',
    'Brennwert 488 kcal Fett 19 gesättigte Fettsäuren 8 Kohlenhydrate 72 Zucker 38 Eiweiß 4 Salz 0,9',
    'Valor energético 488 kcal Grasas 19 saturadas 8 Hidratos de carbono 72 azúcares 38 Proteínas 4 Sal 0,9',
    'Energia 488 kcal Grassi 19 acidi grassi saturi 8 Carboidrati 72 zuccheri 38 Proteine 4 Sale 0,9',
    'Energi 488 kcal Fett 19 mättat fett 8 Kolhydrat 72 sockerarter 38 Protein 4 Salt 0,9',
    'Wartość energetyczna 488 kcal Tłuszcz 19 nasycone 8 Węglowodany 72 cukry 38 Białko 4 Sól 0,9',
  ];
  for (const sample of samples) assert.equal(findRequired(sample).count, 7, sample);
  assert.ok(findRequired('Ingredients: wheat flour, sugar, palm oil, salt. Best before 12 2027').count < 5);
});

test('takes the photo for a table, not for an ingredient list', () => {
  const seen = (found, numbers = 20) => ({ found: [...found].map((x) => x === '1'), count: found.replaceAll('0', '').length, numbers });
  // Energy, fat, saturates, carbs, sugars, protein, salt
  assert.equal(judge([seen('1110110')]).ready, true);
  assert.equal(judge([seen('0110010')]).ready, false);
  assert.equal(judge([seen('0110010'), seen('0001110')]).ready, true); // together they are enough
  assert.equal(judge([seen('0100111')]).ready, false); // sugar, fat, milk protein, salt
  assert.equal(judge([seen('0100111'), seen('0100111'), seen('0100111')]).ready, false);
  assert.equal(judge([seen('1111100')]).ready, false); // the last rows may be out of view
  assert.equal(judge([seen('1111100'), seen('1111100'), seen('1111100')]).ready, true);
  assert.equal(judge([seen('1111111'), seen('1000000')]).ready, false); // the camera moved away
});

test('explains every line it can show', () => {
  const label = biscuits();
  const [portion] = servingOptions(label);
  const us = toUsLabel(label, portion);
  for (const { source: key } of [...us.rows, ...us.micros, { source: 'energy' }]) {
    const lesson = explain(key, label, portion);
    assert.ok(lesson.lines.length && !/undefined|NaN|null/.test(lesson.lines.join(' ')), key);
  }
});

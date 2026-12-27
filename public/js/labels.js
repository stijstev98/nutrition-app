import { h, icon } from './dom.js';
import { toUsLabel } from './facts.js';

/** Sits in the margin beside the line, like a sticker, so the label itself stays true to form. */
const sticker = (mark) => mark && h('span', { class: `mark ${mark.type}`, role: 'img', 'aria-label': mark.type === 'warn' ? 'Warning' : 'Good' }, icon(mark.type === 'warn' ? 'warn' : 'check'));

/**
 * With `partial` it leaves out what has not been read yet, instead of calling it "not listed".
 * Rows in `unsure` are being read again. The data-flip names let feed() follow each part between two versions.
 */
export function usLabel(label, serving, { marks = {}, selected = null, onpick = () => {}, partial = false, unsure = new Set() } = {}) {
  const us = toUsLabel(label, serving);
  const line = (row, className, content) => h('button', {
    type: 'button', class: `us-row ${className}${unsure.has(row.source) ? ' unsure' : ''}`, 'data-flip': row.key,
    'aria-pressed': String(row.source === selected), onclick: () => onpick(row.source),
  }, content, sticker(marks[row.source]));
  const unknown = () => h('span', { class: 'unknown', 'aria-label': 'not listed' }, '—');
  const read = (list) => (partial ? list.filter((row) => row.text !== null) : list);
  const rows = read(us.rows);
  const micros = read(us.micros);

  const nutrient = (row) => line(row, `level-${row.level}`, [
    h('span', { class: 'us-name' }, row.key === 'added_sugars'
      ? ['Includes ', row.text ?? unknown(), ' Added Sugars']
      : [row.key === 'trans_fat' ? [h('i', {}, 'Trans'), ' Fat'] : h(row.level ? 'span' : 'b', {}, row.name), ' ', row.text ?? unknown()]),
    row.hasPercent && (row.percent === null ? unknown() : h('b', {}, `${row.percent}%`)),
  ]);

  return h('section', { class: 'us-label', 'aria-label': 'US Nutrition Facts label' },
    h('h2', {}, 'Nutrition Facts'),
    h('div', { class: 'us-serving' },
      us.servings && h('div', {}, us.servings),
      h('div', { class: 'us-size' }, h('span', {}, 'Serving size'), h('span', {}, us.servingSize))),
    (!partial || us.calories !== null) && line({ key: 'energy', source: 'energy' }, 'us-calories', [
      h('span', {}, h('small', {}, 'Amount per serving'), 'Calories'),
      h('strong', {}, us.calories ?? '—'),
    ]),
    rows.length > 0 && h('div', { class: 'us-dv', 'data-flip': 'dv' }, '% Daily Value*'),
    rows.map(nutrient),
    micros.length > 0 && h('div', { class: 'us-micros', 'data-flip': 'micros' }, micros.map((row) => line(row, 'level-0', [
      h('span', { class: 'us-name' }, row.name, ' ', row.text ?? unknown()),
      row.percent === null ? unknown() : h('span', {}, `${row.percent}%`),
    ]))),
    !partial && h('p', { class: 'us-foot', 'data-flip': 'foot' }, h('span', {}, '*'), h('span', {}, 'The % Daily Value (DV) tells you how much a nutrient in a serving of food contributes to a daily diet. 2,000 calories a day is used for general nutrition advice.')),
    !partial && us.missing && h('p', { class: 'us-foot', 'data-flip': 'missing' }, h('span', {}, '—'), h('span', {}, 'Not listed on the European label.')));
}

/** Language choices for the European label, default first: as printed, Dutch, the other printed languages, English. */
export function languageOptions({ languages }) {
  const rank = ({ code }) => (code === 'nl' ? 0 : code === 'en' ? 2 : 1);
  const list = [...languages].sort((a, b) => rank(a) - rank(b)).map((l) => [l.code, l.name]);
  if (!languages.some((l) => l.code === 'en')) list.push(['en', 'English']); // always there as a translation
  return languages.length > 1 ? [['all', 'As printed'], ...list] : list;
}

/** `language` is "en", a printed language code, or "all" for every printed language together. */
export function euLabel(label, language, { marks, selected, onpick }) {
  const { style } = label;
  const words = (t) => {
    if (language === 'en') return t.english;
    if (language === 'all') return together(t.original.map((o) => o.text)) || t.english;
    return t.original.find((o) => o.lang === language)?.text ?? t.original[0]?.text ?? t.english;
  };
  // Long energy cells may break after the slash, never inside a value.
  const cellText = (cell) => (language === 'en' ? cell.english : cell.printed)
    .split(/(?<=\/)\s*/).map((part) => h('span', { class: 'nowrap' }, part, ' '));

  const readable = (ink, paper) => (contrast(ink, paper) >= 4.5 ? ink : contrast('#111111', paper) >= contrast('#FFFFFF', paper) ? '#111111' : '#FFFFFF');
  const headerInk = readable(style.header_text, style.header_background);
  const vars = {
    '--bg': style.background,
    '--ink': readable(style.text, style.background),
    '--head-bg': style.header_background,
    '--head-ink': headerInk,
    '--line': style.line,
    '--stripe': style.stripe ?? style.background,
    '--stripe-ink': readable(style.text, style.stripe ?? style.background),
  };
  const classes = [
    'eu-label', `font-${style.font}`, `rules-${style.rules}`, `rule-${style.rule_style}`, `weight-${style.rule_weight}`,
    `cols-${Math.min(4, label.columns.length)}`, style.border && 'bordered', style.rounded && 'rounded', style.bold_main_rows && 'bold-main',
    style.uppercase_title && 'upper', style.title_align === 'center' && 'centered',
  ].filter(Boolean).join(' ');

  return h('section', { class: classes, vars, lang: language === 'all' ? null : language, 'aria-label': 'European nutrition label' },
    h('table', {},
      h('thead', {},
        h('tr', {},
          h('th', { scope: 'col', class: 'eu-title' }, words(label.title)),
          label.columns.map((c) => h('th', { scope: 'col' }, words(c.header))))),
      h('tbody', {}, label.rows.map((row) => [row, row.key === 'sodium' ? 'salt' : row.key]).map(([row, key]) => h('tr', { class: `${row.indent ? 'sub' : 'main'}${key === selected ? ' selected' : ''}`, onclick: () => onpick(key) },
        h('th', { scope: 'row' }, h('button', { type: 'button', 'aria-pressed': String(key === selected) }, words(row.label))),
        row.cells.map((cell, i) => h('td', {}, cellText(cell), i === row.cells.length - 1 && sticker(marks[key]))))))),
    label.footnotes.length > 0 && h('div', { class: 'eu-foot' }, label.footnotes.map((note) => h('p', {}, words(note)))));
}

/** Joins translations the way packages do: "3 koekjes / biscuits (25 g)", without repeating what they share. */
export function together(texts) {
  const words = [...new Set(texts)].map((t) => t.split(' '));
  if (words.length < 2) return words[0]?.join(' ') ?? '';
  const shared = (pick) => {
    const shortest = Math.min(...words.map((w) => w.length));
    let n = 0;
    while (n < shortest - 1 && words.every((w) => pick(w, n) === pick(words[0], n))) n++;
    return n;
  };
  const start = shared((w, i) => w[i]);
  const end = Math.min(shared((w, i) => w.at(-1 - i)), Math.min(...words.map((w) => w.length)) - start - 1);
  const [first] = words;
  const middle = words.map((w) => w.slice(start, w.length - end).join(' ')).join(' / ');
  return [...first.slice(0, start), middle, ...first.slice(first.length - end)].join(' ');
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const partsOf = (paper) => [...paper.querySelectorAll('.us-label > [data-flip]')];

/** Where the paper and its lines are on screen right now, also halfway through a movement. */
export function positions(paper) {
  const { top } = paper.getBoundingClientRect();
  return {
    top,
    color: getComputedStyle(paper).backgroundColor,
    parts: new Map(partsOf(paper).map((part) => [part.dataset.flip, part.getBoundingClientRect().top - top])),
  };
}

/**
 * Moves the paper to where it is now from where it was in `before`, like a sheet leaving a printer.
 * Lines that were already there glide along, new ones fade in. Without `before` it starts off screen.
 */
export async function feed(paper, before, duration) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const running of paper.getAnimations()) running.cancel();
  const now = positions(paper);
  const timing = { duration, easing: 'cubic-bezier(.25, .75, .25, 1)' };
  const from = before ?? { top: window.innerHeight, color: now.color, parts: now.parts };
  for (const part of partsOf(paper)) {
    const was = from.parts.get(part.dataset.flip);
    const shift = was - now.parts.get(part.dataset.flip);
    if (was === undefined) part.animate([{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }], timing);
    else if (Math.abs(shift) > 0.5) part.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], timing);
  }
  await paper.animate([
    { transform: `translateY(${from.top - now.top}px)`, backgroundColor: from.color },
    { transform: 'none', backgroundColor: now.color },
  ], timing).finished.catch(() => {});
}

const t = (english, nl, fr) => ({ english, original: [{ lang: 'nl', text: nl }, { lang: 'fr', text: fr }] });
const cell = (printed, english, ...values) => ({ printed, english, values: values.map(([amount, unit, less_than = false]) => ({ amount, unit, less_than })) });
const g = (hundred, portion) => [hundred, portion].map((x) => cell(`${String(x).replace('.', ',')} g`, `${x} g`, [x, 'g']));

/** A Belgian biscuit label as the model returns it. */
export const biscuits = () => ({
  status: 'ok', problem: null,
  product: { name: 'Speculoos', brand: 'Bakkerij Test' },
  languages: [{ code: 'nl', name: 'Nederlands' }, { code: 'fr', name: 'Français' }],
  net_quantity: { amount: 250, unit: 'g' },
  us_serving: { amount: 30, unit: 'g', household: '4 cookies' },
  title: t('Nutrition declaration', 'Voedingswaarde', 'Valeurs nutritionnelles'),
  columns: [
    { kind: 'per_100', amount: 100, unit: 'g', household: null, prepared: false, header: t('Per 100 g', 'Per 100 g', 'Pour 100 g') },
    { kind: 'per_portion', amount: 25, unit: 'g', household: '3 cookies', prepared: false, header: t('Per 3 cookies (25 g)', 'Per 3 koekjes (25 g)', 'Pour 3 biscuits (25 g)') },
  ],
  rows: [
    { key: 'energy', indent: false, label: t('Energy', 'Energie', 'Énergie'), cells: [cell('2046 kJ / 488 kcal', '2046 kJ / 488 kcal', [2046, 'kJ'], [488, 'kcal']), cell('512 kJ / 122 kcal', '512 kJ / 122 kcal', [512, 'kJ'], [122, 'kcal'])] },
    { key: 'fat', indent: false, label: t('Fat', 'Vetten', 'Matières grasses'), cells: g(19, 4.8) },
    { key: 'saturates', indent: true, label: t('of which saturates', 'waarvan verzadigde vetzuren', 'dont acides gras saturés'), cells: g(8, 2) },
    { key: 'carbohydrate', indent: false, label: t('Carbohydrate', 'Koolhydraten', 'Glucides'), cells: g(72.6, 18.2) },
    { key: 'sugars', indent: true, label: t('of which sugars', 'waarvan suikers', 'dont sucres'), cells: g(38.1, 9.5) },
    { key: 'fibre', indent: false, label: t('Fibre', 'Vezels', 'Fibres alimentaires'), cells: g(1.3, 0.3) },
    { key: 'protein', indent: false, label: t('Protein', 'Eiwitten', 'Protéines'), cells: g(4.9, 1.2) },
    { key: 'salt', indent: false, label: t('Salt', 'Zout', 'Sel'), cells: g(0.91, 0.23) },
    { key: 'vitamin_c', indent: false, label: t('Vitamin C', 'Vitamine C', 'Vitamine C'), cells: [cell('24 mg', '24 mg', [24, 'mg']), cell('6 mg', '6 mg', [6, 'mg'])] },
  ],
  footnotes: [t('This pack contains about 10 portions.', 'Deze verpakking bevat ca. 10 porties.', 'Ce paquet contient env. 10 portions.')],
  style: {
    package_color: '#C8102E', background: '#FFF4DC', text: '#5A1A12', header_background: '#5A1A12', header_text: '#FFF4DC', line: '#5A1A12',
    rules: 'horizontal', rule_style: 'solid', rule_weight: 'hairline', border: true, rounded: true, stripe: null,
    font: 'condensed', bold_main_rows: true, uppercase_title: false, title_align: 'left',
  },
});

/** The same label in the short form the model writes. */
export const biscuitsAnswer = () => {
  const { status, problem, languages, columns, rows, title, footnotes, product, net_quantity, us_serving, style } = biscuits();
  const short = ({ english, original }) => ({ english, printed: original.map((o) => o.text) });
  return {
    status, problem, languages,
    columns: columns.map((c) => ({ ...c, header: short(c.header) })),
    product, net_quantity, us_serving,
    rows: rows.map((r) => ({ key: r.key, indent: r.indent, printed: r.label.original.map((o) => o.text), english: null, cells: r.cells.map((c) => c.printed) })),
    cell_words: [], title: short(title), footnotes: footnotes.map(short), style,
  };
};

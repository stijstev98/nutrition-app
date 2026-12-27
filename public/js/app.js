import { api, whenLoggedOut } from './api.js';
import { Camera, prepareFile } from './camera.js';
import { h, icon, segmented } from './dom.js';
import { explain } from './explain.js';
import { servingOptions } from './facts.js';
import { euLabel, feed, languageOptions, positions, usLabel } from './labels.js';
import { SETTINGS, loadPreferences, marksFor, savePreferences } from './marks.js';

const view = document.getElementById('view');
const tabs = document.getElementById('tabs');
const settings = document.getElementById('settings');
const PENDING = 'nutrition-pending-scan';

let preferences = loadPreferences();
let leave = () => {}; // cleanup for the current screen
let onPreferences = () => {};
let handover = null; // a label that was just read, with the paper that is already on screen

const PRINT_MS = 700;
const FEED_MS = 420;
const defaultServing = (label) => servingOptions(label)[0] ?? { id: 'portion', amount: null, unit: 'g' };

function show(screen, tab, ...children) {
  leave();
  leave = () => {};
  onPreferences = () => {};
  document.body.dataset.screen = screen;
  tabs.hidden = !tab;
  for (const link of tabs.children) {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  view.replaceChildren(...children);
  window.scrollTo(0, 0);
}

const iconButton = (name, label, onclick, props = {}) => h('button', { type: 'button', class: 'icon-button', 'aria-label': label, onclick, ...props }, icon(name));
const settingsButton = () => iconButton('gear', 'Settings', openSettings);

// Login

function loginScreen() {
  const error = h('p', { class: 'error', role: 'alert' });
  const input = h('input', { type: 'password', id: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const button = h('button', { class: 'primary' }, 'Log in');
  show('login', null, h('form', {
    class: 'login',
    onsubmit: async (event) => {
      event.preventDefault();
      button.disabled = true;
      error.textContent = '';
      try {
        await api.login(input.value);
        route();
      } catch (e) {
        error.textContent = e.message;
        button.disabled = false;
        input.select();
      }
    },
  },
  h('h1', {}, 'Nutrition Facts'),
  h('p', {}, 'Scan a European label, read it as a US one.'),
  h('label', { for: 'password' }, 'Password'), input, error, button));
  input.focus();
}

// Scan

function scanScreen() {
  const video = h('video', { playsinline: true, muted: true, 'aria-label': 'Camera view' });
  video.muted = true;
  const guide = h('div', { class: 'guide' }, h('i'), h('i'), h('i'), h('i'));
  const hint = h('p', { class: 'hint', role: 'status' }, 'Starting the camera');
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    if (!file.files[0]) return;
    try {
      const photo = await prepareFile(file.files[0]);
      camera.stop();
      processScreen(photo);
    } catch (e) { setHint(e.message); }
  } });
  const setHint = (text) => { if (hint.textContent !== text) hint.textContent = text; };

  const camera = new Camera({
    video, guide,
    onphoto: (photo) => processScreen(photo),
    onstatus: ({ hint: text, bad, found }) => {
      if (text) setHint(text);
      guide.classList.toggle('bad', Boolean(bad));
      if (found !== undefined) guide.classList.toggle('found', found);
    },
  });

  const shutter = h('button', { type: 'button', class: 'shutter', 'aria-label': 'Take photo', disabled: true, onclick: () => camera.shoot() });
  let lit = false;
  const torch = iconButton('torch', 'Flashlight', async () => {
    lit = !lit;
    await camera.torch(lit).catch(() => { lit = false; });
    torch.setAttribute('aria-pressed', String(lit));
  }, { 'aria-pressed': 'false', class: 'icon-button hold' });
  const auto = h('button', { type: 'button', class: 'pill', 'aria-pressed': 'true', onclick: () => {
    camera.auto = !camera.auto;
    camera.unavailable = false;
    camera.reset();
    auto.setAttribute('aria-pressed', String(camera.auto));
    auto.textContent = camera.auto ? 'Auto on' : 'Auto off';
    guide.classList.remove('found', 'bad');
  } }, 'Auto on');

  show('scan', 'scan',
    video,
    h('header', { class: 'camera-top' }, auto, h('h1', { class: 'visually-hidden' }, 'Scan a label'), settingsButton()),
    h('div', { class: 'finder' }, hint, guide),
    h('div', { class: 'camera-controls' }, iconButton('photo', 'Choose a photo', () => file.click()), shutter, torch, file));

  const begin = () => camera.start().then(() => {
    shutter.disabled = false;
    torch.classList.toggle('hold', !camera.hasTorch);
  }).catch((error) => {
    console.error(error);
    if (document.body.dataset.screen !== 'scan') return;
    guide.replaceChildren(h('div', { class: 'no-camera' },
      h('p', {}, error.name === 'NotAllowedError'
        ? 'Camera access is off. Allow it for this site in your browser settings, or choose a photo.'
        : error.name === 'NotFoundError' ? 'No camera was found on this device. Choose a photo instead.'
          : 'The camera could not start. Close other apps that use it, or choose a photo.'),
      h('button', { type: 'button', class: 'primary', onclick: () => file.click() }, 'Choose a photo'),
      h('button', { type: 'button', class: 'quiet', onclick: scanScreen }, 'Try the camera again')));
    setHint('');
  });
  // Phones stop the stream in the background, so start over when the app returns.
  const onvisible = () => { if (document.hidden) camera.stop(); else begin(); };
  document.addEventListener('visibilitychange', onvisible);
  leave = () => { document.removeEventListener('visibilitychange', onvisible); camera.stop(); };
  begin();
}

/** Uploads the photo and waits. With no photo it picks up a scan that was already running. */
async function processScreen(photo, pendingId) {
  const url = photo && URL.createObjectURL(photo);
  const status = h('p', { class: 'hint', role: 'status' }, 'Reading the label');
  const shot = url ? h('img', { class: 'shot', src: url, alt: 'Your photo' }) : h('div', { class: 'shot' });
  const paper = h('div', { class: 'paper', hidden: true });
  const stage = h('div', { class: 'stage', inert: true }, paper);
  const actions = h('div', { class: 'process-actions' });
  let id = pendingId;
  let active = true;
  const stop = () => { active = false; localStorage.removeItem(PENDING); };
  const cancel = h('button', { type: 'button', class: 'quiet', onclick: () => {
    stop();
    if (id) api.cancelScan(id).catch(() => {});
    scanScreen();
  } }, 'Cancel');
  actions.append(cancel);

  show('process', 'scan',
    shot,
    h('div', { class: 'sweep', 'aria-hidden': 'true' }),
    h('h1', { class: 'visually-hidden' }, 'Reading the label'),
    h('div', { class: 'process-panel' }, status, actions),
    stage);
  leave = () => { active = false; if (url) URL.revokeObjectURL(url); };

  let latest = null;
  let doubted = null; // the first reading, while the model takes a second look
  const progress = ({ partial, checking }) => {
    if (checking) {
      doubted ??= latest;
      status.textContent = 'Taking a closer look at the numbers';
    }
    latest = partial ?? latest;
    if (!latest) return;
    let label = latest;
    let unsure = new Set();
    const shape = ({ columns }) => JSON.stringify(columns.map((c) => [c.kind, c.amount, c.unit]));
    if (doubted && !(partial?.complete) && shape(doubted) === shape(latest)) {
      const read = new Set((partial?.rows ?? []).map((row) => row.key));
      const rest = doubted.rows.filter((row) => !read.has(row.key));
      label = { ...latest, complete: doubted.complete, rows: [...(partial?.rows ?? []), ...rest] };
      unsure = new Set(rest.map((row) => (row.key === 'sodium' ? 'salt' : row.key)));
    }
    // The paper hangs with its lower edge at the tab bar and rises as it grows, up to where the finished label starts.
    const before = paper.hidden ? null : positions(paper);
    paper.hidden = false;
    paper.classList.toggle('feeding', !label.complete);
    paper.replaceChildren(usLabel(label, defaultServing(label), { partial: !label.complete, unsure }));
    paper.style.translate = `0 ${Math.max(0, stage.clientHeight - paper.offsetHeight)}px`;
    feed(paper, before, FEED_MS);
  };
  const slow = setTimeout(() => { if (active) status.textContent = 'Still reading. Dense labels take a little longer.'; }, 25_000);
  try {
    if (!id) {
      ({ id } = await api.startScan(photo));
      if (!active) return void api.cancelScan(id).catch(() => {});
      localStorage.setItem(PENDING, id);
    }
    for (let misses = 0, version = -1; active;) {
      let job;
      try {
        job = await api.scan(id, version);
        misses = 0;
      } catch (error) {
        if (error.status || ++misses > 8) throw error; // ride out short connection drops
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      if (!active) return;
      if (job.status === 'failed') throw new Error(job.error);
      if (job.status === 'working') {
        version = job.version;
        progress(job);
      }
      if (job.status === 'done') {
        const record = await api.label(id).catch(() => null); // if this fails, the label screen tries again
        if (!active) return;
        stop();
        handover = { id, record, shot, paper: paper.hidden ? null : paper };
        location.hash = `#/labels/${id}`;
        return;
      }
    }
  } catch (error) {
    if (!active) return;
    stop();
    document.body.dataset.screen = 'process-failed';
    stage.remove();
    status.textContent = error.message;
    actions.replaceChildren(
      h('button', { type: 'button', class: 'primary', onclick: scanScreen }, 'Take a new photo'),
      photo && h('button', { type: 'button', class: 'quiet', onclick: () => processScreen(photo) }, 'Try this photo again') || '');
  } finally {
    clearTimeout(slow);
  }
}

// One label

async function labelScreen(id) {
  const fresh = handover?.id === id ? handover : null;
  handover = null;
  const before = fresh?.paper && positions(fresh.paper);
  show('label', 'labels', fresh?.record ? '' : h('p', { class: 'loading' }, 'Loading'));
  const here = location.hash;
  let record = fresh?.record;
  if (!record) {
    try {
      record = await api.label(id);
    } catch (error) {
      if (location.hash === here) view.replaceChildren(message(error.message, h('a', { href: '#/labels' }, 'All labels')));
      return;
    }
    if (location.hash !== here) return;
  }
  const { label } = record;
  const servings = servingOptions(label);
  const languages = languageOptions(label);
  const state = { side: 'us', serving: defaultServing(label), language: languages[0][0], selected: null };

  const name = h('input', { class: 'name', value: record.name, maxlength: 120, placeholder: 'Name this product', 'aria-label': 'Product name', enterkeyhint: 'done',
    onkeydown: (e) => { if (e.key === 'Enter') name.blur(); },
    onchange: async () => {
      try {
        const saved = await api.rename(id, name.value);
        name.value = saved.name;
        note.textContent = 'Name saved';
      } catch (error) { note.textContent = `Name not saved. ${error.message}`; }
    } });
  const note = h('p', { class: 'meta', role: 'status' }, [record.brand, dateText(record.createdAt)].filter(Boolean).join(' · '));
  const options = h('div', { class: 'options' });
  const paper = h('div', { class: 'paper', vars: { '--package': label.style.package_color } });
  const lesson = h('aside', { class: 'lesson', hidden: true, 'aria-live': 'polite' });

  const pick = (key) => {
    state.selected = state.selected === key ? null : key;
    drawLabel();
    drawLesson();
    paper.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  const drawLabel = () => {
    const props = { marks: marksFor(label, preferences), selected: state.selected, onpick: pick };
    paper.replaceChildren(state.side === 'us' ? usLabel(label, state.serving, props) : euLabel(label, state.language, props));
  };
  const drawLesson = () => {
    const key = state.selected;
    const text = key && explain(key, label, state.serving);
    lesson.hidden = !text;
    document.body.classList.toggle('has-lesson', Boolean(text));
    if (!text) return;
    const mark = marksFor(label, preferences)[key];
    lesson.replaceChildren(
      h('h2', {}, text.title),
      iconButton('close', 'Close', () => pick(key)),
      mark && h('p', { class: `reason ${mark.type}` }, mark.reason) || '',
      ...text.lines.map((line) => h('p', {}, line)));
  };
  const drawOptions = () => {
    if (state.side === 'us') {
      options.replaceChildren(servings.length > 1 ? segmented('Serving size', servings.map((s) => [s.id, s.name]), state.serving.id, (value) => {
        state.serving = servings.find((s) => s.id === value);
        drawLabel();
        drawLesson();
      }, 'small') : '');
    } else {
      options.replaceChildren(languages.length > 1 ? segmented('Language', languages, state.language, (value) => {
        state.language = value;
        drawLabel();
      }, 'small') : '');
    }
  };

  const stage = h('div', { class: 'stage' }, paper);
  view.replaceChildren(
    h('header', { class: 'label-top' },
      h('a', { class: 'icon-button', href: '#/labels', 'aria-label': 'All labels' }, icon('back')),
      h('div', {}, name, note), settingsButton()),
    h('div', { class: 'switches' },
      segmented('Label', [['us', 'American'], ['eu', 'European']], 'us', (value) => {
        state.side = value;
        drawOptions();
        drawLabel();
      }), options),
    stage,
    h('p', { class: 'tip' }, 'Tap any line to see how it converts.'),
    h('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm(`Delete ${name.value || 'this label'}?`)) return;
      try { await api.remove(id); location.hash = '#/labels'; } catch (error) { note.textContent = error.message; }
    } }, 'Delete label'),
    lesson);
  drawOptions();
  drawLabel();
  onPreferences = () => { drawLabel(); drawLesson(); };
  leave = () => document.body.classList.remove('has-lesson', 'printing');

  if (fresh) {
    // The photo fades away behind the paper while the paper moves to its place.
    const backdrop = h('div', { class: 'backdrop', 'aria-hidden': 'true' }, fresh.shot);
    document.body.append(backdrop);
    backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: PRINT_MS * 0.7, easing: 'ease-out', fill: 'forwards' }).finished.finally(() => backdrop.remove());
    document.body.classList.add('printing');
    await feed(paper, before, PRINT_MS);
    if (location.hash === here) document.body.classList.remove('printing');
  }
}

// All labels

const dateText = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const message = (text, action) => h('div', { class: 'message' }, h('p', {}, text), action);

async function labelsScreen() {
  const body = h('div', {}, h('p', { class: 'loading' }, 'Loading'));
  show('labels', 'labels', h('header', { class: 'list-top' }, h('h1', {}, 'Labels'), settingsButton()), body);
  try {
    const items = await api.labels();
    body.replaceChildren(items.length
      ? h('ul', { class: 'list' }, items.map((item) => h('li', {}, h('a', { href: `#/labels/${item.id}` },
        h('span', { class: 'swatch', vars: { '--package': item.color }, 'aria-hidden': 'true' }),
        h('span', { class: 'list-text' }, h('b', {}, item.name || 'Unnamed product'), h('span', {}, [item.brand, dateText(item.createdAt)].filter(Boolean).join(' · ')))))))
      : message('Labels you scan are kept here.', h('a', { class: 'primary', href: '#/scan' }, 'Scan a label')));
  } catch (error) {
    body.replaceChildren(message(error.message, h('button', { type: 'button', class: 'primary', onclick: labelsScreen }, 'Try again')));
  }
}

// Settings

function openSettings() {
  const select = ([key, text], options) => h('label', { class: 'setting' }, h('span', {}, text),
    h('select', { onchange: (event) => {
      preferences = { ...preferences, [key]: event.target.value };
      savePreferences(preferences);
      onPreferences();
    } }, options.map(([value, label]) => h('option', { value, selected: preferences[key] === value }, label))));

  settings.replaceChildren(
    h('header', {}, h('h2', { id: 'settings-title' }, 'Settings'), iconButton('close', 'Close', () => settings.close())),
    h('p', {}, 'Choose what gets a warning or a checkmark on your labels. Saved on this device only.'),
    ...SETTINGS.map(({ group, items, options }) => h('section', {}, group && h('h3', {}, group), items.map((item) => select(item, options)))),
    h('p', { class: 'fine' }, 'Judged per 100 g or 100 ml, using the UK traffic-light limits and the EU rules for “source of” claims. A general guide, not medical advice.'),
    h('button', { type: 'button', class: 'quiet', onclick: async () => {
      await api.logout().catch(() => {});
      settings.close();
      loginScreen();
    } }, 'Log out'));
  settings.showModal();
}
settings.addEventListener('click', (event) => { if (event.target === settings) settings.close(); });

// Routing

function route() {
  if (settings.open) settings.close();
  const [, section, id] = location.hash.split('/');
  if (section === 'labels') return id ? labelScreen(id) : labelsScreen();
  const pending = localStorage.getItem(PENDING);
  return pending ? processScreen(null, pending) : scanScreen();
}

whenLoggedOut(loginScreen);
window.addEventListener('hashchange', route);
api.session().then(route).catch((error) => {
  if (error.status !== 401) show('error', null, message(error.message, h('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, 'Try again')));
});

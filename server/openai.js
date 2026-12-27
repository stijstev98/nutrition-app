import { expandLabel, findProblems, partialLabel } from './label.js';
import { COLUMN_KINDS, INSTRUCTIONS, LABEL_SCHEMA, NUTRIENTS } from './schema.js';

/** An error whose message can be shown to the user. */
export class ScanError extends Error {
  constructor(message, { cause, status = 422 } = {}) {
    super(message, { cause });
    this.status = status;
  }
}

/** Yields the events of a server-sent event stream. */
async function* eventsOf(response) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop();
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n').trim();
      if (data && data !== '[DONE]') yield JSON.parse(data);
    }
  }
}

const incomplete = () => new ScanError('The label came back incomplete. Try again.', { status: 502 });

export function createReader({ apiKey, model, effort, baseUrl, timeout = 180_000 }) {
  async function request(body, signal) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      });
      if (response.ok) return response;
      const detail = (await response.text()).slice(0, 500);
      const quota = detail.includes('insufficient_quota');
      if (attempt === 0 && !quota && (response.status === 429 || response.status >= 500)) {
        await new Promise((r) => setTimeout(r, 1500));
        signal.throwIfAborted();
        continue;
      }
      console.error(`OpenAI returned ${response.status}: ${detail}`);
      if (response.status === 401) throw new ScanError('OpenAI rejected the API key. Check OPENAI_API_KEY on the server.', { status: 502 });
      if (quota) throw new ScanError('The OpenAI account is out of credit.', { status: 502 });
      throw new ScanError('OpenAI could not process the photo right now. Try again in a moment.', { status: 502 });
    }
  }

  /** One pass over the photo. Calls onpartial with the values read so far. */
  async function read({ image, mime, signal, effort: passEffort, onpartial, suspicions = [] }) {
    const started = performance.now();
    const seconds = () => ((performance.now() - started) / 1000).toFixed(1);
    const prompt = ['Transcribe the nutrition declaration in this photo.'];
    if (suspicions.length) {
      prompt.push('An earlier reading may contain a misread digit or a missed row:', ...suspicions.map((s) => `- ${s}`),
        'Look at those places again. Copy what is printed, even if the package itself does not add up.');
    }
    const body = JSON.stringify({
      model,
      reasoning: { effort: passEffort },
      stream: true,
      store: false,
      max_output_tokens: 32_000,
      instructions: INSTRUCTIONS,
      input: [{
        role: 'user',
        content: [
          { type: 'input_text', text: prompt.join('\n') },
          { type: 'input_image', image_url: `data:${mime};base64,${image.toString('base64')}`, detail: 'high' },
        ],
      }],
      text: { format: { type: 'json_schema', name: 'nutrition_label', strict: true, schema: LABEL_SCHEMA } },
    });

    let result;
    let text = '';
    let shown = null; // so that the serving size shows before the first row
    let firstRow = '-';
    try {
      for await (const event of eventsOf(await request(body, signal))) {
        if (event.type === 'response.output_text.delta') {
          text += event.delta;
          if (!event.delta.includes('}')) continue; // no row can have ended here
          const label = partialLabel(text);
          const size = label && label.rows.length + (label.complete ? 1 : 0);
          if (label === null || size === shown) continue;
          if (size && !shown) firstRow = seconds();
          shown = size;
          onpartial(label);
        } else if (['response.completed', 'response.incomplete', 'response.failed'].includes(event.type)) {
          result = event.response;
        } else if (event.type === 'error') {
          result = { status: 'failed', error: event.error ?? event };
        }
      }
    } catch (error) {
      if (error instanceof ScanError || signal.aborted) throw error;
      const slow = error.name === 'TimeoutError';
      throw new ScanError(slow ? 'Reading the label took too long. Try again.' : 'The server could not reach OpenAI. Try again.', { cause: error, status: 502 });
    }

    const usage = result?.usage;
    console.log(`Read a label in ${seconds()} s (${passEffort} reasoning, first row after ${firstRow} s, ${usage?.output_tokens ?? '?'} tokens written, ${usage?.output_tokens_details?.reasoning_tokens ?? '?'} of them reasoning)`);
    const parts = (result?.output ?? []).flatMap((item) => item.content ?? []);
    if (parts.some((p) => p.type === 'refusal')) throw new ScanError('The model declined to read this photo. Try another one.');
    const output = parts.filter((p) => p.type === 'output_text').map((p) => p.text).join('');
    if (result?.status !== 'completed' || !output) {
      console.error(`OpenAI stopped early: ${result?.status ?? 'no result'} ${result?.error?.code ?? result?.incomplete_details?.reason ?? ''}`);
      throw incomplete();
    }
    return expandLabel(JSON.parse(output));
  }

  /** Reads fast first. Only when that looks wrong does the model get a second, more careful look. */
  return async function readLabel(image, mime, signal, onprogress = () => {}) {
    const pass = { image, mime, signal };
    const answer = await read({ ...pass, effort, onpartial: (partial) => onprogress({ partial, checking: false }) });
    const quick = effort === 'none' || effort === 'low';
    if (!quick || answer.status === 'no_label') return normalize(answer);

    let suspicions = [];
    if (answer.status === 'ok') {
      const label = normalize(answer);
      suspicions = findProblems(label);
      if (!suspicions.length) return label;
    }
    console.log(`Reading it again with medium reasoning: ${suspicions.length ? `${suspicions.length} value(s) do not add up` : 'the first pass could not read it'}`);
    onprogress({ partial: null, checking: true });
    return normalize(await read({ ...pass, effort: 'medium', suspicions, onpartial: (partial) => onprogress({ partial, checking: true }) }));
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The schema guarantees the shape. This guards what a schema cannot: alignment, colours, plausibility. */
export function normalize(label) {
  if (label.status !== 'ok') {
    throw new ScanError(label.problem || (label.status === 'no_label'
      ? 'There is no nutrition label in this photo.'
      : 'Some values could not be read. Take the photo again, closer and in even light.'));
  }
  const columns = label.columns.filter((c) => COLUMN_KINDS.includes(c.kind));
  const rows = label.rows
    .filter((row) => NUTRIENTS.includes(row.key))
    .map((row) => ({
      ...row,
      cells: columns.map((_, i) => row.cells[i] ?? { printed: '', english: '', values: [] }),
    }));
  const readable = rows.some((row) => row.cells.some((cell) => cell.values.length));
  if (!columns.some((c) => c.kind === 'per_100' || c.kind === 'per_portion') || !readable) {
    throw new ScanError('No nutrition values could be read. Take the photo again with the whole table in view.');
  }
  const color = (value, fallback) => (HEX.test(value ?? '') ? value : fallback);
  const s = label.style;
  return {
    ...label,
    columns,
    rows,
    style: {
      ...s,
      package_color: color(s.package_color, '#9FB4AA'),
      background: color(s.background, '#FFFFFF'),
      text: color(s.text, '#111111'),
      header_background: color(s.header_background, color(s.background, '#FFFFFF')),
      header_text: color(s.header_text, color(s.text, '#111111')),
      line: color(s.line, '#111111'),
      stripe: color(s.stripe, null),
    },
  };
}

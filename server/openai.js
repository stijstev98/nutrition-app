import { COLUMN_KINDS, INSTRUCTIONS, LABEL_SCHEMA, NUTRIENTS } from './schema.js';

/** An error whose message can be shown to the user. */
export class ScanError extends Error {
  constructor(message, { cause, status = 422 } = {}) {
    super(message, { cause });
    this.status = status;
  }
}

export function createReader({ apiKey, model, effort, baseUrl, timeout = 180_000 }) {
  async function request(body, signal) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      });
      if (response.ok) return response.json();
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

  return async function readLabel(image, mime, signal) {
    const body = JSON.stringify({
      model,
      reasoning: { effort },
      store: false,
      max_output_tokens: 32_000,
      instructions: INSTRUCTIONS,
      input: [{
        role: 'user',
        content: [
          { type: 'input_text', text: 'Transcribe the nutrition declaration in this photo.' },
          { type: 'input_image', image_url: `data:${mime};base64,${image.toString('base64')}`, detail: 'high' },
        ],
      }],
      text: { format: { type: 'json_schema', name: 'nutrition_label', strict: true, schema: LABEL_SCHEMA } },
    });

    let result;
    try {
      result = await request(body, signal);
    } catch (error) {
      if (error instanceof ScanError || signal.aborted) throw error;
      const slow = error.name === 'TimeoutError';
      throw new ScanError(slow ? 'Reading the label took too long. Try again.' : 'The server could not reach OpenAI. Try again.', { cause: error, status: 502 });
    }

    const parts = (result.output ?? []).flatMap((item) => item.content ?? []);
    if (parts.some((p) => p.type === 'refusal')) throw new ScanError('The model declined to read this photo. Try another one.');
    const output = parts.filter((p) => p.type === 'output_text').map((p) => p.text).join('');
    if (result.status !== 'completed' || !output) throw new ScanError('The label came back incomplete. Try again.', { status: 502 });
    return normalize(JSON.parse(output));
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

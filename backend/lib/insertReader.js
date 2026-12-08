// KAN-67: reads one weekly insert paper (a photo or PDF) with Claude and returns its fields. The key is the company's
// (ANTHROPIC_API_KEY on the server); owners and riders never deal with Claude.
const Anthropic = require('@anthropic-ai/sdk');
const { cleanList } = require('./inserts');

const MODEL = 'claude-sonnet-5-5';
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_BYTES = 3.5 * 1024 * 1024;   // the app shrinks photos to about 300 KB; a PDF may be bigger

// nullable fields as anyOf: the structured output schema lists anyOf as supported (type arrays are not listed)
const num = { anyOf: [{ type: 'integer' }, { type: 'null' }] }, str = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['readable', 'route_code', 'distribution_date', 'recipient_name', 'recipient_address', 'employee_no', 'area_class', 'total_products', 'items'],
  properties: {
    readable: { type: 'boolean', description: 'false when this is not an insert paper or it is too unclear to read' },
    route_code: { ...str, description: 'Piiri / Area, exactly as printed, e.g. 28_26606' },
    distribution_date: { ...str, description: 'Jakelupäivä / Distribution date as printed, d.m.yyyy' },
    recipient_name: str, recipient_address: { ...str, description: 'street, postcode and town on one line' },
    employee_no: { ...str, description: 'Jakaja / Employee' }, area_class: { ...str, description: 'Piiriluokka / Area class' },
    total_products: { ...num, description: 'Yhteensä tuotteita / Total products' },
    items: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['product', 'weight_g', 'pcs', 'full_bundles', 'single_pcs'],
      properties: { product: { type: 'string' }, weight_g: num, pcs: num, full_bundles: num, single_pcs: num } } },
  },
};

const PROMPT = `You read Finnish newspaper insert lists ("jakolista") printed by SSM Oy. Each paper is for one delivery route and lists the inserts (adverts, magazines) to put inside the newspapers that week.

The paper has:
- top left: a box with the recipient's name and address;
- top right: Jakelupäivä / Distribution date, Jakaja / Employee, Piiri / Area (the route code, e.g. 28_26606) and Piiriluokka / Area class;
- a table with one row per product: Tuote / Product, Paino g / Weight g, Kpl / Pcs, Jakelutapa / Distribution method, Niput / Full bundles, Irto / Single pcs;
- under the table: Yhteensä tuotteita / Total products.

Rules:
- Copy text exactly as printed, keeping Finnish letters (ä, ö, å) and underscores.
- A product name that wraps onto a second line belongs to the same product: join the lines. Join with nothing when the first line ends in the middle of a word ("LIDL_V1_JAN_LAU_JÄ" + "R" = "LIDL_V1_JAN_LAU_JÄR"), otherwise with a space ("TOKMANNI" + "ETELÄ-SUOMI" = "TOKMANNI ETELÄ-SUOMI"). A new product starts where a new weight and pcs are printed.
- Ignore "2 Halli" (or any "Halli" line), the Jakelutapa / Distribution method column, and the footer (company address, distribution confirmation, print date, page number).
- Leave a field null when it is empty or not on the paper. Never guess numbers.
- If the image is not such a paper, or is too unclear to read, set readable to false and return no items.`;

class ReadError extends Error { constructor(status, message) { super(message); this.status = status; } }

// "data:image/jpeg;base64,...." (or { data, type }) -> { mediaType, data } or a ReadError
function decodeUpload(file) {
  const m = typeof file === 'string' ? /^data:([\w/+.-]+);base64,(.+)$/s.exec(file) : null;
  const mediaType = m ? m[1] : file?.type, data = m ? m[2] : file?.data;
  if (!mediaType || typeof data !== 'string' || !data) throw new ReadError(400, 'Send a photo or a PDF');
  if (!IMAGE_TYPES.includes(mediaType) && mediaType !== 'application/pdf') throw new ReadError(400, 'Use a photo (JPEG, PNG) or a PDF');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length) throw new ReadError(400, 'The file is empty');
  if (bytes.length > MAX_BYTES) throw new ReadError(413, 'The file is too big. Take the photo again or use a smaller file.');
  return { mediaType, data: bytes.toString('base64'), bytes };
}

let client = null;
const getClient = () => {
  if (!process.env.ANTHROPIC_API_KEY) throw new ReadError(503, 'Reading papers is not set up on this server yet');
  return client ||= new Anthropic();
};

// Reads the paper. Resolves to { list (cleanList fields + readable), usage }. Throws ReadError with an HTTP status.
// `api` is the Anthropic client (tests pass their own).
async function readPaper({ mediaType, data }, api = getClient()) {
  const source = { type: 'base64', media_type: mediaType, data };
  let res;
  try {
    res = await api.beta.messages.create({
      model: MODEL, max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',   // another model reads it if this one declines
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      system: PROMPT,
      messages: [{ role: 'user', content: [
        { type: mediaType === 'application/pdf' ? 'document' : 'image', source },
        { type: 'text', text: 'Read this insert paper.' },
      ] }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ReadError(503, 'Reading papers is not set up on this server yet');
    if (e instanceof Anthropic.RateLimitError) throw new ReadError(503, 'Too many papers are being read right now. Try again in a minute.');
    if (e instanceof Anthropic.BadRequestError) throw new ReadError(400, 'This file could not be read. Take the photo again.');
    if (e instanceof Anthropic.APIError) throw new ReadError(502, 'The reading service did not answer. Try again.');
    throw e;
  }
  const usage = res.usage || {};
  if (res.stop_reason === 'refusal') throw Object.assign(new ReadError(422, 'This paper could not be read. Type the items by hand.'), { usage });
  if (res.stop_reason === 'max_tokens') throw Object.assign(new ReadError(422, 'The paper has too much on it to read. Type the items by hand.'), { usage });
  const json = (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let raw;
  try { raw = JSON.parse(json); } catch { throw Object.assign(new ReadError(502, 'The reading service gave an unreadable answer. Try again.'), { usage }); }
  return { list: { ...cleanList(raw), readable: raw.readable !== false }, usage };
}

module.exports = { readPaper, decodeUpload, ReadError, MODEL, SCHEMA };

// Tests for api/conversion.mjs, the server copy of the page's Meta conversions (Conversions API).
// Usage: node tests/conversion-api.mjs
// Nothing leaves this machine: the function's call to Meta is replaced by a recorder.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const handler = (await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'conversion.mjs')).href)).default;
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const TOKEN = 'unit-test-token-DO-NOT-LEAK';
const SITE = 'https://doma.app';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
const ID = '3f2b8c1e-9a47-4d0b-8e6f-1c2d3e4f5a6b';
const GOOD = { event: 'Lead', id: ID, url: SITE + '/', content: 'DOMA Complimentary Portal Setup', fbp: 'fb.1.1797400000000.1234567890', fbc: 'fb.1.1797400000123.IwTESTclick_123-abc.def' };

let passed = 0, failed = 0;
const ok = (name, pass, detail = '') => { pass ? passed++ : failed++; console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || !detail ? '' : '  | ' + detail)); };

// One call to the function. `meta` decides what "Meta" answers; everything the function sends is recorded.
async function call({ method = 'POST', site = SITE, origin = site, body = GOOD, headers = {}, env = { META_CAPI_TOKEN: TOKEN }, meta = () => new Response('{"events_received":1,"fbtrace_id":"t"}', { status: 200 }) } = {}) {
  for (const k of ['META_CAPI_TOKEN', 'META_TEST_EVENT_CODE', 'META_PIXEL_ID', 'META_GRAPH_VERSION']) delete process.env[k];
  Object.assign(process.env, env);
  const sent = [], logs = [];
  const realFetch = globalThis.fetch, realError = console.error;
  globalThis.fetch = async (url, init) => {
    const fields = {};
    for (const [k, v] of init.body.entries()) fields[k] = String(v);
    sent.push({ url: String(url), method: init.method, fields, data: JSON.parse(fields.data), hasTimeout: !!init.signal });
    return meta();
  };
  console.error = (...a) => logs.push(a.join(' '));
  try {
    const h = new Headers({ 'user-agent': UA, 'x-real-ip': '203.0.113.7', host: new URL(site).host, ...headers });
    if (origin) h.set('origin', origin);
    const hasBody = !['GET', 'HEAD'].includes(method);
    if (hasBody && !h.has('content-type')) h.set('content-type', 'application/json');
    const res = await handler.fetch(new Request(site + '/api/conversion', { method, headers: h, body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }));
    const text = await res.text();
    return { status: res.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })(), sent, logs, cache: res.headers.get('cache-control') };
  } finally { globalThis.fetch = realFetch; console.error = realError; }
}

// Refusals: nothing may reach Meta in any of these.
let r = await call({ method: 'GET' });
ok('a GET is refused (405) and sends nothing', r.status === 405 && r.sent.length === 0, JSON.stringify(r));
r = await call({ origin: '' });
ok('a call with no Origin is refused (403)', r.status === 403 && r.sent.length === 0, JSON.stringify(r));
r = await call({ origin: 'https://evil.example' });
ok('a call from another site is refused (403)', r.status === 403 && r.sent.length === 0, JSON.stringify(r));
r = await call({ origin: 'https://doma.app.evil.example' });
ok('a look-alike site is refused (403)', r.status === 403 && r.sent.length === 0, JSON.stringify(r));
r = await call({ env: {} });
ok('with no token set it answers 503 and sends nothing', r.status === 503 && r.sent.length === 0 && r.json.ok === false, JSON.stringify(r));
r = await call({ body: '{not json' });
ok('a body that is not JSON is refused (400)', r.status === 400 && r.sent.length === 0, JSON.stringify(r));
r = await call({ body: '[1,2]' });
ok('a JSON list is refused (400)', r.status === 400 && r.sent.length === 0, JSON.stringify(r));
for (const [what, patch] of [['another event name (Purchase)', { event: 'Purchase' }], ['a PageView', { event: 'PageView' }], ['a missing id', { id: '' }], ['an id with odd characters', { id: 'abc def<script>' }],
  ['an id that is too long', { id: 'a'.repeat(65) }], ['a page on another site', { url: 'https://evil.example/' }], ['a page address that is not an address', { url: 'doma' }], ['a number as the event', { event: 5 }]]) {
  r = await call({ body: { ...GOOD, ...patch } });
  ok(`${what} is refused (400)`, r.status === 400 && r.sent.length === 0, JSON.stringify(r));
}
r = await call({ headers: { 'user-agent': '' } });
ok('a call with no browser name is refused (400)', r.status === 400 && r.sent.length === 0, JSON.stringify(r));
r = await call({ body: { ...GOOD, content: 'x'.repeat(5000) } });
ok('an oversized body is refused (413)', r.status === 413 && r.sent.length === 0, JSON.stringify(r));

// A good Lead.
const before = Math.floor(Date.now() / 1000);
r = await call({ body: { ...GOOD, url: SITE + '/?fbclid=abc&utm_source=meta#top' } });
const s0 = r.sent[0] || { fields: {}, data: [] }, e0 = s0.data[0] || {};
ok('a good Lead is passed to Meta once, and the page is told ok', r.status === 200 && r.json.ok === true && r.sent.length === 1 && r.cache === 'no-store', JSON.stringify({ status: r.status, text: r.text, n: r.sent.length }));
ok('it goes to the pixel\'s events address on the current API version, by POST, with a time limit', s0.url === 'https://graph.facebook.com/v27.0/1703043641354021/events' && s0.method === 'POST' && s0.hasTimeout, s0.url);
ok('the token travels in the form body, never in the address', s0.fields.access_token === TOKEN && !s0.url.includes(TOKEN) && Object.keys(s0.fields).sort().join() === 'access_token,data', Object.keys(s0.fields).join());
ok('one event, with the name, id, source and time Meta needs', s0.data.length === 1 && e0.event_name === 'Lead' && e0.event_id === ID && e0.action_source === 'website' && Number.isInteger(e0.event_time) && e0.event_time >= before && e0.event_time <= before + 5, JSON.stringify(e0));
ok('the page address is passed without its query string', e0.event_source_url === SITE + '/', e0.event_source_url);
ok('visitor data: browser name, IP address, and Meta\'s own browser and click ids', JSON.stringify(e0.user_data) === JSON.stringify({ client_user_agent: UA, client_ip_address: '203.0.113.7', fbp: GOOD.fbp, fbc: GOOD.fbc }), JSON.stringify(e0.user_data));
ok('no contact details go unless the page sends them', !['em', 'ph', 'fn', 'ln'].some((k) => k in e0.user_data));
ok('the content name matches what the pixel reports', JSON.stringify(e0.custom_data) === JSON.stringify({ content_name: 'DOMA Complimentary Portal Setup' }), JSON.stringify(e0.custom_data));
ok('the event has no fields beyond those', Object.keys(e0).sort().join() === 'action_source,custom_data,event_id,event_name,event_source_url,event_time,user_data', Object.keys(e0).join());

r = await call({ body: { ...GOOD, event: 'Schedule' } });
ok('a Schedule is passed on too', r.status === 200 && r.sent[0]?.data[0].event_name === 'Schedule' && r.sent[0].data[0].event_id === ID && r.sent[0].data[0].event_source_url === SITE + '/');
r = await call({ site: 'https://doma-agent-launch-page-git-meta-pixel-media-4593.vercel.app', body: { ...GOOD, url: 'https://doma-agent-launch-page-git-meta-pixel-media-4593.vercel.app/' } });
ok('the same rule accepts a preview address calling itself', r.status === 200 && r.sent.length === 1, JSON.stringify({ status: r.status, text: r.text }));
r = await call({ headers: { 'x-real-ip': '', 'x-forwarded-for': '198.51.100.9, 10.0.0.1' } });
ok('without x-real-ip, the first forwarded address is used', r.sent[0]?.data[0].user_data.client_ip_address === '198.51.100.9', JSON.stringify(r.sent[0]?.data[0].user_data));
r = await call({ headers: { 'x-real-ip': '2001:db8::7' } });
ok('an IPv6 address is passed as it is', r.sent[0]?.data[0].user_data.client_ip_address === '2001:db8::7');
r = await call({ headers: { 'x-real-ip': 'not an ip!' } });
ok('something that is not an IP address is left out', r.status === 200 && !('client_ip_address' in r.sent[0].data[0].user_data));
r = await call({ body: { ...GOOD, fbp: '<script>', fbc: 'javascript:alert(1)', content: '' } });
ok('ids that are not Meta\'s format are left out, and an empty content name too', r.status === 200 && JSON.stringify(Object.keys(r.sent[0].data[0].user_data)) === '["client_user_agent","client_ip_address"]' && !('custom_data' in r.sent[0].data[0]), JSON.stringify(r.sent[0]?.data[0]));
r = await call({ body: { event: 'Lead', id: ID, url: SITE + '/' } });
ok('the smallest valid request works', r.status === 200 && r.sent.length === 1);

// Contact details, when the page is switched to send them: hashed the way Meta asks.
r = await call({ body: { ...GOOD, contact: { email: '  Test.Person@Example.com ', mobile: '0412 345 678', name: 'Test Person' } } });
let u = r.sent[0]?.data[0].user_data || {};
ok('contact: email is trimmed, lowercased and hashed', u.em?.[0] === sha('test.person@example.com') && u.em.length === 1, JSON.stringify(u.em));
ok('contact: an Australian mobile becomes 61412345678 before hashing', u.ph?.[0] === sha('61412345678'), JSON.stringify(u.ph));
ok('contact: first and last name are lowercased and hashed', u.fn?.[0] === '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' && u.ln?.[0] === sha('person'), JSON.stringify([u.fn, u.ln]));
ok('contact: nothing readable goes to Meta', !JSON.stringify(r.sent[0].data).match(/test\.person|example\.com|0412|412345678|Person/i), JSON.stringify(r.sent[0]?.data));
r = await call({ body: { ...GOOD, contact: { email: 'a@b.co', mobile: '+44 20 7946 0958', name: "Mary-Jane O'Neil Smith" } } });
u = r.sent[0]?.data[0].user_data || {};
ok('contact: an overseas number written with + keeps its own country code', u.ph?.[0] === sha('442079460958'), JSON.stringify(u.ph));
ok('contact: punctuation leaves names, and the rest of the name is the last name', u.fn?.[0] === sha('maryjane') && u.ln?.[0] === sha('oneil smith'), JSON.stringify([u.fn, u.ln]));
r = await call({ body: { ...GOOD, contact: { email: 'not-an-email', mobile: '12345', name: 'Cher' } } });
u = r.sent[0]?.data[0].user_data || {};
ok('contact: a bad email and a number with no country code are left out; one name is a first name', r.status === 200 && !('em' in u) && !('ph' in u) && u.fn?.[0] === sha('cher') && !('ln' in u), JSON.stringify(u));
r = await call({ body: { ...GOOD, contact: { mobile: '61 412 345 678' } } });
ok('contact: a mobile already starting with 61 is not doubled', r.sent[0]?.data[0].user_data.ph?.[0] === sha('61412345678'));
r = await call({ body: { ...GOOD, contact: 'x' } });
ok('contact: a wrong shape is ignored', r.status === 200 && !('em' in r.sent[0].data[0].user_data));

// Settings.
r = await call({ env: { META_CAPI_TOKEN: TOKEN, META_TEST_EVENT_CODE: 'TEST12345' } });
ok('the test code is added only when set', r.sent[0]?.fields.test_event_code === 'TEST12345');
r = await call({ env: { META_CAPI_TOKEN: TOKEN, META_PIXEL_ID: '111', META_GRAPH_VERSION: 'v28.0' } });
ok('the pixel and API version can be changed by settings', r.sent[0]?.url === 'https://graph.facebook.com/v28.0/111/events', r.sent[0]?.url);

// Meta refusing or not answering.
r = await call({ meta: () => new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190, fbtrace_id: 'AbC' } }), { status: 400 }) });
ok('when Meta refuses, the page is told "not delivered" (502) and nothing more', r.status === 502 && r.text === '{"ok":false,"error":"not delivered"}', r.text);
ok('the refusal is logged with Meta\'s reason, without the token or the visitor\'s data', r.logs.length === 1 && r.logs[0].includes('"code":190') && r.logs[0].includes('Invalid OAuth') && !r.logs[0].includes(TOKEN) && !r.logs[0].includes('203.0.113.7') && !r.logs[0].includes(ID), r.logs.join(' / '));
r = await call({ meta: () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; } });
ok('when Meta cannot be reached, the page is told "not delivered" (502)', r.status === 502 && r.logs.length === 1 && r.logs[0].includes('TimeoutError') && !r.logs[0].includes(TOKEN), JSON.stringify(r));
r = await call({ meta: () => new Response('<html>bad gateway</html>', { status: 502 }) });
ok('an answer from Meta that is not JSON does not break it', r.status === 502 && r.logs.length === 1, JSON.stringify(r));

console.log(`\n${passed} of ${passed + failed} tests passed`);
process.exit(failed ? 1 : 0);

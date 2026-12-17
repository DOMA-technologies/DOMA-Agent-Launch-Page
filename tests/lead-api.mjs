// Tests for api/lead.mjs, which emails each sign-up, booking and callback request to the team.
// Usage: node tests/lead-api.mjs
// Nothing leaves this machine: the function's call to Brevo is replaced by a recorder.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const fileUrl = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'lead.mjs')).href;
let copies = 0;
// The function counts what it has sent, so most tests take a fresh copy of it.
const fresh = async () => (await import(fileUrl + '?copy=' + ++copies)).default;
const KEY = 'xkeysib-unit-test-key-DO-NOT-LEAK';
const SITE = 'https://doma.app';
// What the page sends (buildPayload in index.html).
const LEAD = {
  type: 'lead', client_id: 'c0ffee00-0000-4000-8000-000000000001', lead_id: null, full_name: 'Test Person', agency: 'Test Agency', email: 'Test.Person@Example.com',
  mobile: '0412 345 678', mobile_e164: '+61412345678', crm: 'VaultRE', crm_other: '', appointment: 'DOMA Complimentary Portal Setup', page: 'https://doma.app/',
  submitted_at: '2026-12-17T05:30:00.000Z', request_id: 'c0ffee00-0000-4000-8000-000000000001-lead-abc123',
  attribution: { first_touch: { utm_source: 'google', landing_page: 'https://doma.app/', referrer: '', at: '2026-12-16T01:00:00.000Z' }, last_touch: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'launch', fbclid: 'abc', landing_page: 'https://doma.app/?utm_source=facebook', referrer: 'https://l.facebook.com/', at: '2026-12-17T05:29:00.000Z' } },
};

let passed = 0, failed = 0;
const ok = (name, pass, detail = '') => { pass ? passed++ : failed++; console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || !detail ? '' : '  | ' + String(detail).slice(0, 600))); };

async function call({ handler, method = 'POST', site = SITE, origin = site, body = LEAD, ip = '203.0.113.7', env = { BREVO_API_KEY: KEY }, brevo = () => new Response('{"messageId":"<1@relay>"}', { status: 201 }) } = {}) {
  handler = handler || await fresh();
  for (const k of ['BREVO_API_KEY', 'LEAD_EMAIL_TO', 'LEAD_EMAIL_FROM']) delete process.env[k];
  Object.assign(process.env, env);
  const sent = [], logs = [];
  const realFetch = globalThis.fetch, realError = console.error;
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body), raw: init.body, hasTimeout: !!init.signal }); return brevo(); };
  console.error = (...a) => logs.push(a.join(' '));
  try {
    const h = new Headers({ 'user-agent': 'Mozilla/5.0', 'x-real-ip': ip, host: new URL(site).host });
    if (origin) h.set('origin', origin);
    const hasBody = !['GET', 'HEAD'].includes(method);
    if (hasBody) h.set('content-type', 'application/json');
    const res = await handler.fetch(new Request(site + '/api/lead', { method, headers: h, body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }));
    const text = await res.text();
    return { status: res.status, text, sent, logs, mail: sent[0]?.body || {}, html: sent[0]?.body.htmlContent || '' };
  } finally { globalThis.fetch = realFetch; console.error = realError; }
}
const PERSONAL = /Test Person|test\.person|0412|Test Agency|61412/i;

// Refusals: no email may be sent in any of these.
let r = await call({ method: 'GET' });
ok('a GET is refused (405)', r.status === 405 && r.sent.length === 0, r.text);
r = await call({ origin: '' });
ok('a call with no Origin is refused (403)', r.status === 403 && r.sent.length === 0, r.text);
r = await call({ origin: 'https://evil.example' });
ok('a call from another site is refused (403)', r.status === 403 && r.sent.length === 0, r.text);
r = await call({ body: '{nope' });
ok('a body that is not JSON is refused (400)', r.status === 400 && r.sent.length === 0, r.text);
for (const [what, patch] of [['an unknown type', { type: 'newsletter' }], ['a type borrowed from JavaScript itself (constructor)', { type: 'constructor' }], ['a missing type', { type: undefined }], ['a missing name', { full_name: '' }],
  ['a name with no letters', { full_name: '12345' }], ['a missing agency', { agency: ' ' }], ['a bad email', { email: 'not-an-email' }], ['a mobile that is too short', { mobile: '12345' }], ['a missing CRM', { crm: '' }],
  ['a name that is not text', { full_name: { a: 1 } }], ['a name that is far too long', { full_name: 'x'.repeat(500) }]]) {
  r = await call({ body: { ...LEAD, ...patch } });
  ok(`${what} is refused (400)`, r.status === 400 && r.sent.length === 0, r.text);
}
r = await call({ body: { ...LEAD, agency: 'x'.repeat(20000) } });
ok('an oversized body is refused (413)', r.status === 413 && r.sent.length === 0, r.text);

// A good sign-up.
r = await call();
const s0 = r.sent[0] || { headers: {}, body: {} };
ok('a sign-up sends one email and the page is told ok', r.status === 200 && r.text === '{"ok":true}' && r.sent.length === 1, r.text);
ok('it goes to Brevo\'s send address by POST, with the key in the header and a time limit', s0.url === 'https://api.brevo.com/v3/smtp/email' && s0.method === 'POST' && s0.headers['api-key'] === KEY && s0.headers['content-type'] === 'application/json' && s0.headers.accept === 'application/json' && s0.hasTimeout && !s0.raw.includes(KEY), JSON.stringify(s0.headers).replace(KEY, '(key)'));
ok('to hello@geevee.app, from the Collings notifications address', JSON.stringify(r.mail.to) === '[{"email":"hello@geevee.app"}]' && JSON.stringify(r.mail.sender) === '{"name":"DOMA","email":"notifications@collings.com.au"}', JSON.stringify([r.mail.to, r.mail.sender]));
ok('a reply goes to the agent', JSON.stringify(r.mail.replyTo) === '{"email":"test.person@example.com","name":"Test Person"}', JSON.stringify(r.mail.replyTo));
ok('the subject names the person and the agency', r.mail.subject === 'New DOMA sign-up: Test Person (Test Agency)', r.mail.subject);
ok('the email carries every detail from the form', ['Test Person', 'Test Agency', 'test.person@example.com', '0412 345 678', 'VaultRE', 'DOMA Complimentary Portal Setup'].every((t) => r.html.includes(t)), r.html);
ok('it says they have not booked yet', r.html.includes('They have not booked their setup time yet. You will get another email if they do.'));
ok('it says where the visit came from (the latest ad tags)', r.html.includes('>facebook / paid / launch<'), r.html.match(/Came from.*?<\/tr>/)?.[0]);
ok('it gives the time in Melbourne', /Received<\/td><td[^>]*>[A-Z][a-z]{2},? \d{1,2} [A-Z][a-z]{2}.* Melbourne time</.test(r.html), r.html.match(/Received.*?<\/tr>/)?.[0]);
ok('email and mobile are links, the mobile in international form', r.html.includes('href="mailto:test.person@example.com"') && r.html.includes('href="tel:+61412345678"'));
ok('only the fields Brevo needs are sent', Object.keys(r.mail).sort().join() === 'htmlContent,replyTo,sender,subject,tags,to' && JSON.stringify(r.mail.tags) === '["doma-lead","lead"]', Object.keys(r.mail).join());

r = await call({ body: { ...LEAD, type: 'lead_update', lead_id: 'L-1' } });
ok('changed details send "Updated details"', r.status === 200 && r.mail.subject === 'Updated details: Test Person (Test Agency)' && r.html.includes('changed what they entered'), r.mail.subject);
r = await call({ body: { ...LEAD, type: 'booking_confirmed', calendly_event: 'https://api.calendly.com/scheduled_events/X', calendly_invitee: 'https://api.calendly.com/scheduled_events/X/invitees/Y' } });
ok('a booking sends "Setup booked" and says Calendly has the time', r.status === 200 && r.mail.subject === 'Setup booked: Test Person (Test Agency)' && r.html.includes('A DOMA setup has been booked') && r.html.includes('Calendly has sent the invite') && !r.html.includes('not booked'), r.mail.subject);
r = await call({ body: { ...LEAD, type: 'callback' } });
ok('a callback request sends "Callback requested"', r.status === 200 && r.text === '{"ok":true}' && r.mail.subject === 'Callback requested: Test Person (Test Agency)' && r.html.includes('asked for a call back'), r.mail.subject);
r = await call({ body: { ...LEAD, crm: 'Other', crm_other: 'MyDesk' } });
ok('"Other" shows the CRM name the agent typed', r.html.includes('>Other: MyDesk<'), r.html.match(/CRM.*?<\/tr>/)?.[0]);
r = await call({ body: { ...LEAD, crm: "I'm not sure" } });
ok('a CRM answer with an apostrophe is shown safely', r.html.includes('>I&#39;m not sure<'), r.html.match(/CRM.*?<\/tr>/)?.[0]);
r = await call({ body: { ...LEAD, mobile: '+44 7700 900123', mobile_e164: '+447700900123' } });
ok('an overseas mobile is accepted, as the form accepts it', r.status === 200 && r.html.includes('href="tel:+447700900123"'), r.text);
r = await call({ body: { ...LEAD, mobile_e164: 'javascript:alert(1)' } });
ok('a made-up dialling number is ignored in favour of the digits typed', r.html.includes('href="tel:0412345678"') && !/javascript/i.test(r.html), r.html.match(/Mobile.*?<\/tr>/)?.[0]);
r = await call({ body: { ...LEAD, attribution: { last_touch: { landing_page: 'https://doma.app/', referrer: 'https://www.google.com/search?q=doma' } } } });
ok('with no ad tags it names the site that linked here', r.html.includes('>www.google.com<'), r.html.match(/Came from.*?<\/tr>/)?.[0]);
r = await call({ body: { ...LEAD, attribution: { last_touch: { referrer: 'https://doma.app/' } } } });
ok('a visit from the site itself has no "Came from" row', r.status === 200 && !r.html.includes('Came from'), r.html.match(/Came from.*?<\/tr>/)?.[0]);
for (const [what, attribution] of [['missing', undefined], ['not an object', 'x'], ['empty', {}], ['holding the wrong kinds of value', { last_touch: { utm_source: { a: 1 }, referrer: 42 } }]]) {
  r = await call({ body: { ...LEAD, attribution } });
  ok(`attribution that is ${what} is left out without trouble`, r.status === 200 && r.sent.length === 1 && !r.html.includes('Came from'), r.text);
}

// What a visitor types cannot change who gets the email or how it reads.
r = await call({ body: { ...LEAD, to: 'attacker@example.com', LEAD_EMAIL_TO: 'attacker@example.com', sender: { email: 'x@evil.example' }, cc: 'attacker@example.com', appointment: 'Free money' } });
ok('the request cannot choose who receives the email, who it is from, or the appointment name', JSON.stringify(r.mail.to) === '[{"email":"hello@geevee.app"}]' && r.mail.sender.email === 'notifications@collings.com.au' && !('cc' in r.mail) && !r.sent[0].raw.includes('attacker') && !r.html.includes('Free money'), JSON.stringify(r.mail.to));
r = await call({ body: { ...LEAD, full_name: '<script>alert(1)</script> & "Co"', agency: '<b>Bold</b> Agency', crm: 'Other', crm_other: '<img src=x onerror=alert(1)>' } });
ok('anything typed is shown as text, never as HTML', !/<script|<b>Bold|<img/i.test(r.html) && r.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot;') && r.html.includes('&lt;img src=x onerror=alert(1)&gt;'), r.html);
r = await call({ body: { ...LEAD, full_name: 'Evil\r\nBcc: x@evil.example', agency: 'Line\nTwo' } });
ok('line breaks cannot get into the subject', !/[\r\n]/.test(r.mail.subject) && r.mail.subject === 'New DOMA sign-up: Evil Bcc: x@evil.example (Line Two)', JSON.stringify(r.mail.subject));

// Settings.
r = await call({ env: { BREVO_API_KEY: KEY, LEAD_EMAIL_TO: 'a@x.co, b@y.co , not-an-address', LEAD_EMAIL_FROM: 'hello@doma.app' } });
ok('recipients and the from address can be changed by settings', JSON.stringify(r.mail.to) === '[{"email":"a@x.co"},{"email":"b@y.co"}]' && r.mail.sender.email === 'hello@doma.app', JSON.stringify([r.mail.to, r.mail.sender]));
r = await call({ site: 'https://doma-agent-launch-page-git-some-branch-media-4593.vercel.app' });
ok('the same rule accepts a preview address calling itself', r.status === 200 && r.sent.length === 1, r.text);
r = await call({ site: 'https://www.doma.app' });
ok('and the www address calling itself', r.status === 200 && r.sent.length === 1, r.text);

// A sign-up is never held up by email trouble; a callback is never falsely confirmed.
const refuse = () => new Response('{"code":"unauthorized","message":"Key not found"}', { status: 401 });
const timeout = () => { const e = new Error('x'); e.name = 'TimeoutError'; throw e; };
for (const type of ['lead', 'lead_update', 'booking_confirmed']) {
  r = await call({ body: { ...LEAD, type }, env: {} });
  ok(`${type}: with no key set the page is still told ok, and nothing is sent`, r.status === 200 && r.text === '{"ok":true,"emailed":false}' && r.sent.length === 0 && r.logs.length === 1 && /BREVO_API_KEY is not set/.test(r.logs[0]), r.text);
  r = await call({ body: { ...LEAD, type }, brevo: refuse });
  ok(`${type}: when Brevo refuses the page is still told ok`, r.status === 200 && r.text === '{"ok":true,"emailed":false}', r.text);
  r = await call({ body: { ...LEAD, type }, brevo: timeout });
  ok(`${type}: when Brevo cannot be reached the page is still told ok`, r.status === 200 && r.text === '{"ok":true,"emailed":false}' && r.logs.length === 1 && r.logs[0].includes('TimeoutError'), r.text);
}
r = await call({ body: { ...LEAD, type: 'callback' }, env: {} });
ok('callback: with no key set the page is told it was not sent (503)', r.status === 503 && r.text === '{"ok":false,"error":"not set up"}' && r.sent.length === 0, r.text);
r = await call({ body: { ...LEAD, type: 'callback' }, brevo: refuse });
ok('callback: when Brevo refuses the page is told it was not sent (502)', r.status === 502 && r.text === '{"ok":false,"error":"not sent"}', r.text);
ok('the refusal is logged with Brevo\'s reason, without the key or the agent\'s details', r.logs.length === 1 && r.logs[0].includes('"code":"unauthorized"') && r.logs[0].includes('Key not found') && !r.logs[0].includes(KEY) && !PERSONAL.test(r.logs[0]), r.logs.join(' / '));
r = await call({ body: { ...LEAD, type: 'callback' }, brevo: timeout });
ok('callback: when Brevo cannot be reached the page is told it was not sent (502)', r.status === 502 && r.logs.length === 1 && r.logs[0].includes('TimeoutError') && !PERSONAL.test(r.logs[0]), JSON.stringify(r.logs));

// Repeats and limits (one running copy of the function).
{
  const handler = await fresh();
  const a = await call({ handler }), b = await call({ handler });
  ok('the same request sent twice is emailed once', a.sent.length === 1 && b.status === 200 && b.text === '{"ok":true,"repeat":true}' && b.sent.length === 0, b.text);
  const c = await call({ handler, body: { ...LEAD, type: 'callback', request_id: LEAD.request_id.replace('-lead-', '-callback-') } });
  ok('a different request from the same person is emailed', c.status === 200 && c.sent.length === 1, c.text);
  const d = await call({ handler, body: { ...LEAD, type: 'callback', request_id: 'cb-retry' }, brevo: refuse }), e = await call({ handler, body: { ...LEAD, type: 'callback', request_id: 'cb-retry' } });
  ok('a request that failed can be tried again', d.status === 502 && e.status === 200 && e.sent.length === 1, d.text + ' then ' + e.text);
}
{
  const handler = await fresh();
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await call({ handler, ip: '198.51.100.1', body: { ...LEAD, type: 'callback', request_id: 'cb-' + i } })).status);
  ok('one visitor address gets 8 emails in 10 minutes, then callbacks are refused (429)', codes.join() === '200,200,200,200,200,200,200,200,429,429', codes.join());
  const lead = await call({ handler, ip: '198.51.100.1', body: { ...LEAD, request_id: 'lead-over' } });
  ok('over the limit a sign-up still gets through, without an email', lead.status === 200 && lead.text === '{"ok":true,"emailed":false}' && lead.sent.length === 0, lead.text);
  const other = await call({ handler, ip: '198.51.100.2', body: { ...LEAD, request_id: 'lead-other' } });
  ok('another visitor is not affected', other.status === 200 && other.sent.length === 1, other.text);
}
{
  const handler = await fresh();
  let okCount = 0, last;
  for (let i = 0; i < 62; i++) { last = await call({ handler, ip: '10.0.0.' + i, body: { ...LEAD, type: 'callback', request_id: 'h-' + i } }); if (last.status === 200) okCount++; }
  ok('in all, 60 emails an hour, then callbacks are refused (429)', okCount === 60 && last.status === 429 && last.sent.length === 0, `${okCount} sent, last answer ${last.status}`);
}

console.log(`\n${passed} of ${passed + failed} tests passed`);
process.exit(failed ? 1 : 0);

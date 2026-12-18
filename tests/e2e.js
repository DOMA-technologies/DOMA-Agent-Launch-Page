// End-to-end test of the V4 onboarding. node e2e.js <page.html> <shotsDir>
const http = require('http'), fs = require('fs'), path = require('path');
const { pathToFileURL } = require('url');
const puppeteer = require('puppeteer-core');
const [PAGE, SHOTS] = process.argv.slice(2);
fs.mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const html = fs.readFileSync(PAGE);

let results = [], failures = 0;
const ok = (cond, msg) => { results.push((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };

// ---- local server: page + mock endpoints ----
const log = { lead: [], callback: [], lookup: 0, klaviyo: [], emails: [], answers: [], metaScript: 0, metaOther: [], conversion: [], toMeta: [], conversionAnswers: [] };
let leadFailNext = false, callbackFailNext = false;

// Section 5 puts this repo's own api/lead.mjs behind /api/lead and api/conversion.mjs behind
// /api/conversion. The email they hand to Brevo and the events they hand to Meta are recorded
// here and never sent.
let realFunction = null, realConversion = null, brevoFailNext = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://graph.facebook.com/')) {
    const fields = {}; for (const [k, v] of init.body.entries()) fields[k] = String(v);
    log.toMeta.push({ url: String(url), token: fields.access_token, events: JSON.parse(fields.data) });
    return new Response('{"events_received":1,"fbtrace_id":"stand-in"}', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) !== 'https://api.brevo.com/v3/smtp/email') return realFetch(url, init);
  if (brevoFailNext) { brevoFailNext = false; return new Response('{"code":"unauthorized","message":"stand-in failure"}', { status: 401, headers: { 'content-type': 'application/json' } }); }
  log.emails.push(JSON.parse(init.body));
  return new Response('{"messageId":"<test@stand-in>"}', { status: 201, headers: { 'content-type': 'application/json' } });
};
async function runFunction(req, body, res, fn = realFunction, answers = log.answers) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (!['connection', 'content-length'].includes(k)) headers.set(k, v);
  const out = await fn.fetch(new Request('http://' + req.headers.host + req.url, { method: req.method, headers, body: req.method === 'POST' ? body : undefined }));
  const sent = await out.text();
  const b = JSON.parse(body || '{}');
  answers.push({ type: b.type || b.event, status: out.status, body: sent });
  res.writeHead(out.status, { 'Content-Type': 'application/json' }); res.end(sent);
}
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const u = req.url;
    if (u.startsWith('/api/lead')) {
      if (realFunction) return runFunction(req, body, res).catch(e => { res.writeHead(500); res.end(String(e)); });
      log.lead.push({ body: JSON.parse(body), key: req.headers['idempotency-key'] });
      if (leadFailNext) { leadFailNext = false; res.writeHead(500); return res.end('fail'); }
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"leadId":"L-123"}');
    }
    if (u.startsWith('/api/conversion')) {
      if (realConversion) return runFunction(req, body, res, realConversion, log.conversionAnswers).catch(e => { res.writeHead(500); res.end(String(e)); });
      log.conversion.push(Object.assign(JSON.parse(body), { _origin: req.headers.origin || '' }));
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}');
    }
    if (u.startsWith('/api/callback')) {
      log.callback.push(JSON.parse(body));
      if (callbackFailNext) { callbackFailNext = false; res.writeHead(503); return res.end(); }
      res.writeHead(200); return res.end();
    }
    if (u.startsWith('/api/booking')) {
      log.lookup++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"start_time":"2026-12-18T00:30:00Z","timezone":"Australia/Melbourne"}');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
  });
});

// fake Calendly booking page served at https://calendly.com/doma-test/setup
const FAKE_CAL = `<!doctype html><body style="font-family:sans-serif;padding:30px">
<h3>DOMA Complimentary Portal Setup</h3><p id="q"></p><button id="book">Confirm 11:30am Fri 18 Dec</button>
<script>
document.getElementById('q').textContent=location.search;window.__prefill=null;addEventListener('message',e=>{if(e.data&&e.data.event==='calendly.prefill')window.__prefill=e.data.payload;});
parent.postMessage({event:'calendly.event_type_viewed',payload:{}},'*');
document.getElementById('book').onclick=()=>parent.postMessage({event:'calendly.event_scheduled',payload:{event:{uri:'https://api.calendly.com/scheduled_events/EV1'},invitee:{uri:'https://api.calendly.com/scheduled_events/EV1/invitees/IN1'}}},'*');
</script></body>`;

// Meta's pixel script, stood in for: it records every fbq() call in window.__fb instead of sending
// anything, so test runs never reach the real pixel.
const FAKE_FBEVENTS = '(function(){var f=window.fbq;window.__fb=[];var rec=function(){window.__fb.push(JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments))))};(f.queue||[]).forEach(function(a){rec.apply(null,a)});f.queue=[];f.callMethod=rec;})();';

// The page adds each sign-up to a Klaviyo list itself. In tests that request is answered here, so
// made-up people never reach the real list.
function standIn(r) {
  const u = r.url();
  if (u.startsWith('https://connect.facebook.net/')) { log.metaScript++; r.respond({ status: 200, contentType: 'application/javascript', body: FAKE_FBEVENTS }); return true; }
  if (/^https:\/\/([a-z0-9-]+\.)*facebook\.(com|net)\//.test(u)) { log.metaOther.push(u.split('?')[0]); r.respond({ status: 204, body: '' }); return true; }
  if (u.startsWith('https://a.klaviyo.com/')) {
    if (r.method() === 'POST') { try { log.klaviyo.push(JSON.parse(r.postData())); } catch (e) { log.klaviyo.push({}); } }
    r.respond({ status: r.method() === 'OPTIONS' ? 204 : 202, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }, body: '' });
    return true;
  }
  if (u.startsWith('https://calendly.com/doma-test/') || u.startsWith('https://calendly.com/hello-geevee/')) { r.respond({ status: 200, contentType: 'text/html', body: FAKE_CAL }); return true; }
  return false;
}
async function newPage(browser, w, hgt, config) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: w, height: hgt, deviceScaleFactor: 1, isMobile: w < 600, hasTouch: w < 600 });
  p.errors = [];
  p.on('pageerror', e => p.errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error' && !/status of (500|502|503)/.test(m.text())) p.errors.push(m.text()); });
  if (config) await p.evaluateOnNewDocument(c => { window.DOMA_CONFIG = c; }, config);
  await p.setRequestInterception(true);
  p.on('request', r => { if (!standIn(r)) r.continue(); });
  return p;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fill(p, vals) {
  for (const [sel, v] of Object.entries(vals)) {
    if (sel === '#obCrm') { await p.select(sel, v); continue; }
    await p.$eval(sel, el => { el.value = ''; });
    if (v) await p.type(sel, v);
  }
}
const vis = (p, sel) => p.$eval(sel, el => !el.hidden && el.offsetParent !== null).catch(() => false);
const txt = (p, sel) => p.$eval(sel, el => el.textContent.trim()).catch(() => '');
const events = p => p.evaluate(() => (window.dataLayer || []).map(e => e.event));
const fb = p => p.evaluate(() => window.__fb || []);   // the fbq() calls the page made
const fbCount = (calls, ev) => calls.filter(c => c[0] === 'track' && c[1] === ev).length;
const PIXEL = '1703043641354021';

(async () => {
  await new Promise(r => server.listen(0, r));
  const BASE = 'http://localhost:' + server.address().port + '/';
  const browser = await puppeteer.launch({ executablePath: EDGE, headless: true, args: ['--no-first-run', '--host-resolver-rules=MAP a.klaviyo.com ~NOTFOUND, MAP facebook.com ~NOTFOUND, MAP *.facebook.com ~NOTFOUND, MAP *.facebook.net ~NOTFOUND'] }); // Klaviyo and Meta cannot be reached from the test browser at all

  /* ===== 1. PREVIEW MODE (the three required settings emptied), desktop ===== */
  const PREVIEWCFG = { LEAD_ENDPOINT: '', CALLBACK_ENDPOINT: '', CALENDLY_URL: '' };
  {
    const p = await newPage(browser, 1440, 900, PREVIEWCFG);
    await p.goto(BASE, { waitUntil: 'load' });
    const ctas = await p.$$eval('.signup', b => b.map(x => x.dataset.cta + ':' + x.textContent.trim()));
    ok(ctas.length === 6, 'six CTAs found: ' + ctas.join(' | '));
    ok(ctas.every(c => /Get My Free Portal/.test(c)), 'every CTA reads Get My Free Portal');
    ok(!(await p.$('#signupDialog')), 'old signup dialog removed');
    ok((await p.$$eval('img', i => i.filter(x => x.src.startsWith('data:image/jpeg')).length)) >= 3, 'screenshots still embedded');

    // every CTA opens the same dialog
    for (const where of ['nav', 'hero', 'geevee', 'setup', 'final']) {
      await p.$eval(`.signup[data-cta="${where}"]`, b => b.scrollIntoView({ block: 'center' }));
      await p.click(`.signup[data-cta="${where}"]`);
      await sleep(150);
      const open = await p.$eval('#onboard', d => d.open);
      ok(open, `CTA "${where}" opens onboarding`);
      await p.keyboard.press('Escape'); await sleep(100);
    }
    let ev = await events(p);
    ok(ev.filter(e => e === 'doma_cta_click').length === 5 && ev.filter(e => e === 'doma_onboarding_start').length === 5, 'cta_click and onboarding_start tracked per open');
    ok(ev.filter(e => e === 'doma_onboarding_abandoned').length === 5, 'abandonment tracked on close');

    await p.evaluate(() => window.scrollTo(0, 0));
    await p.click('.signup[data-cta="hero"]'); await sleep(400);
    ok(await vis(p, '#obPreview'), 'step 1 shows preview banner: ' + await txt(p, '#obPreview'));
    await p.screenshot({ path: SHOTS + '/d1-step1.png' });

    // validation
    await p.click('#obContinue'); await sleep(100);
    const errs = await p.$$eval('.err', e => e.filter(x => x.textContent).map(x => x.textContent));
    ok(errs.length === 5, 'empty submit shows 5 errors');
    ok(await p.evaluate(() => document.activeElement.id) === 'obName', 'focus moves to first invalid field');
    await p.screenshot({ path: SHOTS + '/d2-errors.png' });
    await fill(p, { '#obName': 'Jordan Test', '#obAgency': 'Example Realty', '#obEmail': 'jordan@bad', '#obMobile': '1234', '#obCrm': 'Other' });
    await p.click('#obContinue'); await sleep(100);
    ok(await txt(p, '#obEmailErr') !== '' && await txt(p, '#obMobileErr') !== '', 'bad email and mobile rejected');
    ok(await vis(p, '#obOther'), '"Other" shows the CRM name field');
    await fill(p, { '#obEmail': 'jordan@example.com', '#obMobile': '0412 345 678', '#obOther': 'MyDesk' });
    await p.click('#obContinue'); await sleep(500);
    ok(await vis(p, '#obStep2'), 'preview: continues to step 2 without sending');
    ok(/Sign-ups, the booking calendar and callback requests aren't connected/.test(await txt(p, '#obPreview')), 'step 2 preview banner lists what is not connected');
    ok(await vis(p, '.ob-calph'), 'calendar placeholder shown');
    ok(/Jordan Test/.test(await txt(p, '#obWhoName')), 'step 2 shows entered name');
    await p.screenshot({ path: SHOTS + '/d3-step2-preview.png' });
    await p.click('#obCallback'); await sleep(150);
    ok(/Preview mode/.test(await txt(p, '#obCbMsg')) && await vis(p, '#obStep2'), 'callback in preview says nothing was sent and stays on step 2');
    ev = await events(p);
    ok(!ev.includes('doma_lead_submitted') && !ev.includes('doma_callback_requested') && !ev.includes('doma_booking_confirmed'), 'no success events in preview');
    const fb1 = await fb(p);
    ok(fb1.some(c => c[0] === 'init' && c[1] === PIXEL) && fbCount(fb1, 'PageView') === 1, 'Meta pixel: starts with the doma.app pixel and counts the page view (answered by the test, not Meta)');
    ok(fbCount(fb1, 'Lead') === 0 && fbCount(fb1, 'Schedule') === 0, 'Meta pixel: no Lead or Schedule in preview mode');
    ok(log.conversion.length === 0, 'Meta server copy: nothing sent in preview mode');

    // back keeps details
    await p.click('#obEdit'); await sleep(200);
    const kept = await p.evaluate(() => ['obName', 'obAgency', 'obEmail', 'obMobile', 'obCrm', 'obOther'].map(i => document.getElementById(i).value));
    ok(kept.join('|') === 'Jordan Test|Example Realty|jordan@example.com|0412 345 678|Other|MyDesk', 'back to step 1 keeps every field: ' + kept.join('|'));
    await p.click('#obContinue'); await sleep(300);
    await p.click('#obPrevDone'); await sleep(900);
    ok(await vis(p, '#obDone') && await vis(p, '#obDoneTag'), 'preview confirmation is labelled Preview');
    await p.screenshot({ path: SHOTS + '/d4-done-preview.png' });
    // close + reopen keeps details after reload
    await p.keyboard.press('Escape'); await sleep(100);
    await p.reload({ waitUntil: 'load' });
    await p.click('.signup[data-cta="nav"]'); await sleep(300);
    ok(await p.$eval('#obAgency', e => e.value) === 'Example Realty', 'details survive a reload (session)');
    await p.keyboard.press('Escape');

    // setup section + sections screenshots
    await p.evaluate(() => document.getElementById('setup').scrollIntoView()); await sleep(1500);
    await p.screenshot({ path: SHOTS + '/d5-setup.png' });
    await p.evaluate(() => document.getElementById('faq').scrollIntoView()); await sleep(300);
    await p.screenshot({ path: SHOTS + '/d6-faq.png' });
    await p.evaluate(() => window.scrollTo(0, 0)); await sleep(300);
    await p.screenshot({ path: SHOTS + '/d0-top.png' });
    const kl = ((((log.klaviyo[0] || {}).data || {}).attributes || {}).profile || { data: { attributes: {} } }).data.attributes;
    ok(log.klaviyo.length === 1 && kl.email === 'jordan@example.com' && log.klaviyo[0].data.relationships.list.data.id === 'Wf5KMF', 'sign-up added to the Klaviyo list once (answered by the test, not Klaviyo): ' + log.klaviyo.length);
    ok(p.errors.length === 0, 'no console errors (preview desktop) ' + p.errors.join('; '));
  }

  /* ===== 2. LIVE MODE with mocks: lead, Calendly booking, lookup ===== */
  const LIVECFG = { LEAD_ENDPOINT: '/api/lead', CALLBACK_ENDPOINT: '/api/callback', CALENDLY_URL: 'https://calendly.com/doma-test/setup', BOOKING_LOOKUP_ENDPOINT: '/api/booking' };
  {
    const p = await newPage(browser, 1440, 900, LIVECFG);
    await p.goto(BASE + '?utm_source=facebook&utm_medium=paid&utm_campaign=launch&fbclid=abc', { waitUntil: 'load' });
    await p.click('.signup[data-cta="hero"]'); await sleep(300);
    ok(!(await vis(p, '#obPreview')), 'live: no preview banner');
    await fill(p, { '#obName': 'Casey Live', '#obAgency': 'North & Co', '#obEmail': 'casey@north.com.au', '#obMobile': '0400 111 222', '#obCrm': 'VaultRE' });
    leadFailNext = true;
    await p.click('#obContinue'); await sleep(600);
    ok(await vis(p, '#obStep1') && /couldn't save/.test(await txt(p, '#obErr1')), 'server error shows message and stays on step 1');
    ok(log.lead.length === 1, 'one request on failure');
    ok(fbCount(await fb(p), 'Lead') === 0, 'Meta: no Lead when the sign-up could not be saved');
    // double click: only one request
    await p.evaluate(() => { const b = document.getElementById('obContinue'); b.click(); b.click(); b.click(); });
    await sleep(800);
    ok(log.lead.length === 2, 'rapid triple click sends one lead (total ' + log.lead.length + ')');
    const lead = log.lead[1].body;
    ok(lead.type === 'lead' && lead.full_name === 'Casey Live' && lead.mobile_e164 === '+61400111222' && lead.crm === 'VaultRE', 'lead payload fields correct');
    ok(lead.attribution.last_touch.utm_source === 'facebook' && lead.attribution.last_touch.fbclid === 'abc' && lead.attribution.first_touch.utm_campaign === 'launch', 'UTM and click ids captured');
    ok(log.lead[1].key && log.lead[1].key === lead.request_id, 'Idempotency-Key header sent');
    ok(await vis(p, '#obStep2'), 'live: step 2 after server confirms');
    ok(fbCount(await fb(p), 'Lead') === 1, 'Meta: one Lead once the sign-up is saved');
    ok(log.conversion.length === 1 && log.conversion[0].event === 'Lead', 'Meta server copy: one Lead posted to /api/conversion');
    // back + continue with same details: no resend
    await p.click('#obEdit'); await sleep(150); await p.click('#obContinue'); await sleep(400);
    ok(log.lead.length === 2, 'same details again: no duplicate lead');
    // change details: sends lead_update
    await p.click('#obEdit'); await sleep(150); await fill(p, { '#obMobile': '0400 111 333' }); await p.click('#obContinue'); await sleep(600);
    ok(log.lead.length === 3 && log.lead[2].body.type === 'lead_update' && log.lead[2].body.lead_id === 'L-123', 'changed details send lead_update with leadId');
    ok(fbCount(await fb(p), 'Lead') === 1, 'Meta: changed details are not a second Lead');
    // calendar
    await p.waitForSelector('#obCal iframe', { timeout: 20000 }).catch(() => {});
    const src = await p.$eval('#obCal iframe', f => f.src).catch(() => '');
    ok(/calendly\.com\/doma-test\/setup/.test(src), 'Calendly iframe embedded');
    const pf = await (p.frames().find(f => f.url().includes('calendly.com/doma-test'))).evaluate(() => window.__prefill).catch(() => null);
    ok(pf && pf.name === 'Casey Live' && pf.email === 'casey@north.com.au' && pf.a1 === 'North & Co' && pf.a2 === '+61400111333' && pf.a3 === 'VaultRE', 'Calendly prefill: name, email, agency, mobile, CRM');
    ok(!/undefined/.test(src), 'no undefined values in Calendly URL');
    ok(/utm_source=facebook/.test(src) && /utm_campaign=launch/.test(src), 'UTMs passed to Calendly');
    await sleep(800);
    await p.screenshot({ path: SHOTS + '/d7-step2-live.png' });
    let ev = await events(p);
    ok(ev.includes('doma_calendar_view') && ev.filter(e => e === 'doma_lead_submitted').length === 2, 'calendar_view and lead_submitted tracked');
    ok(!(await vis(p, '#obDone')), 'no confirmation before booking');
    const frame = p.frames().find(f => f.url().includes('calendly.com/doma-test'));
    await frame.click('#book'); await sleep(1200);
    ok(await vis(p, '#obDone') && /You're on your way/.test(await txt(p, '#obTitle3')), 'confirmation after Calendly event_scheduled');
    ok(/Friday 18 December/.test(await txt(p, '#obWhen')), 'appointment time from lookup: ' + await txt(p, '#obWhen'));
    ok(log.lead.some(l => l.body.type === 'booking_confirmed' && /EV1/.test(l.body.calendly_event)), 'booking reported to lead endpoint');
    ev = await events(p);
    ok(ev.includes('doma_booking_confirmed'), 'booking_confirmed tracked');
    const fb2 = await fb(p), conv = fb2.filter(c => c[1] === 'Lead' || c[1] === 'Schedule');
    ok(fbCount(fb2, 'Lead') === 1 && fbCount(fb2, 'Schedule') === 1, 'Meta: the booking is one Schedule');
    ok(conv.every(c => c[2].content_name === 'DOMA Complimentary Portal Setup' && /^[0-9a-f-]{36}$/.test((c[3] || {}).eventID || '')) && conv[0][3].eventID !== conv[1][3].eventID, 'Meta: Lead and Schedule each carry their own event id');
    ok(!/casey|0400|North|VaultRE/i.test(JSON.stringify(fb2)), 'Meta: no names, emails, phone numbers or CRM sent to the pixel');
    const cv = log.conversion.map(c => c.event + ' ' + c.id).join(', ');
    ok(cv === conv.map(c => c[1] + ' ' + c[3].eventID).join(', '), 'Meta server copy: Lead and Schedule posted with the same ids as the pixel (Meta counts each pair once): ' + cv);
    ok(log.conversion.every(c => c.url === BASE && c.content === 'DOMA Complimentary Portal Setup' && c._origin === BASE.slice(0, -1)), 'Meta server copy: page address, content name, and a same-site Origin');
    ok(log.conversion.every(c => /^fb\.1\.\d{13}\.abc$/.test(c.fbc)), 'Meta server copy: the ad click (?fbclid=abc) goes as Meta\'s click id when the pixel has set none: ' + (log.conversion[0] || {}).fbc);
    ok(log.conversion.every(c => !('contact' in c)) && !/casey|0400|North|VaultRE/i.test(JSON.stringify(log.conversion)), 'Meta server copy: no contact details (META_SERVER_CONTACT is off)');
    await p.screenshot({ path: SHOTS + '/d8-done-live.png' });
    await p.click('#obDone .btn'); await sleep(200);
    ok(!(await p.$eval('#onboard', d => d.open)), 'Back to the page closes');
    ev = await events(p);
    ok(!ev.includes('doma_onboarding_abandoned'), 'no abandonment after booking');
    const dl = await p.evaluate(() => JSON.stringify(window.dataLayer));
    ok(!/casey|0400|North & Co/i.test(dl), 'analytics carry no personal details');
    ok(p.errors.length === 0, 'no console errors (live desktop) ' + p.errors.join('; '));
  }

  /* ===== 3. Callback path, mobile ===== */
  {
    const p = await newPage(browser, 390, 844, LIVECFG);
    const convBefore = log.conversion.length;
    await p.goto(BASE, { waitUntil: 'load' });
    await p.screenshot({ path: SHOTS + '/m0-top.png' });
    ok(!(await p.$eval('#mobileCta', e => e.classList.contains('show'))), 'sticky CTA hidden at top');
    await p.evaluate(() => window.scrollTo(0, 1600)); await sleep(700);
    ok(await p.$eval('#mobileCta', e => e.classList.contains('show')), 'sticky CTA shows after scrolling');
    await p.screenshot({ path: SHOTS + '/m1-sticky.png' });
    const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(over <= 0, 'no horizontal overflow on mobile (' + over + 'px)');
    await p.evaluate(() => document.getElementById('setup').scrollIntoView()); await sleep(1500);
    await p.screenshot({ path: SHOTS + '/m2-setup.png' });
    await p.evaluate(() => window.scrollTo(0, 1600)); await sleep(500);
    await p.click('#mobileCta .signup'); await sleep(500);
    await p.screenshot({ path: SHOTS + '/m3-step1.png' });
    const box = await p.$eval('#onboard', d => { const r = d.getBoundingClientRect(); return [r.width, r.height]; });
    ok(box[0] === 390, 'modal is full width on mobile ' + box);
    await fill(p, { '#obName': 'Mo Bile', '#obAgency': 'Field RE', '#obEmail': 'mo@field.com.au', '#obMobile': '+61 412 000 999', '#obCrm': "I'm not sure" });
    await p.click('#obContinue'); await sleep(900);
    await p.screenshot({ path: SHOTS + '/m4-step2.png' });
    await p.evaluate(() => document.getElementById('obCallback').scrollIntoView({ block: 'center' })); await sleep(200);
    await p.screenshot({ path: SHOTS + '/m5-step2-side.png' });
    callbackFailNext = true;
    await p.click('#obCallback'); await sleep(600);
    ok(/couldn't send/.test(await txt(p, '#obCbMsg')) && await vis(p, '#obStep2'), 'callback failure shows error, no confirmation');
    await p.click('#obCallback'); await sleep(600);
    ok(log.callback.length === 2 && log.callback[1].full_name === 'Mo Bile' && log.callback[1].type === 'callback', 'callback uses details already entered');
    ok(await vis(p, '#obDone') && /call you/.test(await txt(p, '#obTitle3')), 'callback confirmation shown after success');
    await p.screenshot({ path: SHOTS + '/m6-done-callback.png' });
    const ev = await events(p);
    ok(ev.includes('doma_callback_requested'), 'callback_requested tracked');
    const fb3 = await fb(p);
    ok(fbCount(fb3, 'Lead') === 1 && fbCount(fb3, 'Schedule') === 0, 'Meta: a sign-up then a callback is one Lead and no Schedule');
    const cv3 = log.conversion.slice(convBefore).map(c => c.event).join(',');
    ok(cv3 === 'Lead' && !log.conversion[convBefore].fbc, 'Meta server copy: one Lead, and no click id without an ad click: ' + cv3);
    ok(p.errors.length === 0, 'no console errors (mobile) ' + p.errors.join('; '));
  }

  /* ===== 4. Calendly script fails to load ===== */
  {
    const p = await newPage(browser, 1280, 860, Object.assign({}, LIVECFG));
    p.on('request', () => {});
    await p.setRequestInterception(true);
    p.removeAllListeners('request');
    p.on('request', r => { if (r.url().includes('assets.calendly.com')) return r.abort(); if (!standIn(r)) r.continue(); });
    await p.goto(BASE, { waitUntil: 'load' });
    await p.click('.signup[data-cta="nav"]'); await sleep(300);
    await fill(p, { '#obName': 'Err Test', '#obAgency': 'A Agency', '#obEmail': 'e@a.com.au', '#obMobile': '0499 999 999', '#obCrm': 'Rex' });
    await p.click('#obContinue'); await sleep(1500);
    ok(/didn't load/.test(await txt(p, '#obCal')) && await vis(p, '#obCalRetry'), 'calendar load failure shows retry');
  }

  /* ===== 5. The page as shipped (no settings passed in), with this repo's api/lead.mjs behind /api/lead ===== */
  {
    realFunction = (await import(pathToFileURL(path.join(__dirname, '..', 'api', 'lead.mjs')).href)).default;
    realConversion = (await import(pathToFileURL(path.join(__dirname, '..', 'api', 'conversion.mjs')).href)).default;
    process.env.BREVO_API_KEY = 'test-key-not-real';
    process.env.META_CAPI_TOKEN = 'test-token-not-real';
    for (const k of ['META_TEST_EVENT_CODE', 'META_PIXEL_ID', 'META_GRAPH_VERSION']) delete process.env[k];
    delete process.env.LEAD_EMAIL_TO; delete process.env.LEAD_EMAIL_FROM;
    const shipped = html.toString();
    ok(/LEAD_ENDPOINT: '\/api\/lead'/.test(shipped) && /CALLBACK_ENDPOINT: '\/api\/lead'/.test(shipped) && /CALENDLY_URL: 'https:\/\/calendly\.com\/[^']+'/.test(shipped), 'as shipped: lead address, callback address and Calendly link are all set');

    // 5a. sign up, then book
    const p = await newPage(browser, 1440, 900);
    await p.goto(BASE + '?utm_source=facebook&utm_medium=paid&utm_campaign=launch', { waitUntil: 'load' });
    await p.click('.signup[data-cta="hero"]'); await sleep(300);
    ok(!(await vis(p, '#obPreview')), 'as shipped: step 1 has no preview banner');
    await fill(p, { '#obName': 'Sam Shipped', '#obAgency': 'Harbour & Co', '#obEmail': 'Sam@Harbour.com.au', '#obMobile': '0400 222 333', '#obCrm': 'Other', '#obOther': 'MyDesk' });
    await p.click('#obContinue'); await sleep(900);
    ok(await vis(p, '#obStep2') && !(await vis(p, '#obPreview')), 'as shipped: step 2 opens with no preview banner');
    await p.waitForSelector('#obCal iframe', { timeout: 20000 }).catch(() => {});
    const src = await p.$eval('#obCal iframe', f => f.src).catch(() => '');
    ok(src.startsWith('https://calendly.com/hello-geevee/30min?'), 'as shipped: the calendar is the Calendly event: ' + src.slice(0, 50));
    let pf = null; // Calendly's script hands the details over once the calendar has loaded
    for (let i = 0; i < 30 && !pf; i++) { await sleep(150); const fr = p.frames().find(f => f.url().includes('calendly.com/hello-geevee')); pf = fr ? await fr.evaluate(() => window.__prefill).catch(() => null) : null; }
    ok(pf && pf.name === 'Sam Shipped' && pf.email === 'Sam@Harbour.com.au' && pf.a1 === 'Harbour & Co', 'as shipped: Calendly gets the name, email and agency: ' + JSON.stringify(pf));
    const m1 = log.emails[0] || { replyTo: {}, sender: {}, htmlContent: '' };
    ok(log.emails.length === 1 && m1.subject === 'New DOMA sign-up: Sam Shipped (Harbour & Co)', 'as shipped: a sign-up emails the team: ' + m1.subject);
    ok(JSON.stringify(m1.to) === '[{"email":"hello@doma.app"}]' && m1.replyTo.email === 'sam@harbour.com.au' && m1.replyTo.name === 'Sam Shipped', 'as shipped: the email goes to the team, and a reply goes to the agent');
    ok(['Sam Shipped', 'Harbour &amp; Co', 'sam@harbour.com.au', '0400 222 333', 'tel:+61400222333', 'Other: MyDesk', 'facebook / paid / launch', 'have not booked', 'Melbourne time'].every(t => m1.htmlContent.includes(t)), 'as shipped: the email carries the details, the CRM and where they came from');
    const frame = p.frames().find(f => f.url().includes('calendly.com/hello-geevee'));
    await frame.click('#book'); await sleep(1200);
    ok(await vis(p, '#obDone') && /You're on your way/.test(await txt(p, '#obTitle3')), 'as shipped: confirmation after a Calendly booking');
    ok(/confirmation email/.test(await txt(p, '#obWhen')), 'as shipped: with no lookup route the confirmation points to the confirmation email for the time');
    ok(log.emails.length === 2 && log.emails[1].subject === 'Setup booked: Sam Shipped (Harbour & Co)', 'as shipped: a booking emails the team: ' + (log.emails[1] || {}).subject);
    ok(log.answers.map(a => a.type + ' ' + a.status).join(', ') === 'lead 200, booking_confirmed 200', 'as shipped: the function answered: ' + log.answers.map(a => a.type + ' ' + a.status).join(', '));
    ok((shipped.match(new RegExp(PIXEL, 'g')) || []).length === 2, 'as shipped: the doma.app pixel is in the page (script and no-script fallback)');
    const fb5calls = await fb(p), fb5 = fb5calls.map(c => c[0] + ' ' + c[1]).join(', ');
    ok(fb5 === 'init ' + PIXEL + ', track PageView, track Lead, track Schedule', 'as shipped: Meta gets the page view, then a Lead, then a Schedule: ' + fb5);
    await sleep(300);
    const sv = log.toMeta.map(m => m.events.map(e => e.event_name + ' ' + e.event_id).join()).join(', ');
    ok(sv === fb5calls.filter(c => c[1] === 'Lead' || c[1] === 'Schedule').map(c => c[1] + ' ' + c[3].eventID).join(', '), 'as shipped: api/conversion.mjs passes the Lead and the Schedule to Meta with the pixel\'s ids: ' + sv);
    ok(log.toMeta.every(m => m.url === 'https://graph.facebook.com/v27.0/' + PIXEL + '/events' && m.token === 'test-token-not-real' && m.events[0].event_source_url === BASE && m.events[0].action_source === 'website'), 'as shipped: to the doma.app pixel, with the token from the Vercel setting, for this page');
    ok(log.conversionAnswers.map(a => a.type + ' ' + a.status).join(', ') === 'Lead 200, Schedule 200', 'as shipped: the conversion function answered: ' + log.conversionAnswers.map(a => a.type + ' ' + a.status).join(', '));
    ok(p.errors.length === 0, 'no console errors (as shipped, booking) ' + p.errors.join('; '));

    // 5b. the email service is down: a sign-up still gets through, a callback is not falsely confirmed
    log.answers.length = 0;
    const q = await newPage(browser, 390, 844);
    await q.goto(BASE, { waitUntil: 'load' });
    await q.evaluate(() => window.scrollTo(0, 1600)); await sleep(700);
    await q.click('#mobileCta .signup'); await sleep(500);
    await fill(q, { '#obName': 'Cal Back', '#obAgency': 'Ridge RE', '#obEmail': 'cal@ridge.com.au', '#obMobile': '0400 444 555', '#obCrm': 'Rex' });
    brevoFailNext = true;
    await q.click('#obContinue'); await sleep(900);
    ok(await vis(q, '#obStep2') && log.emails.length === 2, 'as shipped: a sign-up reaches the calendar even when the email could not be sent');
    brevoFailNext = true;
    await q.click('#obCallback'); await sleep(800);
    ok(/couldn't send/.test(await txt(q, '#obCbMsg')) && await vis(q, '#obStep2') && log.emails.length === 2, 'as shipped: a callback is not confirmed when its email could not be sent');
    await q.click('#obCallback'); await sleep(800);
    ok(await vis(q, '#obDone') && /call you/.test(await txt(q, '#obTitle3')), 'as shipped: callback confirmed once its email is sent');
    ok(log.emails.length === 3 && log.emails[2].subject === 'Callback requested: Cal Back (Ridge RE)' && log.emails[2].htmlContent.includes('tel:+61400444555'), 'as shipped: a callback request emails the team: ' + (log.emails[2] || {}).subject);
    ok(log.answers.map(a => a.type + ' ' + a.status).join(', ') === 'lead 200, callback 502, callback 200', 'as shipped: the function answered: ' + log.answers.map(a => a.type + ' ' + a.status).join(', '));
    ok(q.errors.length === 0, 'no console errors (as shipped, callback) ' + q.errors.join('; '));
    realFunction = null; realConversion = null; delete process.env.META_CAPI_TOKEN;
  }

  ok(log.klaviyo.length === 7, 'every sign-up in this run was answered by the test, none went to Klaviyo: ' + log.klaviyo.length);
  ok(log.metaScript >= 6 && log.metaOther.length === 0, 'Meta\'s script was answered by the test on every page load (' + log.metaScript + '), and nothing was sent to Meta: ' + log.metaOther.join(' '));

  await browser.close(); server.close();
  console.log(results.join('\n'));
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

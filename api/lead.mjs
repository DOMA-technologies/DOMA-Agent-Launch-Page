// The page's LEAD_ENDPOINT and CALLBACK_ENDPOINT (see window.DOMA_CONFIG in index.html).
//
// The sign-up pop-up posts here four kinds of request, and each becomes one email to the team:
//   lead               an agent sent their details (they have not booked yet)
//   lead_update        the same agent went back and changed their details
//   booking_confirmed  the agent then booked a setup time in Calendly
//   callback           the agent asked for a call back instead of booking
// So an agent who sent details and never booked is a "lead" email with no "booked" email after it.
// A reply to any of these emails goes to the agent.
//
// Settings (Vercel > the project > Settings > Environment Variables):
//   BREVO_API_KEY    A Brevo API key (it starts "xkeysib-"; Brevo > SMTP & API > API keys).
//   LEAD_EMAIL_TO    Optional. Who gets the emails; several addresses separated by commas.
//   LEAD_EMAIL_FROM  Optional. The address they come from. It must be a sender Brevo accepts.
//
// What the page is told:
//   - The pop-up waits for this answer before it shows the calendar, so a sign-up is never held up
//     by email trouble: once the details pass the checks, lead, lead_update and booking_confirmed
//     are answered 200 whether or not the email went (a failure is logged, without the details).
//     The page also adds every sign-up to Klaviyo itself, so the lead is kept either way.
//   - A callback request is different: nobody will call unless the email arrives, so it is
//     answered 200 only when Brevo took the email. Otherwise the pop-up tells the agent it
//     couldn't send the request and to pick a time in the calendar instead.
//
// Nothing is stored here and the agent's details are never logged.
//
// Anyone can call a public address, so this accepts only what the page sends: same-site POSTs,
// the four types, small bodies, checked values, and a cap on how many emails it will send. The
// emails only ever go to the team's own address, never to an address in the request.

const TO = 'hello@geevee.app';
const FROM = 'notifications@collings.com.au';
const FROM_NAME = 'DOMA';
const APPOINTMENT = 'DOMA Complimentary Portal Setup';
const MAX_BODY = 16384;
const PER_VISITOR = 8; // emails per visitor address per 10 minutes
const PER_HOUR = 60; // emails per hour in all (per running copy of this function)

const TYPES = {
  lead: {
    subject: (l) => `New DOMA sign-up: ${l.name} (${l.agency})`,
    heading: 'New DOMA sign-up',
    note: 'They have not booked their setup time yet. You will get another email if they do.',
  },
  lead_update: {
    subject: (l) => `Updated details: ${l.name} (${l.agency})`,
    heading: 'A DOMA sign-up changed their details',
    note: 'They went back and changed what they entered. These are the new details. They have not booked their setup time yet.',
  },
  booking_confirmed: {
    subject: (l) => `Setup booked: ${l.name} (${l.agency})`,
    heading: 'A DOMA setup has been booked',
    note: 'They picked a time in Calendly. Calendly has sent the invite with the date and time.',
  },
  callback: {
    subject: (l) => `Callback requested: ${l.name} (${l.agency})`,
    heading: 'A callback has been requested',
    note: 'They asked for a call back instead of booking a time. The page told them our team will call to arrange their setup.',
  },
};

const answer = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
// One line of plain text, or '' when it is missing or too long.
const text = (v, max) => (typeof v === 'string' && v.length <= max ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const sent = []; // when, and for which visitor address, an email went out (this running copy only)
const seen = new Map(); // request ids already emailed, so a repeat of the same request is not emailed twice
function withinLimits(ip) {
  const now = Date.now();
  while (sent.length && now - sent[0].at > 3600e3) sent.shift();
  if (sent.length >= PER_HOUR) return false;
  if (sent.filter((s) => s.ip === ip && now - s.at < 600e3).length >= PER_VISITOR) return false;
  sent.push({ at: now, ip });
  return true;
}
function repeatOf(id) {
  const now = Date.now();
  for (const [k, at] of seen) { if (now - at > 3600e3) seen.delete(k); else break; }
  return !!id && seen.has(id);
}

function emailHtml(kind, lead) {
  const rows = [
    ['Name', esc(lead.name)],
    ['Agency', esc(lead.agency)],
    ['Email', `<a href="mailto:${esc(lead.email)}">${esc(lead.email)}</a>`],
    ['Mobile', `<a href="tel:${esc(lead.dial)}">${esc(lead.mobile)}</a>`],
    ['CRM', esc(lead.crm)],
    ['Appointment', APPOINTMENT],
    ['Came from', esc(lead.source)],
    ['Received', esc(lead.received)],
  ].filter(([, v]) => v);
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b1d21;max-width:560px">'
    + `<h2 style="font-size:18px;margin:0 0 6px">${esc(kind.heading)}</h2>`
    + `<p style="margin:0 0 16px;color:#5b5f66">${esc(kind.note)}</p>`
    + '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">'
    + rows.map(([k, v]) => `<tr><td style="padding:7px 16px 7px 0;border-top:1px solid #e3e4e6;color:#5b5f66;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:7px 0;border-top:1px solid #e3e4e6">${v}</td></tr>`).join('')
    + '</table>'
    + '<p style="margin:16px 0 0;color:#5b5f66;font-size:13px">Reply to this email to write to them. Sent by the DOMA for Agents page.</p></div>';
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return answer(405, { ok: false, error: 'POST only' });

    // Only the site's own page may call this: the Origin the browser sends must be this site.
    const here = new Set([request.headers.get('x-forwarded-host'), request.headers.get('host'), hostOf(request.url)].filter(Boolean));
    if (!here.has(hostOf(request.headers.get('origin') || ''))) return answer(403, { ok: false, error: 'not from this site' });

    if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return answer(413, { ok: false, error: 'too large' });
    const raw = await request.text();
    if (raw.length > MAX_BODY) return answer(413, { ok: false, error: 'too large' });
    let body;
    try { body = JSON.parse(raw); } catch { body = null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return answer(400, { ok: false, error: 'not JSON' });

    // The same checks the form makes, so nothing the form lets through is refused here.
    const kind = Object.hasOwn(TYPES, body.type) ? TYPES[body.type] : null;
    const crm = text(body.crm, 60), crmOther = text(body.crm_other, 120), e164 = text(body.mobile_e164, 20);
    const lead = {
      name: text(body.full_name, 120), agency: text(body.agency, 160), email: text(body.email, 200).toLowerCase(), mobile: text(body.mobile, 20),
      crm: crm === 'Other' && crmOther ? `Other: ${crmOther}` : crm,
    };
    if (!kind || lead.name.length < 2 || !/[a-z]/i.test(lead.name) || lead.agency.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email) || lead.mobile.replace(/\D/g, '').length < 8 || !crm) {
      return answer(400, { ok: false, error: 'not a submission from the page' });
    }
    lead.dial = /^\+\d{8,15}$/.test(e164) ? e164 : lead.mobile.replace(/[^\d+]/g, '');
    // Where the visit came from, when the page caught it (an ad's utm tags, else the site that linked here).
    const touch = body.attribution && typeof body.attribution === 'object' && body.attribution.last_touch && typeof body.attribution.last_touch === 'object' ? body.attribution.last_touch : {};
    const utm = ['utm_source', 'utm_medium', 'utm_campaign'].map((k) => text(touch[k], 200)).filter(Boolean);
    const referrer = hostOf(text(touch.referrer, 500));
    lead.source = utm.length ? utm.join(' / ') : referrer && !here.has(referrer) ? referrer : '';
    lead.received = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date()) + ' Melbourne time';

    // From here on the details are good. Only a callback request depends on the email going out.
    const isCallback = body.type === 'callback';
    const notEmailed = (status, error, why) => {
      if (why) console.error(why);
      return isCallback ? answer(status, { ok: false, error }) : answer(200, { ok: true, emailed: false });
    };

    const requestId = text(body.request_id, 200);
    if (repeatOf(requestId)) return answer(200, { ok: true, repeat: true });

    const key = process.env.BREVO_API_KEY;
    if (!key) return notEmailed(503, 'not set up', 'Lead email not sent: BREVO_API_KEY is not set');

    const ip = (request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0]).trim() || 'unknown';
    if (!withinLimits(ip)) return notEmailed(429, 'too many', 'Lead email not sent: over the sending limit');

    const to = (process.env.LEAD_EMAIL_TO || TO).split(',').map((e) => e.trim()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e));
    const email = {
      sender: { name: FROM_NAME, email: process.env.LEAD_EMAIL_FROM || FROM },
      to: to.map((e) => ({ email: e })),
      replyTo: { email: lead.email, name: lead.name },
      subject: kind.subject(lead),
      htmlContent: emailHtml(kind, lead),
      tags: ['doma-lead', body.type],
    };

    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(email),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        if (requestId) seen.set(requestId, Date.now());
        return answer(200, { ok: true });
      }
      const err = await res.json().catch(() => ({}));
      return notEmailed(502, 'not sent', 'Brevo refused the lead email ' + JSON.stringify({ status: res.status, code: err.code, message: err.message, type: body.type }));
    } catch (e) {
      return notEmailed(502, 'not sent', 'Brevo could not be reached ' + (e && e.name));
    }
  },
};

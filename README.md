# DOMA for Agents: launch page

The landing page for agents to claim their free, branded DOMA buyer portal. It is a single static file, `index.html`, with the screenshots and DOMA logo embedded. There is no build step. Host it anywhere that serves static files.

Agents click **Get My Free Portal**. A two-step pop-up then:

1. Takes their details (name, agency, work email, mobile, CRM) and sends them to the lead endpoint before moving on, so we keep the lead even if they don't book.
2. Shows an embedded Calendly calendar for the **DOMA Complimentary Portal Setup** appointment, with their details filled in. Agents who can't find a time can request a callback in one tap.

A confirmation screen appears only after Calendly confirms the booking, or the callback endpoint answers with success.

## Before launch: configuration

Set `window.DOMA_CONFIG` in the first `<script>` block near the end of `index.html`. Or define `window.DOMA_CONFIG` in an earlier script tag, which overrides those defaults.

| Setting | Purpose | Required |
|---|---|---|
| `LEAD_ENDPOINT` | POST route that receives step 1 details as JSON. Must answer 2xx. May return `{ "leadId": "..." }`. | Yes |
| `CALENDLY_URL` | Scheduling link of the Calendly event type "DOMA Complimentary Portal Setup". | Yes |
| `CALLBACK_ENDPOINT` | POST route for callback requests. Same JSON body with `type: "callback"`. Must answer 2xx. | Yes |
| `CALENDLY_ANSWERS` | Maps the event's custom questions to fields. The default is `{ a1: 'agency', a2: 'mobile', a3: 'crm' }`, where `a1` is the first question on the booking form. Change it to match the questions in Calendly, or set it to `{}`. | Yes |
| `BOOKING_LOOKUP_ENDPOINT` | Optional GET route that looks the booking up with the Calendly API, so the confirmation can show the date and time. Called with `?event=<uri>&invitee=<uri>`. Return `{ start_time, end_time, timezone }`. Without it, the confirmation points to the confirmation email for the time. | No |
| `ANALYTICS_ENDPOINT` | Optional. Each event is also sent here with `navigator.sendBeacon`. | No |
| `EVENTS` | Event names, so you can rename them to match your reporting. | No |
| `META_EVENTS` | Which events also count as Meta pixel conversions. The default is `{ lead_submitted: 'Lead', booking_confirmed: 'Schedule' }`. Set it to `{}` to stop. | No |
| `META_SERVER_EVENTS` | Where the server copy of those conversions goes (Meta's Conversions API). `''` switches it off. | No |
| `META_SERVER_CONTACT` | `true` also sends the email, mobile and name to the server copy, which passes them to Meta only as SHA-256 hashes. Off. | No |

Any required value left empty puts the page in **preview mode**. The pop-up then shows a yellow "Preview mode" notice, and nothing is sent or booked. In preview mode only, a link previews the confirmation screen, labelled "Preview".

### What is set today

`LEAD_ENDPOINT` and `CALLBACK_ENDPOINT` both point at `/api/lead`, which is `api/lead.mjs` in this repo. Vercel runs it as a server function next to the page. `CALENDLY_URL` is the team's Calendly event.

`api/lead.mjs` emails the team once for each sign-up, changed details, booking and callback request. A reply to one of those emails goes to the agent. It stores nothing and never logs an agent's details. An agent who signed up and did not book is a "New DOMA sign-up" email with no "Setup booked" email after it.

It sends through Brevo and reads these settings from the Vercel project (Settings, Environment Variables):

| Variable | Purpose |
|---|---|
| `BREVO_API_KEY` | A Brevo API key. Without it no email is sent. |
| `LEAD_EMAIL_TO` | Optional. Who gets the emails; several addresses separated by commas. |
| `LEAD_EMAIL_FROM` | Optional. The address the emails come from. Brevo must accept it as a sender. |

The pop-up waits for the lead endpoint before it shows the calendar, so email trouble never holds up a sign-up: once the details pass the checks, the function answers 200 whether or not the email went, and logs a failure. A callback request is answered 200 only when the email was sent. Otherwise the pop-up says it couldn't send the request and suggests picking a time in the calendar.

The page also adds each sign-up to a Klaviyo list itself (`joinKlaviyo` in `index.html`).

The Meta pixel for doma.app is in `<head>` and counts every page view. A sign-up the lead endpoint has saved also counts as a `Lead`, and a Calendly booking as a `Schedule` (`META_EVENTS`). Changed details are not counted again, preview mode counts nothing, and the pixel gets no names, emails or phone numbers.

Each `Lead` and `Schedule` is also posted to `/api/conversion`, which is `api/conversion.mjs` in this repo. It passes the event to Meta's Conversions API from the server, with the same event id as the pixel, so Meta counts the pair once and still counts agents whose browser blocks the pixel (Brave, ad blockers). It sends the event name and id, the page address without its query string, the agent's IP address and browser name, and Meta's own browser and click ids. Contact details go only if `META_SERVER_CONTACT` is turned on, and then only hashed. It reads these settings from the Vercel project:

| Variable | Purpose |
|---|---|
| `META_CAPI_TOKEN` | The Conversions API access token for the doma.app pixel (Events Manager, the pixel, Settings, Conversions API, Generate access token). Without it the function answers 503 and sends nothing. |
| `META_TEST_EVENT_CODE` | Optional, for testing only. Events then also show under "Test events" in Events Manager. Meta still counts them, so remove it afterwards. |
| `META_PIXEL_ID` | Optional. Defaults to the doma.app pixel, `1703043641354021`. |
| `META_GRAPH_VERSION` | Optional. Defaults to the version in the function. |

### Keep secrets off the page

The page holds no API keys and must not. The endpoints should be your own server routes, or a form service, that hold the keys and pass the data on to the CRM, Calendly, Slack and so on.

### Request body (lead, lead_update, callback, booking_confirmed)

```json
{
  "type": "lead",
  "request_id": "client-id-lead-hash",
  "client_id": "uuid per browser session",
  "lead_id": null,
  "full_name": "", "agency": "", "email": "", "mobile": "", "mobile_e164": "+614...",
  "crm": "VaultRE", "crm_other": "",
  "appointment": "DOMA Complimentary Portal Setup",
  "page": "https://...", "submitted_at": "ISO date",
  "attribution": { "first_touch": { "utm_source": "...", "gclid": "...", "landing_page": "...", "referrer": "..." }, "last_touch": { } }
}
```

Every POST carries an `Idempotency-Key` header equal to `request_id`, so the server can drop repeats.

- **`lead`**: the first time an agent submits their details.
- **`lead_update`**: the agent went back and changed their details. Carries `lead_id` if the server returned one.
- **`callback`**: sent to `CALLBACK_ENDPOINT`.
- **`booking_confirmed`**: sent to `LEAD_ENDPOINT` after a Calendly booking, with `calendly_event` and `calendly_invitee` URIs.

The browser sends `Content-Type: application/json` and a custom header, so a cross-origin endpoint must answer the CORS preflight.

### Attribution

The page captures `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id`, `gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`, `li_fat_id` and `ttclid`, as both first touch and latest touch. It also passes the UTMs to Calendly.

### Analytics events

Events are pushed to `window.dataLayer` (Google Tag Manager), and to `gtag()` when it is on the page:

`doma_cta_click`, `doma_onboarding_start`, `doma_lead_submitted`, `doma_calendar_view`, `doma_booking_confirmed`, `doma_callback_requested`, `doma_onboarding_abandoned`

Events carry the CTA location, the step and the UTMs. They never carry names, emails or phone numbers.

## Tests

`npm install`, then `npm test`. It runs three things, and nothing in any of them leaves your machine:

1. `tests/lead-api.mjs` tests `api/lead.mjs` with the call to Brevo replaced by a recorder.
2. `tests/conversion-api.mjs` tests `api/conversion.mjs` with the call to Meta replaced by a recorder.
3. `tests/e2e.js` drives the page in a browser. It uses Microsoft Edge by default; set `BROWSER` to another Chromium-based browser's path to use that. It serves the page from a local server with stand-in endpoints and a stand-in Calendly page. Sign-ups to Klaviyo are answered by the test, so made-up people never reach the real list, and Meta's pixel script is replaced by one that only records, so test runs never reach the pixel. Its last section runs the page exactly as shipped, with `api/lead.mjs` behind `/api/lead` and `api/conversion.mjs` behind `/api/conversion`.

The browser test checks the following on desktop and mobile:

- every CTA, validation, and going back without losing details
- duplicate prevention and error states
- UTM capture and the Calendly prefill
- the booking and callback confirmations, and the analytics events
- the Meta pixel's page view, `Lead` and `Schedule`, and the server copy sharing their ids
- the emails the team gets for a sign-up, a booking and a callback request

Screenshots are saved to `tests/shots/`.

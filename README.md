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

Any required value left empty puts the page in **preview mode**. The pop-up then shows a yellow "Preview mode" notice, and nothing is sent or booked. In preview mode only, a link previews the confirmation screen, labelled "Preview".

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

`npm install`, then `npm test`. The test uses Microsoft Edge by default; set `BROWSER` to another Chromium-based browser's path to use that. It serves the page from a local server with stand-in endpoints and a stand-in Calendly page, and checks the following on desktop and mobile:

- every CTA, validation, and going back without losing details
- duplicate prevention and error states
- UTM capture and the Calendly prefill
- the booking and callback confirmations, and the analytics events

Screenshots are saved to `tests/shots/`.

# Connecting Case Files to GoHighLevel

Do this in the **Client Services** sub-account after Case Files is running (see DEPLOY.md).
Replace `https://cases.thebalanceorg.com` with your `BASE_URL`.

## 1. Custom fields on the case (opportunity)

Create these opportunity fields if they are not there already:

| Field | Type | Notes |
| --- | --- | --- |
| Case code | Single line | Format `TB-2026-0142` (letters, digits and dashes) |
| Case type | Dropdown | The seven case types |
| Risk level | Dropdown | Routine, Elevated, High, Immediate |
| Lawyer | Dropdown | **Values are the volunteers' email addresses** |
| Psychologist | Dropdown | Email addresses |
| Social worker | Dropdown | Email addresses |
| Interpreter | Dropdown | Email addresses |
| Mediator | Dropdown | Email addresses |
| Case file | Single line (URL) | Filled by the workflow below |

Using email addresses as dropdown values is what lets Case Files find the right person. The
email must match the person's Case Files account. A dropdown option can show a name as its label
if your GHL version allows separate labels and values; otherwise use "Name — email".

## 2. Workflow: send the case and team to Case Files

- **Trigger:** Opportunity changed (pipeline: Case Pathway), plus Pipeline stage changed to
  "Team assigned". Filter so it runs when Lawyer, Psychologist, Social worker, Interpreter or
  Mediator changes.
- **Action: Custom Webhook**
  - Method: `POST`
  - URL: `https://cases.thebalanceorg.com/api/ghl/case-sync`
  - Headers: `X-Balance-Secret` = the `GHL_WEBHOOK_SECRET` from `.env`;
    `Content-Type` = `application/json`
  - Body (raw JSON), using GHL's merge fields for your field keys:
    ```json
    {
      "case_code": "{{opportunity.case_code}}",
      "opportunity_id": "{{opportunity.id}}",
      "contact_id": "{{contact.id}}",
      "case_type": "{{opportunity.case_type}}",
      "risk_level": "{{opportunity.risk_level}}",
      "status": "{{opportunity.status}}",
      "client_label": "{{contact.first_name}}",
      "lawyer_email": "{{opportunity.lawyer}}",
      "psychologist_email": "{{opportunity.psychologist}}",
      "social_worker_email": "{{opportunity.social_worker}}",
      "interpreter_email": "{{opportunity.interpreter}}",
      "mediator_email": "{{opportunity.mediator}}"
    }
    ```
    Pick the exact merge-field names from GHL's field picker; the ones above are examples.
    Leave a key out entirely to leave that role unchanged; send it empty to remove the person.
    `client_label` is optional; a first name or initials is enough.
- **Action: Update opportunity field** "Case file" =
  `https://cases.thebalanceorg.com/cases/{{opportunity.case_code}}`

If a team member has no Case Files account, the webhook answers `422` and names the email. The
GHL workflow history shows this. Add the person on the People page and re-run the workflow.

## 3. Workflow: offboarding

In the Operations or Client Services offboarding workflow (tag `vol:alumni` added), add a
**Custom Webhook**: `POST https://cases.thebalanceorg.com/api/ghl/user-deactivate`, same
`X-Balance-Secret` header, body `{"email": "{{contact.email}}"}`. This removes the person from
every case and signs them out at once.

## 4. The "Case Files" menu item

**Recommended: private Marketplace app with a custom page.** This lets Case Files confirm who
is signed in to GHL.

1. Go to the GHL Marketplace developer portal (marketplace.gohighlevel.com) with the agency
   login and create an app. Set it to **Private** and distribution to **Sub-account**.
2. Under the app's custom page settings, set the page URL to
   `https://cases.thebalanceorg.com/ghl/launch` and the menu name to **Case Files**.
3. Under Advanced settings > Auth, generate the **Shared Secret** and put it in `.env` as
   `GHL_SSO_KEY`.
4. Install the app on the **Client Services** sub-account only. Put that sub-account's location
   ID (Settings > Business Profile) in `.env` as `GHL_LOCATION_ID`.
5. Restart Case Files: `docker compose up -d`.
6. Click **Case Files** in the GHL sidebar. You should see "Confirmed. Open Case Files to sign
   in." The button opens a new tab with your email filled in; enter your password and code.
7. When this works for everyone, set `REQUIRE_GHL_LAUNCH=true` and restart. From then on the
   app cannot be opened except from GHL.

If you use a white-label GHL domain, add it to `GHL_FRAME_ANCESTORS`.

**Simpler fallback: custom menu link.** Settings > Custom Menu Links > add "Case Files",
URL `https://cases.thebalanceorg.com/login`, open in a new tab, visible in Client Services
only. People sign in with password and code, but the app cannot confirm their GHL identity,
so leave `REQUIRE_GHL_LAUNCH=false`.

## 5. Optional: emergency access alert

Create an **Inbound Webhook** trigger workflow in GHL that emails or texts the Ethics Committee
chair. Put its URL in `.env` as `ALERT_WEBHOOK_URL`. When the Executive Director uses emergency
access, Case Files sends the case code, the Director's name and the time (never case content).

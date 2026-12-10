# The Balance Organization — website

Static, multi-page website for The Balance Organization, an Ethiopian non-profit in Addis Ababa
providing free integrated legal aid and psychological care.

**Tagline:** Minds Matter, So Do Rights  
**Positioning line:** Where the law meets psychology

## Pages

| File | Page |
| --- | --- |
| `index.html` | Home |
| `who-we-are.html` | Who We Are (vision, mission, objectives, principles) |
| `what-we-do.html` | What We Do (legal column, integrated model, psychological column) |
| `who-we-serve.html` | Who We Serve (six situation-based entry points with anchors) |
| `get-help.html` | Get Help (client intake: steps, cost, eligibility, confidentiality, four contact routes, form) |
| `honorary-members.html` | Honorary Members (public page: explains membership is by invitation, no form) |
| `honorary-invite-121fb71c.html` | Honorary member registration, invitation only (form with national ID upload). Not linked from the site, `noindex`. Share its link only with invitees |
| `volunteer.html` | Volunteer (detailed paths for lawyers and psychologists, cards for six other roles, one GHL survey; "Apply as" buttons pre-select the role) |
| `donate.html` | Donate (monthly default and one-time side by side, four designated funds, transparency) |
| `impact.html` | Impact & Reports |
| `advocacy.html` | Advocacy & Documentation |
| `contact.html` | Contact |

Shared assets live in `assets/`: one stylesheet (`assets/css/style.css`), one small script
(`assets/js/main.js`), and SVG illustrations (`assets/img/`). There is no build step and no
external dependency. Every page works without JavaScript.

## Running locally

Open any `.html` file in a browser, or serve the folder:

```
python3 -m http.server 8000
```

## Deployment

The site is live at **https://thebalanceorg.com** (also reachable at
`https://fynz-iq.github.io/The-Balance-/`). It is hosted on GitHub Pages and deploys
automatically through `.github/workflows/pages.yml` on every push to `main` or to
`claude/balance-organization-website-bp71xy`, usually within a minute. There is no build step:
the repository root is published as-is, and `.nojekyll` stops Pages from running Jekyll over
the HTML. README-only changes do not trigger a deploy.

Settings that make this work, in case they ever need to be re-created:

- The repository is public (GitHub Pages is free only for public repositories).
- Organization Settings → Member privileges → Pages creation → Public is ticked.
- Repository Settings → Pages → Source is **GitHub Actions**, and the custom domain is
  `thebalanceorg.com`.

### Custom domain: thebalanceorg.com

At the domain registrar, in DNS records, add these six records. Use `@` as the name for the
root domain. Leave TTL on Auto (or 600). Do not add any other A, AAAA, or CNAME records for
the same names.

| Type | Name | Content |
| --- | --- | --- |
| A | `@` | `185.199.108.153` |
| A | `@` | `185.199.109.153` |
| A | `@` | `185.199.110.153` |
| A | `@` | `185.199.111.153` |
| CNAME | `www` | `fynz-iq.github.io` |
| TXT | `_github-pages-challenge-FYNZ-IQ` | `4972f56b7f0cb6eed9bbcd2fe8a53d` (domain verification, entered under Organization Settings → Pages → Add a verified domain) |

Then on GitHub: Settings → Pages → Custom domain → enter `thebalanceorg.com` → Save. Wait for the
DNS check to pass (minutes to a few hours), then tick **Enforce HTTPS**. Because the site is
published by the workflow, the custom domain is set here in Settings, not with a CNAME file in
the repository. All links in the site are relative, so it works at the root of the domain
without changes.

The folder can also be uploaded to any other static host (Netlify, Cloudflare Pages, or a plain
web server) without changes.

## Before launch: things to replace

Contact details on the site are **placeholders**. Search and replace these strings across all
`.html` files:

| Placeholder | Where it appears |
| --- | --- |
| `+251 11 000 0000` and `tel:+251110000000` | Office phone |
| `+251 90 000 0000` and `tel:+251900000000` | Hotline for people outside Addis Ababa |
| `help@thebalance-ethiopia.org` | Email |
| `Addis Ababa, Ethiopia` | Office address (the site deliberately gives directions on booking, for client privacy) |
| `Monday to Friday, 8:30 am to 5:00 pm` | Office hours |
| "To be confirmed" on `donate.html` | Bank account and Telebirr details |

Also review:

- The response-time wording on Get Help ("usually within two working days") and Volunteer
  ("reply within a week"). Change these if they do not match how the team works.
- The volunteer commitments (8 to 12 hours a month, two-day training, twelve-month minimum,
  supervision every two weeks). These were written to the brief and should be confirmed.
- Reports on `impact.html` and publications on `advocacy.html` are listed as "Coming soon".
  Replace each with a link to the PDF when it exists.

## Forms

All forms are GoHighLevel (GHL) forms embedded as iframes, in The Balance sub-account
(location `G1x85VlfGNcTwMk51vnh`). Edit the questions in GHL (Sites > Forms / Surveys), not here.
`https://link.msgsndr.com/js/form_embed.js` resizes the iframes to fit.

| Page | GHL form | ID |
|---|---|---|
| `get-help.html` | Website - Get help | `pQjuirXt1N8JR4179ts3` |
| `contact.html` | Website - Contact | `KK0imlO8FJjHWGI2u84y` |
| `donate.html` | Website - Donation pledge | `XZsWz7DbrzVh3lBDp0PQ` |
| `honorary-invite-121fb71c.html` | Website - Honorary members | `0zen2wmlfqvdvPFh32nI` |
| `volunteer.html` | Volunteer survey | `fLbeD2uRfN5yuG1UxFwJ` (survey) |

On the donate page, "Continue to payment" fills the donor's choices into the pledge form through
its query keys (`gift_frequency`, `gift_amount`, `gift_currency`, `gift_fund`). If you rename a
fund or dropdown option in GHL, update `FUND_LABELS` in `assets/js/main.js` to match.

The GHL workflow "Website forms - tag and alert team" (free Form submitted trigger) tags each
contact `src:website` and emails all users. Keep case details out of these forms: the Get Help
form only asks how and when to call back. The honorary-member ID upload is a private file field.

Honorary membership is by invitation. Send invitees
`https://thebalanceorg.com/honorary-invite-121fb71c.html`. Do not link that page from the site. If the
link spreads too widely, rename the file to a new random name and send the new link to future invitees.

## Amharic / English toggle

The header has an EN / አማ toggle. Amharic pages do not exist yet, so choosing አማ shows a short
bilingual notice with the phone number. When Amharic pages are ready:

1. Create them under an `am/` folder with the same file names.
2. Change the toggle buttons in each page's header into links to the matching page.
3. Set `<html lang="am">` on the Amharic pages. The font stacks already include
   Noto Sans Ethiopic and Abyssinica SIL as fallbacks.

## Logo

The original logo artwork is `assets/img/logo.jpg` (compressed to about 77 KB, used on Home and
Who We Are). `assets/img/mark.svg` is a small vector version of the emblem used in the header,
footer, and as `favicon.svg`. The Home page photo is `assets/img/session.jpg`.

## Design rules encoded in the site

- **Get Help** is the primary action on every page (solid teal button in the header and in a
  closing band on most pages). **Donate** is secondary and never sits in the same block.
- Colours: deep green `#25613A` (matching the logo), warm sand `#F4EFE6`, muted gold `#C58B2E`
  (accent only; it does not pass contrast as text on sand), charcoal `#2A2A2A`.
- Serif headings, system sans-serif body, 48px minimum tap targets, mobile-first layout.
- Illustrations are calm line art (sky, hands, window, path) plus the supplied session photo on Home.
- Confidentiality statements appear on Get Help and Contact. The footer states on every page
  that services are free and that the organisation is not an emergency service.
- No pricing language, testimonials, client stories, countdowns, urgency banners, outcome
  claims, or success rates.

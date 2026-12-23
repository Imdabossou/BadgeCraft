# Using BadgeCraft

## Setting up

Copy `.env.example` to `.env` and fill it in:

| Setting | What it's for |
| --- | --- |
| `SECRET_KEY` | Required. Generate one with `python3 -c "import secrets; print(secrets.token_hex(32))"` |
| `BASE_URL` | Required. The public address of your install, used in invite and registration links |
| `ALLOWED_ORIGINS` | Optional extra origins allowed to call the API |
| `REGISTRATION_LIMIT` | Optional. Public sign-ups allowed from one network address every 5 minutes (60). Raise it if many kiosks share a venue's connection |
| `ALLOW_SIGNUP` | Optional. Set to `false` so only people with an invite can create an account. The first account on a new server can always be created |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional Google sign-in. In Google's console, set the redirect URI to `<BASE_URL>/api/auth/google/callback` |
| `SMTP_*`, `FROM_EMAIL` | Optional, for emailed invites and password resets. Invite links work without it |

Data is kept in SQLite in the `db_data` volume. Upgrading keeps your data: new database columns are added automatically on startup.

Behind a reverse proxy or tunnel, make sure it passes `X-Forwarded-For`, so sign-up and sign-in limits apply to each visitor rather than to everyone at once.

## Passwords

- Change yours from the menu under your initial, top right. Every other device is signed out.
- Forgot it? Use **Forgot your password?** on the sign-in page to get a link by email.
- If the server can't send email, whoever runs it can make a link instead. It works once, for an hour:

```sh
docker compose exec backend python reset_password.py someone@example.com
```

## The check-in desk

- Search by name, company or email, or scan a ticket barcode. **Enter** checks the guest in and prints their badge.
- If a search finds nobody, the typed name pre-fills the **walk-in** form.
- Accents don't matter when searching: "jose" finds José.
- Scanning a ticket that was already used shows who checked it in and when, and asks before printing again.
- Cancelled or refunded Eventbrite tickets are flagged at the desk.

## Events and registration

- Create an event, import a CSV, add people by hand, or turn on **online registration**. Each event gets a shareable link and QR code.
- Importing a CSV again updates people with the same email and name, and adds the rest. Several people can share an email.
- **Kiosk:** open the registration link with `?kiosk=1` on a tablet at reception. Sign-ups are checked in automatically, and the desk gets a "Print badge" prompt. A form left half filled clears itself after 90 seconds.
- **Eventbrite:** add your organisation's private token in settings to import events and sync attendees. Check-ins, walk-ins and details you corrected survive a re-sync.

## Badge designs

- Text can use `{{field}}` placeholders. "Fit" text shrinks long names onto one line.
- To give different attendee types different badges, map a field (ticket type, or a custom "Attendee type" choice) to a design.

## Printing

Badges render at 300 DPI in the browser.

- **Label or card printers** (Brother, Dymo, Zebra, Evolis and so on): choose *Badge-sized pages* on the Check-in tab. Set the design's badge size to match the label, and turn off headers, footers and margins in the browser's print dialog.
- **A4 badge sheets or inserts**: choose *Sheet layout*. Badges are placed using the event's page layout.
- For one-click printing at a dedicated desk, start Chrome with `--kiosk-printing` to skip the print dialog.
- Each computer remembers its own print settings, so different desks can use different printers.
- Bulk PDF or ZIP export is there for printing in advance. It looks the same as printing at the desk, and gives each attendee type its own badge.

## Roles

- **Members** can run the desk and add walk-ins.
- **Admins** manage events, imports and settings.
- **Owners** also manage the organisation.

## Reports

Export attendees as CSV with check-in time, who checked them in, and print count.

## Planned

- Badge scanning for session and room check-in
- Email confirmations for online registrations

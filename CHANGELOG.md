# Changelog

All notable changes to the TimeWren web app, API and Docker image are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/) as described in [docs/oss/versioning.md](docs/oss/versioning.md).
The browser extension, desktop app and mobile app have their own changelogs and version numbers.

Groups: `Breaking` (needs a `Migration` group in the same release), `Added`, `Changed`, `Deprecated`,
`Removed`, `Fixed`, `Security`. Entries that a self-hosted instance never sees start with `Cloud:` or `Website:`.

## [Unreleased]

## [0.48.1] - 2027-01-02

### Breaking

- Self-hosted: signing in to a mail server (`SMTP_USER` or `SMTP_PASSWORD`) now requires TLS. If the server does not offer it, the mail is not sent, and the log says why. A mail server without a login works as before.

### Migration

- Self-hosted: nothing to do unless your mail server needs a login and does not offer TLS. Then turn on TLS on the server or use a port that has it (587 or 465). To keep the earlier behaviour, set `SMTP_ALLOW_INSECURE_LOGIN=true`. If your server needs no login, remove any leftover `SMTP_USER` and `SMTP_PASSWORD`.
- Self-hosted with attendance: two check-ins at once in an earlier version may have left an extra open check-in, also after checking out, and checking out again counts the same time twice. `node scripts/runtime/close-double-check-ins.mjs` in the container counts them and changes nothing. What to do about them is in [the runbook](docs/runbooks/double-check-ins.md).

### Changed

- Admin: analytics groups private pages, and the landing page of a sign-up is shown in the same form as other addresses.
- Website: the pages say that Resend, a US company, sends our emails from Ireland and stores them in the USA, including their content. Before, they only mentioned Ireland. TimeWren's privacy policy has a short note about the correction.
- Website: TimeTrack's pages no longer say that deleted data is gone from the backups after 30 days. The daily database backup is kept for about a month, and some older copies are still there. Copies of the mail server at Scaleway can remain for up to about 65 days.
- Website: TimeTrack's list of suppliers includes Scaleway in France, which checks some incoming emails for spam and stores a backup of the mail server.
- Website: corrections to the information about suppliers. TimeTrack's list includes netcup in Germany (second mail server) and says what passes through Cloudflare, and that the mobile app up to version 1.0.2 sends error reports to Sentry in the USA. The privacy policies say that an error message can in rare cases contain a name. The lists are no longer called complete, and the database location is given as a country.
- Cloud: when the emails before a first payment are on and Alunta does not answer, no email says that a payment is coming. It is tried again every hour that day and the next morning. A rejected email is also tried again, unless the general email was sent instead. After an interrupted run only the same email is tried again that day, never the other kind, so the customer does not get both. After the trial, the job reports customers who got no email or whose last one is not confirmed as sent, also when the address is blocked, the card was declined or the customer cancelled after the payment. The cases it does not report are listed in `docs/cron-jobs.md`.
- Cloud: when those emails are on, both they and the general email take the end of the trial from Alunta. If Alunta does not say that the trial is running, neither is sent, and the customer is reported after the trial. If the payment is charged later than the day after the trial, the email has the right date and still comes while cancelling stops the payment. If the amount becomes uncertain after a notice, the customer is reported. A run starts no new lookups after three and a half minutes, and the next one continues. If they are turned off during a trial, a customer who got one does not get the general email as well.
- Cloud: when a customer with an unpaid invoice at Alunta cancels in the app, payment reminders wait up to two days for the message from Alunta that closes the subscription. If it does not come, the reminders continue, so nobody loses access without being told. TimeWren subscriptions at Stripe get reminders as before.
- Cloud: the emails before a first payment, which are off by default, say so when the amount has changed since an earlier one in the same trial. If the price changes after an email two days before the payment, the one the day before is also sent.
- Cloud: when those emails are on, a customer whose subscription Alunta reports as cancelled gets no email about an upcoming payment.
- The check for the latest desktop version goes through TimeTrack's own server. The download itself still comes from GitHub.
- Profile pictures from Google, GitHub and Discord are shown through TimeTrack's own server. A picture from another address is no longer shown; the initials are shown instead.

### Fixed

- Cloud: the texts before buying extra seats or upgrading the plan say that you pay for the whole new number or plan, that it applies right away, and that what you have already paid is not deducted. They used to say only that the old subscription was cancelled automatically.
- Manual access and the sync from Alunta in the admin panel only create a subscription when it is certain which organization it belongs to. Otherwise nothing is created, and administrators are told. Existing subscriptions can be changed as before.
- Exporting an invoice to Billy, Dinero or e-conomic makes at most one draft, also when the export is interrupted or gets no answer. The next export finds the earlier draft and uses it. If it cannot be found, you are asked to look in the accounting system, among both drafts and booked invoices, and a new one is made only when you have ticked in the export window that the invoice is not there. An export that was interrupted before this update is not covered: look in the accounting system before you export that invoice again.
- CVR lookup: when a key for the CVR service is set, nothing is sent to cvrapi.dk any more, also when the service fails. You are then asked to try again or fill in the fields yourself. A company can be found by its phone number, also when it is typed as 8 digits, which used to be read only as a CVR number, or with +45 in front. Self-hosted without a key: as before.
- Sending an invoice through Billy or Dinero: if the answer does not come from the system itself, for example an error page from a server in front of it, you are asked to check whether the mail was sent before it can be sent again. Such an answer used to count as not sent.
- Booking an exported draft in Billy, Dinero or e-conomic: after such an answer you are told that the invoice may be booked and asked to check. Before, you could be told that it was not booked. In Dinero and e-conomic the booking is no longer tried again by itself after such an answer, so a draft that used to be booked on the second try can now be left for you to book there. An email chosen in the same export is then not sent, and the message says so.
- Dinero: when Dinero refuses the login and it is renewed, the call is tried again with the new login. A call that creates or books something is only tried again when Dinero itself refused it. Before, it was tried again with the old one, so it failed and asked you to connect again, although the login had been renewed.
- Deleting an organisation or an account also deletes the ZIP files from the full export and from "Get your own data". Before, a file made in the last seven days stayed in storage without an end date. Nobody could download it from the app. An export that is running while the account is deleted leaves no file either. If storage does not answer, the account is deleted anyway, and the file is tried again until it is gone. Files left behind by earlier deletions are not removed by this update.
- Export files are deleted in all versions when the link expires after seven days. In storage that keeps old versions, one stayed behind before. Self-hosted: storage that says it cannot list versions gets a plain delete, as before.
- An export that is given up after three hours can no longer become ready afterwards. The three hours count from when it starts, not from when it was requested.
- Error reports identify the user by internal id only.
- The CSV exports of the project list, the team's day, the time report in the client portal, expenses and mileage write text the same way as the other exports. Text such as `-5` or a phone number that starts with `+` no longer gets an apostrophe in front, text that already has one before a formula gets one more, and text with spaces before a formula sign gets one.
- Importing dates from a file: 05-11-2026 is read as 5 November in languages that write the day first, and 05.11.2026 in all languages. A date that can be read in two ways, such as 05/11/2026, is reported and not imported. This covers the import of tasks, invoices and prepaid packages under Settings, time entries from CSV, and employees and TimeLog time under Enterprise. Dates that earlier imports saved with day and month swapped are not corrected, and those tasks and packages are not recognised as duplicates if the file is imported again.
- Importing clients, projects, tasks, invoices and prepaid packages under Settings understands amounts such as 1000,00, 1.000,00 and 1.000,00 kr, also as the hourly rate of a client. An amount such as 1.000, which can be one or one thousand, is reported and not imported.
- Importing invoices understands the statuses Kladde, Sendt, Betalt and Forfalden besides draft, sent, paid and overdue. Any other status is reported.
- "Skip duplicates" also works for tasks and prepaid packages when importing under Settings, so a corrected file can be imported again. The project of a task is found by its name and client together. If several projects fit, or the project belongs to another client, the row is reported. Two tasks or packages in one file that are exactly the same are both imported.
- Our own CSV export can be imported again under Settings and as time entries, in Danish, English, German and Spanish. Before, columns such as the used hours and the expiry date of a package could be left out without a message. The columns that are not imported are now shown before the import, and a column can be chosen for every field.
- Importing CSV under Settings and as time entries: a text with line breaks is read as one row, and a line with too many or too few fields is reported. Both were left out without a message before. The import of employees and TimeLog time under Enterprise also reports such a line. Before, 7,5 hours in a file separated by commas could be saved as 7.
- Importing CSV: a quotation mark that is never closed is reported with its line. The lines after it are imported when each of them fits the columns, otherwise none of them are.
- Importing time entries from CSV shows every error with its line in the file. Before, only the first five were shown, without the line. Time is no longer saved on the wrong client when several clients have a project with the same name: the project is found by its name and client together, also through `POST /api/v1/time-entries/batch`. If several projects or clients fit, or the project belongs to another client, the row is reported. The default project is not used for a row with another known client. "Skip duplicates" tells clients apart when the project has no client. The API documentation now shows the real answer: `imported`, `skipped` and `errors`. Hours below 0.01 and texts that are too long are reported for their own row and no longer stop the whole import.
- Cloud: the renewal of the last extra seat can now stop when nobody uses it, instead of renewing an empty seat. This is off until `AUTOMATIC_SEAT_STOPS=true` is set. While it is off, nothing is cancelled automatically. When nobody uses the extra seats, the number is still lowered to one. That seat keeps renewing, and the daily check counts it.
- Cloud: if extra seats keep running after a paid purchase has replaced them, administrators are told. With `AUTOMATIC_SEAT_STOPS=true` the daily check also stops the replaced ones. The purchase and the plan are never stopped.
- Cloud: the number of extra seats bought to replace earlier ones is no longer raised by itself. If more are in use than were bought, everyone keeps their access, and the subscription page shows how many are missing and what they cost.
- Cloud: the number of extra seats you already have cannot be bought again from a page that was opened before you paid, for example in another tab or by another administrator. Before, the same seats could be paid for twice. Another number can still be bought at once. Two pages that are both opened for payment before either is paid can still both be paid.
- Cloud: upgrading a plan or buying extra seats only replaces subscriptions that belong to your own organization. If it is not certain which organization a subscription belongs to, the purchase leaves it unchanged and still goes through, and our team is notified.
- Cloud: the invitation dialog only promises an automatic extra seat when the plan already has a seat subscription. Otherwise it links to where seats can be bought.
- The Clockify import guide says that exporting a report as CSV needs a paid Clockify plan. Since April 2026 the free plan only exports reports as PDF.
- Cloud: the security settings only show the phone number section where signing in with a text message is available.
- Cloud: if the database cannot be reached for a moment while a message from Alunta is handled, Alunta delivers the message again, and the rest of the work is done then. Before, the message was marked as failed and not tried again. A message that comes again does not send its email or its message to administrators twice, and it does not bring back an earlier state of the subscription. A discount is not added again when it is uncertain whether it was saved. If a late message is about a purchase that no longer fits the account, for example extra seats that were not counted before an upgrade, the account is left as it is and administrators are told. Whether something is owed is read from the invoices at Alunta. If they do not settle it, the account is left as it is and administrators are told. A signed message that arrives for the first time within 48 hours is now handled too. Errors that would only happen again are not retried and are shown to administrators as before. Messages about prepaid packages are described below.
- Prepaid packages bought through Alunta: a message that fails is delivered again, as before, and an invoice makes one package also when it was interrupted. If the new package was already made, the earlier one it replaces is closed, unless it or the plan was changed since; then both stay open. A late invoice does not close a newer package, and one whose plan was turned off in the meantime is shown as an error. An interrupted invoice without an id does not make another package. What needs a person is marked for review in the list of webhook events and reported in the error log; no message is sent to administrators. Two invoices for the same plan at the same time no longer move the same hours twice.
- Cloud: the founding member discount is shown for the organization whose subscription has it. Before, it followed the signed-in person, also into other organizations.
- Late messages about a desktop license purchase that has ended or been refunded are ignored: the license follows the current state of the purchase. If the email with the license key cannot be sent after a purchase, it is tried again, also when the buyer's name or language has changed in the meantime. Administrators are told once if it keeps failing.
- Website: the Clockify comparison, the guide to moving from Clockify and the article on choosing a time tracker describe Clockify's current free plan.
- Cloud: cancelling with an unpaid invoice no longer promises access until the end of the period. Before the customer confirms, on the subscription page, in the confirmation email and on the help page, it now says that the account moves to Free when the cancellation has been processed, unless the invoice is paid before then, that moving to Free deletes no data, and where the invoice is. When the account changes is the same as before.
- Checking out works when the check-in is more than 999.99 hours old, about 41 days. Before, it failed, and the employee stayed checked in. No hours are recorded, because a time entry cannot hold that many, and a message shows the date and asks the employee to add the missing hours. The attendance and breaks in reports and payroll do not count such a check-in. Earlier check-ins that have a time entry are counted as before.
- Checking in twice at once, with a double click or in two tabs, makes one check-in. Before, it could make two, and the same time could be counted twice when both were checked out. Check-ins that are already double are not changed by the update; see Migration.
- The flex balance counts everything when you check out while the same day is being changed in the timesheet. Before, the hours from one of them could be missing until the day was calculated again.
- If you are already checked in or out, for example in another tab, the attendance box says so and is updated. Before, checking out showed an error, and the box still said you were checked in.
- Attendance, unpaid breaks and overtime in reports and payroll follow the Danish day on every server. Before, on a server running in UTC, a check-in or a change to the overtime balance in the first one or two hours after midnight counted on the day before, and could end up in the period before.
- The rules for daily rest, weekly rest and 48 hours a week follow the Danish day on every server. Before, on a server running in UTC, work that started in the first one or two hours after midnight counted on the day before, and a warning could be missing. In the two weeks a year when the clock changes, weekly rest is measured until midnight Danish time. This can add or remove a warning, also on a server in Danish time.
- Signing out only says it worked when the session has ended. If it could not be ended, `POST /api/auth/sign-out` answers 503. When you sign out in the web app, you then stay on the page with a message that you are still signed in, so you can try again. This also applies to the page shown after a trial and to changing account from an invitation.
- The page for accepting an invitation shows error messages as text. Before, some of them could show an internal name instead.
- At start, the app waits at most 5 seconds for a database table that is in use. Before, a restart or an upgrade during a database backup could make every page wait until the backup had finished.

### Security

- Website: page statistics only receive the addresses of our own public pages. Every other address is counted as `/404`.
- Pages send only the site's own domain as referrer, never the page address, also when the link leads to another of our own pages.
- Error reports and feedback notices remove codes from links in more places, including encoded and joined links.

## [0.48.0] - 2026-12-31

### Added

- Projects can have their own payment terms and invoice text, such as a purchase order number. They are used when all the time on an invoice belongs to that project; an invoice that mixes projects uses the client's terms as before. The due date is the one you type, or else the project's, the client's or the template's terms, or 14 days. Notes you type replace the project's text. The text is not sent to Billy, Dinero or e-conomic. If a project has moved to another client, older entries for the first client use that client's terms. The fields are on the project form and in the API (`paymentTermsDays` and `invoiceNote` on `POST` and `PATCH /api/v1/projects`, and in the MCP tools `create_project` and `update_project`). Thanks to @jvengin.
- The API answers with the invoice's due date (`invoiceDueDate`) when a line is added, changed or removed, when a missing price is set and when the invoice is sent, and the MCP tool `send_invoice` answers with `dueDate`. The due date of a draft does not change when its lines do.

### Changed

- Webhooks: an invoice imported from the desktop app as sent, overdue or paid, with time but without a due date or lines, is now made as a draft and then issued. It sends `invoice.created` with the status `draft` and then `invoice.sent`, as imported invoices with lines do. Before, it was issued at once, without `invoice.sent`.

### Fixed

- An invoice can be due on the day it is made, also when the client has 0 days of payment terms or the draft comes from the desktop app. Before, saving it could fail.
- Checking out works when the unpaid break is longer than a short attendance earlier the same day. Before, it could fail, and you stayed checked in. The short entry is removed, and the change is in the activity log.
- Checking out twice at once, with a double click or in two tabs, makes one time entry and takes one break. Before, it could make two entries or take the break twice. If something fails, nothing is saved, and you are still checked in.
- Time of a few seconds is saved as 0.01 hours when it comes from the desktop app, and when the segments of an entry are changed or deleted. Before, saving it could fail.
- Making a time entry from a calendar event without a duration shows a message that says so.
- Importing from the desktop app again does not change an invoice that is already imported. An invoice that is later sent or paid in the app is no longer updated by importing again; the import says that the two differ. A status that could not be set the first time is still set by the next import.
- If an earlier interrupted import left an invoice without a link to the app, the import names it and does not make another one. If the same invoice was imported twice, the import names both. It does not change either of them.
- A new invoice is refused when one of its time entries gets other hours or moves to another project while the invoice is being made. The message says what happened, and the form fetches the time again, so the old amount does not stay. Invoices from time entries were already refused.
- Recurring invoices leave out time that moves to another client, project or period while the invoice is being made.
- Importing from the desktop app saves an invoice, its lines, its time and the link to the app together. If the import is interrupted, the next one continues, and the invoice is made only once, with its own invoice date and due date also on a later day. If one of the dates has been changed since, the invoice is not issued, and the import says that the two differ. Webhooks and emails are sent after the invoice is saved.
- Browser extension: when you signed in with email and password, Chrome could close the sign-in window before the extension was connected. The page after sign-in now loads only once, so the window stays open and you can approve the connection.
- A time entry that reached the server late could be saved while its time stayed on the resumed timer, so the same time was saved again at the next stop. The time is now taken off the timer when the entry arrives.
- Time worked after a stop is no longer lost when the entry for that stop arrives late and the timer has been paused again.
- An entry from another device that arrives late no longer clears a paused timer that holds more time than the entry. The rest stays on the timer.

## [0.47.3] - 2026-12-27

### Added

- Cloud: extra seats that are paid for longer than the plan can be used on Free until their own end date. The plan's other features are not included. Only seats that are paid for count, not seats added during the period and not paid yet. The cancellation dialog only promises this when it is certain, the subscription page explains when only some of the seats are paid for, and the cancellation emails and the locked page show the number of seats.

### Fixed

- Cloud: if a plan is reactivated while it is being cancelled, the cancellation is no longer confirmed by mistake.
- Cloud: cancelling a Solo or Private plan no longer warns about extra seats, which these plans cannot have.

## [0.47.2] - 2026-12-27

### Added

- Cloud: before you confirm a cancellation, the dialog shows when the plan and any extra seats end, the last day you can use the seats, and that seats may have to be bought again if you change your mind later.

### Fixed

- Cloud: cancelling a plan also stops the renewal of its extra seats. Each part runs until the end of the period that is already paid, and nothing is charged after that.
- Cloud: if part of a cancellation fails, the page says what was cancelled and what was not, and cancelling again finishes the rest.
- Cloud: if a plan is cancelled at the same moment as it or its extra seats are reactivated, for example in two browser tabs, the seats no longer keep renewing behind the cancelled plan. If this cannot be confirmed, the page says so.
- Cloud: reactivating a plan only resumes extra seats that you cancelled together with it. Before you reactivate, the page shows which seats continue and which end, with their number and date.
- Cloud: a cancelled plan no longer shows a next billing date.
- Cloud: stopping or keeping extra seats never changes the plan itself.
- Cloud: deleting an account or an organisation also deletes the record of extra seats that were cancelled.
- Cloud: extra seats that are cancelled stay available until their paid period ends instead of disappearing at once.

## [0.47.1] - 2026-12-26

### Added

- Cloud: the environment variable `DUNNING_INVOICE_LINK_FROM`. It is not set, and without it nothing changes.
- Cloud: the environment variable `PLAN_END_NOTICE_FROM`. It is not set, and without it no new emails are sent.
- Cloud: the daily check of Alunta subscriptions also counts extra seats that are still running after the plan was cancelled or ended, or after the account was deleted (administrators are told), accounts with an old cancellation mark, and TimeTrack accounts that only have a Stripe subscription.

### Changed

- Cloud: an email about 7 days and 1 day before the first payment after a trial can be turned on with `FIRST_PAYMENT_NOTICE_FROM`. It shows the plan, amount, billing interval, date and how to cancel. If it cannot be sent, the customer gets the existing email that the trial is ending, never both. It is off by default, and nothing changes until it is set.

### Fixed

- Cloud: syncing subscriptions from the admin panel clears an old cancellation when the customer has bought a new plan, or when a closed subscription runs again.
- Cloud: a new Google Play purchase that replaces an older one no longer keeps the old purchase token, so a late message about the old purchase cannot end the new subscription.
- Cloud: a message from Stripe no longer overwrites a plan that the App Store or Google Play has just taken over.
- Cloud: an old Stripe id on a TimeTrack account no longer blocks buying in the app.
- Cloud: a late message about a failed payment no longer closes a cancelled plan that is still running. If Alunta cannot be reached, nothing changes and the message is delivered again.
- Cloud: an old cancellation mark is removed when Alunta reports that the subscription runs without an end date.
- Cloud: administrators are told when a closed account pays an invoice while its subscription is still running, and at most once every 90 days per account when both Stripe and an app store charge it. Nothing is opened or cancelled automatically.

## [0.47.0] - 2026-12-26

### Changed

- Tips about features (prepaid packages, AI entry and the browser extension) are only emailed to people who turn on "Tips and tricks" in the notification settings. The setting had no effect before.
- The emails that help new users get started, and the one about the first weeks, stop when the account is 45 days old.
- Announcements from the admin panel only go to people who have agreed to receive them. That choice cannot be recorded yet, so for now nobody receives them.
- Cloud: people get at most two emails before a trial ends, and one if they have already chosen a plan. The emails about the end of a trial and the confirmation of a cancellation only say what happens and when.

### Fixed

- Cloud: a trial that is shortened to end the same day still gets an email about it.
- Cloud: the number of days in emails about the end of a trial matches the date. It could be one day too high.
- The email about a new prepaid package bought through Alunta no longer depends on the setting for product news. People who unsubscribed from all emails still do not get it.
- The confirmation of a cancellation no longer says that invoicing and prepaid packages are missing on Free.

## [0.46.1] - 2026-12-26

### Fixed

- Cloud: a cancelled subscription keeps its paid access until the end date from the payment provider. Access was closed as soon as the cancellation arrived. The daily check counts subscriptions whose access does not match that date.
- Cloud: the cancellation receipt shows the date the subscription ends.
- Deleting an account or organisation whose subscription is already cancelled no longer logs a failed cancellation.
- The subscription page no longer says that the Free plan lacks invoicing and prepaid packages.

## [0.46.0] - 2026-12-26

### Added

- Admin growth page: a funnel from visit to sign-up, activated and paying. Sign-up, activated and paying are split by sign-up month and attribution source; visits are anonymous Umami totals per period only, shown when Umami is configured.

### Fixed

- Website: timetrack.dk redirects `/priser` and `/funktioner` to the pricing and features pages. The desktop blog post moved to `/blog/desktop-app`, and the old address redirects.
- Timer: cancelling a timer with Escape now also removes it on the server, so it no longer comes back after a reload. Dialogs hidden with CSS no longer block Escape.
- Activity types: stopping a timer after its project was changed on another device no longer keeps the old project's activity.
- Activity types: at 1024 px the project button in the top bar is wider while a timer runs.
- Timesheet autopilot: a calendar rule that points at a client or project in another organisation is ignored, and dismissing a browser or desktop suggestion in one organisation no longer hides it in another.
- Timesheet autopilot: webhooks and mails for auto-logged entries are sent after the entries are saved, and the AI call no longer holds a database transaction open.
- The address of the organisation's AI provider is only shown to owners and admins, and clients of the API can no longer mark a time entry as auto-logged.
- Errors about blocked webhook, mail server and AI addresses follow your language.
- Browser push notifications are only sent to public https addresses.

## [0.45.1] - 2026-12-26

### Changed

- Cloud: the reminder after 14 days without activity is paused, like the emails after 30 and 60 days. Self-hosted instances still send it.

### Fixed

- People who turned off the onboarding emails still get the reminder to confirm their email address, up to 48 hours after they sign up.

## [0.45.0] - 2026-12-26

### Added

- Self-hosting: people can sign in with your own OpenID Connect provider, for example Authelia, Keycloak or Authentik. Set `OIDC_DISCOVERY_URL`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`; `OIDC_PROVIDER_NAME` and `OIDC_SCOPES` are optional. It is off until you do. Thanks to @jvengin.

### Changed

- Cloud: the emails after 30 and 60 days without activity are paused. They start again when `WIN_BACK_EMAILS_FROM` is set.

### Fixed

- Creating an invoice from the client page uses the client's payment terms, or your default template's when the client has none. Before, it always filled in a due date 14 days ahead, also for clients with other terms. You can still choose a date yourself.

## [0.44.2] - 2026-12-26

### Fixed

- Payroll and reports: overtime recorded as paid out was missing from the payroll file, the payroll preview and the reports in every public version up to 0.44.1, and on the hosted service since 27 August 2026. It is now included. If you have recorded paid out overtime, check your earlier payroll files. An earlier period that you export again now includes those hours, so do not pay them twice if you already paid them by hand. A payout recorded by mistake is included too, even if a correction has set the balance right. The balance on the overtime page was right all along.

## [0.44.1] - 2026-12-26

### Fixed

- Export to Billy and Dinero starts with the due date on the invoice. Before, it always suggested 14 days, and exporting several invoices at once, or from the desktop app, gave all of them 14 days. You can still choose another number of days. An invoice due on its own date can now be exported too. Thanks to jvengin for finding this.

## [0.44.0] - 2026-12-26

### Breaking

- API: issuing or sending an invoice with a line without a price answers `422` with the code `INVOICE_PRICE_MISSING` and the lines in `error.details.lines`. Before, the line was sent as 0.

### Migration

- API: if you issue or send invoices through the API, handle `422` with `INVOICE_PRICE_MISSING`: set a price or confirm 0 for each line with `POST /api/v1/invoices/{id}/missing-prices`, then send again.
- Migration 0195 adds one nullable column (`price_state`) to `invoice_lines` and runs by itself. Existing lines are not changed.
- A draft made before this version keeps its notes, which can say that time without an hourly rate costs 0. Check the notes before you send it.

### Added

- An invoice where time has no hourly rate can no longer be issued, sent, sent again, downloaded as an e-invoice or exported to an accounting system by accident. The app shows the lines, and you set a price or confirm that the time is free. This holds on the web and for the apps, the API and MCP. Drafts can always be saved, also when every price is missing, and an agreed rate of 0 works as before.
- A recurring invoice with time without an hourly rate stays a draft as always, and the notice in the app now says that a price is missing.
- API: `GET` and `POST /api/v1/invoices/{id}/missing-prices` list the lines without a price and set them. `GET /api/v1/invoices/{id}` includes `missingPriceLines`. MCP: `set_missing_prices`.
- API and MCP: the preview and the result of an invoice from time entries, and an invoice you create or read, include `hoursWithoutRate`, the hours that count as 0 because no hourly rate was found. In previews each such line has `missingRate: true`.

### Fixed

- Billable time without an hourly rate is now pointed out wherever an invoice is made from time: when you generate one from time entries, create one by hand or from the client's page, invoice a project, and on the draft itself, also a draft from a recurring invoice, the apps or the API. Before, only "Invoice now" said so. The amounts are unchanged, and an agreed rate of 0 is not reported as missing.
- The specification in the notes of an invoice made from time entries shows only the hours for time without an hourly rate. Before, it said that the time cost 0, also after a price was set on the line.
- Client portal: a draft with time that lacks an hourly rate, and its PDF, are shown to the client when the price is set or 0 is confirmed. Before, the client could see it with too low an amount. Other drafts and issued invoices are shown as before.
- Import from Effihub: time for a client without an hourly rate is saved without a rate instead of with a rate of 0.
- Website: the deadline calculator and the invoice template no longer draw the page twice from the day after a release, and the invoice template starts with the date where you are.

## [0.43.4] - 2026-12-25

### Migration

- Nothing to do. Migration 0193 adds one nullable column (`store_period_start`) to `subscriptions`.

### Fixed

- Cloud: a subscription bought in the app can be bought again from another account with the same Apple or Google account, once it has ended on the first one. The new account gets access, and the first one gives it up. Before, the purchase stayed with the first account.
- Cloud: a renewal bought in the app gives access even if the refund of an earlier period arrives first, and a refunded period no longer gives access when its messages arrive late or out of order.
- Cloud: a purchase in the app that is paid but cannot give access now raises an error report, without any customer data. Before, it was only stored.

## [0.43.3] - 2026-12-25

### Changed

- Enterprise → Settings → Login & domains: requiring Microsoft sign-in for your verified domains now needs a saved Entra tenant ID, and the page says where to find it. The tenant ID can be changed but not removed while the requirement is on. Organisations that already have the requirement without a tenant ID keep their sign-in as it is and see a message about filling it in.
- An invited user who signs up with a password becomes a member when the email address is confirmed. Confirmed in the browser used to sign up, the login stays as it is. Confirmed in another browser, the user chooses a new password from an email and sets up other login methods, apps and API keys again; a password already reset from an email is kept, and so is a Microsoft login that the organisation of a verified domain accepts. The same applies when the invitation is sent after the signup, in which case the invitation stays open, and to addresses on an organisation's verified domain. Signing in with Google or another provider that has confirmed the address joins right away. With a provider that has not confirmed it, the user joins from the link in the invitation. If the address is then confirmed in a browser that is neither the one used to sign up nor signed in to the account, the user chooses a password from an email as above. If the provider confirms it at a later login, that login is kept, and the others, apps and API keys are set up again.
- Self-hosted without email confirmation (`REQUIRE_EMAIL_VERIFICATION=false`): a new user who signs up from the link in an invitation joins the organisation right away. A user who signs up without the link gets their own workspace and can use the link afterwards. The auth endpoint `/organization/list-user-invitations`, which none of the apps use, answers 403 in this setup.
- The cookie pages list the cookie that remembers for 3 days which browser an account was created in.

### Fixed

- Web: if the connection drops just after a timer is saved, the stop is sent again when the connection is back, also after the page is reloaded. Other devices then show the timer as stopped.
- Cloud: A member of a team with a plan lands in that team at the next sign-in when their own organization has no active subscription. Before, they were asked to choose a plan. If their own organization has access, including on the Free plan, they still land there.
- The email "Unbilled hours are waiting", and the same reminder in Discord and Slack: the rows now add up to the total. Clients beyond the five largest are shown together in one row, and hours without value have their own row with a note that an hourly rate may be missing. Discord and Slack show hours with decimals, as in the email.
- The invitation page says that you are a member when the invitation already has been accepted for you, for example when you signed up from its link, or when a newer invitation from the same organisation was used. Before, it said that the invitation was not found.
- An invited user who confirms their email while the organisation has no free seat joins at a later login, when there is a seat, also after signing up from the invitation link with a provider that has not confirmed the address. Until then, the invitation page and the app say that the team has no free seat and that the invitation is still open, and the user can try again, sign out or create a workspace of their own. Before, the invitation page said that the invitation might have expired, and the app did not open (#1630).
- An invited user who confirms their email joins on the newest invitation from the organisation, with the role in it, also when it was sent again after the signup. Older open invitations from the organisation to the same address are cancelled.
- An invited user who confirms their email after the invitation has expired gets their own workspace right away and can be invited again, when the organisation pays for its seats or has no free one. In other organisations with a free seat, the user joins. Before, they could wait for a seat without a workspace.
- If a database error interrupts the confirmation of an invited user's email, the invitation can be accepted after the next login, and the app says so.
- A short database error during sign-up is tried again. If it persists, the sign-up fails as a whole, so the same address can be used in a new attempt.

## [0.43.2] - 2026-12-25

### Changed

- `GET /api/desktop/settings` no longer returns the keys for Billy, Dinero, e-conomic and TimeOps, only whether they are set. The desktop app does not read them from there.

### Fixed

- Dinero: a draft invoice whose draft was deleted in Dinero can be exported again. The automatic sync, "Sync now" and a new export see that it is deleted and remove the link, when the same company is connected. Before, the link stayed, and a new export said that the draft was waiting in Dinero. An invoice that is no longer a draft in TimeTrack keeps its link, and the message now says that the draft is deleted. An invoice link is no longer removed because Dinero answers "not found".
- Dinero: a credit note for an invoice whose draft was deleted in Dinero says so and what you can do, and can be exported without a link. Before, it asked you to book the deleted draft.
- Dinero: the message about a deleted draft calls a credit note a credit note, and errors for something Dinero cannot find are shown in your language. Before, they were "Not found" and "Invalid InvoiceGuid, no results found.".
- Billy, Dinero and e-conomic: "Sync now" stops asking a service that has received too many requests, and says once that the rest are taken later. Before, it kept asking about every invoice, which could take a minute, and wrote the same error for each.

### Security

- Resetting the password, or changing it under Settings → Security, now also signs you out of the desktop app, the browser extension and connected AI apps, which must be connected again. API keys still work, and the email about the new password says so when the account has any.
- The server log for payment reminders, incoming email, approval requests, automatic joins and the contact list no longer contains email addresses, subjects or task titles, only ids.

## [0.43.1] - 2026-12-24

### Changed

- Cloud: Google's ad tag loads only after marketing consent, only on public pages and the pages where signups are measured. If consent is withdrawn, it stops right away.

### Fixed

- "Test connection" for Billy, Dinero, e-conomic and TimeOps says that the service is not responding right now when it is down. For the accounting systems it also says that the connection is kept, and Billy is still shown as connected under Settings → Integrations. Before, the message was "Could not connect". A refused login asks you to connect again, and the result of the test is now also shown for Billy and for a Dinero connection with an API key.
- Billy and Dinero: the automatic sync no longer removes the link to an exported invoice when the service answers "404 not found" with a web page or an empty answer, as it can during an outage. Before, the invoice could then be exported a second time. The link is only removed when the accounting system itself says that the invoice does not exist, and Dinero, like Billy, confirms that it is still the same company. For Billy, the invoice must also be missing from Billy's own list of invoices.
- Billy, Dinero and e-conomic: a timeout, a dropped connection or a web page instead of an answer is shown as "not responding right now". Before, the message was a technical one such as "This operation was aborted" or "Unexpected token '<'". "Test connection" no longer says that the connection works when it got a web page, and a web page no longer counts as a confirmation that an invoice was sent or a draft deleted.
- The errors from "Sync now" under Settings → Integrations no longer start with a technical name such as "IntegrationError:".
- Billy, Dinero, e-conomic, TimeOps and Outlook Calendar: when the service starts an answer but never finishes it, TimeTrack stops waiting. The limit is 15 seconds in "Test connection" for the accounting systems, when Dinero is connected or its login is renewed, and for Outlook Calendar, and 30 seconds per attempt in other calls. Before, it could wait for minutes.

## [0.43.0] - 2026-12-24

### Added

- Credit notes can be exported to Billy, Dinero and e-conomic, where they become credit notes. Billy and Dinero link them to the original invoice; e-conomic has no field for it, so the original's number is written on the credit note. A linked credit note is booked in the same place as its invoice, also when the client's country or the settings have changed since. On an ordinary 25 % invoice, a line that cannot be matched with the invoice, or whose product or account can no longer be used, gets the one in the settings. A note after the export says when the invoice's place was used instead of the one chosen, or when a line could not follow the invoice.
- Invoices with reverse charge, export, 0 % or another VAT rate than 25 %, and invoices from sellers without VAT registration, can be exported to Billy, Dinero and e-conomic. Where each kind of sale is booked is chosen once under Settings → Integrations, and found by itself when only one place is right ([docs/integrations/accounting-vat.md](docs/integrations/accounting-vat.md)). Migration 0192 adds two nullable columns.
- Billy and Dinero: a sale without VAT to an EU business is not exported when the contact there has another VAT number than the client. The number is never overwritten, and nothing is created.
- The export asks whether a sale to another country is services or goods when the invoice does not show it.
- When a plan limit stops something, the error now carries a link to the subscription page: `upgradeUrl` in the desktop import report, desktop sync, the REST API (`error.details.upgradeUrl`) and tRPC errors, and in the text from the MCP server.
- Cloud: On the Free plan, every import in the web app now shows how many new clients the file has and how many there is room for, before anything is imported. When they do not all fit, you choose which clients to include, and the result lists the ones left out with the number of projects, time entries, tasks and prepaid packages that belonged to them. Clients you already have do not count as new, and their time can always be imported.

### Changed

- Every invoice exported to Billy, Dinero or e-conomic is read back and compared with the PDF before it is booked or sent. If net, VAT, total or currency differs, the draft is deleted there and the message says what differs. A rounding difference on an ordinary 25 % invoice does not stop the export: 0.01 in Billy and e-conomic, and half an øre per line in Dinero, which rounds the VAT of every line. A note shows both amounts, and the invoice still becomes paid when the customer has paid the amount on it.
- Errors from Billy, Dinero and e-conomic say what to do when the accounting year is missing, the client's VAT number is refused or there are too many requests. Other errors show the provider's own reason instead of only "Validation failed", and never the whole answer.
- When an exported draft could not be booked, the message says that it is a draft in the accounting system and must be booked there, and what to do in TimeTrack afterwards. Exporting it again says the same.
- A draft invoice that is booked, approved or sent in Billy or Dinero, or booked in e-conomic by the export, is now marked as sent in TimeTrack, with the number, dates and VAT it gets when you mark it yourself. Before, it stayed a draft, and its payment was not picked up. "Sync now" and the automatic sync also check exported drafts. No email and no `invoice.sent` webhook is sent for it. An invoice that is already overdue, or due within three days, gets no automatic reminder for ten days, and a later due date in the accounting system counts, also the one e-conomic works out from the payment terms. If net, VAT, total or currency is no longer what was booked, for example because the lines or the VAT rate were changed after the export or while the invoice was being booked, it stays a draft, and the activity log under Settings → Integrations says what differs. Rounding differences the export allows do not count. Invoices exported before this version are not changed. If the invoice is exported again while the accounting system answers about the first export, the answer is ignored.
- A payment webhook from Billy or Dinero checks the amounts in the accounting system before it marks a draft as paid. With other amounts, or when the invoice cannot be read, it stays a draft, and the activity log under Settings → Integrations says so. For a draft exported before this version, only the amount without VAT is checked.
- The stability watch now warns, with a daily reminder, when a scheduled job has not run at all, for example because the cron sidecar runs an old image. The warning comes one interval (plus at most two days) after the watch first misses the job.
- Editing the hours of a time segment sends an approved time entry back for approval, as editing the entry itself does.
- Revenue figures no longer include non-billable time. This applies to reports (also shared, exported, scheduled and in the API), top clients, client and project pages, the revenue widgets, real hourly rates and the end-of-day, weekly and monthly emails. The hours still count. Figures for past periods can be lower than before. An entry saved from the timer with "Save for later" is non-billable, so it no longer counts as revenue, unless it was deducted from a prepaid package. To count and invoice it, mark it as billable in the time list.
- Reports leave the hourly rate empty on non-billable entries that have no value. In the JSON export it is `null`.
- Unbilled time entries that were saved without an hourly rate still count as 0 until you edit them or mark them as billable. They then get a rate from the project, client or your default rate. Check these entries before you invoice.
- Editing an entry in the browser extension or the desktop app follows the same rate rule as the web app: the rate stays, unless the project or client changes. An empty rate is filled in, and moving the date can give the entry a new scheduled rate.
- New time entries from the browser extension, desktop sync and calendar events follow your approval setting. If entries need approval, they must be approved before they can be invoiced.
- An owner's "team" revenue this month uses the hourly rate saved on each colleague's time entries. It can be lower than before, because colleagues' entries without a rate count as 0. The rounding bonus counts only your own time entries.

### Fixed

- e-conomic: the product chosen for prepaid hours under Settings → Integrations is now used on lines with prepaid hours. Before, it was ignored, and every line got the default product. If it is barred or deleted in e-conomic, the export stops with a message before anything is created. A credit note still follows its invoice.
- Import from Effihub: decimals are read correctly in clips, clip values, prices and hours (`7,5`, `7.5` and `1.234,5`). Before, `7,5` became 7. New clients now belong to the organisation, so they are visible, and their prepaid packages and time are imported with them. Hours written as a number instead of `HH:MM` are imported too.
- e-conomic: importing a customer that already is a client no longer creates a duplicate. As with Billy and Dinero, a customer is skipped when its number or CVR number is on a client.
- Billy, Dinero, e-conomic and TimeOps: when the service is down and its load balancer answers 403 with a web page, TimeTrack says that it is not responding right now. Before, it asked you to connect again.
- An invoice the client has overpaid in Dinero is now marked as paid. Before, it stayed as sent and could get a reminder.
- Dinero: the default account can be chosen again under Settings → Integrations. The list was empty, so exports without an account stopped.
- Dinero: an ordinary 25 % invoice to a new client in another country is no longer refused because the client was created as Danish. e-conomic gets the client's real country too.
- Billy: the lines are shown in the same order as on the invoice.
- Billy, Dinero and e-conomic: an invoice that is exported again while a payment check of the first export is running is no longer marked as paid because of the first export. In e-conomic, it no longer gets the first export's number either.
- Billy and Dinero: a draft edited at the moment its payment arrives is paid with the VAT it has after the edit.
- The message after an import from Billy, Dinero or e-conomic says "1 client", not "1 clients".
- e-conomic: "Sync now" under Settings → Integrations also checks invoices exported to e-conomic. Before, it only checked Billy and Dinero.
- Website: the older timetrack.dk pages, page descriptions and `llms.txt` show the minimum number of users next to the prices per user for Team and Virksomhed.
- Website: the structured data on timetrack.dk and timewren.com states the smallest purchase for plans priced per user, so search engines no longer read the price of one seat as the price of the plan.
- Resending an expired invitation in an organisation with no free seats now says why it failed and has a button to the plans. The same goes for a new invitation when an extra seat could not be added automatically. Before, both gave only a general error.
- Signing in with Google, Microsoft, GitHub, Discord, a magic link, a passkey or SMS continues to the `redirect` target (such as the desktop app's device approval) instead of the dashboard, and the "Create account" link on the login page keeps it. New OAuth accounts that continue to an app page are still counted as signups.
- Creating an account with Google, Microsoft, GitHub or Discord while connecting an AI app over OAuth continues to the approval. Before, the page said the request had expired.
- Cloud: Imports in the web app could create more active clients than the Free plan allows. The server now refuses such an import before anything is created, also when two imports run at the same time, or a client is created or restored during an import.
- Cloud: Restoring an archived client through a sync from the desktop app now follows the client limit of the Free plan, as creating one does. The app shows why it was refused and keeps the change.
- Cloud: Restoring the same archived client twice at once, for example with a double click, no longer says that the client limit is reached when the client took the last place itself.
- Importing time from a CSV file: a file that was replaced by another one, or whose window was closed, while it was read no longer overwrites the newer choice. The same goes for a browser history file in the suggestions for the day.
- The import from Clockify, Toggl and Harvest now reports how many clients and projects it created. It always said 0 before.
- Hours deducted from a prepaid package count as revenue in team profitability, the calendar's week summary and the tracked value on the subscription page, also when the entry is non-billable. The end-of-day and weekly summaries no longer show prepaid hours as unbilled.
- Billable time entries from the browser extension, desktop sync, calendar events and timesheet cells get an hourly rate and a cost rate when they are created, so new billable time is no longer invoiced at 0. Non-billable calendar events and timesheet cells get their rate if they are marked as billable later.
- Calendar events and new timesheet cells can only be put on clients the member has access to.
- Entries you generate from a recurring template with the button are deducted from the prepaid package and follow week locks, closed periods and approval. The scheduled run is unchanged. If the hours cannot be deducted, you are told. A template or project that has been used can be deleted; the time entries are kept. A client can be deleted even if its template has created entries for other clients; those entries are kept.
- Deleting several time entries at once follows the locks of the person who registered the time. Editing segments at the same time no longer loses hours, and a segment cannot end before it starts.
- Setting member rates for several people again updates the existing rate instead of adding a second one.
- Desktop sync picks up a prepaid package's new balance after a deduction, and an edit of the package from the desktop app no longer undoes a deduction made at the same moment.
- Deactivating a desktop device frees its licence slot.
- Email sync no longer stops at, or creates tasks again for, a message with a very long sender name or message id. Attachments on emails sent to a task address are saved, and marking a sender as not relevant twice keeps the choice.
- An unknown time zone on one account no longer stops the end-of-day email for everyone, and it can no longer be saved.
- Employee import creates the account and the membership together, so a failed row can be imported again.
- Client portal login ignores upper and lower case in the email address.
- TimeWren Cloud: deleting an account also cancels a subscription that is not linked to an organization, and the admin sync keeps the live subscription when an older one is canceled.

### Security

- The client portal no longer shows deleted invoices.
- Live updates of time entries include only your own entries, unless you may see the whole team's time.
- The Dinero connection can only be saved on the account that started it. A connection in progress during the upgrade must be started again.

## [0.42.2] - 2026-12-23

### Fixed

- Sign-in and account requests have a size limit of 64 KB. Larger ones are answered with 413.

## [0.42.1] - 2026-12-23

### Changed

- Stopping a web timer that has run for over 10 hours with no activity for longer than the auto-pause limit now asks whether to save up to the last activity (the default, shown as "Gem til sidste aktivitet (kl. HH:MM)") or the whole time. It covers timers the server has not auto-paused itself. All web stops ask: the timer bar, the reminder, shortcuts, the command palette, focus mode and the timer on the time page. The server accepts an optional end time on `timerSync.claimForStop` (not before the last resume, not in the future); desktop, mobile and the extension stop as before. The stop is bound to the session the user stopped, and the end time is checked again against a fresh read right before the claim, so a newer session or later activity is never cut off. If an open web tab has kept the timer alive for more than 15 minutes after the quiet period, there is no question and the whole time is saved. Closing the save dialog without saving leaves the timer as it was, so the next stop asks again.
- Website: timetrack.dk: the buying pages show the app, the exact limits of the free plan and one next step. The klippekort and timesheet templates also come as PDF, calculators pass their result on to the first time entry or a month sheet, the holiday pages have a calendar file, and `/dinero-timeregistrering` redirects to `/dinero`.

### Fixed

- A paused timer stopped offline is saved with the project and details you chose, also when the connection drops while the stop is being sent. Before, it could be reported as stopped on another device without being saved. If the timer is resumed on another device before a stop made offline comes through, the time stays on the timer and you are told. Before, the time after the resume was lost.
- Website: docs pages no longer fail hydration (React error #418), and their HTML now includes the links to the previous and next page.
- URL-encoded form POSTs to pages, which bots send, get a 400 instead of a 500 that was reported as an error. Forms and integrations that post to `/api` are not affected.
- The `migration-drift` job no longer posts an hourly alarm to Discord when the database has newer migrations than the running version, which is normal during a release. After 24 hours it posts a calm notice, at most once every 24 hours. A database behind the code still raises the red alarm every hour.
- The timer card on the time page fits on phones, so pause and stop can be reached while the timer runs. On narrow phones the top bar shows the running time only in the floating timer button, and its buttons no longer cover the user menu.
- Signing up with Google, Microsoft, GitHub, Discord or SMS ends on the page the sign-up link points to, for example an invitation. Before, only sign-up by email did.
- The trial-ended email checks the plan and the owner right before it is sent, so an upgrade or a change of owner while the email is being prepared stops it, and a run interrupted during preparation is retried the next night.
- TimeWren Cloud: the notice before a trial charges the card is claimed once per trial in `email_delivery_logs` before it is sent, so overlapping Stripe events cannot send it twice.
- TimeWren Cloud: checkout for an organization without a plan is refused when your account is already linked to a plan in another organization. Before, the card could be charged without the plan being given. If checkouts for two organizations are open at the same time, the trial that cannot get a plan is canceled before the card is charged.
- A timer started on the web and then opened in the mobile app is no longer paused by the server after the user's auto-pause limit while the phone is locked. It gets the same 16 hours of silence as a timer started in the app, also if the computer is used afterwards.
- Website: timetrack.dk: prices per user for Team and Virksomhed show the minimum number of users next to the price, and the PDF templates use the brand font.

### Security

- `domutils`, used by the libraries that read and render emails, is updated to 4.1.2, which fixes six denial-of-service issues, among them CVE-2026-145164 and CVE-2026-145165. TimeTrack never called the affected functions.

## [0.42.0] - 2026-12-23

### Breaking

- Self-hosted: the app no longer starts when a database migration fails. `docker-compose.yml`, the Coolify, Dokploy and Render templates and the Helm chart now set `MIGRATION_FAILURE=stop`; before, the app started on the old schema (reported as unhealthy since 0.41.0) while sign-in could fail. Images without the variable behave as before.

### Migration

- Nothing to do for a normal upgrade. If the app stops after an upgrade, read `docker compose logs app`, then fix the cause or set `TIMEWREN_VERSION` back to the previous version; the failed migration was rolled back. `MIGRATION_FAILURE=continue` together with `HEALTH_SCHEMA_CHECK=off` in `.env` restores the old behaviour.

### Added

- `GET /api/feedback/export` lists new bug reports and ideas as technical fields only, for automations. Off unless `FEEDBACK_EXPORT_SECRET` is set ([docs/observability.md](docs/observability.md)).
- `DASHBOARD_SERVER_SHELL=1` loads the dashboard's session, profile and subscription on the server, so pages ask for their own data two round trips earlier. Off by default.
- The REST docs state how the API is versioned and how changes are announced, and `/api/v1/llms.txt` describes the MCP server.
- MCP tool `delete_task` (`tasks:write`): deletes a task and its subtasks for good, only with `confirm: true`.
- "Use rounding on invoices" on each client, off by default. When it is on, new invoices, recurring invoices and every preview use the rounded hours, in the web app, the API and MCP (`roundInvoiceHours`, migration 0191). Existing invoices are not changed.
- MCP clients can connect to timewren.com with OAuth: TimeWren Cloud has its own authorization server, and its tokens work only on timewren.com. API keys work as before.
- `scripts/upgrade.sh` upgrades a Docker Compose installation with one command: it downloads everything first, takes a backup, changes only the version line in `.env`, and puts the old version back if the new one does not start or a migration fails.
- The week view shows the time missing per day, and "Fill" copies the latest earlier day with time to an empty workday.
- The timer bar shows what is left of the prepaid package or monthly budget while the timer runs, and warns when it is nearly used or exceeded.
- The Monday summary mail shows billable hours, utilization and the hours the week is short.
- `/admin/stabilitet` shows how fast a started timer reaches other devices. Migration 0185 adds two tables.
- Timer state responses carry `serverTime` and `clientUpdate`. `RECOMMENDED_CLIENT_VERSIONS` sets the versions below which clients are asked to update.
- `POST /api/v1/timer` accepts `sessionId`, `clientOpId`, `expectedVersion` and `expectedStartTime`, so a delayed call cannot overwrite a newer timer.

### Changed

- Employee import (CSV): a person who already has an account gets an email invitation instead of being added directly, and the employee profile is created when the import is run again after they accept. Only organisation owners and admins can grant the admin role through the import.
- The default AI models are now `gpt-6-luna` (OpenAI) and `claude-haiku-5-5` (Anthropic), and the Anthropic preset fills in `claude-sonnet-5-6`, which also replaces every saved Claude Sonnet that has been shut down (3, 3.5, 3.7, 4.0 and 4.5). Sonnet 5.6 always thinks, so calls to it use low effort and allow 1,024 more output tokens. Saved settings that name a model the provider has shut down, or is shutting down, are sent to the replacement, whether the name is saved on the organisation, on your own key or in the server's `AI_MODEL`; the saved value is kept and the settings page says which model is used.
- REST API: a 500 answer caused by an internal error now has a fixed message with a short error id instead of the technical error text. Quote the id when you contact support.
- The app, the portal and the calculators load about 265 KB (gzip) less JavaScript: the browser gets helper texts in its own language only.
- Dashboard pages send about 30 KB (gzip) less HTML, and pages preload one font instead of three. timewren.com loads its heading font once.
- The invoice list shows 50 invoices at a time, with a button for more. Search, filters and sorting still cover all of them.
- Home, Overview and the client page appear in one step instead of moving while they load.
- The report page, project pickers and the invoice page fetch only what they show. The REST API and the apps get the same responses as before.
- Changing a task's status refetches the task views instead of everything on the page.
- Google Calendar sync looks events up in one query, and calendar events and login methods have new indexes (migration 0187).
- The daily, weekly and monthly mail jobs skip users with nothing to report before looking them up one by one.
- Dinero: the payment terms you choose now reach Dinero, so new invoices can get another due date than before.
- Invoices only offer and accept time that can be billed: non-billable time and time for internal clients are left out, and time linked to a client only through a project is included. API calls with ids of non-billable time are refused.
- Credit notes can no longer be exported to Billy, Dinero or e-conomic, where they arrived as ordinary invoices with a negative line. Create them in the accounting software.
- An issued invoice keeps the VAT rate, currency and VAT registration it was issued with, and so does its credit note. Changing the template or company profile no longer changes older copies. Invoices issued before this release are calculated as before. Migration 0186 adds three nullable columns.
- A draft from an earlier day is dated the day it is issued, and the due date moves with it. A date you chose yourself is kept.
- The server calculates the amount of an invoice line as quantity × unit price. API clients that send `amount` no longer decide it, and the total of a draft with lines cannot be set directly.
- Prepaid packages: when a client has several, a package that cannot cover the hours is skipped if another can, and quick stop picks the same package as the web app (the oldest first). Hours that used to end up as billable are now deducted.
- An expired prepaid package cannot be topped up until its expiry date is changed.
- The VAT overview uses each invoice's own VAT, counts overdue invoices, and shows skat.dk's deadlines. A finished period is shown until its deadline has passed. "Important dates" shows the same VAT deadlines.
- The invoiced total leaves out drafts and deleted invoices.
- **Behaviour change:** `invoice_from_time_entries` and `POST /api/v1/invoices/from-time-entries` refuse an empty `timeEntryIds` list, and a list with an id they cannot invoice, instead of invoicing all unbilled time or a part of the list. Leave the field out to invoice everything.
- **Behaviour change:** `DELETE /api/v1/tasks/{id}` deletes the task and its subtasks only with `confirm: true`, in the query (`?confirm=true`) or in a JSON body. Without it the answer is 409 and nothing is deleted. The delete is permanent.
- Deleting tasks in the web app asks twice: a first question, and then a second step that says what is lost and that it cannot be undone. This also applies to subtasks and to deleting several tasks at once. After a delete, "Undo" is now called "Create again", because comments, attachments and subtasks do not come back.
- The AI log is kept for 90 days. After that a nightly job adds it up to anonymous daily figures (feature, provider, model, status, calls, tokens and response time) and deletes the rows. Feature, provider, model and status are named only when at least five customers share them that day; the rest is added up as "other". The privacy pages say so. Migration 0190 adds a table.
- Export to Billy, Dinero and e-conomic is refused, also as a draft, for reverse charge and export invoices and for VAT rates other than 25 %, because those systems add VAT from their own settings.
- Sending an invoice through Billy requires a contact person in Billy with the client's email address.
- The rounding bonus on the dashboard counts only clients that are invoiced with rounded hours.
- Editing a time entry keeps its rate. It is only looked up again when the entry moves to another project or client, or across a scheduled rate change.
- The privacy, GDPR and terms pages say what AI features send, including the content of emails that AI turns into tasks, and that the data goes to the AI provider you choose.
- Stability-watch findings go only to Discord and `/admin/stabilitet`, no longer to the error tracker set by `NEXT_PUBLIC_SENTRY_DSN`. A check that fails to run is still reported there.
- Roles with read-only access to clients or projects can no longer edit them or their rates, also from the desktop app. Invoice export and status sync follow the role's invoice access.
- Members limited to certain clients see only those clients in search, tasks, activity, prepaid packages, timer templates, the browser extension and totals. They can no longer create, change or delete tasks for other clients, or track time on them from the browser extension.
- Webhooks and the Alunta webhook address are visible to administrators only.
- Shared reports and scheduled reports follow the creator's current role and stop when the creator has left. Administrators can revoke links shared by colleagues.
- Editing a leave request recalculates the days deducted and repeats the balance check. Managers no longer adjust their own overtime balance, and HR may register absence and report recovery for other employees in their organisation. Registering absence or looking up a vacation balance or ledger for a user without an employee profile in the organisation is now refused.
- Going through onboarding again no longer changes the plan of an active subscription or shortens a trial, also one started with a campaign code. Plans are changed under Subscription.
- Logos in PDFs: uploaded logos are read from storage, also as WebP. Other addresses must use https on a public host, at most 2 MB, as PNG, JPEG, WebP or GIF. Self-hosters with a logo on an internal or http address should upload it instead.
- Write calls with a session cookie are accepted only from `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_MARKETING_URL`, the host the call was sent to and `TRUSTED_ORIGINS`. A reverse proxy must pass on the original host (`Host` or `X-Forwarded-Host`).
- An invitation that has expired is no longer accepted at signup, and resetting a password ends all sessions.
- The start log shows migration output while it runs, and warns when `ENCRYPTION_KEY` is not 64 hex characters. Admin → Settings → Instance shows the same warning.
- Images are also published under the name of the Git tag (`v1.2.3`), every published version gets a GitHub release with notes since the previous one, and an image only gets its tags after an upgrade from the previous release has been tested.
- Prepaid balances, totals and entries on clients, projects, invoices and the overview are written "7.5 h" and "2 h 15 min", with a decimal comma in Danish. The time list, weekly timesheet and team day view keep "2:30". Exports, PDFs and emails are unchanged.
- Lists share one filter control, the rare report actions sit in one menu, and the alerts at the top of the overview name each prepaid package once. A package with a low balance that expires within 14 days shows both facts in that one alert.
- Phones: the most used controls are 44 px, fields no longer zoom, Tasks and the project page stay within the screen, and the settings menu opens from a button. Prepaid is in the bottom bar.
- With auto-pause on, a timer left running is paused after 9 hours 30 minutes, also while a browser tab or app is open.

### Removed

- The unused API procedures `ai.parseText`, `ai.parseEmail`, `ai.categorize`, `ai.prioritize` and `ai.estimateTime`.

### Fixed

- Failed saves, deletions and copies that used to pass silently now show an error, and client, project, task, invoice and edit pages that could not load their data offer a retry.
- Enterprise pages read and save in the organisation the user has selected, also for members of several organisations.
- A person whose invitation has expired can be invited again without cancelling the old invitation first.
- The AI integration page and `llms.txt` on timetrack.dk now say that claude.ai and ChatGPT can connect by signing in (OAuth, paid plan).
- The privacy text on the AI settings page now states what is stored from emails and what is sent to the AI provider.
- The seeded development logins work again.
- Integration health is green again as soon as a refused login works, instead of after the next export or import.
- Dinero: an existing contact is also found when its VAT number is stored with "DK".
- Integration health shows Google, Outlook and iCloud calendars, and says "connect again" only when a login was refused, not when a short-lived token has expired.
- Outgoing webhooks carry `X-Webhook-Delivery-Id`, the same for every attempt, so a receiver can recognise a repeated delivery.
- Mail sync (IMAP): only new mails are downloaded on each run, one mail that fails no longer stops the others, and mails without a Message-ID are included. The settings page says which providers need an app password.
- Google Calendar: push updates keep working after the daily renewal, and a user with several calendars is synced once instead of once per calendar.
- Mail to task and support mail: if a mail cannot be handled, or its text cannot be fetched, the delivery is tried again instead of the mail being lost, and it gives exactly one task or ticket. A late delivery status no longer hides that a mail bounced.
- Payment webhooks: an event is claimed before it is handled, so two simultaneous deliveries cannot create two desktop licences. A licence is issued only when the checkout is paid, and a checkout without an email is reported.
- Prepaid packages from Alunta: a delivery that failed can be delivered again and gives exactly one package, and the list of recent webhooks in settings is no longer empty.
- Rejected TimeWren payment events and late Alunta events are reported, and Stripe's TimeWren subscriptions are compared with ours once a day.
- Dinero: two requests at the same time no longer make a working connection look expired, a short outage at Visma asks you to try again instead of connecting again, and e-conomic is still synced when Dinero fails.
- e-conomic: all customers can be imported, and an existing customer with the same CVR number is used when an invoice is exported.
- CVR lookup shows a closed company as closed, also when it falls back to cvrapi.dk.
- Dinero: existing contacts are found by VAT number instead of being created again, imported clients get their email and VAT number, and contacts after the first 100 can be imported.
- Billy and Dinero: if an export ends without an answer, the next attempt finds the draft from the first one instead of creating a second invoice.
- Accounting integrations: an error from the provider is saved and shown with the provider's own message, a rate limit holds a request for at most 30 seconds, and customer details are no longer written to the server log.
- A renewed prepaid package keeps "auto-deduct" and "hidden from portal", and recurring time templates follow to the new package.
- `prepaid.deductHours` refuses a time entry that is already deducted instead of deducting it twice.
- Editing a time entry while it is being invoiced can no longer leave the invoice line with other hours than the entry.
- Money is rounded by one rule everywhere (half an øre up, per line and then summed), so the invoice page, previews, summaries and exports show the same amount. Single øre can differ from before.
- Exports to Billy, Dinero and e-conomic use the invoice's own lines and currency, including fixed lines, discounts and edited hours.
- Dinero and e-conomic invoices are marked as paid only when the accounting system says so. e-conomic draft numbers are kept apart from booked invoice numbers (migration 0191).
- The invoice page shows the amount of the invoice line for each time entry, also after the price was edited.
- Time rounding finds the whole minutes behind stored hours first, so 10 minutes rounded up to 10 minutes stay 10 minutes in reports and on invoices.
- An e-conomic invoice is created and booked at most once, with the recipient and layout e-conomic requires.
- Invoice emails and reminders show the total incl. VAT and the invoice's currency.
- Invoices made through the API and MCP cover every eligible entry in the period, and a dry run shows the same total as the invoice.
- Members restricted to certain clients see and change only those clients' invoices.
- Prepaid cards settle overdraft against their own balance, carry the rest over at renewal, and keep their settings when renewed or duplicated.
- The VAT overview includes overdue invoices and adds no VAT to reverse charge and export invoices.
- A Google calendar stays connected through temporary errors.
- The prepaid hours tab in the client portal asks the client to open the link again when their access has expired, instead of saying they have no access to prepaid hours. A package that is not active no longer shows a renew button that always failed.
- Quick edits and desktop sync no longer leave an entry made with the timer with more hours than its time range. Editing the hours, or syncing from the desktop app, moves the start back; changing the time range to one that is too short is rejected with an explanation. Manual and imported entries, and entries with segments, are not affected.
- Starting a timer on the web no longer replaces a paused timer whose time has not been saved. You are asked to save, continue or discard it, also when the pause was made on another device, and "Timer started" is only shown when a timer started. Where the timer bar is not shown, a message explains why nothing started. API: `timerSync.sync` accepts the optional `refusePaused` and `discardsSessionId`.
- Stopping a timer on the web while the server does not answer no longer says that it was stopped from another device. The save dialog opens, and the time is saved once when the connection returns. If the server refuses the stop, the message says that nothing was saved and that the time is kept. Pressing stop again releases the first, unanswered stop instead of reporting another device.
- `scripts/restore.sh` restores into a new database and swaps it in when the row counts match, so a rollback gives exactly the backup, also when the newer version added tables. A failed restore leaves the current database unchanged, and the replaced database is kept until you remove it.
- `scripts/install.sh` installs published releases again: it uses the Git tag (`v1.2.3`) for the stack files and the image tag (`1.2.3`) in `.env`, and accepts both forms in `--version`.
- `scripts/install.sh` stops before it writes anything when the server already has a TimeWren database for the same Compose project, and `COMPOSE_PROJECT_NAME` installs a second instance next to it. `--timeout` now covers the whole wait, and every failed start names the log to read.
- Accessibility: dialogs can be used from the keyboard, controls have names, secondary text has more contrast, the skip link comes first and the browser tab names the page.
- A page that fails to load its data shows an error with a retry button instead of an empty account.
- A timer started on a device whose clock is more than two minutes ahead no longer starts in the future.

### Security

- The browser extension requires membership of an organisation: without one, calls that read or change the organisation's data return 403. Extension and device tokens are revoked when the user is removed from their last organisation.
- A desktop device is signed out as soon as it is removed, or when the user is banned, and must sign in again.
- A new client portal link or password ends the client's existing sessions, and a new session never outlasts its link.
- Cost rates are no longer sent with prepaid hours usage or uninvoiced time. Colleagues' hourly rates and notes in prepaid hours usage require access to the whole team's time.
- Error reports no longer contain query strings, or the tokens in portal, shared report, data export and password reset links. The budget alert, prepaid alert, unbilled reminder, weekly and monthly summary and data export jobs no longer print the values of a failed database query in the server log.
- Webhooks and mail sync connect only to the address that was checked, the API reference loads its script with an integrity hash, and a banned account loses API, MCP and extension access at once, until the ban is lifted or expires.
- Next.js is updated from 16.5.1 to 16.5.3.

## [0.41.0] - 2026-12-22

### Added

- Jobs for tradespeople: a project can hold materials and expenses, mileage, photos and files, and job timesheets the customer signs through a portal link. Materials and mileage are invoiced together with time and included in the Billy, Dinero and e-conomic exports. Projects get a site address, and organisations an industry and a mileage rate. New landing page `/haandvaerker`. Migrations 0177-0184 only add tables and columns (#1502).
- In-app subscriptions in the TimeTrack and TimeWren mobile apps are handled through RevenueCat, and existing store subscribers keep their subscription (#1496). Deleting an account also deletes the RevenueCat customer (#1501). Both need the new `REVENUECAT_<BRAND>_*` settings; without them the store steps are skipped.
- New users can create their first client and log their first time entry on Home on day one, guided by a five-step checklist. Unconfirmed sign-ups get a working sign-in link and an earlier reminder (#1499).
- timewren.com leads with TimeWren Cloud, a trial banner shows the days left, and deleting a workspace cancels its TimeWren subscription (#1498).
- `/api/health` reports the running version.
- MCP tools for the rest of the working day: pause, resume and switch the timer, delete a time entry, create and update projects and tasks, create, top up and forecast a klippekort, create draft invoices with your own lines, mark an invoice as paid, and report on or export a period.
- MCP resources (`timetrack://overview/today`, `timetrack://overview/week`, `timetrack://clients/{id}`) and three ready-made prompts. Tool titles, resources and prompts are in Danish for Danish users.
- Changes made by AI apps and API keys through MCP are logged and shown under Settings → Integrations → Connected AI apps and in the organization's audit log. Only the app, the tool and the number of rows are stored.
- A step-by-step guide for connecting Claude, ChatGPT, Claude Code, Cursor, VS Code, Gemini CLI, the OpenAI API and n8n (`/integrations/mcp`).
- Safe retries: an `Idempotency-Key` header on the REST creates and an `idempotencyKey` input on the MCP create tools return the first result instead of a duplicate.
- MCP tool `create_time_entries`: log up to 50 entries in one call, with a preview and a result per row.
- MCP tools `list_projects` and `find`: an assistant can look up the right project and client by name, also with a typo or a genitive, with the hourly rate that applies.
- MCP tool `preview_invoice` (`invoices:read`): the lines and total the web app would invoice for a client, without creating anything. It also works for expired accounts and read-only roles.
- MCP tools `timer_status`, `start_timer` and `stop_timer`, and `POST /api/v1/timer/stop`, which stops the timer and saves the time.
- The OpenAPI document has an `operationId`, a description and the 429 and 500 answers on every operation, typed success bodies where they were missing, and `DELETE /prepaid-packages/{id}`.
- `TRPC_LOG_FIRST_USE=1` logs the name of each API procedure once per process, to find unused ones. Off by default.
- `checkout_started` and `checkout_completed` on TimeTrack, with plan and interval only, following the statistics choice on the app host.

### Changed

- `/api/health` answers 503 when the database lacks any migration from 0160 on that the running version was built with, so a rolling update keeps the previous version when a migration fails. Self-hosted instances with a failed migration now show as unhealthy; `HEALTH_SCHEMA_CHECK=off` turns the check off.
- **Behaviour change:** the MCP tools `list_clients`, `list_time_entries` and `list_invoices` answer with compact rows; pass `detail: "full"` for every field as before. The default page is 200 clients or 100 invoices. `list_invoices` accepts only real statuses.
- MCP errors are readable ("field: problem", in the user's language), `whoami` includes organization name, currency, time zone, language and today's date, read tools declare an `outputSchema`, and an entry saved without client or project says it is internal time.
- **Behaviour change:** an API key stops working when its owner is no longer a member of the organization it was made for (403), instead of moving to another organization. On a multibrand instance, MCP now refuses keys and OAuth tokens on the other brand's host, as REST does.
- **Behaviour change:** `POST /api/v1/invoices/{id}/send` and the MCP tool `send_invoice` send only draft invoices. To email an invoice again, pass `resend: true` (409 without it). All API and MCP sends count towards the limit of 60 an hour. The web app is unchanged.
- The browser extension follows the same edit rules as the web app: submitted, approved and locked weeks can no longer be changed from it, and new hours on an approved entry need approval again.
- Working-time rules: a break during the day no longer counts as a breach of the 11-hour rest rule. The rule now looks for one unbroken rest of 11 hours in the 24 hours from the start of work. A week with work on all 7 days also shows in the overview when some entries have no clock times, and an average of exactly 48 hours is not a breach.
- Working-time rules set to "warn" or "block" now also apply to entries from the browser extension and to quick edits of hours and time range. Desktop sync and stopped timers always save and return a warning.
- Audit log: every change or deletion of a time entry is logged with the values before and after, in the same transaction as the change. This now includes the weekly timesheet, the browser extension, desktop sync, quick edits, moves between projects, deleting a client or project, and break deductions at check-out.
- Cookies: the attribution cookie is only set after marketing consent and is removed when consent is refused or withdrawn. The cookie page lists every cookie, describes Google's ad tag and has a button to change the choice.
- The privacy, GDPR and trust pages show one shared list of sub-processors, and the texts about deletion and bookkeeping describe what happens: deleting an account that is alone in its organisation deletes everything at once. The delete-account section links to the export first.
- Emails to an end customer (invoice, reminder, portal invitation, monthly status, prepaid) show the sender's company at the top and no longer Mahoje's company line, and replies go to the sender. Every HTML email also has a plain-text version, also through SMTP, and the four text-only emails use the shared layout.
- Every email with an unsubscribe header also shows an unsubscribe link in the footer. Bulk email from the admin uses the shared layout, has a text version, carries the header and skips users who have unsubscribed.
- Admin messages to Discord no longer contain names, email addresses or feedback text, only the event and a link to the admin page.
- Emails: status words, warnings and confirmations keep readable colours in dark mode, key figures stack on narrow screens, personal emails have a heading, and TimeWren emails use TimeWren's green.
- Deleting an account also removes the name and email address from the user's support tickets and feedback. The tickets stay, without the sender.
- New API keys expire after one year and new client portal links after 180 days, unless you choose another date or no expiry. Generating a new portal link lets you choose the expiry too. Existing keys and links keep the expiry they have. The API key list shows when each key expires.
- `/api/health` answers 503 when the database has not replied within 3 seconds, instead of hanging until the caller gives up. The reply has a new `checks.cron` (`ok` or `error`) that is `error` when no scheduled job has run in the last 15 minutes; it does not change the status code. `/api/health/watch` has the same 3-second limit, and the Helm chart's probes now wait 5 seconds (#1314).
- Signup page: shows the chosen plan and what happens after signup, follows the host brand's colour, and shows the "or with email" divider only below another sign-in method.
- Signups that start on timetrack.dk are counted in Umami when statistics are allowed there. A stored refusal, Do Not Track and Global Privacy Control still win. See `docs/telemetry.md`.
- timetrack.dk on phones: signup button in the header, a shorter cookie banner that leaves the main button visible, and a shorter `/features` page.
- Comparison pages on timetrack.dk: dated, sourced and rechecked, with an answer to when the other product fits better.
- timewren.com: the same facts about the Free plan, trial and Cloud price on every page.

### Fixed

- The amount on a new invoice stays empty until you select time entries. Before, it was filled in with the total of all unbilled time, although none of it was added to the invoice. An amount you type yourself is kept, also when the list of time entries is reloaded. The total below the list is now labelled as unbilled time until you select entries, and the help page describes the new flow.
- A paused timer stays paused when the save dialog is closed, also after "Stop at" in the idle dialog, and its entry ends at the pause, also when it was paused on another device, by the server or offline (#1535).

### Fixed

- MCP clients can connect with OAuth on the website's address (`https://timetrack.dk/api/v1/mcp`) as well as the app's. The metadata named the app's address on both, which clients reject.
- Mail sync keeps running when the AI model fails while matching a sender to a client; the mail is handled without a match.
- The AI log records the model that answered, the number of tokens and the organization, instead of a fixed model name.
- An unknown `/api/v1` path answers with a JSON 404 instead of the HTML page.
- Mail sync no longer drops ordinary mails that contain words like "system:" or "user:" in a sentence. A mail from an unknown sender that looks like an instruction to the AI now becomes a task without any AI processing, instead of being skipped.
- AI matching of a sender to a client sends each client's company name and email domain under a short key, not the client's id and full address.
- Timer: every stop now gets its own id from the server. A late confirm or cancel from one tab can no longer end or resume a stop made in another tab, the extension or the desktop app.
- Inactivity and win-back mails count only time that can be invoiced: no prepaid, non-billable or example time.
- The onboarding mail about tracked time without an invoice goes only to new users with at least one hour that can be invoiced. Users with only prepaid, non-billable or example time no longer get it, and may get the mail about prepaid cards instead.
- Subscription actions that are not possible (no active subscription, the plan is already active, too few seats) answer with a normal error instead of a server error.
- The link for managing a Google Play subscription opens the Android app the purchase was made in. When the app is not known, it opens Google Play's list of all your subscriptions (migration 0188).
- API and MCP discovery documents use the brand and address of the site they are served from. timewren.com no longer advertises MCP OAuth, which it does not support yet; use an API key there.
- The MCP server accepts API keys and OAuth tokens only on the site the account belongs to, as the REST API already did.
- A payment notice from Billy or Dinero now marks the right invoice as paid when several users are connected to the same accounting account, or when the connected user belongs to more than one organisation. Before, the invoice could stay unpaid until the next sync.
- Google Calendar events that were more than 90 days ahead when the calendar was connected now appear: the sync reads the whole time window again once a week.
- Dialogs keep focus while you type; before, some lost everything after the first character.
- The timer's dialogs (quick start, new template, add time, recent tasks) are always drawn above the page, and keep focus while the timer runs.
- Calendar, week view: the hour labels line up with the grid, so a click beside 10:00 starts an entry at 10:00.
- Calendar, week view: the weekday headers are dark in dark mode.
- Signup links on timetrack.dk go straight to the app host and keep click ids and UTM values.
- The pricing page on timetrack.dk mentions the Android app.

### Security

- The two-factor code is no longer stored in the email log.
- API keys are revoked when a member leaves an organization, as they already were when an admin removes the member.
- Error text is cleaned before it reaches the console, the cron run log or an error report: query values are removed and email addresses are masked.
- The limit of 120 writes per minute per browser extension token now covers every change made with the token, including stopping a timer and editing or deleting time entries. Above the limit the API answers 429; try again later.

## [0.40.2] - 2026-12-22

### Changed

- CI: the first-load JS budgets for the marketing front pages now follow the size measured after the catalog fix (production 265 KB gzip on timetrack.dk, 228 KB on timewren.com): 320 KB for TimeTrack, 280 KB for TimeWren and 90 KB per chunk, down from 420, 390 and 120 KB (#1293).

### Fixed

- The calendar's previous and next arrows have accessible names, and the shown day or week is announced when it changes (#1403).

### Security

- Extension and manual API tokens (those without a refresh token) expire after 90 days without use; every successful call extends them, and tokens from before this change count from their last use or creation. Settings → Integrations shows when each token expires. Every extension procedure, writes included, now accepts the token in `Authorization: Bearer`, the browser extension no longer puts it in the URL, and Sentry masks tokens that older clients still send in query strings (#1303).
- The IMAP host of an email integration is checked when the connection is made, not only when it is saved, so a DNS change cannot point the mailbox sync at an internal address. The protocol range 192.0.0.0/24 is blocked as internal (#1304).

## [0.40.1] - 2026-12-21

### Added

- Website: timetrack.dk pricing page: a full comparison of what each plan includes, built from the plan limits in code, and the chosen plan follows the signup (#1464).
- Website: TimeWren on timewren.com: the European, open-source positioning on the front page ("The European alternative to Toggl, Clockify and Harvest"), structured data, share images and its own cookie page (#1467).
- Website: TimeWren: use-case, feature and alternatives pages (Toggl, Clockify, Harvest, Kimai, solidtime) and `/european-alternative`, in English and German (#1473).
- Website: TimeWren: nine more alternatives pages with Cloud trial links (#1481).
- Website: TimeWren: a guide section with seven guides (#1474), and more guides on freelance billing, retainers, prepaid hours and GDPR (#1482).
- Website: TimeWren: free calculators for work hours, hourly rate, hourly wage, overtime and billable hours, plus a timesheet template; TimeTrack and TimeWren share the calculation code (#1480).
- Website: Umami events for GitHub clicks, install-command copies, docs searches and the source of a TimeWren signup (#1467).

### Changed

- Umami runs without cookie consent on timetrack.dk and timewren.com: it sets no cookies and stores no personal data. It still respects Do Not Track, Global Privacy Control and the statistics switch. Google Ads keeps Consent Mode denied until marketing consent (#1466).
- Calculator pages answer the query in the search result and lead to signup; the signup records which calculator it came from (#1463).
- Landing pages keep gclid and UTM parameters through to signup, and `cta_signup_click` carries the landing page and traffic source (#1465).
- Error reports go to Mahope's self-hosted Fejlspor in the EU instead of Sentry (build secret `NEXT_PUBLIC_SENTRY_DSN`).

### Removed

- The last Plausible references in tests (#1479).

## [0.40.0] - 2026-12-18

### Added

- New accounts start a first timer from Home, optionally on an example client and project. Example time is kept out of invoices, exports, prepaid packages and activation counts, and Stop discards it on every device (#1459).
- Day two: the end-of-day summary is on for new accounts with a verified address for their first 14 days, a reminder arrives 20 to 24 hours after signup when no time is tracked yet, and Home suggests the apps or the browser extension until time is tracked on two days (#1457).
- Signup protection: optional Cloudflare Turnstile on browser password signup and magic links (`TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`), and shared hourly signup limits per IP and per /24 network. The admin view shows activation and return activity for every signup (#1458).
- TimeLog import handles legacy exports, and a weekly Friday reminder (on for new accounts, opt-out in notification settings) asks for missing time (#1461).
- Umami analytics on timetrack.dk and timewren.com only, with signup and CTA events; Plausible is removed (#1449).
- The calculators explain minutes and hundredths in the search result and FAQ (#1450).
- The Android apps link to their Google Play listings on the download, app and marketing pages (#1445).
- TimeWren Cloud: three days before a Stripe trial charges the card, the organization's owner (or the admin who started the trial, while still an admin) gets a notice with the amount in EUR (from Stripe's preview of the first invoice), the date and a link to the subscription page. Sent on `customer.subscription.trial_will_end`, decided on the fresh subscription: no mail when the trial is already over or paid, when the subscription is cancelled on or before the trial end, or when there is nothing to charge. One mail per trial per organization (Resend idempotency key and `sent_emails`). The Stripe webhook endpoint must subscribe to `customer.subscription.trial_will_end`.
- When a trial expires and the account drops to Free, the organisation's current owner gets one mail: what changes on Free (3 users, 3 active clients), every member who is paused, and one button to choose a plan. It uses the shared mail layout, the account's brand and language, and has a plain-text version. This also covers a TimeWren Cloud trial that was cancelled in Stripe, but not time-limited manual access set by an admin. The mail is queued in the same transaction as the downgrade and retried by the nightly run for 7 days if the mail provider is down or not configured. It is not sent if the owner has bought a plan in the meantime, it goes only to a current owner (an organisation without one gets no member list), and the plan, the owner and earlier sends are checked again in the same update that hands the mail to the provider, so a purchase or an ownership transfer during the run stops it. A run that died before the send is picked up again; a send with an unknown outcome is retried once with the same idempotency key and otherwise given up, so it never arrives twice. The in-app trial wall is unchanged (#1290).
- TimeWren Cloud yearly billing: a year costs 10 months (2 months free). Checkout takes `interval: "year"`, the subscription page and the onboarding plan step get a monthly/yearly switch, and the customer portal lets paying customers switch between monthly and yearly prices. Turned on by four Stripe price IDs in the environment (`STRIPE_TIMEWREN_<TIER>_YEARLY_PRICE_ID`); each yearly price is checked against 10 times the monthly price before checkout. Without them nothing changes. Each yearly price ID is matched on its own, so existing yearly subscriptions keep the right plan when sales are turned off by removing one ID.
- TimeWren pricing page: a button per plan to `/register?plan=<tier>` (and `&interval=year` when yearly is picked), a line about the 14-day trial on Solo, Team and Business, and a FAQ (trial, cancelling, VAT and VAT number, moving between self-hosted and Cloud, and yearly billing when it is on) with FAQPage JSON-LD.
- Cancellation asks why (#1292). On TimeTrack the cancel dialog now has a reason step (one choice plus optional free text) and an offer step before the final confirmation: it explains that the account continues on Free with all data, and offers a 1 or 2 month pause. On TimeWren the Stripe customer portal asks for the reason, and the webhook stores it from `cancellation_details`. Both brands store the reason in `subscriptions` (an enum plus free text). The free text is never logged and never sent to Discord.
- Pause request (#1292): an active, paid subscription can ask for a 1 or 2 month pause, on TimeTrack in the cancel dialog and on TimeWren on the subscription page. Nothing changes with Alunta or Stripe: the request sets a flag on the subscription, mails the admin (`FEEDBACK_TO_EMAIL`) and sends the customer a branded receipt (HTML and plain text, at most one per 30 days). The admin sets up the pause by hand.
- The weekly admin digest shows the week's cancellations per reason, the customers' own words, and pause requests (#1292). A cancellation without a reason (older app versions, Stripe Dashboard) still counts, as "other". Reactivating clears the stored reason, so a customer who cancels and reactivates in the same week is not counted, and a later cancellation counts again.

### Changed

- Unconfirmed accounts get the welcome mail after verifying their address, not at signup (#1452).
- Calmer app UI: sentence-case labels, one icon stroke width inside the app, calmer running-timer motion (#1446).
- Web errors carry the release and brand, and CI can upload private source maps to Fejlspor (#1448).
- Runtime dependencies updated (Next.js 16.5, tRPC 11.36, next-intl 4.17, Sentry SDK 11.26 and more), plus extension, TipTap, video and development patches (#1460, #1444, #1442, #1412, #1439).
- CI: the full build now fails when the marketing front pages go over their first-load JS budget or load a chunk with the app's catalog texts (`npm run check:first-load`), and a unit test fails when a client import on the marketing pages reaches the text catalogs (`npm run check:client-graph`, #1293).
- The trial-ending mail now has a plain-text part.
- TimeWren Cloud: the payment-failed and cancellation mails now go to the organization's owner when the admin who started checkout is no longer an owner or admin there. Their buttons, like the trial notice's, open the subscription page in that organization (`?org=`), switching the active organization first, so they never show another organization's subscription. If the switch fails (no longer a member, or the switch is refused), the page shows an error instead of the active organization's subscription or portal. The page stays bound to that organization: `?org=` remains in the address, and if the session later moves to another organization (for example in another tab), the page shows the error instead of switching back. TimeWren checkout and the Stripe portal carry the organization the page showed, and the server refuses them when the active organization has changed since.
- Subscriptions on a yearly Stripe price are stored with `billingCycle: "yearly"` and their tier is read from the yearly price ID, also after a plan switch in the portal.
- An existing TimeWren portal configuration found by `brand=timewren` metadata gets the cancellation reason options on first use. A configuration set in `STRIPE_TIMEWREN_PORTAL_CONFIGURATION` is not touched and must enable the reason itself.

### Database

- `0172_signup_reminders`, `0173_desktop_tombstone_client`, `0174_friday_reminder`, `0175_timer_reader_liveness` and `0176_activation_milestones`: additive columns and one unique index. Nothing is dropped or renamed.
- `0172_subscription_cancellation_reason`: five additive, nullable columns on `subscriptions` (`cancellation_reason`, `cancellation_feedback`, `cancellation_reason_at`, `pause_requested_at`, `pause_requested_months`).

### Fixed

- Desktop sync applies the same module and client permissions as the web, in full and incremental sync, and deletions are scoped by organisation and client (#1453).
- Export links only work for the membership that requested them, and JSON and CSV exports stream (#1454).
- Patched `ws`, archive and range dependencies (#1447).
- The marketing front pages no longer load the app's text catalogs. One chunk with every language's server and report texts (813 KB, 268 KB gzip) came along through `config.ts` importing the plan caps from `billing/plan-gate.ts`; the caps now live in the import-free `billing/plan-caps.ts`. In production timetrack.dk loaded 543 KB gzip first-load JS and timewren.com 513 KB; on a reduced Turbopack build with only these pages the TimeTrack front page went from 367 KB to 261 KB gzip, the TimeWren front page from 331 KB to 224 KB. The team price calculator on `/team-prisberegner` and the Ads landing pages had the same chain (#1293).
- With auto-pause enabled, the server pauses abandoned timers at their last sign of activity and preserves the session. Mobile runs get at least 16 hours of silence to allow for locked phones.
- Stability monitoring warns once per missed timer pause. Outdated client warnings repeat only for new versions or more affected users.

## [0.39.1] - 2026-12-05

### Fixed

- In-app purchases from a second Android app were rejected: the server read one Play package name, so the new TimeTrack Android app (`dk.mahoje.timetrack`, same subscription ids as the original `dk.timetrack.app`) could not buy anything. A purchase is now looked up against every package in the new `GOOGLE_PLAY_PACKAGE_NAMES` list (comma separated) and acknowledged on the package it was found in, and the Play notification webhook accepts every package on the list and ignores any other. `storeBilling.verifyGoogle` takes an optional `packageName` and rejects one that is not on the list. `GOOGLE_PLAY_PACKAGE_NAME` still works, and with neither variable set only `dk.timetrack.app` is accepted, as before.

## [0.39.0] - 2026-12-01

### Breaking

- The REST API (`/api/v1`) and the MCP endpoint with an API key now follow the account's subscription and modules. Every call needs the Public API module (`public_api`) to be enabled for the key's organization, otherwise it returns `403` with `MODULE_DISABLED` (MCP: `403` for the whole request). Writes (`POST`, `PUT`, `PATCH`, `DELETE`, including mark-paid, invoice lines, webhooks and `from-time-entries` with `dryRun`) need an active subscription by the same rule as the app, otherwise they return `402` with `SUBSCRIPTION_REQUIRED` (MCP: write tools return `Subscription required`). Reads keep working after a trial or subscription has expired. Before, switching the module off only hid the API-keys page, and an expired account could still write through an API key wherever the underlying operation did not check the subscription itself, for example the timer (`POST`/`DELETE /timer`) and batch import (`POST /time-entries/batch`); those now return `402` too. Other writes used to fail with a `403 FORBIDDEN` and now return `402 SUBSCRIPTION_REQUIRED`. The OpenAPI document lists the new `402` and `403` responses.

### Migration

- If an API or MCP client gets `403` with `MODULE_DISABLED` after the upgrade, an owner or admin of the organization turns the Public API module on.
- `402` with `SUBSCRIPTION_REQUIRED` means that the account has no active subscription. Clients that handled the earlier `403 FORBIDDEN` on writes should handle `402` too.

### Added

- Activity types for every account, not only with the enterprise module: define recurring task types such as bookkeeping, payroll or VAT once under **Settings → Activity types** and pick one when tracking time for any client, on the timer (the top bar next to the project on wide screens, otherwise under "More", and the timer widget), the save dialog after stopping, the quick entry, the new entry page and the edit dialog. A neutral starter set is one click away, the last activity used on a project is preselected, and the time list shows, filters and groups by activity. A project can limit which activity types are allowed, and the server rejects one the project does not allow. Owners and admins manage the list; members pick from it. The public API accepts `activityTypeId` on `POST` and `PATCH /api/v1/time-entries`, and the MCP server has `list_activity_types` and `activityTypeId` on `create_time_entry` and `update_time_entry` (#1418).
- The TimeTrack integrations page (`/integrations`) has a section for partner integrations that other companies build and maintain on the public API. The first is Logi AI by LogicNodes ApS.

### Fixed

- The payment history under Settings → Subscription shows the invoice number and a PDF download again, and names credit notes and credited invoices. Alunta now sends the number as `number` and no PDF link, so the app reads the new field and fetches the PDF through a new `subscription.getInvoicePdf` procedure, which only returns the account's own invoices.

### Security

- `minimatch` is updated to 11.0.10 for CVE-2026-140008 (quadratic-time pattern matching).

## [0.38.0] - 2026-11-29

### Breaking

- AI features in an organisation are off after upgrading until an owner or admin ticks "AI may process the organisation's data" under Settings → AI, also where members already had their own AI key: until then, users with their own key lose AI in inbound mail, IMAP sync and calendar suggestions. See Security below.
- The Docker image and CI run on Node.js 26 LTS (supported until April 2029). Building from source needs Node.js 26 or newer.
- The image no longer contains `npm`, `npx`, `yarn` or `corepack`. Use `node` for one-off commands in the container.

### Added

- Admin analytics, retention, growth and finance have a brand filter (TimeTrack, TimeWren or both), kept in the URL as `?brand=`. It appears on instances that serve several brands (`MULTIBRAND_ENABLED=1`), and every admin metric procedure accepts the `brand` input. The traffic tab reads the chosen brand's Plausible site (`plausibleSiteId` in `BRANDS_CONFIG`, which needs only `PLAUSIBLE_API_KEY` besides, not `PLAUSIBLE_SITE_ID`) and says so when a brand has none, instead of showing the instance site under the wrong brand. The dashboard's "Today" section counts and lists subscriptions by the brand they bill under (the workspace brand, else the owner's), the same rule as finance.
- Support staff can see the primary workspace’s subscription provider, organization memberships, desktop sync times and recent tickets from the admin user page. They also see how many stability findings are open and the highest severity; platform admins see the findings themselves.
- Administrators can review domain bans and lift them from Compliance → Security.
- Timesheet autopilot: **Time → Today's suggestions** proposes the day's entries from your synced calendars, each with its source, a confidence score and a one-line reason. Accept, edit or dismiss each one; accepted suggestions are saved like a manual entry, so prepaid packages, rates and locks apply. Only meetings that have ended are suggested. Automatic logging above a confidence threshold is off by default and set per user under Settings → AI; it runs on the server when the review opens and every evening at 21:00 (new cron job `timesheet-autopilot`) for today and yesterday in every organisation the user belongs to. Older days in the review only show suggestions, which are logged when you accept them, and the server refuses automatic logging for them. Automatically logged entries have the source `autopilot`, so reports and the audit can tell them from manual entries. One run per user at a time (when another run holds the lock, the review and the evening run try again a little later); it never logs two overlapping suggestions or a suggestion that overlaps time already logged (an entry with a start time but no end time covers its start plus its hours), and skips a suggestion when the day already has an entry without a start time on the same project or client. As a prototype, the review can also take browser history from a file you pick (Google Takeout `BrowserHistory.json`); the file is read in the browser, not stored, and its suggestions are never logged automatically. The day's suggestions are fetched with a POST request, so a long history does not hit the URL length limit.
- AI for the organisation: owners and admins choose a provider and model for the whole organisation under Settings → AI: OpenAI, Anthropic, Mistral (EU) or a local or OpenAI-compatible server such as Ollama. Members can also pick Mistral or a local Ollama for their own key.
- Self-hosting with local AI only: `docker-compose.ollama.yml` runs Ollama next to the app, and `AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY`, `AI_SYSTEM_FOR_ALL`, `AI_SYSTEM_ONLY` and `AI_ALLOW_PRIVATE_URLS` configure the server's AI. `AI_SYSTEM_ONLY=true` ignores keys saved on organisations and users, so nothing reaches a cloud provider. See the new Configuration → AI documentation page.
- Admin Monitoring shows current cron, email, billing, stability and Electric status, with the most severe signal setting the overall status. Mail turns amber from 3 bounces that are also more than 5 % of the mail sent in 24 hours; desktop sync is shown as information only.
- Admin Settings can send a test message to the signed-in administrator, show the latest TimeWren release with an opt-out (self-hosted TimeWren only; a failed lookup is retried after an hour), and display the last successful backup when a timestamp marker is configured. Changing the release check and sending a test mail are recorded in the admin activity log.
- E-invoice download: an issued invoice can be downloaded as Peppol BIS Billing 3.0 or OIOUBL 2.1 XML from the invoice page. The XML has the same lines, VAT and total as the PDF and passes the official validators (UBL 2.1 XSD, CEN EN 16931 and Peppol BIS 3 schematrons, the OIOUBL schematron). Nothing is sent; when details are missing, the app says which. See [docs/integrations/einvoice.md](docs/integrations/einvoice.md).
- Clients have e-invoice fields: GLN (EAN number), Peppol ID, the client's reference and a VAT setting (standard, reverse charge for EU businesses, or no VAT for supplies outside the EU). Reverse charge and export put 0 % VAT and a note on the PDF too.
- Company settings have an optional Peppol ID, for sellers whose Peppol address is not their CVR number. Migration `0170` adds the nullable columns `clients.gln`, `clients.peppol_id`, `clients.buyer_reference`, `clients.vat_treatment`, `company_profiles.peppol_id` and `invoices.vat_treatment`; existing clients and invoices keep standard VAT.
- Invoices keep their own VAT treatment (`invoices.vat_treatment`): copied from the client at creation (also for imported, recurring and klippekort renewal invoices) and followed while the invoice is a draft, also when two client updates race, so an issued invoice and its credit note never change amount when the client's VAT setting changes. Sending by mail through Billy or Dinero is refused for invoices with reverse charge or export, since those systems would add VAT the user did not confirm.
- MCP Apps (`io.modelcontextprotocol/ui`) on the MCP server: two new tools, `week_timesheet` (`time:read`) and `klippekort_status` (`prepaid:read`), render an interactive week timesheet and klippekort gauges in clients that support MCP Apps, such as Claude and ChatGPT. Editing an entry in the timesheet goes through `update_time_entry` with the same scope checks, and the klippekort view can ask the assistant for an invoice preview. The views follow the instance's brand name and colours and the client's language and theme. Other clients get a text summary. See the MCP server docs.
- `CRON_LOG_RETENTION_DAYS` (default 90, at least 62) sets how long cron run history is kept. The daily `webhook-cleanup` job deletes older rows from `cron_job_logs`.

### Changed

- Admin user search accepts exact email addresses and user IDs, ignoring case.
- The Docker image is about 400 MB instead of 2 GB (an estimated 131 MB instead of 516 MB to download): it no longer carries the full production `node_modules`, only the Next.js standalone output and the migration script as one bundled JavaScript file. `docker compose pull`, upgrades and rollbacks download far less. Compose files, the Helm chart and environment variables are unchanged.
- The web app builds with React Compiler in annotation mode. Hjem, Overblik and the Time page are compiled and render 12 to 26% fewer components per interaction. Build time is unchanged. `REACT_COMPILER=infer|off` (also a Docker build argument) changes the mode. Measurements and the recommendation for `infer` are in `docs/performance/2026-11-28-react-compiler.md`.
- The timer bar's buttons, kanban cards moved with Alt+arrow keys or "Skift status", and the calendar's day and week switch now animate with View Transitions. Nothing moves when the system asks for reduced motion.
- The calendar fetches the neighbouring day or week ahead of time when you point at or focus an arrow, so switching usually skips the loading spinner.
- Pull request builds reuse Turbopack's build cache on the warm build runner, with a cache key per build profile, OS, Node, Next.js version, lockfile, build config and `NEXT_PUBLIC_*` values. A cached build of the same commit compiled in 27 s instead of 7.3 min and gave the same route manifests; `next-build-cache-verify.yml` repeats that check on demand. A failed cache copy only warns and builds cold (#1361).
- The browser extension builds with Vite 8 and TypeScript 7, like the web app, without the `rollup` override; CI also checks the Chrome and Firefox build output (#1361).
- `npm run lint:promises` runs Oxlint's type-aware `no-floating-promises` and `no-misused-promises` rules next to Biome, in CI and in `npm run check`. Existing client findings are baselined, server code has none (#1361).
- The admin panel has one definition of sign-up and activation (`src/lib/admin/metric-definitions.ts`, recorded in `docs/admin-panel-review.md`). A sign-up is a new user row counted by Copenhagen day; a user is activated by a time entry within 7 days of signing up, and with test accounts left out, entries in test workspaces do not count on any page. The dashboard's activation rate is measured on a closed cohort (sign-ups from 37 to 7 days ago, all of whom have had their 7 days), sign-up counts on every page treat a NULL `is_demo` as a real user, the onboarding funnel's time step is now "Activated (time within 7 days)", attribution counts from Copenhagen midnight, and retention cohorts count the same population as the other pages. Staff accounts (admin and supporter) are not customers: they never count as sign-ups, in activation or in retention cohorts, while usage and revenue metrics (GMV, revenue trends, feature usage, engagement) still include their own work. The help texts say that the funnel's "Activated" step is all-time, while the dashboard rate is measured on the closed cohort.
- All AI features now go through one provider-neutral layer built on the Vercel AI SDK instead of calling the `openai` SDK directly. The AI log records the model that was actually used, and missing AI consent or setup is shown in the user's language. `AI_ENGINE=openai-legacy` switches OpenAI-compatible providers back to the old client.
- The TimeWren Docker image sets `APP_VERSION` to the release version plus the short commit (`1.4.0-3f2a9c1`) instead of the full commit SHA, so Admin Settings can compare it with the latest release.
- The instance `/download` page offers the signed TimeWren Android APK, with a note that the app can connect to this server, while Google Play is not live (#1352).
- The admin cron overview reads only the retention window through a new `(job_name, started_at)` index (migration `0166_cron_job_logs_job_started_idx`, additive) instead of grouping all cron history on every 30-second refresh. A job with no run in that window shows "No run in N days" instead of "Never run", since older runs are no longer kept.
- Mail health and the admin user timeline use new indexes on `sent_emails.sent_at` and `admin_activity_logs (target_user_id, created_at)` (migration `0167_admin_health_indexes`, additive).
- The admin user list counts clients, projects and time entries only for the users on the page, instead of grouping those tables in full on every load.
- The admin user list loads the health badges for the whole page in one request instead of one request (about nine queries) per row. Scores are unchanged.
- Admin finance reads only the subscription columns it needs (no store purchase tokens or provider ids) and runs the subscription query once per request instead of once per finance panel.
- Admin analytics: sign-up retention cohorts come from one query instead of up to 21 and no longer count demo accounts. Cohort retention reads only the cohort users' time entries.
- Share cron overview, run logs and email delivery queries between admin pages. Supporters retain aggregate system health.
- Document every cron route with its schedule, owning area and purpose.
- Admin broadcasts and roadmap pages read their text from the `da`/`en` message catalogs instead of hard-coded Danish (other admin pages follow, see #1377).

### Fixed

- Building the image from source type-checks again: the performance test config is kept out of the Docker build context like the e2e config (#1409).
- Admin MRR values TimeWren Cloud's Stripe subscriptions with the EUR price list instead of the DKK price book. Finance shows MRR per currency (`mrrByCurrency` in `getFinanceOverview` and `getMrrHistory`), and totals stay in DKK with EUR converted at the fixed ERM II central rate 7.46038. Store purchases use the store product currency.
- The admin dashboard's "Today" section and per-brand table load again; the 7-day sign-up count passed a raw date to PostgreSQL, which the driver rejected.
- Admin feature usage, feature adoption, active users (DAU/WAU/MAU), engagement and retention cohorts no longer count seeded demo users, so they agree with the other metrics on the same page. All of them use one shared filter (`excludeDemoAndTestUsers`).
- Support replies and bulk mail fill template variables for each recipient and reject unknown variables before sending. Only braced names such as `{name}` or `{first.name}` count as variables; braced JSON and code in free text are sent as written. Bulk mail rejects subjects that become blank after substitution and records transport errors as failures.
- The invoice PDF, send and e-invoice routes check the per-member client access like the invoice page, so a member restricted to some clients cannot fetch another client's invoice by id.
- Invoice VAT and totals are rounded to whole øre with one shared rule on the PDF, in the send review and in the e-invoice. The rule rounds the decimal value, so half an øre always rounds up (906.25 kr. at 0.24 % gives 2.18 kr. VAT, as before).
- A credit note uses the template of the invoice it credits, so an invoice on a 0 % template is no longer credited with the default template's 25 %.
- A Peppol ID is refused when it fails the check digit the Peppol validator requires (Norwegian, Swedish and Belgian organisation numbers, Australian ABN), instead of giving XML the receiving side rejects.
- The e-invoice menu returns keyboard focus to its button after a format is chosen.
- A seller's own VAT number is checked against the national Peppol rules: a Norwegian number gets its MVA suffix, and a Swedish number without the 12 digits, a Greek or Icelandic seller, or an Italian seller without a full address gets a clear message instead of XML the receiving side rejects. A Peppol ID written as 0184:DK12345678 is accepted.
- Support impersonation ("Log in as user") is audited by the server: the start (with the reason, which is now required by the server), the stop and the expiry are written to the admin audit log, and actions logged while an admin is logged in as a user record the admin's id as `impersonatedBy`. Before, only the start was logged, from the browser. The end is logged in the same transaction as the session's deletion, and the start right after the session is created, before its cookie is set (the session is removed again if the write fails), so a failed write blocks the change instead of leaving it unlogged, and the log never records a change that did not happen; this also covers Better Auth endpoints such as accepting an invitation, and a user revoking the support session from their security settings. A revoke while the start is being logged waits for it, so the log never shows an end before its start, and a session that was revoked before its start was logged gives the admin an error instead of a dead session; a support session whose start was never logged leaves no end row either. Stop no longer fails, leaving the admin with a dead support session, when Better Auth's own redundant delete of the already ended session would fail.
- Supporters no longer see data in the admin panel that they are denied elsewhere: ⌘K search shows only the domain of a user's email address (also when the user's name is the address), and the user timeline and the audit log mask email addresses in action details (such as `targetEmail`) and in user names, and leave out IP addresses. The mail log already showed supporters only the recipient's domain. Admins see everything as before.
- Discord webhooks (admin alerts and personal notifications) must be `https://discord.com/api/webhooks/…` or the same on `discordapp.com`; other hosts are rejected when saving, testing and sending. The admin settings page no longer receives the stored webhook URL, only whether one is configured and a masked value, and the URL is only sent when you type a new one.
- The stability page in the admin panel shows a short user id with a link to the user page instead of the user's name or email address.
- The desktop waitlist CSV export in the admin panel escapes commas, quotes and line breaks and neutralizes spreadsheet formulas, like the other CSV exports.
- New installations (and TimeWren instances) created from the schema bootstrap had no indexes on `session.userId` and `session.token`. Migration `0168_session_indexes` adds them where they are missing; existing databases already have them, so it changes nothing there.
- The admin cohort retention page (`/admin/analytics/retention`) failed with a database error on every load. It loads again, and cohort sizes and percentages now count the whole cohort instead of only the users active in the first row's month.
- Local screenshot capture passes the TimeTrack Cloud isolation check on hosts that resolve localhost to IPv6 first, including when Node.js uses an environment-configured HTTP proxy. Each check request times out after two minutes if a route stalls.
- Email forwarding rule changes use the shared admin audit logger.

### Security

- No text is sent to an AI model for an organisation until an owner or admin allows it under Settings → AI ("AI may process the organisation's data"). This also covers members' personal keys and the server's AI. Consent is never turned on by the migration, is checked on every call (revoking it applies at once on every instance), and only the active organisation's calendar, tasks, projects and clients are sent. Mail sync matches customers and asks AI under the organisation the task lands in (the thread's task for replies).
- Custom AI endpoints are checked against the SSRF rules on every request, the connection itself refuses internal addresses (so a changed DNS answer cannot reach an internal service), redirects are refused, a provider without a key no longer falls back to the server's `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, and an invalid HTTP response from a custom endpoint fails that request instead of crashing the server process.
- Changing the organisation's AI provider or base URL drops the saved API key: the change needs a new key in the same save (a local server can clear it), so an admin cannot send the owner's saved key to another server.
- The morning AI suggestions (`ai-suggestions`) only send tasks from the organisation whose consent applies; a user without an organisation only gets their own tasks without an organisation, never tasks from an organisation they have left.
- The SSRF check also refuses NAT64 (`64:ff9b::/96` to an internal IPv4 and `64:ff9b:1::/48`), 6to4 (`2002::/16`) and IPv4-compatible IPv6 addresses to internal IPv4, IPv6 multicast, `198.18.0.0/15` and `224.0.0.0/4` and above. A host name that merely starts with `fc` or `fd` is no longer mistaken for a unique-local IPv6 address. Responses from custom AI endpoints are capped at 10 MB.
- A mail that arrives within ten minutes of a similar mail is merged into the earlier task only when that task belongs to the organisation whose AI consent the mail was processed under, so mail text read by one organisation's model never lands in another organisation's task.

### Migration

- `0171_timesheet_autopilot` adds the `organization_ai_settings` and `time_suggestion_decisions` tables and a nullable `user.timesheet_autopilot_threshold` column. It is additive and runs on start. To keep AI working, an owner or admin of each organisation ticks the consent box under Settings → AI after the upgrade. Self-hosters running their own cron container get the new `timesheet-autopilot` job from `cron/entrypoint.sh` and the Helm chart.
- Self-hosted with the prebuilt image: nothing to do. Building from source: install Node.js 26 or newer first. Scripts that ran `npm`, `npx`, `yarn` or `corepack` inside the container must call `node` directly. Migrations `0166`-`0168` (indexes) and `0170` (e-invoice columns) are additive and run on start.

## [0.37.5] - 2026-11-28

### Changed

- The TimeWren download page offers the Android app as a signed APK until it is on Google Play, and says that every app can connect to TimeWren Cloud or your own server.

### Fixed

- Legacy `TIMEWREN_INDEXABLE` values can no longer mark TimeWren's public marketing pages or HTML documentation as `noindex`. Private app routes and duplicate representations such as Markdown and `llms.txt` remain `noindex`.
- Manual deductions can overdraw prepaid packages that allow it. For block and invoice policies, the dialog accounts for clip rounding when showing and enforcing the maximum deduction.
- Report group labels for entries without a client, project, task, prepaid package, employee or tag follow the report language. Scheduled CSV, XLSX and PDF attachments use the owner’s language.
- Desktop sync returns `PREPAID_DEDUCTION_FAILED` for refused deductions from prepaid packages.
- The "timer has been running for a long time" reminder only appears once the server has confirmed the running timer after a reload or tab focus, so a stale tab from yesterday no longer warns about a timer that just started.
- Stopping a timer in the web app, or cancelling its save dialog, no longer affects a timer started on another device in the meantime. The time is saved to the timer you stopped, with its own project and description, also when you stopped it offline.

## [0.37.4] - 2026-11-25

### Added

- Bulk actions on Time: move selected entries to a project, remove them from their projects (the time stays on the client, and klippekort deductions are reconciled), or link up to 200 entries of one client to an active klippekort with the same balance and overdraft rules as on the card.
- The client page shows hours used in a chosen period (this month, last month, this year, last year or custom), in total and per project, including time without a project. The totals use the same scope and rounding as the reports, and report totals link to the matching time entries.
- Reports can be grouped per klippekort. Time can sit on a project and be deducted from a card at the same time, so the card totals can differ from the project totals. Time without a card is grouped under "Uden klippekort".

### Changed

- The overdraft policy (block, allow or invoice) and the overdraft rate can be changed on an existing klippekort, not only when it is created.

### Fixed

- A klippekort that allows overdraft (allow or invoice) can be chosen at zero balance in every picker in the web app and the browser extension. Automatic choice still prefers a card with balance left.
- A deduction that is an exact number of clips is no longer charged 0.01 h too much because of float rounding (for example six 24-minute clips were drawn as 2.41 h instead of 2.40 h), and an entry stored in hundredths of an hour costs the clips it actually covers (40 minutes, stored as 0.67 h, is two 20-minute clips, not three). The timer, save and quick-entry pickers show the same rounding as the server.
- The dialog for linking time to a klippekort says how much time the card can cover in one entry, using the same per-entry rounding as the server, and why an entry is blocked. Project budgets (total and monthly) are explained in text, not only by colour.
- Every refused klippekort deduction carries the language-neutral error code `PREPAID_DEDUCTION_FAILED`, so the browser extension saves the time without the card in every language instead of rejecting the stop.

## [0.37.3] - 2026-11-23

### Added

- Google Calendar per brand: TimeWren accounts connect Google Calendar through TimeWren's own OAuth client, and each connection remembers which brand's client issued its tokens, so refresh, sync and webhooks use the same client.
- Outlook calendar through Microsoft Graph, shown only when the Microsoft client is configured.

### Changed

- Disconnecting Google Calendar or deleting the account revokes the Google grant only when no other connection (any user, any brand) uses the same Google account. Otherwise the connection is removed locally only, so one user's disconnect cannot break another user's calendar sync. Revocation runs after the local delete is committed, and logs only a status code and a fixed reason.
- Reconnecting within seconds of a disconnect may need a second reconnect, because Google applies a revocation with a delay.

### Database

- `0164_calendar_oauth_brand` and `0165_calendar_provider_account_sub`: two additive, re-runnable columns on `calendar_connections`.

## [0.37.2] - 2026-11-23

### Changed

- Sending an invoice by mail through Billy or Dinero checks the confirmed invoice on the server (number, total incl. VAT, currency, line count and recipient) and runs one send at a time per invoice, so a double click or a retry cannot mail the customer twice. When the provider's answer is unclear (timeout or server error), further sends are blocked until the user marks whether the provider sent it. The send dialog shows the line count.
- The invoice sync only removes a link on a 404 when the invoice was exported to the same accounting account, and releases drafts that were deleted in Billy or Dinero so they can be exported again.

### Fixed

- Time entries saved from a timer get a start time that matches their hours (start = end minus hours) when the timer was resumed or had time added. Before, the entry kept the last resume time as its start, so it showed at the wrong time in reports and the timeline, and the stability watch flagged it. Manual, API and import entries are not changed.
- `updated_at` on time entries is set on every update, so desktop sync and conflict checks see edits made by billing, prepaid packages, approvals and quick edits.
- Umami tool events work behind the same-origin Cloud proxy.
- The synthetic checks keep running when the runner's package sources or network hiccup, and only fail when production does.

### Security

- Dependency updates: tiptap patch releases (web) and Sentry, TanStack Query, zustand and Tailwind patch releases (browser extension).

## [0.37.1] - 2026-11-22

### Changed

- "I am VAT registered" turns on by itself when a Danish company enters a full CVR number, until the user makes their own choice. Without a CVR it stays off, and a choice the user has made is never overridden. A company profile update that leaves out `vatRegistered` (web or device API) no longer stores `false`; it follows the same rule. Migration `0163` adds `company_profiles.vat_registered_chosen` and marks existing profiles as chosen when they are already VAT registered or already have a full CVR number, so their stored setting stays as it is.
- The invoice send dialog says "Amount (no VAT)" when the invoice has no VAT line.
- The desktop app is no longer labelled beta.

## [0.37.0] - 2026-11-22

### Added

- Add a download page that detects the visitor's device and points to the right app: iOS (App Store), Android, macOS, Windows and the browser extension, for both TimeTrack and TimeWren. TimeWren's desktop links now point to TimeWren's own release channel instead of TimeTrack's.
- Give the device API (`extension.*`) the procedures desktop needs to match the web app: invoice VAT totals, PDF link, delete, credit notes, mail status and an optional recipient on send; accounting integration status and export options; user and company settings; task delete, subtasks and assignee; organization members and `device.me`. All of them call the web app's own procedures with the same access checks.
- Remind the user when a timer has run for 10 hours.

### Changed

- Rework the TimeTrack and TimeWren landing pages.
- TimeWren sets currency and country from the sign-up language, shows the CVR lookup only for Danish organizations, and every new workspace (also extra workspaces and the demo) gets the same region defaults. Draft numbers follow the language, and new Danish organizations get invoice numbers without a prefix.
- Require company details before an organization's first invoice on the web. The desktop app, the API and existing organizations are not affected.
- Make the client optional on new time entries, like the timer; a new client counts as active only. Danish sentence case for headings and buttons. Hide team overview and resource plan in one-person organizations.
- Recurring-invoice reminders, scheduled report mails and shared report links use the organization's currency.
- Calculate invoice VAT in one place for both PDF engines, the send dialog and the device API.
- Read the VAT period from the organization's company profile (falling back to the user's own setting), so the VAT overview shows the period chosen under Settings → Company.
- New company profiles inherit the user's "has employees" choice. Migration `0162` drops the default on `company_profiles.has_employees` and clears it where the profile said no but its creator's user row said yes.
- Email activity in an organization hides the user's personal account mails (welcome, sign-in, magic link and similar) and checks invoice module and client access for every business mail, so a member with restricted client access does not see other clients' mails.
- Speed up the time entry list (about 17 ms to 9 ms on the reference data set).

### Fixed

- Accept non-EU tax numbers on foreign clients (for example a US EIN). The EU VAT format is only checked for clients in EU member states.
- The device PDF route now has the same module and role checks as the web PDF route.
- Deleting draft invoices and creating credit notes check client access; subtasks follow the organization.
- Close the long-timer reminder when the time tracking bar unmounts.
- Alert on Valkey only after 60 seconds without a connection, return 204 for aborted CSP reports, and run each cron job once at a time.

## [0.36.1] - 2026-11-22

### Security

- Upgrade Better Auth to 1.7.27. It closes an account takeover in the Expo integration (GHSA-4wq4-2ppv-q3hg, critical), a flaw in phone number sign-in (GHSA-q747-mqgr-4gh7) and the Magic Link and OAuth state takeover (GHSA-965c-763c-88jm). No database changes. Magic links and social sign-ins that were in progress during the upgrade must be started again.

## [0.36.0] - 2026-11-22

### Added

- Add Danish pages with the number of working days and working hours for 2024-2028: one page per year (`/arbejdsdage-<year>`), one per month (`/arbejdsdage-<year>/<month>`) with a day-by-day table and hours at 30-40 hours a week, and one per year with working hours (`/arbejdstimer-<year>`). A hub at `/arbejdsdage` links to all of them, and they are in the sitemap. The existing 2026 and 2027 pages keep their URLs.

## [0.35.2] - 2026-11-22

### Fixed

- Make the TimeWren.com marketing pages indexable by default. They sent `X-Robots-Tag: noindex, nofollow` unless `TIMEWREN_INDEXABLE=1` was set, so search engines dropped them. Set `TIMEWREN_INDEXABLE=0` to keep a staging host out of search results. The app and the Markdown representations stay noindex.

## [0.35.1] - 2026-11-21

### Fixed

- Make account deletion instructions available on TimeWren.com. The page explains how to request account deletion by email or from the app, what is deleted and what may be retained. It is available in English, Danish, German and Spanish.

## [0.35.0] - 2026-11-20

### Breaking

- The published image is built with the new `BUILD_PROFILE=selfhost`, which leaves the Cloud marketing site and the TimeWren website out of the build. The standalone output is about 31% smaller and the build uses less memory and time. The app and the instance pages (cookies, contact, download, account deletion, privacy, GDPR, terms and data processing) are unchanged. `NEXT_PUBLIC_MARKETING_URL` only enables marketing pages in a build made with `BUILD_PROFILE=full`, the default for `npm run build` and for TimeTrack Cloud (#1100). On a prebuilt image, `/` now redirects to the dashboard and marketing paths return 404 even with `NEXT_PUBLIC_MARKETING_URL` set.

### Migration

- To keep marketing pages on a self-hosted instance, build the image yourself with `BUILD_PROFILE=full` (build argument) instead of using the prebuilt image.

### Added

- TimeWren Desktop business licence: 69 euros once, sold on timewren.com/desktop with Stripe Checkout in EUR (price found by lookup key `timewren_desktop_lifetime_eur`, no price ids in the code). The key is a `TW-` key and the mail is sent as TimeWren. Licences are not shared between brands: a TimeTrack key does not activate on timewren.com and a TimeWren key does not activate on timetrack.dk. No migration; see [docs/licensing.md](docs/licensing.md).

### Changed

- Upgrade note: without `redirect_uri`, device login now answers with the instance brand's scheme. A self-hosted instance that runs the default compose file has brand TimeWren and so answers `timewren://auth/callback`. Older TimeTrack Desktop builds send no `redirect_uri`; for them set `DEVICE_CALLBACK_URL=timetrack://auth/callback` or update the app. `timetrack://auth/callback` and `timewren://auth/callback` are always accepted as `redirect_uri`.
- New public demo sandboxes use English sample data and EUR, and keep the language selected by the visitor.
- App CI runs when its workflows change and reuses Docker build layers from GHCR (#1097, #1099).
- Manual Docker validation uses read-only GHCR access and can start with a fresh builder to measure registry cache reuse (#1099).
- Link time can move uninvoiced entries between a client's prepaid packages, with project and date filters, pagination, and a preview of the remaining balance and any billable overflow (#1235).

### Fixed

- Device login (`/api/ext/device/approve`, `/api/desktop/auth/approve`) sends the app reply to the scheme the client asks for with `redirect_uri` (`timetrack://` or `timewren://`), validated against the existing app-scheme allowlist. A missing or unknown value falls back to the instance brand, so TimeWren desktop and mobile can sign in to TimeWren Cloud and self-hosted instances; web URLs and other schemes are never used.
- Cloud onboarding waits for the workspace subscription before opening dashboard pages. The core-flow browser test also verifies client creation for a regular user whose session has no active organization (#1037).
- Cloud onboarding offers a retry when workspace access, subscription, or plan options cannot be loaded.

- Initialize empty databases from versioned SQL, restore test-account flags from the audit log when a migration creates the flag column, and from the older metadata marker plus a latest audit entry when a database that recorded 0160 still has every flag at its default (saved flags are never lowered or rewritten, whichever migration command or versioned SQL runs), and run migrations in both database CI jobs (#1119).
- Preserve Cloud editorial claims, article attribution, and social cards with runtime marketing URLs, and limit the Cloud agreement PDF to Cloud instances (#1017).
- Use runtime URLs and branding metadata on opted-in marketing pages, preserve Cloud policies on Cloud domains, and pin desktop downloads to the build configuration (#1017).
- Render self-hosted instance pages and crawler metadata with the running URL and brand. Require marketing opt-in on self-hosted domains, direct legal and support questions to the instance operator, and keep desktop downloads consistent across runtime brand changes (#1017). Every `timetrack.dk` subdomain (including `beta`) counts as TimeTrack Cloud.
- Prepaid time moves show each card’s rounded amount, exclude locked periods, and acquire card locks in a consistent order (#1238). The preview credits back only balance-funded hours and shows recorded time for entries without a card. Prepaid time writes acquire card locks before updating tasks or shifting segments, and edits lock multiple cards and tasks in ID order. Editing and deleting time entries now use the same lock order as task deletion, including entries without a prepaid package. Extension timer saves and desktop entry creation lock cards before timer or task rows. Stale desktop updates return the current server entry even when their task was deleted.
- Include hours from the entire final day on recurring invoices, store timesheet grid dates at UTC midnight, and match desktop Stripe updates to the affected subscription. Signed Alunta redeliveries can retry recorded failures after the normal delivery window. Billy and Dinero deduplicate identical signed deliveries (#1123).

- Use Danish calendar dates throughout the timesheet, check the current Alunta subscription before replaying a delayed payment failure, and allow signed Billy and Dinero payment deliveries to retry after the external invoice is linked (#1123).

- Apply Danish week boundaries to timesheet approval and edit locks, and read list and board tasks in bounded pages (#1123).

- Show tasks as each page loads, use task cursors that tolerate insertions and deletions, and apply REST task sorting and pagination in the database. Use Danish dates for the rolling timesheet lock and weekday auto-lock (#1123).
- Document and test how explicit-locale translations choose the brand on static pages and shared multibrand instances (#1133).
- Keep TimeWren Cloud on its governing Stripe subscription when payment is overdue, reject overlapping checkout requests, and process Stripe calls and billing emails outside webhook database transactions (#1228).
- Protect TimeWren seat purchases during webhook sync, retry cancellation emails on Stripe redelivery, and preserve TimeTrack dashboard payment grace (#1228).
- Correct the translation catalog path in the strategy docs and compare TimeTrack marketing snapshots using normalized DOM (#1132, #1134).
- Welcome and trial-ending emails, including Alunta reminders, continue when the test-account lookup fails. Lifecycle and mail transport logs omit recipient addresses, message contents, and raw delivery errors, including when Resend SDK debugging is enabled (#1226).

## [0.34.1] - 2026-11-18

### Fixed

- TimeWren Cloud's Stripe Checkout page shows TimeWren as the merchant name instead of the Stripe account's name (#1233).

## [0.34.0] - 2026-11-18

### Added

- TimeWren Cloud takes payment: Personal, Solo, Team and Business through Stripe Checkout in EUR with VAT handled by Stripe Tax, a 14-day trial on Solo, Team and Business, and the Stripe customer portal for plan, seats, card and invoices. Self-hosted installs and TimeTrack Cloud are unchanged (#1227).
- Six Danish TimeTrack calculators for overtime, holiday pay, flex balances, invoice rounding, project budgets, and effective hourly rates (#1219).

### Changed

- Sending an invoice from the web app now asks for confirmation first and shows the invoice number, client, recipient, total and due date. This covers the invoice list and page, the create-invoice panel, "approve and send" on prepaid renewal requests, and mail through Billy and Dinero (#1224).
- Admin business metrics (MRR, ARR, signups, active organizations, trials) leave out test and demo accounts by default, with a toggle to show them. Test accounts no longer receive lifecycle e-mails (#1225).
- TimeTrack’s homepage and working-hours pages make time tracking, monthly norms, and calendar assumptions easier to find (#1219).

### Migration

- 0160 and 0161 add `organizations.is_test_account` (default false) and a table of Alunta IDs kept from deleted test accounts. Both are additive and run at startup (#1225).

### Fixed

- Release images are tagged on Docker Hub (`mahoje/timewren`) as well as GHCR (#1218).

### Security

- `invoices.sendEmail` checks the member's client access, as the other invoice procedures do (#1224).
- Trivy ignores CVE-2026-112366 in picomatch (no fixed release; only reached from build tooling with fixed patterns) until 2026-12-31 (#1221).

## [0.33.0] - 2026-11-17

### Added

- A public demo mode (`DEMO_MODE=1`) for demo.timewren.com: one-click demo accounts with invented clients, time, klippekort and invoices, a banner, no outgoing e-mail, and an hourly cleanup of demo accounts older than 24 hours (#1206, #1214).

### Changed

- The app version is read at runtime instead of being baked into the build, and the shared client bundle is smaller: about 48 % less initial JavaScript on the front page and 42 % on the dashboard (#1205).
- The TimeWren name policy in TRADEMARK.md and the AGPL section 7 app store permission for the mobile app are approved and no longer drafts (#1196, #1197).
- Runtime dependency updates, including the AWS SDK, Sentry and React Email (#1192, #1193).

### Fixed

- Deleting an account no longer fails when the account has used klippekort (#1208).
- Outgoing e-mail through Resend times out after 15 seconds instead of hanging (#1203).
- Alunta: GET requests are retried on 5xx, 429 and network errors, but not on our own timeout, and 429 counts as an upstream error (#1191, #1201).
- Rate limits return 429 instead of a server error, server-side error messages get readable titles in Sentry, and the weekly time report page no longer has a week number mismatch between server and browser (#1191).

### Security

- Team live timers and time entry templates only show data from your own organisation (#1209).

## [0.32.0] - 2026-11-13

### Added

- The browser extension can connect to your own server: a server field at sign-in and in settings, tokens bound to the server, and a `/.well-known/timetrack.json` discovery endpoint (#916, #1186).

### Changed

- The resource plan is open on every plan; no feature is locked behind a plan tier (#1010, #1175).
- One wording for the trial everywhere: 30 days free without a payment card, after which the account continues on the free plan (#1163, #1168).
- Licence and trademark texts: TRADEMARK.md hosting rule and Cloud names, an AGPL §7 app store permission for the mobile app (draft), and the desktop licence model on /desktop (#1176).
- The dashboard and admin no longer send server-only translation catalogues to the browser, about 170 KB less per page (#1182).
- Faster cash flow forecast (one query per type instead of one per client) and indexes for the invoice list and recent time entries (migration 0159) (#1181).

### Fixed

- Accounting integrations (Billy, Dinero, e-conomic) only retry idempotent requests, so a timeout can no longer create a duplicate invoice or contact (#1184).
- Timeouts on outbound calls (Alunta, push, Dokploy, Discord, Slack, Plausible, OpenAI) and a guard that skips a cron run while the previous run of the same job is still going (#1184).

### Security

- Next.js 16.4.6 (#1171).
- glob 14 and minimatch 11 for react-email and the Sentry bundler (#1178).
- Closed cross-tenant holes in CSV import, e-mail tasks, the extension, subtasks, absence requests and employee profiles; a portal domain can only be removed by the organisation that verified it; open redirects after portal login and sign-up are closed; magic link and SMS are rate-limited like password reset (#1187).

## [0.31.0] - 2026-11-11

The first versioned release. Production now follows `vX.Y.Z` tags instead of every merge to `main` (#1102, docs/RELEASING.md).

### Added

- Time tracking with a live timer, manual entries, a week view and a calendar.
- Clients, projects and prepaid hour packages ("klippekort") with balance alerts and a client portal.
- Invoices as PDF and through Billy, Dinero and e-conomic, with payment status synced back.
- Organisations with roles, team overview, approvals and an audit log.
- An MCP server with OAuth scopes for AI assistants.
- Self-hosting with Docker Compose: app, PostgreSQL and cron, no telemetry, all features open.
- Danish and English, plus beta translations that fall back to English.
- Prepaid integrity findings (time entries without a usage row) in the admin digest (#985).
- A stricter Content-Security-Policy sent as `Content-Security-Policy-Report-Only` next to the enforced policy, with a rate-limited `/api/csp-report` endpoint (#1158).
- A launch e-mail component for existing customers (#1146).

### Changed

- Faster client page, cron scans and client portal: N+1 queries removed and one new index (#1140).
- Invoice e-mails sent through `POST /api/invoices/[id]/send` are throttled per organisation (60 per hour) and fall back to the client's registered address when no recipient is given (#1154).
- Expected errors in the integrations and client portal APIs return proper tRPC codes instead of HTTP 500 (#1153).
- A user's primary organisation is picked by one shared rule (owner first, then oldest) in cron, inbound mail, webhooks and extension sign-in (#1151).
- `next build` no longer initialises better-auth or the database (#1130).
- Same-repository pull requests run `next build` on boat-large before merge (#1149, #1145).
- CI runs on warm Boat runners instead of a new VM per job (#1160).
- The Content-Security-Policy and the browser extension allow the self-hosted error reporting endpoint (#1161).
- Developer setup on Windows, agent docs and a `typecheck` script (#1129, #1152).

### Fixed

- Invoice status transitions are locked, so a concurrent issue and delete cannot both succeed, and `invoice.paid` from accounting sync marks invoices as paid (#1137, #1157).
- Time entries: lock checks on every change, copies keep approval status and cost rate; marking approved time as billed is still allowed (#1125).
- Recurring time entries and reminder e-mails are deduplicated and written atomically (#1124, #1141).
- Timesheet cell edits, the Effihub import and prepaid deletion are atomic (#1138).
- Module permissions are enforced on all reads and on e-mail templates, while time tracking can still pick tasks and prepaid packages (#1135).
- The Stripe webhook retries after failures (#1126).
- The TimeWren app's URL scheme is a trusted origin for TimeWren sign-in (#1109).

### Security

- Outgoing webhooks: the SSRF guard follows redirects, and retries back off (#1136).
- The Stripe webhook no longer logs licence keys or e-mail addresses (#1126).
- Invoice REST routes check module access, subscription and role like the tRPC API (#1127).
- Uploads have size, rate and pixel limits; the desktop and extension rate limiter uses the rightmost `X-Forwarded-For` hop; Discord account linking requires a verified e-mail (#1150).
- Self-hosting: the obsolete `docker-compose.prod.yml` with default secrets is removed, the Alunta webhook fails closed without a secret, and desktop licence endpoints are rate limited (#1128).
- CSV exports guard against spreadsheet formulas in one shared helper; numbers and phone numbers are unchanged, and XLSX text cells get no prefix (#1155).
- The owner's personal e-mail address is removed from the public code, `security.txt` reads the brand's contact (#1131).

### Migration

- One new index (expand-only), applied automatically at start-up (#1140).

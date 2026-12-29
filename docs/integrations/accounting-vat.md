# VAT and credit notes in Billy, Dinero and e-conomic

How TimeTrack exports invoices that are not ordinary Danish 25 % VAT, and credit
notes. Checked against the providers' own documentation on 22 December 2026, and
run against a real test company in each system on 23 December 2026. **Seen** marks
what the run showed where the documentation is silent or wrong. What is still
unknown is marked **Not documented**.

None of the three APIs accept a VAT rate on an invoice line. Each system works
the VAT out from the user's own setup, so TimeTrack chooses the right place in
that setup, reads the draft back, and compares it with the PDF before anything is
booked or sent.

## Which kinds of sale must be told apart

Source: [SKAT, trade with other countries](https://skat.dk/erhverv/moms/moms-ved-handel-med-udlandet/indberet-din-handel-med-udlandet).
The Danish VAT return has a box for goods sold to EU businesses (B, goods), one for
services sold to EU businesses (B, services), and one for other sales without VAT
(C). Both kinds in box B are also reported to the EU sales list, per VAT number.

`invoices.vat_treatment` has only `reverse_charge` and `export`, so the rest comes
from the client and the user (`src/lib/invoices/vat-case.ts`):

| Kind of sale | Decided by | Box |
| --- | --- | --- |
| `eu_services`, `eu_goods` | Reverse charge, client in another EU country with a VAT number from that country, services or goods | B |
| `domestic_reverse_charge` | Reverse charge, client in Denmark | C |
| `export_services`, `export_goods` | Export, or reverse charge to a business outside the EU | C |
| `zero_rate` | VAT registered seller, rate 0 %, no treatment | Depends on the sale |
| `rate_<n>` | VAT registered seller, another rate than 0 % or 25 % | |
| `not_registered` | Seller without VAT registration | None |

Services or goods is answered from the invoice when every line is time or driving.
Otherwise the user is asked, and the answer is kept in `invoices.vat_supply_type`.

**Known limit:** a few services to EU businesses, for example work on real estate,
belong in box C and not in box B. TimeTrack cannot see that. The user can point
"Services to a business in another EU country" at another place, but only for all
of them.

## e-conomic

Documentation: <https://restdocs.e-conomic.com/>

- **Credit note:** a draft invoice (`POST /invoices/drafts`) with negative amounts.
  The documentation says of the amounts "For a credit note this amount will be
  negative". There is no field for the original invoice, so the original's number
  is written in `notes`. **Seen:** negative lines are accepted and booked as a
  negative invoice. The invoice and the credit note both stay open and must be
  matched by hand in e-conomic; the customer's balance is 0.
- **Accounting year (seen):** the invoice date must be in an open accounting year.
  Otherwise e-conomic answers `E04041`, "Accounting Year not found", inside
  `errors`; the outer message is only "Validation failed. 1 error found."
- **Due date (seen):** e-conomic works it out from the payment terms and ignores the
  one it is sent. TimeTrack reads it back, see "A booked draft becomes sent".
- **What decides the VAT:** product, then its product group, then the group's sales
  account for the invoice's VAT zone, then that account's VAT code.
- **Can be read:** `/vat-zones`, `/vat-accounts`, `/products/:n`,
  `/product-groups/:n/sales-accounts`.
- **Choice in TimeTrack:** product and VAT zone. The demo agreement has the zones
  Domestic, EU, Abroad and Domestic exempt, but the documentation does not promise
  the numbers, and users add their own. **Seen:** there are also zones per country.
  They are therefore never guessed.
- **Prepaid hours:** lines with prepaid hours get the product chosen for them in the
  settings, otherwise the default product. With other VAT than 25 % it is only used
  when it leads to the same VAT code in the zone. If it is barred or deleted, the
  export stops before anything is created. "Combined" merges all hours into one line
  on the default product, so the product is not used or checked there.
- **Currency:** `exchangeRate` is optional. A credit note reuses the original's.
- The list of booked invoices has no lines, so the original is read again by number.
- **Read back and delete:** `GET` and `DELETE /invoices/drafts/:n`. Booking is
  `POST /invoices/booked`.
- Quantity and price take at most two decimals.
- VAT is rounded for the whole document, like the PDF.
- The customer's country is only printed on the invoice. A client abroad gets its
  own country, also with ordinary 25 % VAT; the zone decides the VAT.

## Billy

Documentation: <https://www.billy.dk/api/>

- **Credit note:** `POST /v2/invoices` with `type` and `creditedInvoiceId`.
  **Seen:** `type` is `creditNote`, and `creditedInvoiceId` is accepted, returned
  and settles the invoice. The type is still read back: if Billy made an ordinary
  invoice, the draft is deleted.
- **Seen:** the amounts on a credit note are positive. TimeTrack sends positive
  amounts and compares sizes.
- **Order of the lines (seen):** without `priority` on each line, Billy shows them
  in no particular order. TimeTrack sends 1, 2, 3 and so on.
- **What decides the VAT:** the product's `salesTaxRulesetId`, whose rules look at
  the contact's country, country group and type, with a fallback rate. `taxRate`
  and `tax` on a line are read-only. VAT is rounded for the whole document, like
  the PDF.
- `memberCountryIds` on a country group is documented as text. **Seen:** it is an
  array of country codes. Both are read.
- **A client abroad with ordinary 25 % VAT** is created as a contact in Denmark on
  purpose: with its real country, Billy's rules would remove the VAT.
- **Known limit:** the settings show each product's VAT for a German business (EU) or
  an American one (export). That is right when the ruleset has one rule for the EU,
  as a country group. A product with a rule for a single country can be missing in
  the settings, or its choice is refused at the export. Nothing is booked wrong: the
  export checks the product again with the client's own country.
- **Can be read:** `/salesTaxRulesets?include=salesTaxRuleset.rules:embed`,
  `/taxRates`, `/countryGroups`, `/products`, `/contacts/:id`.
- **Choice in TimeTrack:** the product. Prepaid hours keep their own product when
  it leads to the same VAT.
- **Currency:** `exchangeRate`. A credit note reuses the original's.
- **Read back and delete:** `GET /invoices/:id?include=invoice.lines:embed` and
  `DELETE /invoices/:id`.

## Dinero

Documentation: <https://api.dinero.dk/openapi/v1/swagger.json> and
[the VAT codes](https://dinero.dk/support/hvilke-momskoder-har-vi-dinero/)

- **Credit note:** `POST /v1/{org}/sales/creditnotes` with `CreditNoteFor` (the
  original's guid). It has its own endpoints for reading, booking, mailing and
  deleting. `generate-creditnote` can only credit a whole booked invoice, so it is
  not used.
- **What decides the VAT:** the line's `AccountNumber`, through the account's
  `VatCode`.
- **Can be read:** `/vatTypes`, and `/accounts/entry` with
  `fields=AccountNumber,Name,VatCode,Category,IsHidden`. Without `fields`, lists
  hold only a number or guid and a name. **Seen:** `VatRate` is 0.25 for 25 %.
- **Rounding (seen):** the VAT of every line is rounded, not the VAT of the whole
  invoice. See "Rounding differences".
- **Open amount (seen):** `RemainingAmount` can be read for booked invoices; a draft
  answers 400.
- **Choice in TimeTrack:** the account. The codes are the same for everyone, so
  the account is found by itself when exactly one has the code: `UEUY` EU
  services, `UEUV` EU goods, `UVY` services outside the EU, `UVV` goods outside the
  EU, `OBPS` domestic reverse charge.
- **Currency:** there is no field for an exchange rate, so a credit note in a
  foreign currency gets Dinero's own rate for its date. The amounts in the invoice
  currency match, but a small exchange difference can remain in kroner.
- A foreign contact's VAT number is sent without the country prefix. **Seen:** a
  foreign number on a contact in Denmark is refused with 400, "Invalid vat number"
  (code 101). A new contact therefore gets the client's real country, also for an
  ordinary 25 % invoice. The account decides the VAT, not the country.

## What the export does

1. Finds the kind of sale. Ordinary 25 % invoices are sent as before
   (`invoice-export-ordinary.dbtest.ts` compares the request bodies), except for
   `priority` on Billy's lines and the country of a client abroad.
2. Finds the place: the saved choice, if it still leads to the same VAT, otherwise
   the only one known to be right. If there is none, nothing is created and the
   user is sent to Settings → Integrations. A credit note linked to its original
   instead gets the product, account or VAT zone the original was booked with, and
   the contact is left as it is: the client's country, the answer or the settings
   may have changed since, and with 0 % VAT the amounts would not show it. A VAT
   code changed on the account or VAT zone itself cannot be seen. See "Credit notes
   on ordinary invoices" for 25 % VAT.
3. Creates the draft under the export lock, and saves its id at once. The attempt
   is saved before the call (`create_invoice_draft` in `integration_sync_logs`,
   `src/lib/invoices/create-draft.ts`) and stays open until the draft is linked. An
   open attempt means that the draft may be there, so the next export looks for it:
   by contact, date and amount in Billy, and by invoice number in Dinero and
   e-conomic. Booked invoices are not looked up. If the draft is not found, the
   user is asked to look among both drafts and booked invoices, and no other one
   is made until they have ticked that the invoice is not there. An attempt that
   never ended blocks a new one for five minutes, since it may still be on its way.
   The attempt is only saved if the invoice still has no link and no other open
   attempt, since an export that lost the lock may have continued.
4. Reads the draft back and compares net, VAT, total, currency, type, link and VAT
   code with the PDF, to the øre. See "Rounding differences" for the one exception.
5. On a difference, deletes the draft, clears the link and says what differs. If
   the draft cannot be deleted or read, it stays linked and the user is told. It is
   never booked or sent.
6. Books the draft, if the user asked for it. If that fails, the draft stays linked
   and the user is told to book it in the accounting system and then press "Sync
   now" under Settings → Integrations, which checks open invoices in all three
   systems. For a draft in e-conomic with only a placeholder number, which no sync can
   find, the user is told to mark the invoice as sent in TimeTrack instead. It then
   follows the due date in TimeTrack (#1600). A credit note is settled from the start
   and needs neither. A new export says the same as long as it is a draft there.

The choices are kept in `user.accounting_vat_choices`.

### A booked draft becomes sent

An invoice that is still a draft in TimeTrack becomes sent when it is booked,
approved or sent in the accounting system (`src/lib/invoices/follow-export.ts`).
It is seen by the export itself, by "Sync now", by the status check of one invoice,
by the `invoice-sync` job (automatic status sync) and by a payment webhook.

- **Same rules as marking it as sent by hand:** a placeholder number becomes the next
  number in the series, the date moves to today when the draft still has the day it
  was made on, the due date moves with it, and VAT rate, currency and VAT
  registration are locked. The accounting system keeps the date it was exported
  with, so the two dates can differ.
- **Only from draft.** The row is locked, and any other status is left alone. Credit
  notes are never touched.
- **Same link.** An answer only counts for the link it was asked with
  (`src/lib/invoices/provider-link.ts`). When the invoice has got another link while
  the answer was on its way, for example because it was exported again, nothing is
  changed and nothing is logged. The link is checked on the locked row, both when a
  draft becomes sent and when an invoice becomes paid. In e-conomic the link is the
  draft number, which stays when the draft is booked. An older invoice without one is
  known by its booked number. The two are separate series and are never compared.
- **Same amounts.** Net, VAT, total and currency must be the ones in the accounting
  system, apart from the rounding the export allows (`realDifferences` in
  `provider-check.ts`, see "Rounding differences"). They are compared under the row
  lock with the VAT rate, currency and VAT registration that are about to be locked,
  so an edit of the lines, or of the VAT settings, after the export keeps the invoice
  a draft. The net amount must also be within 0.01 of `invoices.amount`. The export
  compares with the amounts it read back before booking, which also catches an edit
  made while the invoice was being booked.
- **When the amounts differ, or one cannot be read,** the invoice stays a draft, and
  the activity log under Settings → Integrations says why (`follow_invoice`). The same
  reason is written once, not at every sync. Correct TimeTrack and press "Sync now",
  or mark the invoice as sent by hand. The next sync tries again by itself.
- **Payment webhooks** do not carry the amounts, so the invoice is read in Billy or
  Dinero first (`src/lib/webhooks/accounting-payment.ts`). When it stays a draft, the
  activity log says that the payment was not registered, and why. For a draft
  with the mark (see below), the next sync or delivery tries again. No sync looks at a
  draft without it, so there the log only says to mark it as sent and paid by hand.
- **Paid there:** a draft with the mark becomes paid only when its amounts match, since
  paid locks them too. Else it stays a draft, and the log says why.
- **Exception, as before the rule:** when the invoice is paid there, the status check
  of one invoice marks a draft without the mark as paid, also with other amounts. It
  keeps its placeholder number. A payment webhook does the same, but only with the same
  net amount. "Sync now" and `invoice-sync` leave it.
- **Only exports made since the rule.** The export writes `followsStatus` and the
  external id in its `link_invoice_draft` log. A draft without that mark, or whose
  link has changed since, is not changed, and "Sync now" does not look it up.
  `scripts/count-unfollowed-exports.mjs` counts the older ones (read only).
- **e-conomic** follows the same rule when the export books the invoice. A draft
  booked in e-conomic by hand is found through our number in `references.other`, but a
  draft in TimeTrack has only a placeholder number, which is not sent. It therefore
  stays a draft, and the user marks it as sent. Only older drafts with a real number
  are found.
- **No mail, no `invoice.sent` webhook.** The user did not mark it in TimeTrack.
- **Automatic reminders** (`reminderHold`): when the invoice is due within three days
  or already overdue, it is not marked as overdue and no reminder is sent for ten
  days. When the client got a later due date from the accounting system, that date
  counts, also in the reminder. Both are kept in the `mark_invoice_sent` log.
- **The due date is the accounting system's own.** It is taken from the answer to the
  booking (Billy and e-conomic), else from the draft that was read back. Dinero
  answers the invoice date and the days of payment. It also replaces the date we sent
  in the `link_invoice_draft` log, for a later sync whose answer has no date. A date
  that is missing or cannot be read is ignored: the date in TimeTrack and the ten days
  above apply then. An invoice the user marks as sent by hand follows the date in
  TimeTrack.
- **Names in the activity log:** a draft is called "The draft for" and the client's
  name, since its placeholder number is not shown on the screens.

### The VAT number of an existing contact

A sale to an EU business is reported per VAT number. When the contact in Billy or
Dinero, or the customer in e-conomic, has another number than the client in
TimeTrack, the export stops before anything is created. A number is never
overwritten: a missing one is filled in in Billy and Dinero, and when only the
country is corrected, a different number stays as it is. A credit note linked to
its booked invoice leaves the contact alone and is not checked.

### Credit notes on ordinary invoices

A credit note linked to an ordinary 25 % invoice is booked on the invoice's own
product (Billy), account (Dinero) or product and VAT zone (e-conomic), also when the
defaults in the settings have changed since (`placesLikeOriginal`):

- An invoice with one place decides for every line.
- With several, for example hours and prepaid hours on two products, each line gets
  the place of the booked line with the same text, or with the same text and amount.
- A line that cannot be matched this way uses the settings. So does one whose old
  place is archived, hidden, barred or deleted, or no longer gives 25 % VAT.
  Such a credit note is not refused for its place, except in e-conomic when the
  settings then give the product for prepaid hours, and it is barred or deleted.
- In Dinero, a line on another account than the one in the settings is sent without
  a product, since the product can belong to the new account.
- The VAT zone in e-conomic is only taken from the invoice when every line's product
  has 25 % VAT there.
- The export answers with a note when the invoice's place replaces the product or
  account chosen in the export dialog or the settings, and when a line could not
  follow the invoice.

A credit note without a link uses the settings.

## Rounding differences

The systems do not all round VAT like the PDF, which rounds the whole invoice.
Decided by the product owner on 23 December 2026: rounding must not stop an
ordinary invoice.

| Document | Allowed difference per amount (net, VAT, total) |
| --- | --- |
| Ordinary 25 % invoice, Billy and e-conomic | 0.01, and the user gets a note with both amounts |
| Ordinary 25 % invoice, Dinero | Net 0.01. VAT and total half an øre per line, rounded down, but at least 0.01. The same note |
| Invoice with other VAT | None. With 0 % there is nothing to round, so a difference means a wrong setup |
| Credit note for a whole invoice | None from the invoice **as it was booked**, which itself may be rounded apart from its PDF. The user gets the note then too |
| Other credit notes (a part, or without a link) | None from the PDF. A difference would stay on the customer's balance |

The amounts are compared in whole øre. Another currency, a missing amount or a
larger difference stops the export and deletes the draft.

**Dinero's limit** (`dineroRoundingLimit` in `provider-check.ts`):

| Lines | 1 to 3 | 4 and 5 | 6 and 7 | 10 | 11 |
| --- | --- | --- | --- | --- | --- |
| Allowed | 0.01 | 0.02 | 0.03 | 0.05 | 0.05 |

- Lines are counted on the invoice in Dinero, without text lines: combined time is
  one line there.
- An odd number is rounded down. With 25 % VAT that is still the largest
  difference rounding can give: when every line is rounded half an øre up, the whole
  invoice with an odd number of lines is rounded half an øre up too.
  `provider-check.test.ts` tries every combination of up to seven lines.
- Net gets no more than 0.01. It is the sum of the lines, and every line is sent so
  that quantity times price gives the PDF's own amount in whole øre
  (`providerInvoiceLines`).
- **Seen:** ten lines of hours at 650 kr. gave 3,087.54 in VAT in Dinero and
  3,087.50 on the PDF.

**Credit notes in Dinero** are compared exactly. Crediting a whole invoice gives the
same lines and the same rounding, when time is combined, or not, as it was on the
invoice. A credit note for a part, or without a link, can be refused when it has
several lines: create it in Dinero then.

What reads the booked amount later (`bookedRounding` and `isPaidButRounding` in
`provider-check.ts`):

- **Payment status:** a customer who pays the amount on the PDF leaves the
  difference open. When the booked total is rounded apart from ours, within the
  limit above, the invoice is paid when the open amount is not larger than the
  difference, which means that the customer has paid at least what the PDF says. A
  larger open amount is a real one. For every other invoice the provider's own
  answer decides. Dinero has the open amount only in
  `GET /v2/{org}/invoices/{guid}/payments` (`RemainingAmount`), so that is called
  for these invoices alone.
- **Finding a booked e-conomic invoice without a reference:** the net amount may be
  0.01 off; the number and the customer must still match.
- **A repeated export** is stopped by the saved link, not by amounts. The search for
  a draft after a lost answer already allowed 0.01 (`sameNetAmount`).
- **Linking Billy invoices that were not exported from TimeTrack** still needs the
  exact amount: there the amount is what identifies the invoice.

## When an export is refused

| Reason | What the user can do |
| --- | --- |
| The client's country is missing or unknown | Correct the client |
| EU client without a VAT number from its own country, or with another number in the accounting system | Correct one of them so they match |
| Marked as export, but the client is in Denmark or the EU | Correct the country, or credit the invoice and make a new one |
| Services or goods is not answered (not asked for a linked credit note, which is booked where its invoice was) | Answer in the export dialog on the web |
| No place is chosen for this kind of sale | Choose it once in the settings |
| The client has another country in the accounting system | Correct one of them |
| Credit note for an invoice that was not exported | Export and book the invoice first, or choose to export without a link |
| Credit note for an invoice whose draft is deleted in Dinero | Nothing, if the invoice is not in Dinero. If it was made there by hand, export without a link |
| Credit note for an invoice that is still a draft there | Book the invoice, or delete the draft |
| The original was booked in several places (in e-conomic: on products with different VAT codes), or its Billy product now gives another VAT rate | Create the credit note in the accounting system |
| e-conomic's product for prepaid hours is barred or deleted | Choose another in the settings, or open it in e-conomic |
| The original has other amounts there | Create the credit note in the accounting system |
| The credit note would not get the same amounts as the booked invoice | Create the credit note in the accounting system |
| e-conomic has no open accounting year for the invoice date | Create or open the year in e-conomic |
| Dinero does not accept the client's CVR or VAT number | Correct the number and the country on the client |
| The system has had too many requests | Wait a few minutes and try again |
| The draft was made, but could not be booked | Book it in the accounting system, then press "Sync now" (not for a credit note). In e-conomic, mark a draft with a placeholder number as sent in TimeTrack instead |
| The draft was made, and it is not known whether it was booked | Look in the accounting system, and book it there if it is still a draft. Then as above |
| The system is not responding | Try again in a little while |
| The amounts differ by more than a rounding difference, or cannot be read back | Correct the VAT setup, or finish the draft there |

Other errors show the provider's innermost message (`provider-error.ts`), never the
whole answer.

**403 during an outage (seen):** on 24 December 2026 Billy's load balancer answered 403
with a web page to every call. A 403 with HTML is therefore "not responding right now",
not a refused login: the user is not asked to connect again, the call is not repeated,
and links to invoices are kept. "Test connection" follows the same rule (`probe` in `base.ts`): a 403
with HTML, a 5xx, a 408, a 429 and no answer give `unavailable`, and the settings page says
that the connection is kept. A 401, and a 403 with any other answer or none, is still
a refused login (`base.ts`).

**After a draft, a booking or a mail, only the system's own refusal counts.** Something in
front of the API can replace the answer after the draft was made or booked, or the mail was
sent. The attempt is therefore only removed on a 400, 401, 403, 404, 409, 422 or 429 whose body
has an error code or `errorMessage` (`isProviderRefusal` in `provider-error.ts`). With any other
body, or none, the result is uncertain: the call is not repeated, the next export looks for the
draft, and the user is asked to check a booking or a mail. That goes for the 403 web page too. A
refusal in another form than the documented one is also uncertain, which asks once too often but
makes nothing twice.

Billy's booking is a PUT and is still repeated after a 429, a 5xx or no answer. If the repeated
call is refused, the result is uncertain too: the first one may have booked the draft.

**A login that has run out** is found before the attempt is saved. When the draft would be the
first call of the export, Billy is asked for the organization and Dinero for one contact
(`ensureLogin`), and Dinero's login is renewed there. An export to e-conomic always has an
earlier call.

**A web page is never an answer.** The same goes for every other status:

- **404:** it only means "does not exist" when the API itself says so. Dinero must send
  its code 40, "Not found"
  ([error codes](https://developer.dinero.dk/documentation/error-and-status/)). Billy and
  e-conomic do not document the body of a 404, so there it must hold an error text or an
  error code. `api.dinero.dk` also
  answers unknown addresses with a 404 web page (seen on 24 December 2026). A web page, an
  empty body or anything unreadable is "not responding right now", and nothing is changed.
- **Dinero's invoices never answer 404 (seen on 24 December 2026).** An unknown invoice or
  credit note is a 400 with code 63, an unknown contact is a 404 with code 40, and a deleted
  invoice draft is still answered with 200, `Status` "Draft" and a date in `DeletedAt`. So is
  a deleted credit note draft (measured on 24 December 2026).
  **Not documented:** what else code 63 can mean, for example an invoice in another company.
  Codes 40 and 63 are shown with our own texts (`knownErrorText` in `dinero.ts`), and code 63
  never counts as "does not exist".
- **2xx:** a web page, half an answer, a timeout or a dropped connection is also "not
  responding right now". After a write it is a lost answer: the invoice or mail may exist
  there, so the call is not repeated, and the next export looks for the draft first.
  "Test connection" gives `unavailable` and keeps a warning about a refused login. It
  does the same for a 404 with a web page; any other 404 there is a failed test.

The automatic sync releases the link to an invoice that Billy says does not exist, also
when the invoice is sent. In Dinero only a deleted draft is released, see below. Both only
when the connection is the account it was exported to (`canReleaseMissingProviderLink`). Billy and Dinero are both asked which account that is
(`GET /organization`, `GET /organizations`). Exports from before the account was logged
are checked through the client's contact instead: the client must be unchanged since
well before the export, and the contact must still be found with the current connection.
A gateway can also answer 404 with JSON, and Billy's own 404 cannot be told from that. A
Billy link is therefore only released when the invoice is also missing from Billy's
complete list of invoices (`getAllInvoiceIds`). If any of these lookups fails, the link
is kept. Links to e-conomic are never released.

**A draft deleted in Dinero** (`isDeletedDineroDraft`, `dinero-deleted-draft.ts`) is an
unpaid draft with a real date in `DeletedAt`. The automatic sync, "Sync now", the status
check and a new export all release its link, and the export then makes one new draft.
"Sync now" also asks about drafts exported before 0.43.0, which do not follow Dinero's
status: they are only released, never marked as sent or paid. The
link is kept when the invoice is no longer a draft in TimeTrack: "Sync now" writes that in
the activity log, and the status check and a new export say it. It is also kept for a credit note, and on every
error, also a 404 or code 63. A deleted draft is never reused as the draft of an attempt
whose answer was lost, and a credit note does not wait for its invoice's deleted draft to be
booked: the user is told that the draft is deleted, that the invoice cannot be exported again,
and that the credit note can be exported without a link if the invoice was made in Dinero by
hand. On code 63 the credit note stops with an error, because another company may be connected.

"Sync now" tells about a credit note's deleted draft only when it asks about the credit note
anyway, that is when it is marked as sent or overdue in TimeTrack. A credit note is settled from
the start, and asking about settled ones would take a call for each.

**When the quota is used (429):** "Sync now", like the automatic sync, stops asking that system
after the usual retries and goes on with the next one. The activity log gets one line saying that
the rest are taken later. A 429 while a deleted draft's link is being released stops it the same
way, and the link is kept.

## Proving it in a test account

Done once, on 23 December 2026, with commit a08e7c82f: ordinary invoices, credit
notes, part credits, EUR and repeated exports worked. What failed was corrected
afterwards, and the fakes (`accounting-fakes.ts`) now answer as the systems did. **The
corrections themselves have not been run against the real systems yet.** Never use a
real company's books. For each provider:

- **e-conomic:** a developer agreement with a trial agreement, and its app secret
  and grant token. The public demo tokens can only read.
- **Billy:** a separate trial organisation with an access token.
- **Dinero:** a test company, see
  [Dinero's developer documentation](https://developer.dinero.dk/documentation/).

Then, on a local TimeTrack connected to the test account:

- [ ] Open Settings → Integrations → "Sales without ordinary VAT" and check that
      every rate matches the provider's own screen.
- [ ] Export and book an ordinary 25 % invoice.
- [ ] Export and book one invoice of each kind in the table above. In the
      provider's VAT report, check the box and the EU sales list.
- [ ] Credit the 25 % invoice in full. Check that it is shown as a credit note,
      that it points at the invoice, and that the customer's balance is 0.
- [ ] Credit part of a second invoice, with two lines and a discount.
- [ ] Repeat one invoice and its credit note in EUR, and note the exchange
      difference.
- [ ] Write a wrong `vatCode` for a saved choice in the database and export. Nothing
      must be created: the saved place is checked again first, and the user is sent
      to the settings. A wrong VAT can therefore not reach a draft this way; the
      deletion of a wrong draft is covered by `invoice-export-vat.dbtest.ts`.
- [ ] Billy: export a sale with reverse charge, and check the order of the lines on
      Billy's own PDF.
- [ ] Dinero: choose a default account in the settings, and check that the products
      there are listed with their numbers.
- [ ] Dinero: export an ordinary invoice with ten lines of hours. Check the note, pay
      the amount on the PDF, sync, and check that the invoice becomes paid.
- [ ] Dinero: export an ordinary 25 % invoice to a new client in another country.
- [ ] e-conomic: export an invoice dated outside every open accounting year, and
      check the message.
- [ ] Make a booking fail, for example in a closed period. Check the message, and
      export the invoice again.
- [ ] Delete the test documents or the test account.

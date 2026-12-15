# Ctrip Travel

Ctrip Travel is an English-language Web product for individuals booking flights in China in a local training environment.
The release prioritizes finding an itinerary and completing a simulated booking, followed by managing owned orders, account details and reusable information, reimbursement lookup, Flight status and Airport guide.

## Audience and product surfaces

- Guests can search and book, finish payment within their originating checkout, and use Flight status and Airport guide without signing in.
- Signed-in travelers also manage their own orders, profile, saved records, vouchers and Flight status history.
- Guest orders stay with the originating checkout and never transfer into an account or appear in another session, even when the order number is known.
- The signed-out product home shows the Ctrip Travel heading, a flight search form and Log in and Register in main navigation.
- The signed-in home shows My account with Log out and entry points for Orders, My information, Account security and Personal center.
- Use local sample data, simulated verification and payment, and sample flight and airport information.
- Live airline connections, real messages, real charges and notifications are out of scope.
- Use the public search home as the main product entry so visitors can begin searching immediately.
- Use original styling and a single-column layout where space is tight so search, booking and recovery stay usable on small screens.
- Keep controls labeled and keyboard-operable, show focus, and expose status, validation and empty states as text.

## Search, compare and book

- Default to One way, switch to Round trip with Add return, and support Multi-city with editable ordered legs and a two-leg minimum.
- Select Origin and Destination from the local city picker and let travelers swap them without changing the dates.
- Use the fare calendar for Departure date and Return date, reject past departures, equal cities and earlier returns, and identify incomplete or out-of-order legs.
- Search flights retains criteria on editable results and shows CZ3401, JD5162 and MU5234 for Chengdu to Guangzhou two days ahead using the China local calendar for the sample dates.
- Filter independently by Nonstop only and Airline, and sort by price, departure or punctuality with unknown punctuality listed last.
- For empty results, preserve the query and offer edits or clear the affected filter, and on load failure retry the current criteria and ignore stale responses.
- Use Show fares to open the Economy fare and Book to carry one fare and its complete itinerary into checkout, with inline recovery when a fare has become unavailable.
- For recurring fare comparison, open JD5162 fares, inspect CZ3401 fares and return to JD5162 with the route, dates, filters, sort and list position retained.
- Refund and change rules are read-only for fares and orders, and closing the fare rules restores focus to the original control.

## Checkout and payment

- Show baggage and power bank details in Travel reminders, and keep the draft usable if reminders are unavailable.
- Choose or remove an owner’s Frequent passenger selection within checkout or enter Full name and an ID number with a valid checksum.
- Require valid Contact mobile and explicit booking terms agreement before Submit order, and block invalid input with field feedback while keeping the draft.
- Allow trip protection, baggage, airport drop-off and lounge services to be added and removed independently, and show the latest valid Fee breakdown and total in yuan.
- JD5162 starts at 530 yuan and costs 570 yuan with only the 40 yuan combo insurance added.
- Submit order saves exactly one pending order before opening the cashier, where the traveler chooses Alipay and separately uses Pay now to simulate payment against that order.
- After an interruption, recover the original submission and order, read the saved outcome first and retry payment only while payable, without a duplicate charge or order.
- Show time remaining for an unpaid order against its saved deadline, with a 15-minute sample window so recovery and expiry can both be exercised.
- At expiry a pending order becomes Closed, stays in the saved records and blocks further payment, including after reload.
- Use the latest saved state when payment, cancellation or expiry races, and prevent stale responses or timers from replacing a settled outcome.

## Manage trips and accounts

- In My account then Orders, search by order number and filter by Pending, Paid or Closed, with useful empty and no-match states that never disclose another customer’s record.
- Show the owned itinerary, countdown while payable and saved fare rules in order details, retain list context on return, and resume only the same pending order.
- Offer Cancel order only while unpaid and owned, use Confirm cancellation to retain a Closed record, and let Keep order dismiss the dialog with the original deadline intact.
- Register requires agreement, a mobile verified with demo code 123456, and matching passwords of at least eight characters containing letters and digits.
- Invalid codes, invalid passwords and duplicate mobiles leave the registration form editable without creating an account.
- Log in with Account, Password and Agree to terms or choose local verification code login, keeping bad credentials or stale codes signed out with a retry path.
- Log out ends the account session and prevents private data from appearing on backward navigation.
- My information shows masked contacts and allows valid personal details to be saved, retaining the draft when saving fails.
- Account security requires current-credential verification before changing the password, bound phone or email, with invalid replacements and stale verification blocking the save.
- My account then Personal center and Common information lets the owner search, add, validate and save reusable travelers, mailing addresses, notification contacts and invoice titles.
- Confirm each reusable record removal, preserve the item if removal fails or is dismissed, and keep existing itinerary details readable after successful removal.

## Reimbursement and travel information

- In More services then Reimbursement vouchers, show the signed-in owner’s paid orders from today without voucher applications and expose older qualifying trips via View more orders from the past year.
- Keep issuance rules available when no trip qualifies, exclude unpaid, Closed, foreign and already applied orders, and show existing vouchers as Pending, In progress or Completed.
- Voucher access is limited to eligibility, issuance rules and existing progress.
- Under Flights then Flight status, guests and signed-in travelers can query by number or route, open sample departure and arrival details, and return to the retained criteria.
- Separate invalid criteria, no matches and unavailable details, and keep edits and current-query retries accessible.
- Only signed-in customers can persist or reuse their own recent Flight status searches.
- Clear recent searches immediately without confirmation, clear only the signed-in owner’s history, and keep it empty on reload while preserving the current query and results.
- Use Flights then More services and Airport guide without signing in, select a region, and open an airport to see sample weather, Facilities and Ground transport.
- Keep the directory usable for empty regions and show missing weather, facility or transport data without blocking other sections.

## Deferred actions and verification

- Refund execution, rebooking, new voucher requests and a separate marketing page are deferred, and account security in this release covers changes with current-credential verification.
- Browser coverage is pending with the worker or configured verification runner.

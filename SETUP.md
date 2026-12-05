# Gravcap Back Office: setup

This is a step-by-step guide. Do the parts in order. Anything in a `grey box` is something to type into Terminal (Mac) or PowerShell (Windows).

Until Square and Xero are connected, the app runs on **example data**. Every example screen shows a yellow **Example data** tag. None of those numbers are real.

---

## Part 0: What you need before starting

| Account | Cost | Who creates it |
|---|---|---|
| Cloudflare account for Gravcap (hosts the app and its database) | Free plan is enough to start | Aaron |
| Square Developer account (log in with the Gravcap Square owner login) | Free | Aaron |
| Xero Developer account (log in with the Xero login that has **Adviser** access to Gravcap's org) | Free on the Starter tier, which allows up to 5 connected orgs | Aaron |
| A computer with Node.js 20 or newer (https://nodejs.org → "LTS" → install) | Free | |

You never need to send passwords to anyone. Each of these steps uses its own sign-in page.

---

## Part 1: Try it on your own computer (optional, about 5 minutes)

1. Open Terminal in the `app` folder.
2. `npm install`
3. `cp .dev.vars.example .dev.vars`
4. Make an encryption key: `node -e "console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'))"`. Paste the result after `TOKEN_ENC_KEY=` in `.dev.vars`.
5. `npm run db:migrate:local`
6. Create your manager login without being given a password: `npm run seed:admin -- --invite --email you@example.com --name "Aaron" --base-url http://localhost:8787`. It prints a one-time set-password link (valid 7 days). To set a password from the command line instead, run `GRAVCAP_ADMIN_PASSWORD='your-long-password' npm run seed:admin -- --email you@example.com --name "Aaron"`.
7. `npm run dev`, then open http://localhost:8787 and sign in.
8. Go to **Settings → Example data → Load example data** to see every screen filled in.
9. Run the tests with `npm test`.

---

## Part 2: Live Cloudflare setup (current status)

The app is online on Aaron's **your-cloudflare-login@example.com** Cloudflare account (Free plan). The earlier Wilton Entertainment account is no longer used for this app.

Wrangler commands for this account must use:

```
export XDG_CONFIG_HOME=/workspace/gravcap-backoffice/wrangler-home-dwac
export CLOUDFLARE_ACCOUNT_ID=1b11231e783d08cfb415de37f13dc136
export WRANGLER_SEND_METRICS=false
```

Do not use any other Cloudflare login (the Wilton Gravcap attempt, Rescue Reels, or Brain Media) for this app.

| Item | Value |
|---|---|
| Cloudflare account email | your-cloudflare-login@example.com |
| Cloudflare account id | `1b11231e783d08cfb415de37f13dc136` |
| Plan | Free |
| Worker name | `gravcap-backoffice` |
| workers.dev subdomain | `gravcapbrewing` (`gravcap` was already taken) |
| Live URL | https://gravcap-backoffice.gravcapbrewing.workers.dev |
| D1 database name | `gravcap-backoffice` |
| D1 database id | `015bb809-cba9-48ce-bd99-7fe6249abdb1` (Eastern North America) |
| Manager login email | you@example.com (set-password link; no password was generated) |
| Square / Xero | Not connected yet. The app stays in example-data (`fixture`) mode until those secrets are set. |

**Already done**
- Cloudflare account (your-cloudflare-login@example.com, Free plan) connected with Wrangler.
- workers.dev subdomain registered: `gravcapbrewing`.
- D1 database created and both migrations applied.
- Example staff, schedule, sales, bottle counts and uploads loaded (all flagged as example data). No qa-admin or test employee logins.
- Worker deployed; `TOKEN_ENC_KEY` set with `wrangler secret put` (not stored in the repo).
- Manager set-password link issued for you@example.com (works once, expires 7 days from issue).

**Still needed from Aaron**
1. Open the set-password link and choose a password of at least 10 characters. You'll land on the manager dashboard. Screens show yellow **Example data** tags until Square and Xero are connected.
2. Connect Square (Part 3) and Xero (Part 4) when you have those developer apps.
3. Optional later: add a custom domain such as `office.gravcapbrewing.com` under **Workers & Pages → gravcap-backoffice → Settings → Domains & Routes**. Then change `APP_BASE_URL` and the Square and Xero redirect URLs below.

## Part 3: Connect Square

**A. Create the app**
1. Go to https://developer.squareup.com/apps and sign in with the Gravcap Square owner account.
2. Click **+** (Create an app). Name it `Gravcap Back Office`.
3. Open the app and go to **OAuth** in the left menu.
4. At the top, pick **Sandbox** to test first, or **Production** when you're ready for real data.
5. In **Redirect URL**, enter `<APP_BASE_URL>/api/square/callback`, for example `https://gravcap-backoffice.gravcapbrewing.workers.dev/api/square/callback`. Save.
6. Copy the **Application ID** and the **Application Secret** (click Show).

**B. Give them to the app**
1. `npx wrangler secret put SQUARE_CLIENT_ID` and paste the Application ID.
2. `npx wrangler secret put SQUARE_CLIENT_SECRET` and paste the Application Secret.
3. In `wrangler.jsonc`, set `"SQUARE_MODE"` to `"sandbox"` (testing) or `"production"` (real), then run `npx wrangler deploy`.

**C. Connect**
1. Sign in to the app. Go to **Settings → Square → Connect Square**.
2. Square shows which permissions are requested: merchant profile, team members, timecards/schedules, orders, payments and items (all read-only). Click **Allow**.
3. Back in the app, go to **Staff & Schedules → Sync from Square**. The example data is replaced by your real team, schedule and sales.

**Optional: let approved schedule requests change Square automatically**
- In `wrangler.jsonc`, set `"SQUARE_SCHEDULE_WRITE": "1"`, deploy, then click **Disconnect** and **Connect Square** again. Square will now also ask for timecard *write* permission.
- If this is left off, approved requests are marked **Approved: update in Square** and you move the shift in Square yourself.

## Part 3.5: Kitchen orders from Square (webhook) and the iPads

The Kitchen iPad and the Server iPad work on **example orders** (clearly labeled) until Square is connected. When it is, real orders appear within a second or two through a Square **webhook**. The app also checks Square every few seconds as a backup, so a missed webhook never loses an order.

**A. Add the webhook in Square** (do Part 3 first, so the app is connected)
1. Go to https://developer.squareup.com/apps, open **Gravcap Back Office**, and choose **Webhooks → Subscriptions** in the left menu.
2. At the top, pick **Sandbox** (testing) or **Production** (real orders). Each has its own subscription.
3. Click **Add subscription**. Name: `Gravcap kitchen`.
4. **Notification URL:** `<APP_BASE_URL>/api/square/webhook`, for example `https://gravcap-backoffice.gravcapbrewing.workers.dev/api/square/webhook`. Type it exactly. Square signs each message using this address, so a different spelling makes every message fail.
5. **Events:** tick `order.created` and `order.updated`. (`order.fulfillment.updated` is optional and also works.)
6. **API version:** the newest one in the list. Click **Save**.
7. On the subscription, click **Show** next to **Signature key** and copy it.

**B. Give the key to the app**
1. `npx wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY` and paste the signature key.
2. `npx wrangler deploy`.
3. Back in Square, click **Send test event** on the subscription. It should say **200**. If it says 403, the key or the address doesn't match what's above. If it says 503, the secret isn't set yet.

**C. Pick the food categories**
1. In the app, go to **Staff & Schedules → Kitchen board and Square orders**.
2. Tap each Square category that the kitchen cooks (for example Burgers, Sandwiches, Sides). Items in any other category, like beer and cocktails, never show on the kitchen screen. Press **Save kitchen settings**.
3. The ticket colors are yours to set there too: yellow after 8 minutes and red after 15 by default.

**What to know**
- The Square permissions this uses are the ones from Part 3: orders, payments and items (all read-only). Nothing is written back to Square. "Ready" and "Picked up" live in this app.
- **Server name** comes from the team member on the order's payment. An open tab that hasn't been paid yet has no payment, so its ticket shows "SERVER not set" until it is.
- **Order number** is a running number for the day (1, 2, 3 …) in the order tickets arrive. **Customer number** is read from the Square ticket name, so name tickets like `Cust 12` or `12`; `Table 4` in the name shows as the table.
- An item with no Square category never shows on the kitchen screen. Give every food item a category.
- If Square can't be reached, the iPad keeps the last orders on screen and shows a red notice.

**Servers' phones ("My open tickets")**
- Each server gets a read-only **My open tickets** button on their phone's My Schedule screen. They must be in the **Server** group, and their login must be linked to their Square name: **Staff & Schedules → Server phone view** (pick the person's Square team member). One Square person links to one login.
- The phone shows that server's tickets with the same item check marks the cooks tap, and Cooking / Partly ready x/y / Almost ready / Ready. It can't change anything. Picked up stays on the Server iPad.
- Managers can open any server's tickets from the same card (**View tickets**).

**D. Set up each iPad** (Kitchen, Server; the Brew iPad is set up the same way)
1. Go to **Staff & Schedules → iPad logins**. Type a name (for example `Kitchen iPad by the pass`), choose the type, and press **Create and get set-up code**.
2. On the iPad, open Safari, go to `<APP_BASE_URL>/pair.html`, and type the code. Or open the set-up link on the iPad. The code works once and lasts 24 hours.
3. The iPad opens its own screen. In Safari, tap **Share → Add to Home Screen** so it opens full screen. Turn on **Settings → Display & Brightness → Auto-Lock → Never** and use **Guided Access** (Settings → Accessibility) to keep it on that one screen.
4. To retire an iPad, press **Turn off** next to it. It is signed out right away. Each iPad opens only its own screen, and there are no passwords on iPads. Managers still sign in with two-step login.
5. The Kitchen iPad has an optional **Who's on** button. Cooks pick their name and every check mark is saved under it. Without it, check marks are saved under the iPad's name.

---

## Part 4: Connect Xero

**A. Create the app**
1. Go to https://developer.xero.com/app/manage and sign in.
2. Click **New app**:
   - App name: `Gravcap Back Office`
   - Integration type: **Web app**
   - Company or application URL: your `APP_BASE_URL`
   - Redirect URI: `<APP_BASE_URL>/api/xero/callback`
3. Tick the terms box and click **Create app**.
4. Go to **Configuration**. Copy the **Client id**, then click **Generate a secret** and copy it.

**B. Give them to the app**
1. `npx wrangler secret put XERO_CLIENT_ID`
2. `npx wrangler secret put XERO_CLIENT_SECRET`
3. In `wrangler.jsonc`, set `"XERO_MODE": "live"`, then run `npx wrangler deploy`.

**C. Connect**
1. In the app, go to **Settings → Xero → Connect Xero**. Sign in, pick the **Gravcap Brewing** organisation, and click **Allow access**.
2. If you see more than one organisation, choose Gravcap's in **Settings → Xero → Organisation**.
3. Go to **Xero** in the menu to see P&L, bank balances and unpaid bills.
4. To send an uploaded supplier invoice to Xero, go to **Purchases / Uploads → Upload history → Send to Xero**. It arrives in Xero as a **Draft bill**. Review and approve it in Xero.

**Permissions the app asks for:** `offline_access` (stay connected), `accounting.invoices` (read and create bills), `accounting.contacts` (find or create the supplier), `accounting.settings.read`, `accounting.reports.profitandloss.read` and `accounting.reports.banksummary.read`. Apps created after 2 March 2026 must use these narrower permissions; the older broad ones are not offered.

**Xero rules to know**
- Starter tier is free for up to 5 connected organisations. Gravcap only needs 1.
- Xero's developer terms forbid using Xero data to train AI/ML models, and forbid bots that click around Xero pretending to be a person. This app uses only the official API.
- Xero is retiring "Custom Connections" (no new ones from 1 Dec 2026). This app uses the normal sign-in flow, so it isn't affected.

---

## Part 5: Add employees

1. Go to **Staff & Schedules**. Find the person in **Staff from Square** and click **Invite**.
2. Check the email address and click **Create invite link**.
3. Copy the link and text or email it to them yourself. The app does not send email. The link works once and expires in 7 days.
4. They open it, choose a password of at least 10 characters, and land on **My Schedule**. They can only see their own shifts and requests.
5. To remove someone's access: **Staff & Schedules → App logins → Turn off**.

## Part 6: Day-to-day

- **Schedule requests:** employees tap **Request change** on a shift (day off, different hours, or swap). You'll see a number badge on **Schedule Requests**. Add a note and click **Approve** or **Deny**. The employee sees the result on My Schedule.
- **Liquor variance:**
  1. Go to **Liquor Variance → Products & pour specs**. Set ounces per drink for each Square item.
  2. Go to **Bottle count** and enter a count in tenths (for example 4.3) weekly or at month-end.
  3. The report compares *start + bottles bought − end* against ounces sold. It flags anything over 8%; you can change the threshold in Settings.
- **Uploads:** pick the vendor (Sysco, Liquor distributor, Brewing supplies) and choose the CSV or Excel file. Match the columns the first time; the app remembers them for that vendor.

## If something goes wrong

- **"Square isn't configured"**: the Square secrets or `SQUARE_MODE` are missing. Redo Part 3B.
- **Square/Xero says the redirect URL doesn't match**: the redirect URL in their developer site must exactly equal `APP_BASE_URL` + `/api/square/callback` or `/api/xero/callback`.
- **Xero says "insufficient scope"**: Disconnect and Connect Xero again.
- **Forgot the manager password**: run `npm run seed:admin -- --email you@gravcap.com --name "Aaron" --remote` again. It resets the password for that email.

## Editing the schedule (managers)

On **Staff & Schedules** managers can add, change and remove shifts for the week shown:

- **Add:** tap **+ Add shift** (or the **+** in a day or cell), pick the employee, day, start and end time, and an optional role and note.
- **Change or remove:** tap a shift, edit it and **Save changes**, or tap **Remove shift** and confirm.
- Employees still see only their own upcoming shifts, read-only. A changed shift shows "Updated by your manager" (never who). Any change request they had open for a shift you change or remove is closed automatically.
- Every change is recorded (who, what, when). Hover a shift, or open it, to see "Edited by …" and its history.

**Square.** If `SQUARE_SCHEDULE_WRITE` is `1` and Square is connected, changes are written to Square (and the employee is notified by Square). Otherwise the change is saved here and the shift is tagged **Update in Square**; a **Changes to make in Square** list tells you what to repeat in Square Team, and **Done in Square** clears it. A Square sync never overwrites a shift that is still waiting on you. Example shifts only ever change inside this app.

Deploying this needs migration `0003_shift_editing.sql` (`npx wrangler d1 migrations apply DB --remote`).


## Sign-in security (managers)

Managers (Aaron, Michelle, and any later admin login) must add a second step after their password, the next time they sign in:

1. **Touch ID or Face ID (recommended).** On the set-up screen, tap **Set up Touch ID / Face ID**. Your Mac or phone will ask for your fingerprint or face. You can add more than one device later from **Settings → Sign-in security**.
2. **Authenticator app (backup).** Install [Google Authenticator](https://support.google.com/accounts/answer/1066447) or Authy on your phone, scan the QR code (or type the key by hand), and enter the 6-digit code.
3. **Backup codes.** You'll be shown 8 codes once. Print them or keep them somewhere safe. Each code works only once. If you lose your phone and your computer, a leftover backup code still gets you in.

Employees can turn this on if they want, from the bottom of **My Schedule**. It is not required for them.

**If someone is locked out:** a manager goes to **Staff & Schedules → App logins → Reset 2-step login**. That turns off their passkeys and authenticator app, signs them out, and they set it up again at the next sign-in. You can't reset your own, so two managers can help each other. This is recorded in the security log.

**If the password is typed wrong too many times**, or too many sign-in attempts come from one place, the app waits a little while before allowing another try. The message is the same whether or not the email exists.

This feature needs migration `0004_security_hardening.sql`. Apply it on the live database (`npx wrangler d1 migrations apply DB --remote`) before deploying the new code.

Local development: `npm run dev` uses inspector port **9339** so it doesn't collide with Chrome automation on 9229. Open the app at **http://localhost:8787** (not 127.0.0.1) when testing Touch ID or Face ID — browsers only allow passkeys on `localhost` or the live site.

## Recipe books (bartenders and brewers)

**What it is.** Two shared books: **Drink Recipes** and **Brewing** (beer, wine and cider). Each recipe has one master version that everyone in that group sees. Open it from **Recipe Books** in the back office, or from **My Schedule → Recipe books** for employees.

**Groups.** Go to **Staff & Schedules → App logins** and tap the group chips on a person's row: **Bartender, Cook, Server, Brewer**. A person can have several. Managers see everything, so they have no chips.

| Group | Sees |
| --- | --- |
| Bartender | Drink Recipes |
| Brewer | Brewing |
| Cook, Server | No recipe book yet. The Recipe books link doesn't show for them, and the server refuses (403) if they try the address directly. |
| Manager | Everything, plus Approvals, version history and Activity |

**Adding and changing recipes.**
1. Anyone in the group can tap **Add a drink / Add a recipe** or **Suggest an edit** on a recipe.
2. It goes to **Approvals**, which only managers see (a number badge shows what's waiting).
3. A manager opens it, sees exactly what changed (additions in green, removals in red), and taps **Approve**, **Decline** (a note is required) or **Edit, then approve**.
4. Approving an edit makes a new version (v2, v3…). Old versions are kept under **Version history**. Everyone else only sees the current version.
5. Managers can edit recipes directly. That also makes a new version.
6. **Activity** lists every submission, approval, decline, edit, group change and batch, with who and when.

**Batches.** Brewers (and managers) see a **New Batch** button on the Brewing screen. The form gives the batch an ID automatically (`GC-2026-001`, then `-002`…; one count across every recipe, restarting each year), and asks for the recipe (a drop-down of the current approved recipes), the brew date, the brewers, the tank and optional notes.
- **Brew date** fills in with today's date (Eastern time) from the moment the form is opened. It can be changed. The moment the form was opened is saved too.
- **Tank** is a drop-down of FV1–FV6 and BT1–BT3 (the confirmed 6 fermenters and 3 brite tanks; the names are placeholders), or type your own under **Other**.
- The batch is **locked to the recipe version** that was current when it started. Recipe edits made later don't change a batch that's under way.
- The checklist walks every step, from cleaning and sanitizing to the post-brew clean. Each check-off records who and when, with an optional reading (gravity, temperature) and note. Undoing a step asks "are you sure?", and only the person who checked it, or a manager, can undo it.
- **Batches** (tab) lists batches in progress and completed ones, with progress and the current step. A manager opens any batch to see who checked what and when, plus the full activity log. The page refreshes itself every 15 seconds, so you can watch a brew live.
- A brewer can mark a batch complete when every step is checked. A manager can complete one early, or reopen a finished one.

**The brew-system iPad (Brew iPad).** A wall-mounted iPad runs its own locked screen at `/brew.html`. It has no menu, no header links and no way out to the rest of the app; the only controls are **New Batch**, the batch checklist, and **Sign out / switch brewer**. The checklist is built for a mounted iPad (landscape or portrait): very large check-off buttons for wet or gloved hands, the next step pinned on screen, a progress bar and the batch ID always visible, timers on steps that have a duration (they keep running if the page reloads and sound a tone at zero), and the screen stays awake (Screen Wake Lock).
1. **Pair the iPad.** A manager adds a **Brew iPad** device in the back office and opens the pairing link on the iPad (device logins are described with the device setup). The iPad stays paired; the device has no password and can't open anything but this screen.
2. In Safari on the iPad, tap **Share → Add to Home Screen** and open it from the new icon. It runs full screen. Settings → Display & Brightness → Auto-Lock → **Never** keeps it on all day, and Settings → Accessibility → Guided Access can lock the iPad to this app.
3. **Each brewer sets their own PIN, once.** On their phone or computer, sign in as usual, open Recipe Books → **Batches**, and use **Your brew iPad PIN** (4 to 6 digits; repeats like 1111 and runs like 1234 are refused). Only a salted hash is stored. Nobody else can see or set it. If someone forgets, a manager clears it (Staff & Schedules, under their groups) and the brewer sets a new one.
4. **On the iPad:** pick your name from the Brewer group, type your PIN, and you're in. Your name is recorded as the batch's brewer and on every step you check off. Five wrong PINs lock that person for 5 minutes. A new person signing in replaces the previous one.
5. **After 10 minutes without a tap** (a warning with a countdown shows for the last minute), the checklist stays on screen in a locked, read-only state. Timers keep running and sounding. The next time someone taps a button (check off, undo, New Batch, and so on), the iPad asks for a name and PIN; after a successful PIN the action continues as that brewer. **Sign out / switch brewer**, used while still signed in, returns to the name picker. Your batch stays in progress either way. A step timer that runs out while the screen is locked still sounds.
6. Only people in the **Brewer** group appear. Managers who aren't in the Brewer group don't, and nobody on the iPad ever has manager rights (they can't reopen batches or see the activity log).

Not built: passkeys for the brew iPad. The PIN is the fast sign-in.

**Starter content.** The first time anyone opens a book, the app loads the 102 IBA official cocktails and six starter brewing recipes (4 beers, 2 wine/cider). The brewing recipes are generic starters, scaled to 7 bbl (217 gal), not GravCap's own. Edit or replace them. Sources and what is confirmed vs. assumed are in `SOURCES.md`.

**Deploying.** This needs migration `0005_recipes.sql`. Apply it before the new code goes live: `npx wrangler d1 migrations apply DB --remote`. Nothing else to configure.

**Trying it locally** (use ports that don't collide with other tools): `npx wrangler dev --local --port 8788 --inspector-port 9340`.

## Drink check-in timer (servers)

**What it does.** When a drink is rung in at the register, the app starts a timer. A few minutes later (the pour), plus a check-in time for that kind of drink, the order's **server** gets **one** nudge: "Check on Cust 41 · Table 6. Pint rung in 29 min ago. Ask if they're ready for another." The nudge arrives as a phone alert (see Phone alerts below) and also as a **Check on…** card at the top of the server's **My open tickets** screen. **Checked in** clears the card.

**It uses the Square connection you already have.** Drinks come in through the same webhook as kitchen orders (Part 3.5), so there is nothing new to switch on in Square. Until Square is connected, **Drink Check-ins → Load example drink tabs** shows a made-up night so you can see every behavior.

**Set it up (managers): Drink Check-ins in the left menu.**
1. **Drink types and check-in times.** Tap the Square categories that count as drinks and sort them into types (Pint, Cocktail, Wine, Flight, Other drink are there to start). Each type has a **check-in estimate** in minutes. These are estimates only: they're used until the bar's own numbers replace them. A category that isn't in any drink type is ignored. A category that is a *food* category on the kitchen board should stay out of drink types.
2. **Timing and learning.** Pour time (default 4 min), what share of a learned gap to check in at (default 85%, so the check-in lands just before they'd normally reorder), the most nudges per tab (default **1**), and how many samples each kind of learning needs. There's also an on/off switch.
3. **Learned paces** shows, for each drink type and time of day (before 5 pm, 5 to 8, 8 to 11, 11 pm and later), the minutes a new tab will get and whether that is still your estimate or has been learned. **Recent check-ins** lists the last 25 with who, what and why (for example "Learned from this tab (1) + the house (14)").

**How it learns (all automatic).**
- A **reorder gap** is the time between one round of drinks on a tab and the next, minus the pour time. Gaps under 3 minutes (an add-on) or over 2 hours (a new visit) are ignored.
- **This tab** (weight 3): one reorder on the tab is enough to adjust that tab's next check-in.
- **This guest across visits** (weight 2): **only for guests who opted in to rewards.** Needs 3 reorders. Guests who didn't opt in are never tracked. The app doesn't store a customer name anywhere in this feature, and the manager screens only count guests. If a guest leaves the rewards program, what was learned about them is erased.
- **The house** (weight 1): everyone's gaps for that drink type at that time of day. Needs 8 samples.
- The check-in time is the weighted average of the levels that have enough samples. If none do, your estimate is used.
- **A tab** is found from the Square ticket name (`Cust 12`, then `Table 4`). A new drink on the same open order, or a new order with the same name, counts as a reorder. An order with no ticket name is its own tab, so it can't be learned from.
- **One nudge per tab.** A new round on the tab replaces the waiting nudge (the guest is clearly being looked after). Once a tab has had its nudge, no more are sent for it, unless you raise **Most nudges per tab**. Canceled orders stop a nudge. A nudge more than 20 minutes late is dropped.

**Who gets it.** The team member on the order's payment, matched to their app login by **Staff & Schedules → Server phone view**. Square only puts a team member on an order once it has a payment, so a tab that hasn't been paid yet has no server and its nudge is recorded as **Not sent: no linked server login**. Pay-per-drink bar orders work fully.

**When it fires.** Nudges are checked every minute by a Cloudflare scheduled job (`triggers.crons` in `wrangler.jsonc`, nothing to set up) and also whenever an iPad, a phone or Square's webhook talks to the app.

**Deploying.** This needs migration `0008_drink_timer_push.sql`: `npx wrangler d1 migrations apply DB --remote` before the new code goes live.

## Phone alerts (web push)

Phone alerts are standard web push: a staff member taps **Turn on alerts** once on their phone, and the app can then buzz it, even when the app isn't open. It is built to be reused: drink check-ins use it now; "order ready" and tank temperature alarms can send through the same `pushToUsers`, `pushToGroup` and `pushToAdmins` functions in `src/push.js` with their own `kind`.

**The secrets (not set anywhere yet).** The alerts button stays hidden for staff until all of these exist. Managers see a "needs a one-time setup" note on **Drink Check-ins**.

| Secret | What it is |
| --- | --- |
| `VAPID_PUBLIC_KEY` | The app's public alert key (a long text starting with `B`). Safe to expose; the browser needs it. |
| `VAPID_PRIVATE_KEY` | The matching private key. Keep it secret. |
| `VAPID_SUBJECT` | A contact for the phone makers' push services, written `mailto:you@example.com`. Optional (the app's web address is used if it's missing), but set it. |

1. In the `app` folder run `npm run vapid`. It prints a new key pair and a `VAPID_SUBJECT` line. Nothing is saved or sent anywhere.
2. Set each as a Worker secret, for the Gravcap account (Part 2): `npx wrangler secret put VAPID_PUBLIC_KEY`, then `VAPID_PRIVATE_KEY`, then `VAPID_SUBJECT`, pasting each value when asked. (For local testing, put them in `.dev.vars` or a file passed with `wrangler dev --env-file`.)
3. No deploy is needed for secrets to take effect. **Do not generate a new pair later**: phones signed up under the old key stop receiving alerts until their owners tap **Turn on alerts** again.

**On a phone.**
- **Android (Chrome):** open **My Schedule** or **My open tickets**, tap **Turn on alerts**, and allow notifications.
- **iPhone and iPad:** Apple only delivers web alerts to apps added to the Home Screen (iOS 16.4 or newer). In Safari tap **Share → Add to Home Screen**, open Gravcap from the new icon, sign in, and tap **Turn on alerts**. In Safari itself the app shows these steps instead of a button.
- **Send a test** and **Turn off** are on the same card. Managers can turn alerts on from **Drink Check-ins → Phone alerts**, which also lists who has a phone signed up.
- The app only sends to the phone makers' own push services (Google, Apple, Mozilla, Microsoft). Alerts carry no private details: a tab label like "Cust 41" and the drink type.

## HR documents, signing and pay forms (owners)

**What staff see.** The Employee Handbook (read-only) and the Handbook Acknowledgment (signature required) are in **HR Documents** in the back office. They start **unassigned on purpose**, so nobody is locked out the moment this is deployed. Open each card, press **Change who gets it**, choose **All employees** (or specific groups) and press **Save**. From then on, anyone who hasn't signed sees only the signing screen until they do. Owners and managers are never locked out, but still see the "Documents to sign" banner.

**Countersigning.** When someone signs, **HR Documents** shows a **Countersign** button on their row (Aaron or Michelle type their name and tick the e-sign box). The employee can download the signed PDF at any time.

**Clock-in alerts (Square).** Square can't be blocked from the app, so when an employee with unsigned required documents clocks in, owners and managers get a phone alert (once per shift) and a card on the Dashboard, Staff and HR Documents screens. To turn on real clock-in alerts:
1. In Square's developer dashboard, open the same webhook subscription as Part 3.5 and tick the event **`labor.timecard.created`** (also `labor.timecard.updated` is fine). The `TIMECARDS_READ` permission is already requested when you connect Square (reconnect Square once if it was connected before this update).
2. The app also checks Square for open timecards every few seconds as a backup.
3. Until Square is connected, **HR Documents → Clock-in alerts & Pay link → Simulate a clock-in** shows a clearly labeled example. Turn alerts off in **Settings → Staff documents & pay**.

**Pay & tax forms (Xero).** **Settings → Staff documents & pay** holds the link behind the staff **Pay & tax forms (Xero)** button. It starts as `https://me.xero.com` (Xero's employee sign-in) and stays hidden from staff until you turn on "Show the Pay & tax forms button". Replace the link with your own Xero Payroll employee link when payroll is set up. W-4 and MI-W4 are filled in inside Xero; this app only keeps a "done" tick on a checklist and never stores tax details, SSNs or bank information.

## Manuals (PDFs)
The five role manuals live in `public/manuals/` (Owners, Server, Bartender, Brewer, Cook). The Worker runs first for `/manuals/*`, so they are not public: you must be signed in (or be a paired iPad). Managers open all five from **Manuals** in the sidebar (or **More** on a phone). Staff get a **Manual** button for their own role (Server, Bartender, Brewer, Cook). The Owners manual is managers-only. To update a manual, replace the PDF in `public/manuals/` (same file name) and run `npx wrangler deploy`.

## Server ordering (servers place food and drink orders from the app)

**Status: built and tested locally with a sample menu. Not deployed.** It does nothing until Square is connected for real and a manager turns it on.

**What it does.** A server opens **Take an order** on their phone (button on the My Schedule screen), enters a table number and/or a name for the tab, taps items from the Square menu (sizes, required choices like cook temperature, add-ons, a note), reviews, and taps **Send order**. The app creates one open order in Square (so it's a real Square order for that tab). Food shows up on the kitchen iPad right away. Drinks show up on the **Bar** screen (a button for bartenders) and the bartender gets a phone alert. Servers can add rounds to a tab from **My tabs**.

**Square limit to know about.** Square's own register app and Order Manager only list an order created through the API after it's paid. An unpaid tab is real in Square (visible to the API, reports, and this app) but doesn't appear on the register. That's why drinks use the in-app Bar screen. Payment and close-out are still done in Square.

**Food, drink or neither.** Taken from the Square category. Categories that look like beer, wine, cocktails, soda and so on go to the Bar. Merch, gift cards and retail go to "Square only". Everything else goes to the kitchen. Managers can change any category (and hide categories) in **Server Ordering** (sidebar, or `/pos.html#tools`).

**To connect it for real (what's needed):**
1. In the Square Developer Dashboard create an application (production) with this redirect URL: `https://gravcap-backoffice.gravcapbrewing.workers.dev/api/square/callback`.
2. Set secrets: `SQUARE_CLIENT_ID`, `SQUARE_CLIENT_SECRET`, `SQUARE_WEBHOOK_SIGNATURE_KEY` (see Part 3), and the webhook subscription from Part 3.5.
3. In `wrangler.jsonc` set `SQUARE_MODE` to `production` and `POS_ORDERING` to `"1"` (this adds the ORDERS_WRITE permission when connecting). Deploy, then connect Square from Settings. If Square was already connected before this, disconnect and connect again so it asks for the new permission.
4. Link each server to their Square team member (Settings, the existing server link).
5. Under Server Ordering, check where each category goes, then turn on "Let servers order from the app".
6. Do one live test order on a real table-less tab and cancel it (Server Ordering, My tabs, Cancel tab).

**Local testing:** with Square not connected, everything runs on a sample menu and is labeled "example" on every screen. Example orders never reach Square.

### Paying a tab (Square Terminal or the bartender's register)

**Status: built and tested locally with a sample Square. Not deployed.** Needs migration `0011_pos_payments.sql`.

Two ways to pay, and both close the tab in our app:

1. **Pay on Terminal.** A server (or the bartender or a manager) taps **Pay** on a tab, picks a Terminal, and the Terminal shows the itemized order and asks the guest for a tip. The app creates a Square Terminal checkout tied to the tab's existing Square order, so Square itself marks that order paid and completed. The screen shows Waiting for the Terminal, then Guest is paying, then Paid (with the tip). It updates by itself (the phone checks every 2 seconds, and Square's webhook plus a once-a-minute background check finish it even if the phone is locked). Tips use the Terminal's own saved tip choices. The Terminal charge always equals the Square order total, tax included (the app asks Square to apply the taxes and discounts set up in Square's catalog). A tab can't take new items while a Terminal payment is out, and a payment can be canceled from the phone.
2. **Register.** The server taps "Ask the bartender to ring it in" (she gets a phone alert and the tab moves to the top of her **Register** list). She opens the tab, sees the items, quantities, choices and total in large type, rings it in on the Square register, and taps **Mark paid on register**.

**Why the register path cancels the Square order.** Square has no way to attach a sale rung on the register to an order that the API created, so the register sale and the app's order are two separate records of the same food. If we left the app's order open it would hang around in Square forever (and would double count if anyone ever paid it). So **Mark paid on register** cancels the app's Square order (Square's UpdateOrder, state CANCELED, which Square allows for an open order that has no payment). A canceled order isn't a sale, so sales reports only count the register's sale. The kitchen ticket is not touched, so food still cooking keeps showing on the kitchen iPad. If Square doesn't answer, the tab is not closed (so it can't be left half done) and the bartender is told to try again. A manager can "close here anyway"; the tab is then flagged so someone cancels that order in the Square Dashboard.

Compared with Terminal payments: a register sale shows the items Square sees on the register (what she rings in), not the app's modifiers and notes, and the tip is entered on the register, so the app records the tab total but not the tip.

**To set it up for real (what's needed from Aaron):**
1. `POS_ORDERING` must be `"1"`. That makes the Square sign-in also ask for `PAYMENTS_WRITE` (take payment on a Terminal) and `DEVICE_CREDENTIAL_MANAGEMENT` (pair Terminals), next to `ORDERS_WRITE` and the read permissions the app already uses. Disconnect and reconnect Square once so it asks for the new permissions.
2. In the Square Developer Dashboard, add `terminal.checkout.updated` to the same webhook subscription as the order events (Part 3.5). Without it the app still works (it polls), just a few seconds slower.
3. Under Server Ordering, Tools, **Square Terminals**: tap Pair a new Terminal, then on the Terminal sign in with "Use a device code" and type the code shown (it works for 5 minutes). Do this once per Terminal and name each one (Bar counter, Patio). Square Terminal software should be current; checkouts tied to an order need Terminal software 6.62 or newer.
4. Test with one real tab: send it, pay it on the Terminal, check the tab closes and Square shows the order paid; then another tab through the register path and check Square shows it canceled and only the register sale counts.

Square only lets a Terminal be paired through its own device code (the Dashboard's code doesn't work for this).

**Sample Terminals.** While Square isn't connected, the app ships with two made-up Terminals, "Bar Terminal" and "Patio Terminal", so the whole pay flow can be tried. They are added once; rename, turn off or remove them under Tools, Square Terminals, and pair the real ones there once you know how many you have.

### Guests on a tab: loyalty lookup and "Check on guest" (responsible service)

**Status: built and tested locally with sample guests. Not deployed.** Needs migration `0012_pos_guests.sql`.

- **Find customer** is the first thing on every new order (and on each tab in My tabs). Search Square customers by phone (all 10 digits, or the last 4) or by name. Each result shows the Square Loyalty balance. If nobody is found, **Add new loyalty member** (first name, last name, phone) makes the Square customer and their loyalty account. Square's customer search can't search by name, so the app keeps a name list it refreshes from Square twice a day.
- The guest is put on the Square order (`customer_id`), and their name shows on the tab, the kitchen ticket, the Bar screen and the register close-out.
- **Loyalty points.** Square doesn't add points to orders the app made by itself, so when a tab is paid on a Terminal the app asks Square to add the points for that order (AccumulateLoyaltyPoints). For a tab rung in on the register, the bartender adds the guest by phone on the register before taking payment; the close-out screen reminds her.
- **The guest's usual pace comes from the existing drink check-in timer** (above), not a separate system. Attaching a loyalty member opts them in to the timer's guest level, so tonight's rounds are recorded under them and their past visits (the gaps between rounds, and how many drinks per visit) set tonight's timer. The tab shows "Usual: 1 drink / ~35 min, usually 3 per visit", "Tonight: 2 drinks, last 20 min ago", and a **Check on guest** bar that turns red when it's due. My tabs is sorted with whoever is due on top. Flags show when tonight's gaps are well under their usual (under 75%), or when they're at or past their usual count. A guest needs 3 past gaps before their own pace counts (the timer's "guest" minimum in Drink timer settings); until then it says "still learning".
- **History starts when this goes live.** Visits counted are tabs from the app plus Square orders that already carry the guest (the kitchen webhook feeds the timer). Older Square history isn't imported: Square orders don't record when each drink was rung in, only when the order opened and closed.
- **Owner limits (Tools, Responsible service):** most drinks in X hours, and minimum minutes between drinks, counted per guest across their tabs tonight. Passing one is a clear warning, never a block: the server sees it and can **Send anyway (logged)**; the bartender sees the same warning on that drink ticket, and making it is logged under her name. Limits only apply once a guest is on the tab (a whole table's tab would trip them every round). The log under Tools shows every warning and who went ahead.
- **Permissions.** With `POS_ORDERING = "1"`, the Square sign-in also asks for `CUSTOMERS_READ`, `CUSTOMERS_WRITE`, `LOYALTY_READ` and `LOYALTY_WRITE`. Reconnect Square once so it asks for them. Without a Square Loyalty program, lookup still works; it just shows no points.
- **Sample mode:** four clearly fake guests (phones (555) 555-0101 to 0104). A has 240 points and a usual ~35 min / 3 drinks; B has 85 points and a usual ~22 min / 5 drinks; C is a new member with no history; D is a customer who isn't in loyalty (no pace is kept for non-members).

<!-- events branch -->
## Events and tickets (replaces SimpleTix)

Owners set up events in the back office (**Events & Tickets**). Guests buy tickets at `<APP_BASE_URL>/tickets/` on their phone and pay on Square's own checkout page. Staff scan tickets at the door at `<APP_BASE_URL>/checkin`.

**The switch: `EVENT_TICKETS`** (in `wrangler.jsonc` → `vars`)
- `"0"` (the default): ticket sales are off. The public tickets page says there are no events on sale, and nothing touches Square.
- `"sample"`: practice mode. The owner can load four clearly fake events ("SAMPLE: Trivia Night", "SAMPLE: Euchre Night" and two ticketed ones) under **Events & Tickets → Settings**. Checkout goes to a pretend payment page in the app. No card is charged, nothing is sent to Square, and every sample page has a yellow "Sample" banner. Remove the sample events from the same Settings screen before going live.
- `"1"`: live. Checkout goes to Square.

**Going live**
1. Set `EVENT_TICKETS` to `"1"` and deploy.
2. Reconnect Square (**Part 3**, press **Connect Square** again). With the switch on, the app asks Square for these extra permissions: `ORDERS_WRITE` and `PAYMENTS_WRITE` (make the checkout and do refunds), `CUSTOMERS_READ` and `CUSTOMERS_WRITE` (link each buyer to a Square customer so they show in Square and Loyalty), `LOYALTY_READ` and `LOYALTY_WRITE` (add loyalty points). Until you reconnect, checkout shows "Square isn't connected for tickets yet".
3. In the Square webhook subscription from **Part 3.5**, also tick `payment.created`, `payment.updated`, `refund.created` and `refund.updated`. You use the same URL and the same signature key. You don't need a second subscription.
4. **Events & Tickets → Settings:** pick the Square location, pick any Square taxes that apply to tickets (none by default; Michigan generally doesn't tax admissions, but check with your accountant), set an optional fee (a dollar amount per paid ticket and/or a percent of the ticket price, added as a Square service charge), the support email shown to guests, and how long tickets are held while a guest pays (15 minutes by default).

**How a purchase is confirmed.** When a guest presses **Continue to payment**, the app holds their tickets (so the event can't oversell) and makes a Square checkout link for that order. Tickets are issued only after the app reads the order back from Square and sees a completed payment for the full amount. The app checks in three ways: Square's webhook, the guest's return to the confirmation page, and a check every few minutes as a backup. A hold that isn't paid in time is released. If a guest pays after their hold ran out, they still get their tickets, and the order is flagged "oversold" in the report so you can decide what to do.

**Free events (trivia, euchre).** Tick **Free event, no tickets needed** in the event editor. There are no tickets, checkout, emails or door check-in for it; the ticket, capacity, sales, email and door sections are hidden. The public page says "Free, no tickets needed" with **Add to Google Calendar**, **Add to Outlook / Apple Calendar** (a downloadable `.ics` file with the time, address and description) and **Add to Outlook.com**. An event that already has paid tickets can't be switched to free.

**Tickets and email.** After paying, the guest lands on their tickets page (one QR code per ticket, **Copy link**, **Print**) and is emailed their tickets: a header picture, the date, time, doors, venue and "where inside", one QR code and code per ticket, a **View my tickets** button and a "Good to know" box. Square also sends its own payment receipt. The header is set per event in the editor (**Ticket email → Email header picture**, plus an optional headline); without one the email uses the event picture, then the default header from **Settings → Ticket email**, then a plain GravCap logo header. Every email is saved, so owners can open it (**View email**) or send it again (**Resend tickets**) from the event's report.

Email only goes out when all of these are true: `EVENT_TICKETS` is `"1"`, **Settings → Ticket email → Email provider** is **Brevo**, the `BREVO_API_KEY` secret is set, and a From address is filled in. Otherwise each email is saved as a preview and nothing is sent. Sample orders are never emailed.

**Setting up Brevo to send ticket emails** (this is the same service used for the Tom Arnold show email)
1. In Brevo (brevo.com; the free plan sends 300 emails a day), open **Senders, Domains & Dedicated IPs → Domains** and add `gravcapbrewing.com`. Brevo shows 3–4 DNS records (Brevo code, DKIM, DMARC). Add them where the domain's DNS is managed (GoDaddy, Cloudflare and so on) and press **Verify**. Brevo may ask you to verify a phone number before the first send.
2. Under **Senders**, add `GravCap Brewing <tickets@gravcapbrewing.com>` (any address on the verified domain works).
3. Under **SMTP & API → API keys**, make a key and store it as a secret: `npx wrangler secret put BREVO_API_KEY`.
4. In **Events & Tickets → Settings → Ticket email**, choose **Brevo**, set the From name and address, an optional Reply-to (where guest replies go), and check the Venue section ("Where inside" is the floor/room line).
5. Press **Send test email** to your own address. It's marked [TEST] and its codes don't scan.

**At the door**
- Staff sign in as usual and open `/checkin`, or the owner sets a **door PIN** on the event (in the event editor) so a door person without a login can open check-in for just that event, for 14 hours.
- **Scan QR** uses the phone camera. **Type code** takes the 10-character code under the QR. **Find name** searches buyers. Each scan shows a full-screen green OK, amber "Already checked in" with the time, or red "Wrong event", "Refunded" or "Not found". **Undo** reverses a mistaken check-in.
- The camera only works on `/checkin` (the `_headers` file allows the camera on that page only) and only over https.

**Refunds and canceling.** In an event's **Report**, an owner presses **Refund** on an order. The money goes back through Square, and those tickets stop working at the door straight away. Canceling an event can refund every order at the same time.

**Reports (owners).** Tickets sold per type, revenue, fees, tax, check-ins, and an attendee CSV.

## Party & karaoke rooms (owners and managers)

**Party Rooms** in the back office handles the 20-person karaoke room, the 30-person party room and trivia team tables. It is back office only for now; the public website booking comes later.
- **Rooms setup:** name, capacity, bookable hours, buffer time between bookings, minimum booking, hourly or package price, deposit, and the KaraFun device ID. Owners set prices and deposits.
- **Calendar and Bookings:** create, edit and cancel bookings, with guest name, phone, party size, occasion and notes. The statuses are Inquiry, Held (with a hold-until date), Confirmed (the deposit is in), Completed and No-show. The app won't let two Held, Confirmed or Completed bookings overlap in the same room, including the buffer time. An inquiry doesn't block the time, but you get a warning when one overlaps.
- **KaraFun:** tick **KaraFun karaoke session** on a booking. For now the app only stores the device and session fields. Creating sessions on the KaraFun player automatically needs KaraFun account access, which comes later.
- **Reports:** bookings, hours and utilization per room, party sizes, no-shows and the upcoming list. Revenue and deposits are shown to owners only.
- **Trivia team tables:** a trivia "room" takes team reservations by night instead of by time: team name, captain name and phone, team size, and the trivia night (pick a trivia night set up under Events, or any date). Owners set the most players per team and the number of teams (tables) per night; when a night is full the app says so, and extra teams can go on as an inquiry (waitlist). It's free: no price, deposit or tickets. Teams show as their own column on the calendar with "N of M tables", in the bookings list, and in reports (teams, nights, tables filled, players, no-shows).
- **Managers:** an owner ticks who can manage rooms under **Party Rooms → Manager access**. Those people get a **Party rooms** button on their My Schedule screen. They can do everything except see or change prices, deposits and revenue (the server never sends those to them).
- **Sample data:** the first time an owner opens Party Rooms, two sample rooms, a sample trivia table setup (12 teams a night, 6 per team) and some made-up bookings and teams (555 phone numbers) are loaded so you can try everything. Edit them freely, or remove them all under **Rooms setup → Remove all sample rooms and bookings**. Set your real prices, deposits and hours before taking real bookings.
<!-- /events branch -->

## TV ticker, Quickfire breaks and the Rewards Club ad (owners and managers)

Back office → **TV ticker & breaks** (`/tv-ticker.html`). The trivia app reads it from `GET /api/public/tv-feed` (public, cached a minute; it only holds what the TVs show anyway). Everything is saved in the `settings` table (`tv_specials`, `tv_breaks`, `tv_rewards`, `tv_show_on_tv`), so there is no migration.

- **Ticker** (every trivia TV, bar and party rooms, during any game and breaks): today's food and drink specials, then upcoming events (next 30 days, up to 8). Specials have a name, optional price, optional days and time window, and an on/off switch. Events follow the public tickets page: with `EVENT_TICKETS = "0"` only free events show; a paid event stays hidden unless the owner ticks it (or its whole series) under "Upcoming events on the ticker" (name, day and time only, no prices). Drafts, skipped nights, canceled and sample events never show. Nothing to show = no ticker strip.
- **Quickfire breaks** (bar TVs only, off until the owner turns them on): every N questions (3 to 50) or N minutes (3 to 60, counted from the end of the last break), lasting 10 to 120 seconds. Breaks alternate: video commercial, Rewards Club ad, next video, and so on; with no video every break is the Rewards ad. Breaks only start after an answer is shown, the game then carries on with the next question, and phones show "Quick break, back in Xs". Videos are muted unless "Play with sound" is ticked (a TV that blocks sound plays it muted). A video with its own length plays that long; without one it loops for the break length.
- **Videos**: paste a direct https link to a video file (.mp4). YouTube/Vimeo/social pages are refused (they can't autoplay on a TV page). **Uploading** from the page needs an R2 bucket bound as `TV_MEDIA` (R2 isn't enabled on the GravCap Cloudflare account yet: enable R2 in the dashboard, `wrangler r2 bucket create gravcap-tv-media`, then add `"r2_buckets": [{ "binding": "TV_MEDIA", "bucket_name": "gravcap-tv-media" }]` to wrangler.jsonc). Uploaded files are served from `/api/public/tv-media/…` with range requests and deleted from the bucket when removed from the list.
- **Rewards Club ad**: headline and up to 6 benefit lines (defaults have no amounts). When Square is really connected and has a Loyalty program, its reward tiers ("$5 off at 100 points") are added by themselves; sample tiers are never shown. The QR code goes to the public sign-up page **`/rewards`** (or an owner-set https link): first name, last name, mobile, optional birthday (month/day) and a consent box. It finds or creates the Square customer (adding the birthday) and a Square Loyalty account, the same as "Add new loyalty member" on the POS. 5 sign-ups an hour per connection, plus a hidden spam field. Before Square is connected it runs on the sample stand-in and says so. The birthday coupon itself is sent by Square (set up a birthday reward in Square Loyalty/Marketing).

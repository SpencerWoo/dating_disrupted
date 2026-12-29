# Dating Disrupted

Dating Disrupted pairs people for one-hour dates in New York City. People choose recurring NYC events, rate profiles before seeing photos, and chat starting one hour before a confirmed date. The Node server stores Google accounts, profiles, private photos, messages and independent feedback in SQLite. The public site stays at `/` and `/about`.

[Launch checklist and feature backlog](BACKLOG.md)

## Run

Requires **Node.js 24+** for built-in SQLite.

```sh
npm install
cp .env.example .env  # only if .env does not already exist
npm run dev
```

Open **http://localhost:4173**. `npm start` runs without file watching. All live account data is in `data/dating-disrupted.sqlite`; it survives restarts. `.env` and `data/` are ignored by Git.

## Test the complete app without Google credentials

Set `ENABLE_TEST_ACCOUNTS=true` locally, restart and open **http://localhost:4173/testing**. The 75 fictional accounts use stock and AI-generated portraits and stored history. Alex starts without dates, Maya has 18 confirmed dates, 94% reliability, 90% enjoyment and five hidden photos, and Casey has a reported no-show and a day-of cancellation.

On a fresh preview, select **Alex → Discover → Thursday dinner → Maya**. The preview adds fictional prior reports to 66 test profiles once. Those reports feed the public summaries alongside new feedback. They do not create connections, affect private Elo or replace real submissions. Onboarding fixtures keep their own photos and history.

For a fresh scenario with dependencies installed, run a second server on **http://localhost:4174/testing**. Its temporary database leaves existing interactions intact.

```sh
preview_dir="$(mktemp -d)" &&
  DATABASE_PATH="$preview_dir/preview.sqlite" ENABLE_TEST_ACCOUNTS=true PORT=4174 node server/index.js
```

The test picker has text search and scenario-group filters. Labels describe initial seeded states; your later actions persist. Useful entry points:

| Account | What to test |
| --- | --- |
| Alex | Open **Account settings → Review safety cases**. Compare Quinn and Yara’s disputed attendance. Review reports from other test accounts, suspend and restore access, or resolve and reopen a case. |
| Jordan | On a fresh database, open **Connections → Mutual** before drawing. Rank three Thursday evening choices and one Saturday morning choice independently. |
| Riley | All 16 profile-rating pairs and all 16 photo-rating pairs, plus unanswered profile/photo decisions. Any Not interested closes the connection; Open/Open is permissive. |
| Morgan | Incoming/outgoing invitations, counterproposal, declined/expired plans, upcoming agreed date, in-progress date, and cancellation with recorded notice. |
| Jamie / Parker / Remy | Jamie and Parker both owe feedback for one date. Parker already submitted for a second date with Remy. Submit Parker’s outstanding report to test personal unlock while the Remy conversation stays locked. |
| Quinn | Four confirmed dates, three late arrivals, two reported no-shows (one disputed), one day-of cancellation, and a cancellation before the day. Chemistry and conduct answers vary privately. |
| Zara / Noel / Oakley | Qualified intent tiers: Ready to meet (100), Mostly conversation (0), Mixed pace (20), backed by five matches, chats and invitations each. |
| Winter / Arden / Bellamy | Fresh, draft without photo, and photo-uploaded incomplete onboarding. Incomplete profiles stay out of discovery. |

### Walk through the first date

1. As **Alex**, select Thursday dinner in Midtown in **Discover** and search for Maya. Choose **Open** or higher on her profile.
2. Use **Switch test account**. As **Maya**, open Alex under **Connections → Your turn** and choose **Open** or higher. Both can now see photos.
3. Each person rates the other’s photo **Open** or higher. Check **Connections → Mutual**. You can rank each other for shared times. Chat is still locked.
4. On a fresh database, switch to **Jordan** before the draw. Under **Connections → Mutual**, use **+ Rank** to put Riley, Ana and Amara in that order for Thursday at 7:30 PM. Rank Amara first for Saturday at 10 AM.
5. Return to Alex and choose **Run test draw → Assign dates** under **Connections → Mutual**. This closes the round for **all local test accounts**. Open **Dates**, select the confirmed plan, then choose **Advance test date to chat** and send a message. This moves the fictional start time to one hour from now. Check the same date and message as Maya. Jordan should have dessert with Riley on Thursday and coffee with Amara on Saturday.
6. On Alex and Maya’s agreed date, choose **Advance test date to feedback**. This records an audit event and moves the date into the past. Submit Alex’s report with both people present, boundaries respected and **Yes** or **Open to it** for meeting again. Other screens reopen for Alex while chat stays closed.
7. Submit Maya’s report with the same positive answers. Check the updated public counts and private ratings. Use **Schedule a date** in chat to suggest a follow-up. The recipient can accept, decline or counter. The sender can withdraw a pending invitation.

Seeded dates age naturally. Restarting with the same database retains choices, assignments, reports and messages.

Switching accounts changes the browser’s session. Use separate browsers/private windows for two simultaneous sessions. Test login only works for seeded test-account IDs, with the flag enabled, on loopback requests, and in non-production mode. It cannot sign in as an arbitrary Google user. Setting `ENABLE_TEST_ACCOUNTS=true` in production makes startup fail. Test and non-test users are kept out of one another’s discovery pools.

`/preview` redirects to the real test picker locally; the previous simulated local-storage walkthrough has been removed.

## Google sign-in

This is the only setup requiring your credentials. The live application logic and test accounts do not depend on Google being configured.

1. Select/create a project in [Google Cloud Console](https://console.cloud.google.com/).
2. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), configure Branding and Audience. For an external application in testing, add your Google account as a test user.
3. In **Clients**, create a **Web application** OAuth client.
4. Register the exact redirect URI **http://localhost:4173/auth/google/callback**.
5. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the ignored local `.env`, then restart the server.
6. Open `/login`, sign in with Google, and complete onboarding, including a private photo. Real Google end-to-end verification remains pending those credentials.

The official Google library validates the ID token; OAuth uses browser-bound state, nonce, PKCE, and a single-use 10-minute attempt. Only `openid email profile` are requested—no Gmail inbox access. Google subject ID is the stable account identity. Access/refresh tokens are not stored. Both Gmail and Workspace Google accounts are allowed by default; `GOOGLE_GMAIL_ONLY=true` restricts addresses to `@gmail.com`.

See [Google’s OpenID Connect server flow](https://developers.google.com/identity/openid-connect/openid-connect).

## How weekly pools work

- An event combines a weekday, New York start time, activity and neighborhood. The featured schedule includes Wednesday dinner in Park Slope, Thursday dinner in Midtown, Friday drinks and bites in the West Village, Saturday coffee and Sunday walks. **More times and activities** includes other weekly choices.
- In **Discover → Edit events**, choose **Skip**, **Open**, **Interested** or **Favorite** for each event. Positive choices recur. The server stores the exact choices in `eventRatings`. Choosing Wednesday dinner and Saturday coffee only opts you into those two events. Older profiles retain their original combinations until edited.
- **Discover** shows people with compatible partner preferences who chose the same event. **To review** shows new profiles and people awaiting your response. **My picks** shows your saved interest and its status for every event you share this round. Select an event to see its picks, or **All events** to see each person once. The event counts follow the active tab and search filters. An unlocked profile can stay in **My picks** while a photo decision is due in **To review**. Within an event the app sorts by the product of both event ratings, then closer profile and reliability Elo scores, shared interests and the same city. Across events it uses each pair’s strongest shared option. Public profiles show shared events and neighborhoods. Private ratings and exact addresses stay hidden.
- The homepage and member views share the schedule in [server/pools.js](server/pools.js). The public list includes open featured events only. Update the venue links and known closures there. No live booking or opening-hours service is connected.
- A profile or photo vote applies to the person across all shared events in the current round. Open the information icon next to the voting question for the rules. The green confirmation shows your saved response. Unassigned positive choices expire at the draw. Mutual profile interest reveals photos. Mutual photo interest enters the pair for **any shared event** that week. **Not interested** at either stage prevents any pairing and removes the introduction for the person who passed. The other person sees their own choice as **Waiting** until the round closes. Safety blocks immediately revoke access for both. Profile passes settle into Elo at the draw. Each person can privately rank up to three people per slot. Unranked pairs remain eligible.
- **Thursday at 6 PM New York time** closes the round for the following Monday through Sunday. The server rechecks eligibility, excluding paused, blocked or feedback-locked accounts and times less than 24 hours away. Mutual rankings take priority, followed by combined rank and activity preference.
- Each pair can receive one date. Each person can receive several dates per week, at most one per slot, without overlapping agreed plans. Assignments include a time, activity and NYC meeting point. The app makes no reservations. Unassigned choices expire and require fresh decisions next round.
- Chat opens 60 minutes before a confirmed start time. Invitations can be accepted, countered or declined while chat is closed. **Cancel** or Escape discards a draft without changing the original invitation. Cancellation closes chat. The server records cancellation notices, withdrawals and invitation changes with timestamps.

## Feedback and reputation

- A 15-second server check, startup and state reads process overdue rounds and feedback. After an agreed date’s end, even following cancellation, each person must report independently before continuing. Reports are final. The conversation reopens only if both confirm they met, both report respected boundaries and both select **Yes** or **Open to it** for meeting again. Enjoyment and public traits are separate. A cancelled date never reopens chat.
- Both report attendance, punctuality, cancellation and notice for each person. On-time arrivals are shown out of reported arrivals with known punctuality. The cancellation count includes early and same-day cancellations. Reports of lateness, day-of cancellation and no-shows without notice count separately. Disagreements are flagged. Attendance is confirmed dates divided by confirmed dates plus reported no-shows. A dash means insufficient history.
- After both confirm they met, **age, photo and profile accuracy** show the number of Yes answers out of all Yes or No answers about that person. Abstentions are excluded. Notes, chemistry and individual reports remain private.
- **Reliability** is the percentage of corroborated outcomes that were on time. Late arrivals, same-day cancellations and no-shows without notice count against the score. Early cancellations and conflicting outcomes are excluded.
- **Enjoyment** is the percentage of distinct partners who were glad they went, using their latest explicit yes or no on a mutually confirmed date. Each public score needs at least three distinct partners. The profile shows up to three traits selected by at least three distinct partners each. These optional survey answers are separate from chemistry and have no effect on matching.
- **Profile Elo** and **reliability Elo** start at 1500 and use K = 24. The first profile vote from each person about the other updates the subject’s score against the voter’s Elo. Photo votes do not affect it. Reliability uses a fixed 1500 reference after both reports arrive. Corroborated on-time arrivals score highest. Lateness, same-day cancellation and no-shows without notice score lower. Disputed or missing facts, early cancellations and chemistry do not affect reliability.
- Private intent metrics count a pair once for conversion rates. After five matches, three two-way chats and three incoming invitations, the intent score weights acceptance at 60% and conversations reaching agreement at 40%. People who never agree to dates are excluded from introductions with active daters who have at least two agreed connections and agreements in at least half their conversations.

## Privacy and safety

- Use Account settings to pause discovery and skip new assignments. Existing plans and conversations remain available. Resume anytime.
- Block from a profile, chat, date or feedback screen. This closes existing connections, withdraws invitations, cancels upcoming plans and hides profiles in both directions. Feedback for agreed dates remains due. Unblocking does not restore an old connection.
- The private review queue covers reports, factual feedback conflicts and suspensions. A reviewer cannot see cases involving themselves. Private notes and chemistry are excluded. A review records a reason and an audit entry. Closing a dispute leaves the original feedback intact. Review is manual.
- Suspension signs a member out, removes them from the draw, closes introductions and cancels upcoming plans. Restoration leaves their old dates and blocks closed. Flag fraud only after review. This adds in-app safety warnings for people who replied to that member. Confirm the notification and follow-up process before a public launch.
- Deletion is available in Account settings, including during the feedback gate. Sign in within the last 15 minutes, open **Delete account**, and type **DELETE** to confirm. A suspended member can get short-lived access to deletion only. Both participants lose the associated chat and dates. Surviving partners receive cancellation alerts for upcoming confirmed dates.
- Safety reports, blocks and suspensions can retain a coded link to the same Google subject. Open reports may briefly retain recipient IDs for warnings, without message text. Signing back in starts a fresh profile with any safety restrictions still in place. Prior aggregate ratings can remain. Restoring from backup requires preserving deletions and safety decisions made since that snapshot.
- The browser resizes up to five photos and re-encodes them as JPEG before upload. A new selection replaces the album together. Only the count is public. Viewing any photo requires mutual profile interest or ownership.

### Local checks and optional integrations

Use `node --test test/two-members.test.js test/mail.test.js test/moderation.test.js test/accounts.test.js` for the pilot checks. The two-person test uses two independent sessions, a controlled clock, the real weekly scheduler and intercepted email requests. It substitutes synthetic Google identities at the provider exchange. No real Google login or external messages occur. For local UI review use the test picker instructions above, with delivery credentials unset.

Live moderator access is off by default. Use only explicitly approved, verified Google subject IDs in the private `ADMIN_GOOGLE_SUBJECTS` allowlist, separated by commas. The loopback Alex role is restricted to fictional cases. Never configure a public email address, display name or test identity as a live role.

Keep `ENABLE_DATE_EMAILS=false` until live delivery is separately approved. Only the exact value `true` enables delivery, and it requires production mode, test accounts disabled, a verified Resend sender in `EMAIL_FROM` and a sending key in `RESEND_API_KEY` in the private runtime. Never put these values in source control. A verified Google sign-in establishes which address is eligible for delivery. The single writer checks the SQLite outbox every 15 seconds. Date assignment or acceptance queues a confirmation and a reminder one hour before the start. Late confirmations serve as the reminder. A cancellation replaces queued notices and goes to the other participant. Test accounts never receive mail. Opting out removes queued notices. For recovery keep the queue and dates on the same database and avoid duplicate dispatchers.

## Main routes

| Route | Purpose |
| --- | --- |
| `/`, `/about` | Homepage with NYC event calendar |
| `GET /api/events` | Public featured events and next cutoff, without member data or addresses |
| `/login` | Google sign-in |
| `/testing` | Local test-account picker; unavailable in production |
| `/app` | Actual authenticated dating app |
| `/account` | Discovery, email preferences, blocked accounts, sign-out and deletion |
| `/privacy`, `/terms` | Public policies and support |
| `GET /api/account`, `DELETE /api/account` | Private settings and confirmed deletion |
| `POST /api/account/email` | Date email preference |
| `/admin`, `/api/admin/cases` | Restricted reports, disputes and suspension reviews |
| `/app#onboarding` | Profile, private photo and recurring events |
| `/app#onboarding/times` | Edit weekly event choices |
| `/app#matches/mutual` | Private rankings by time slot |
| `PUT /api/rounds/ranks` | Save up to three ordered match IDs for a week and slot |
| `POST /dev/rounds/draw` | Close the current local test round |
| `POST /dev/dates/:id/chat-window` | Move a confirmed test date to the 60-minute window |
| `POST /dev/dates/:id/elapse` | Advance an agreed test date to feedback |
| `POST /api/discovery` | Pause or resume new introductions |
| `POST /api/people/:id/block`, `/unblock`, `/report` | Manage contact and private reports |
| `POST /api/matches/:id/read` | Mark through the last displayed message |
| `GET /api/state` | Current round, rankings, profile, private metrics, connections, notifications and feedback |
| `PUT /api/onboarding` | Save full profile and preferences |
| `PUT /api/profile/photo` | Replace the album with a private JPEG/PNG/WebP, max 2 MB |
| `PUT /api/profile/photos` | Replace the album with 1–5 files in multipart `photos` fields, max 2 MB per file |
| `GET /api/people/:id` | Profile and public attendance record |
| `GET /api/people/:id/photo?index=0` | Photo by index (0–4, default 0), for the owner or after mutual profile interest |
| `POST /api/people/:id/interest` | Independent profile/photo interest |
| `GET/POST /api/matches/:id/messages` | Participant-only, gate-protected messages |
| `POST /api/matches/:id/dates` | Propose a follow-up |
| `POST /api/dates/:id/respond` | Accept, decline, or counter |
| `POST /api/dates/:id/cancel` | Withdraw an invitation or record cancellation and notice |
| `POST /api/dates/:id/feedback` | Required independent report after the end time |
| `GET /api/health` | Health check |

Writes require a server session, same-origin Origin header, and X-CSRF-Token from `/api/state` or `/api/me`. Photos are stored in SQLite BLOBs and served through authorized endpoints. Chat polls server state every five seconds while visible and fetches updated messages; there are no simulated replies.

## Storage, tests, and deployment

Tables store users, profiles, private photos, hashed sessions, OAuth attempts, matches, independent interests, pool entries, rankings, draws, assignments, rating totals, messages, dates, timestamped date events, independent feedback and notifications. A transactional migration adds the dating schema to existing account databases without losing profiles. Seeding is idempotent and does not overwrite edited test profiles or reset their interactions.

```sh
npm test
```

Tests cover real two-client HTTP flows, profile/photo stage gates, weekly assignment, chat eligibility, rating replay, participant isolation, CSRF, OAuth validation, invitation permissions, counters and expiration, exact feedback deadlines, independent reports, immutability, privacy, disputed attendance, reputation, minimum-sample ranking, safe test login, and database reopening. Browser verification also covers separate test-account actions, message delivery, scheduling/acceptance, feedback gating, and reopening after both submissions.

For deployment, set NODE_ENV=production, HTTPS APP_URL, ENABLE_TEST_ACCOUNTS=false, and HOST as appropriate. Register the production Google callback. Use a Node-capable host with a private persistent disk and SQLite-aware backups. This is currently a single-process SQLite app; multiple server instances require shared storage and coordinated rate limiting.

The `.openai/hosting.json` file is the earlier static thesis preview configuration, not a deployment of the Node application. The review queue records case decisions without rewriting survey answers.

## Portrait credits

Amara and Ana use fictional AI-generated portraits. The other sample accounts reuse two stock photographs. Additional sample album images are AI-generated NYC lifestyle photos. All biographies and histories are fictional.

- [Bailey Burton on Unsplash](https://unsplash.com/photos/a-woman-with-long-hair-standing-next-to-a-wall-tDqxcyyxkJ8)
- [Peri Stojnic on Unsplash](https://unsplash.com/photos/portrait-photograph-of-man-p94Is6WbxmQ)

## dating.rsp.rocks production deployment

Use the Mac for local previews and the existing single Node service on `spencers-dev` for production. Keep the database, secrets and backups in private persistent storage outside the release. The hosting repository holds the private server access and recovery instructions.

Register a Google **Web application** client with the exact redirect URI `https://dating.rsp.rocks/auth/google/callback`. Supply `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` through the service’s private runtime configuration. Keep test accounts disabled. Verify `/api/auth/config` and complete a real sign-in from `/login` after provisioning.

Deploy the tested Git revision with its lockfile, server, client and public assets together. Run `npm ci --omit=dev --ignore-scripts` in a new release directory. Check a private SQLite backup with the candidate first, then stop the old writer, take a final consistent backup and switch releases. Keep the previous release for recovery. Verify the homepage, event calendar, authentication redirects and private route protections on the public HTTPS origin.

Migration 3 adds discovery pauses, blocks, safety reports and read positions. Startup also imports previous votes and paired feedback into the rating tables. Returning members select weekly events for new introductions. Chat follows the confirmed date and feedback rules above. Keep the service offline if recovery would bypass existing blocks. Preserve the authoritative database and any writes made since the backup.

# Dating Disrupted backlog

[Local walkthrough](README.md#walk-through-the-first-date) · [Safety and email setup](README.md#local-checks-and-optional-integrations)

The local build covers onboarding, weekly NYC matching, timed chat, mutual feedback, member statistics, safety reviews, account deletion and a date email queue. The two-person test simulates Google sign-in and intercepts mail.

**Live date emails stay off.** Leave `ENABLE_DATE_EMAILS=false` until delivery is explicitly approved. The support group handles incoming mail.

## P0 · Before opening the pilot

- [ ] **DD-01 · Review the dependency warning.** Check [Dependabot alert #1](https://github.com/SpencerWoo/dating_disrupted/security/dependabot/1), update the affected dependency if needed and rerun the regression suite.
- [ ] **DD-02 · Review the policy drafts.** Check [privacy](client/privacy.html) and [terms](client/terms.html) against actual data use, age requirements, safety notices, deletion, retained reports and backup retention. Get legal review before publication.
- [ ] **DD-03 · Prepare moderation.** Designate a live reviewer by verified Google subject ID. Confirm who monitors reports and appeals, how quickly they respond and how fraud alerts reach affected members. Check that ordinary members have no access.
- [ ] **DD-04 · Release and verify the pilot build.** After preview approval, rehearse recovery on a private copy, back up the database and deploy the reviewed revision. Check that suspensions, blocks, deletion and notification preferences survive restart. Keep test login and live mail off.
- [ ] **DD-05 · Verify live sign-in and onboarding.** With consent, finish Google sign-in, choose NYC events, preview and save photos, sign out and return. Confirm the support contact stays nonpersonal and existing Sheets and Analytics jobs still succeed.
- [ ] **DD-06 · Walk two consenting accounts through a real round.** Check private passes, mutual photo reveal, ranks, non-overlapping assignments and venue details. Verify chat opens one hour before the date, pauses at the end and reopens only after two qualifying reports. Exercise cancellation and deletion with disposable accounts.
- [ ] **DD-07 · Verify outgoing date mail when approved.** **On hold.** Verify a dedicated sender, configure delivery privately and test with consenting inboxes. Check confirmations, reminders, cancellations, opt-outs and duplicate prevention before enabling general delivery.

## P1 · Pilot and product improvements

- [ ] **DD-08 · Run a focused NYC beta.** Start with 20–30 volunteers across two or three events. Track how many see eligible people, get a date and actually meet.
- [ ] **DD-09 · Add calendar support.** Let both people save a confirmed date to Google Calendar or Apple Calendar. Handle changes and cancellations without duplicate entries.
- [ ] **DD-10 · Validate venues.** Check opening hours, closures and reservation requirements for each activity and time. Provide a fallback if a venue becomes unavailable.
- [ ] **DD-11 · Confirm availability each week.** Let members confirm or skip the upcoming round without losing recurring preferences. Keep inactive members out of assignments.
- [ ] **DD-12 · Measure the matching funnel.** Count sign-ins, profile completion, event selections, mutual interest, assigned dates, cancellations, attendance and feedback. Keep personal details, messages and survey answers out of analytics.
- [ ] **DD-13 · Evaluate photo verification.** Test whether a verification step reduces misrepresentation. Define how to handle failed checks, appeals and deletion of verification data.
- [ ] **DD-14 · Review account privacy in project history.** Keep new commits on the GitHub no-reply identity. Review options for older commit metadata separately before any history rewrite.

## P2 · Later features and experiments

- [ ] **DD-15 · Invitations and referrals.** Let people invite friends into an event without revealing their matches or votes.
- [ ] **DD-16 · Explore premium reputation insights.** Decide which aggregate statistics stay public and which could be paid. Keep individual ratings, private passes and safety information protected.
- [ ] **DD-17 · Expand the NYC event catalog.** Add neighborhoods, activities and time slots where the pilot shows enough mutual interest.
- [ ] **DD-18 · Revisit Google brand verification.** The current domain display is acceptable. If a branded consent screen becomes useful, confirm the published policy links and group support contact first.
- [ ] **DD-19 · Compare matching schedules.** Use pilot results to compare weekly and biweekly rounds, cutoff times and how often people get multiple dates in separate slots.
- [ ] **DD-20 · Test first-time guidance.** Check whether the existing voting info and FAQ explain privacy, shared events, ranking and the chat window. Add a one-time walkthrough only where people get stuck.

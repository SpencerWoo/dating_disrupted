# Dating Disrupted

## Google sign-in

Use only a personal Google account and the `spencersdev` Google Cloud project
for Dating Disrupted. Never use a work account or project. Verify the active
account and project in the Cloud Console before making changes. Leave the
machine's Google Cloud defaults and the Sheets and Analytics service accounts
unchanged.

Use a separate web client for this app. Keep client secrets in the private
runtime configuration. Follow the [Google sign-in](README.md#google-sign-in)
and [deployment](README.md#datingrsprocks-production-deployment) instructions.

## Local safety checks

Use the [isolated Mac preview](README.md#test-the-complete-app-without-google-credentials)
with a fresh SQLite file, test accounts enabled and outbound mail credentials
unset. Run `node --test test/*.test.js` with synthetic accounts. Only Alex on
loopback can review sample cases. Keep all personal addresses out of public
contact fields and use the dedicated support group.

See [optional integrations](README.md#local-checks-and-optional-integrations).
Leave live delivery and moderator access unset until explicitly configured.
Production uses the single writer on `spencers-dev`. When recovering, preserve
deletions, suspensions, blocks and queued notices. Do not fall back to a release
that skips those controls.

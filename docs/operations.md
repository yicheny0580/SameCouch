# Operate the hosted service

[Handbook](README.md) · [First deployment](identity-deploy.md) · [Release workflow](release.md) · [Member management](access.md)

**For a membership change**, use [Members](access.md#change-who-can-use-the-service). **For a code change**, merge a verified PR. **For a credential or configuration change**, update the production environment, then [redeploy both targets](#redeploy). The Worker and Pages can change independently of the installed extension version.

## Verify a deployment

Start with the last **Deploy Cloudflare** job in [Quality](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml). A successful build can skip deployment. Compare the deployed revision with the change you expected.

The [anonymous check](../scripts/check-deployment.ts) uses the public settings and Pages assets from the deployed revision. To reproduce it on a workstation, start in a clean checkout of that revision, run `pnpm bootstrap` and fill [the public settings](identity-deploy.md#public-settings). Use a separate checkout for a new build if you need to preserve a submitted ZIP.

```sh
set -a
. ./.env
set +a
pnpm package:store
pnpm exec tsx scripts/check-deployment.ts
```

This rebuilds local files and reads the deployed endpoints. It performs no upload. With `SAMECOUCH_AUTH_MODE=hybrid`, expect the following from a signed-out browser or the [upgrade probes](../scripts/check-access.ts).

| Request                                                          | Expected                                                                            | If different                                                                                                                              |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Relay `GET /health`                                              | 200 with `{"ok":true}`                                                              | Check hostname, active Worker version and bindings. This route alone cannot prove sign-in works.                                          |
| `/admin` and `/admin/members`                                    | 302 to the intended Cloudflare Access team                                          | Check the admin hostname, path coverage and application audience. Resolve unexpected public access before using admin forms.              |
| `/v1/sign-in`                                                    | 302 to Google with the correct callback, state and short-lived cookie               | A PIN screen suggests the old Access policy still covers `/v1`. A Google redirect mismatch points to the member OAuth client.             |
| WebSocket upgrades to `/v1/session`, room and both pairing paths | 403 without a session                                                               | A login redirect can indicate an overbroad Access rule. An accepted anonymous upgrade needs immediate investigation.                      |
| Pages `/`, `/j/<room-id>` and `/privacy`                         | 200 with expected HTML, `Referrer-Policy: no-referrer` and CSP `connect-src 'none'` | Verify the assigned project, branch, [rewrite](../apps/web/public/_redirects), [headers](../apps/web/public/_headers) and build revision. |

The deployment job additionally checks the expected Google client ID and admin audience. It verifies all public assets byte for byte and allows about a minute for propagation. Never paste redirect URLs, response cookies or complete invitations into a ticket.

### Account checks

Public probes stop before Google authenticates anyone. Check the owner can open **Members** through Cloudflare Access. Verify a signed-in member can host a room but cannot administer it. With a designated test member, check suspension and session revocation, then restore the intended status. Check an uninvited account receives **Invitation required**. Use disposable profiles and authorized test accounts.

For **Sign-in didn’t finish**, start again in one tab. A second sign-in in the same profile replaces the first pending attempt. Check the member credentials and exact callback against [both Google clients](identity-deploy.md#configure-the-two-sign-ins). For an unexpected admin denial, check the owner email in both Access and the Worker.

## Two-profile playback

Use an interactive desktop with the matching unpacked extension, ZIP, checksum and Pages assets in `artifacts/store`. The previous [verification steps](#verify-a-deployment) generate this layout. To test a submitted version, compare against its separately recorded checksum. Keep debug logging and tracing off.

```sh
SAMECOUCH_AUTH_MODE=hybrid pnpm smoke:deployed
```

Complete Google sign-in in the host window, then the guest window. Each has ten minutes. The same eligible Google account can sign in to both temporary profiles. Enter credentials only in the browser.

The [check](../e2e/deployed.ts) verifies the package and live endpoints. It exercises the [W3C video](https://www.w3.org/2010/05/video/mediaevents.html), an invitation opened before extension installation, the install destination, private fragment cleanup, shared controls, refresh and explicit leave. This uses the unpacked extension. Verify [Store installation](store.md#after-approval) separately.

### Optional room expiry check

With the matching release ZIP, unpacked extension, Pages build and release variables, run `SAMECOUCH_AUTH_MODE=hybrid SAMECOUCH_EXPIRY_TEST=1 pnpm smoke:deployed`. After the normal join, playback and refresh checks, it closes both video tabs, keeps both Chrome profiles open, and waits through the ten-minute no-player interval. It checks that each profile clears the room checkpoint and releases the offscreen document. This exercises a real room without inspecting Cloudflare memory. Run the default smoke separately for explicit leave.

## Redeploy

Use **Actions → Quality → Run workflow** on `main` with deployment enabled. A default manual run performs verification and packaging without uploading the application.

```sh
gh workflow run quality.yml --ref main -f deploy=true
```

This selects **both** targets. Follow the job through its live checks. For credential rotation, create a replacement first, update the right environment secret, redeploy and verify the affected sign-in or service. Then retire the previous credential. Keep the policy, scope and expiration in a private operations record.

## Recover a deployment

| Failure                              | What to check before retrying                                                                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quality failed before upload         | Fix the failing check. Only the current verified tip of `main` may publish.                                                                                                                                    |
| D1 migration failed                  | Check account, database ID, name and migration token. The upload stops. Inspect [migration history](https://developers.cloudflare.com/d1/reference/migrations/) and fix forward with a new numbered SQL file.  |
| Worker upload or Pages upload failed | Check the live revision for each target. A migration may already be applied. Worker upload can succeed before Pages fails. Revert faulty source through a short PR or fix the cause and [redeploy](#redeploy). |
| Final probes failed                  | Check which version is serving. Compare the failed route with the [expected responses](#verify-a-deployment). Rerun the failed job on the same revision only if it is still current.                           |
| A room link escaped                  | Move to a new room with a fresh invite. Revoke a leaked unclaimed [review link](access.md#chrome-web-store-reviewer) separately.                                                                               |
| Service degraded or quota exhausted  | Pause new invitations. Check Worker, Durable Object and D1 usage separately. Rejoin a surviving room or create one after recovery. The service has no playback database to restore.                            |

Keep schema changes additive so the previous Worker can still read the database. A code rollback leaves applied migrations in place. For a released client regression, [publish a higher version](store.md#after-approval) with the correction.

## Change the owner

Before changing the configured owner to an existing member, remove that membership and any reviewer access. The owner row is protected from edits. Update the exact-email Access policy and the production owner secret together, then redeploy. Sign in with the new owner and remove the previous owner's ordinary membership if they should no longer have access.

## Operating cost and failure limits

[Cloudflare’s Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) applies a 20-to-1 request ratio to incoming WebSocket messages. At one application clock probe every 20 seconds, steady clock traffic alone is about nine Durable Object request units per connected browser-hour. Handshakes, interactions, pairing, abuse, Worker requests and active execution add usage. Check current limits and the deployed account's dashboard before promising a cost. The design targets free-tier use for a private group. A zero bill is not guaranteed.

D1 reads include the session lookup at each WebSocket upgrade and a batched query on traffic when [session checks fall due](architecture.md#hosted-access). Limits apply across rooms. A per-room cap cannot prevent an account-wide limit from being reached. The [Workers](https://developers.cloudflare.com/workers/platform/limits/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) free allowances can be exhausted independently. Check the account dashboard before expanding a beta. Keep request logs free of private links, payloads and personal data.

## Restore the legacy PIN service

This is a recovery path for an installation that previously ran the email-code service. Keep D1 intact. The two membership lists are independent. A stale list could restore access for someone you have removed.

1. Restore the [hostname-based Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) on the relay at `/v1` and descendants. Keep `/health`, Pages and the separate admin policy outside this rule. Disable preview URLs. Select **One-time PIN** with a 24-hour session. Use an HttpOnly [cookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/) with the application path and SameSite None.
2. Attach only the reusable **SameCouch beta** Allow policy with exact email rules and one associated app. In GitHub's `production` environment restore `SAMECOUCH_ACCESS_AUD`, `SAMECOUCH_ACCESS_POLICY_ID` and a dedicated `SAMECOUCH_POLICY_TOKEN` with Access Policies Write permission. Keep the HTTPS team origin in `SAMECOUCH_ACCESS_ORIGIN`.
3. Review the entire legacy `SAMECOUCH_ALLOWED_EMAILS` secret against current membership before restoring it. Use one literal address per line, at most 50, without duplicates, blank lines or wildcards. The Worker binding must fit 5,000 bytes. The old list is independent of D1.
4. Set `SAMECOUCH_AUTH_MODE=access` and run [Quality on main](release.md#github-actions) with deployment enabled. Check the Access login, the updated policy and an approved profile. The workflow checks the audience and policy before deploying the Worker, then reconciles the allowlist. If policy sync fails, inspect the policy and retry. If the Worker upload fails, check which version is serving before changing the policy again.

In this mode, changes to the GitHub list require redeployment. On the next room event a changed policy revision retires older sockets. Restoring this mode preserves D1 data. Follow [the cutover steps](identity-deploy.md#switch-a-running-beta) to return to Google sign-in.

For a browser check against the restored service use `SAMECOUCH_AUTH_MODE=access SAMECOUCH_BROWSER_LOGIN=1 pnpm smoke:deployed`.

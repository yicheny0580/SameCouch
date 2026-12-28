# Deploy Google sign-in and member management

Set `SAMECOUCH_AUTH_MODE=hybrid` for the hosted beta. Members sign in with Google. Cloudflare Access protects the owner's dashboard. Both run in the same Worker. An unset, empty or `access` value keeps the [legacy PIN configuration](access.md#legacy-access-rollback) for older installations. An unknown mode stops deployment.

## Provision once

1. Use the [production setup](release.md#github-actions) with delivery limited to verified `main`. Keep the same Worker, public origins, extension ID, Pages project and delivery credentials.
2. Create a D1 database named `samecouch-members` in the Worker's account. Record its UUID privately. Leave the checked-in Worker config unchanged. Actions binds the database as `MEMBERS` and applies the [versioned SQL](../apps/worker/migrations).
3. Create a [Google OAuth web application](https://developers.google.com/identity/openid-connect/openid-connect) for members. Register exactly `https://<relay-host>/v1/auth/callback` using the hostname from `SAMECOUCH_RELAY_ORIGIN`. Use an External audience and only `openid email`. The Worker accepts verified Gmail or Google Workspace accounts, handles the callback and keeps the client secret.
4. Create a [hostname-based Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) covering `/admin` and descendants on that host. Allow only the owner's exact Google address. Select the [Google identity provider](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/) with its own client and Access callback. Disable automatic provider redirects so the first hop is the team login. Leave `/health` open. Keep the new application separate from the old `/v1` application.
5. In **GitHub → Settings → Environments → production**, keep `SAMECOUCH_ACCESS_ORIGIN` set to the HTTPS team origin. Add the following **environment secrets** privately.

| Secret                           | Value                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `SAMECOUCH_OWNER_EMAIL`          | Exact Google address allowed by the admin policy                                                                               |
| `SAMECOUCH_ADMIN_AUD`            | Audience tag of the new admin application                                                                                      |
| `SAMECOUCH_GOOGLE_CLIENT_ID`     | Member OAuth web client ID                                                                                                     |
| `SAMECOUCH_GOOGLE_CLIENT_SECRET` | Secret for that same client                                                                                                    |
| `SAMECOUCH_D1_ID`                | UUID of `samecouch-members`                                                                                                    |
| `SAMECOUCH_D1_TOKEN`             | Optional separate account token with D1 Edit, preferred for migrations. If omitted, `CLOUDFLARE_API_TOKEN` also needs D1 Edit. |

Keep the database ID, account addresses, tokens, login URLs and reviewer links out of commits, workflow inputs and artifacts. The only membership setting read from GitHub in hybrid mode is the owner's address. Use [the dashboard](access.md#change-who-can-use-the-service) to add and remove people directly in D1.

## Switch a running beta

1. Confirm that anonymous requests to **both** `/admin` and `/admin/members` reach the correct Access application. Check the owner-only policy and sign in with the owner. The dashboard itself becomes available when the hybrid Worker is deployed.
2. Set the **production environment variable** `SAMECOUCH_AUTH_MODE` to `hybrid`. Run **Actions → Quality** on `main` with **Verify main and deploy the configured access mode, Worker and Pages** selected. Changing GitHub settings by itself starts no deployment.

   ```sh
   gh workflow run quality.yml --ref main -f deploy=true
   ```

3. For a migration from the PIN service, retire the old `/v1` Access application separately once the hybrid Worker is active. Leave the admin application in place. Until the old rule is gone, member sign-in can still hit the PIN screen and the post-deploy check will fail. Rerun the workflow after the rule change if needed. The Worker upload can succeed even when the final check fails.
4. In separate browser profiles, confirm the owner can manage access, an invited account can join and an uninvited Google account is denied. Check suspension and session revocation. Invite existing beta users explicitly. There is no automatic import from the previous list.

The [Quality workflow](../.github/workflows/quality.yml) verifies the bundle digest, admin redirects and [D1 identity](https://developers.cloudflare.com/api/d1/methods/get/). It runs [pending migrations](https://developers.cloudflare.com/d1/reference/migrations/) remotely before uploading the tested Worker with `--no-bundle`. The temporary Wrangler config and [secret file](https://developers.cloudflare.com/workers/configuration/secrets/) stay outside the checkout and are removed on success or failure. Each Worker version selects its active binding explicitly. A retained `SAMECOUCH_ACCESS` secret is inactive in hybrid mode.

After upload, anonymous probes check the admin redirects, Google callback parameters, short-lived sign-in cookie, WebSocket denials, health and Pages assets. They stop before following Google sign-in. A human sign-in is still needed to confirm the OAuth client secret and actual account access.

## Google testers and Chrome Web Store reviewers

Google's [External testing exception](https://support.google.com/cloud/answer/15549945?hl=en) covers the two identity scopes used here. A Google account can reach the consent screen without a Google test-user entry. SameCouch still requires membership. Invite known testers by their Google address in `/admin`.

For Store testing, [create a private reviewer link](access.md#chrome-web-store-reviewer). One successful claim binds one account. Use normal Google sign-in for later reviews and other Chrome profiles. Only removal frees the reviewer slot. The Quality workflow does not submit the extension to the Store.

## Owner rotation

Before changing the configured owner to an existing member, remove that membership and any reviewer access. The owner row is protected from edits. Update the exact-email Access policy and the production owner secret together, then redeploy. Sign in with the new owner and remove the previous owner's ordinary membership if they should no longer have access.

## Failure and recovery

Use additive SQL that the previous Worker can still read. A migration error stops the upload. Applied migrations can remain after a later failure. Fix forward with a new file and rerun Quality on the current `main`. Rerunning uses D1's migration history.

To return to the earlier beta, first [restore the `/v1` Access application, its dedicated policy and the previous GitHub secrets](access.md#legacy-access-rollback). Review the old email list for anyone removed since cutover. Set the mode to `access` and rerun the full deployment. Verify the Access login and denials. Rollback keeps D1 data. Keep the inactive binding and rollback credentials only as long as needed for recovery.

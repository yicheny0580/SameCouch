# First deployment with Google sign-in

[Handbook](README.md) · [Existing deployment](operations.md) · [Release workflow](release.md)

Use this guide to set up an independent hosted beta. For the local demo, [start here](../README.md#try-it-locally). For the existing service, [add members](access.md#change-who-can-use-the-service) or [deploy changes](release.md#github-actions) without creating new resources.

The final setup has a static invitation site on Cloudflare Pages and a Worker with room Durable Objects plus a D1 membership database. Members sign in through Google. Cloudflare Access protects only the owner's administration paths. GitHub Actions runs deployment. A Chrome Web Store draft supplies the extension ID before you publish anything to the Store.

## Provision once

Work in your own repository and dedicated Cloudflare resources. You'll need permission to manage GitHub Actions environments, Workers, Pages, D1 and Zero Trust, a Google OAuth project and a Chrome Web Store publisher account. Use the same owner Google account for the admin policy and owner setting. Keep the two Google clients separate from any Store publishing credentials.

### Verify the checkout

Follow the [local setup](development.md), then run from the repository root.

```sh
SAMECOUCH_IDLE_TEST=1 pnpm verify
pnpm audit:deps
pnpm run deploy worker --dry-run
```

The last command builds the Worker locally. Hybrid uploads run through the workflow on `main`. If using the pinned Wrangler CLI for provisioning, sign in and verify the target account in a private terminal.

```sh
pnpm --filter @samecouch/worker exec wrangler login
pnpm --filter @samecouch/worker exec wrangler whoami
```

### Reserve the service addresses

| Resource   | Setup                                                                                                                                                                                                                                                                                                       | Record privately for setup                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Worker     | In Workers & Pages, reserve `samecouch-relay` with a placeholder response on an unused [workers.dev hostname](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). Confirm the [configured name](../apps/worker/wrangler.jsonc) belongs to this deployment. Disable preview URLs. | Exact relay hostname                                          |
| Pages      | Create a [Direct Upload project](https://developers.cloudflare.com/pages/get-started/direct-upload/) with production branch `main`. GitHub Actions uploads its own static files. Avoid a second Git build.                                                                                                  | Project name and assigned HTTPS origin, including any suffix  |
| D1         | Create `samecouch-members` in the Worker's account. The name and database ID are checked before migration.                                                                                                                                                                                                  | Database UUID                                                 |
| Zero Trust | Set up the team that will authenticate the owner.                                                                                                                                                                                                                                                           | Team origin in the form `https://<team>.cloudflareaccess.com` |

Check for existing resources before creating anything. A custom domain is optional. The extension embeds both service origins, so changing either requires rebuilding and distributing the extension.

For **new Pages projects only**, the pinned Wrangler also supports this alternative to dashboard creation. Set `PROJECT` to an unused project name first. In Wrangler 4.177.0, `--force` selects Pages directly in agent terminals. Running in the web directory keeps the relay configuration out of the command. Recheck this behavior on CLI upgrades.

```sh
pnpm --filter @samecouch/worker exec wrangler pages project create "${PROJECT:?Set PROJECT first}" --production-branch main --cwd "$PWD/apps/web" --force
```

## Public settings

Copy [.env.example](../.env.example) to an ignored `.env` in a fresh checkout. Preserve an existing file. Fill the following public settings. Use bare origins without paths, trailing slashes or port numbers. The same seven values become **variables** in the GitHub `production` environment.

| Name                      | Value                                                                             |
| ------------------------- | --------------------------------------------------------------------------------- |
| `SAMECOUCH_JOIN_ORIGIN`   | `https://<assigned-pages-host>`                                                   |
| `SAMECOUCH_RELAY_ORIGIN`  | `wss://<relay-host>`, with the same host used for HTTPS sign-in                   |
| `SAMECOUCH_ACCESS_ORIGIN` | `https://<team>.cloudflareaccess.com`                                             |
| `SAMECOUCH_PAGES_PROJECT` | Existing Pages project name                                                       |
| `SAMECOUCH_PAGES_BRANCH`  | `main`                                                                            |
| `SAMECOUCH_AUTH_MODE`     | `hybrid`. Empty or omitted selects the historical PIN configuration.              |
| `SAMECOUCH_EXTENSION_ID`  | Leave blank only for the first draft build. Then use the 32-letter Store item ID. |

For a new item, load your own trusted settings into a POSIX shell. The scripts read the process environment. Repeat the first three lines each time you edit `.env`.

```sh
set -a
. ./.env
set +a
pnpm package:store
```

Without the item ID the script builds only the extension. In the [publisher dashboard](https://chrome.google.com/webstore/devconsole), upload the ZIP from `artifacts/store` as a draft. Keep it unpublished. Record its ID in `.env`. For an existing item use its ID from the start. Reload the settings, repeat `pnpm package:store` and run `pnpm run deploy pages --dry-run`. The package should now include static files in `artifacts/store/pages`.

Only the local verification tool uses the optional `SAMECOUCH_SUBMITTED_SHA256`. [Record the submitted digest](store.md#before-submission) separately. Keep all private credentials out of this file.

## Configure the two sign-ins

Create two **Web application** OAuth clients with distinct credentials. Configure the Google consent information, support address and developer contact. The support address can be visible to people signing in.

| Client                                                                                                        | Authorized redirect URI                                       | Where the credentials go                                                                                              |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [Member sign-in](https://developers.google.com/identity/openid-connect/openid-connect)                        | `https://<relay-host>/v1/auth/callback`                       | The GitHub production environment, then the Worker                                                                    |
| [Google for Access](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/) | `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback` | The Google identity provider in Cloudflare Zero Trust. Use the HTTPS team origin as the authorized JavaScript origin. |

1. Give the member client an External audience. SameCouch requests only `openid email` and accepts verified Gmail or Google Workspace accounts. It discards the Google tokens after verification.
2. Configure a [hostname-based Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) on the relay covering `/admin` and all descendants. Use the Google identity provider above, allow only the owner's exact email and set a six-hour admin session. Disable automatic provider redirects so the first redirect goes to the team login.
3. Leave `/health`, `/v1`, `/account`, `/review` and the Pages site outside this admin rule. A rule over the entire Worker would intercept member sign-in and room connections.
4. Save the Access application audience tag. From a signed-out profile, verify both `/admin` and `/admin/members` reach the intended Access application. Test the owner login. The dashboard itself becomes available after deployment.

## Configure GitHub

Set up [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) named `production` and `release`. Restrict both to branch `main`. Protect trunk with the [contribution rules](../CONTRIBUTING.md#work-from-main). Add the [seven variables](#public-settings) to `production`, then add these **environment secrets** there.

| Name                             | Purpose                                                                                                                                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID`          | Account containing the Worker, database and Pages project                                                                                                                                                |
| `CLOUDFLARE_API_TOKEN`           | Dedicated [account token](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/) for publishing the Worker and Pages. Limit the account and Worker scope where available. |
| `SAMECOUCH_D1_ID`                | UUID of `samecouch-members`                                                                                                                                                                              |
| `SAMECOUCH_D1_TOKEN`             | Prefer a separate D1 Edit token for migrations. That permission covers the account. If omitted, the upload token also needs D1 Edit.                                                                     |
| `SAMECOUCH_OWNER_EMAIL`          | Exact Google address from the admin policy                                                                                                                                                               |
| `SAMECOUCH_ADMIN_AUD`            | Audience tag for the admin Access application                                                                                                                                                            |
| `SAMECOUCH_GOOGLE_CLIENT_ID`     | Member OAuth client ID                                                                                                                                                                                   |
| `SAMECOUCH_GOOGLE_CLIENT_SECRET` | Member OAuth client secret                                                                                                                                                                               |

Use Settings or pass secrets through standard input to `gh secret set --env production`. Keep credentials, personal addresses and reviewer links out of Git history, issue bodies, command arguments, workflow inputs and artifacts. Manage ordinary membership in [Members](access.md). The `release` environment needs no Cloudflare secrets.

## Deploy from main

For both first deployment and migration, set the **repository variable** `SAMECOUCH_DEPLOY_ENABLED=true` only after the environments are ready. Set `SAMECOUCH_AUTH_MODE=hybrid` in `production`. Updating settings alone starts no deployment. Run **Actions → Quality** on `main` with deployment selected, or run the following in the target repository.

```sh
gh workflow run quality.yml --ref main -f deploy=true
```

The [deployment script](../scripts/deploy.ts) verifies the admin redirects and [database identity](../scripts/access.ts), applies pending [SQL migrations](../apps/worker/migrations) and uploads the tested Worker with its secret and `MEMBERS` binding. It builds the temporary configuration outside the checkout. The workflow then uploads Pages and probes both services.

### Switch a running beta

If migrating from the email-code beta, keep the old `/v1` Access rule until `/account` serves the new signed-out page. Then retire the old rule separately and leave the admin rule in place. An old gate still covering `/v1` can fail the final check after a successful Worker upload. Verify the routes and rerun Quality if needed. Invite former members explicitly. There is no automatic import.

### Check the result

Finish with [anonymous checks, owner login and two-profile playback](operations.md#verify-a-deployment). Publish the [GitHub release](release.md#release-a-version) and [submit the Store item](store.md) separately when ready.

## Google testers and Chrome Web Store reviewers

With [only `openid email`](../apps/worker/src/google.ts), Google's [External testing exception](https://support.google.com/cloud/answer/15549945?hl=en) means a reviewer can sign in without being added to the Google OAuth test-user list. Recheck this if you add scopes. A Workspace administrator may also restrict sign-in.

SameCouch still checks membership. Invite known testers by exact Google email. Use [private reviewer enrollment](access.md#chrome-web-store-reviewer) when you don't know the reviewer's address.

## Owner rotation

Follow the [owner transfer procedure](operations.md#change-the-owner) to change both admin checks together.

## Failure and recovery

Check [deployment failures and rollback](operations.md#recover-a-deployment) before rerunning a failed upload. A successful database migration can survive a failed Worker upload.

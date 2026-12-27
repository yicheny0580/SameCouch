# From local validation to an unlisted release

**27 December 2026.** Cloudflare is serving the production relay and invitation pages. Chrome accepted version 0.1.1 for review as **Unlisted**, with automatic publication on approval. The [deployed checks](live-sites.md#production-relay-and-the-submitted-package) use the unpacked release. Installation through Chrome Web Store is a separate check after approval.

For an update, use the existing Cloudflare projects and the same Chrome item. The local `.env` holds endpoint names and the item ID. This repository keeps those values and the private release record out of version control. For a first deployment under a different publisher, follow the provisioning steps below.

## GitHub Actions

The [Quality workflow](../.github/workflows/quality.yml) runs actionlint, the frozen install, static checks, unit and integration tests, a production-shaped extension build, sandboxed browser tests and dependency audit. Pull requests have no Cloudflare credentials. The protected GitHub environment is called `production` and permits deployments from the `main` branch only.

The public repository has Dependabot alerts, security update pull requests, secret scanning and push protection enabled. Keep these on in GitHub’s code security settings. [Weekly checks](../.github/dependabot.yml) also cover the workspace and pinned actions. Review each patch and its lockfile, and wait for Quality before merging.

After verification, [the deployment plan](../scripts/ci-targets.ts) checks that the commit is still the tip of `main` and compares it with the last production deployment. A new repo, a failed deployment or an explicit manual release selects both services. Changing just the extension and root version does not redeploy the room relay. The production job runs on a fresh runner and limits each production credential to its upload or policy step. The [final check](../scripts/check-deployment.ts) verifies Worker health, anonymous sign-in and WebSocket redirects, the invitation rewrite, privacy headers and the deployed static files. A rollout can take up to a minute to reach the production alias. Unexpected redirects fail immediately.

Use **Actions → Quality → Run workflow** on `main`. By default the manual run verifies only. Select **Verify main, apply beta access and deploy both Cloudflare services** for a deliberate redeploy, for example after rotating a credential. To retry a failed release, check the current main commit and address the failure first. The Worker and Pages uploads are independent. A failure after one upload can leave a partial deployment. Revert the offending source on `main` and verify both endpoints after the next run if rollback is needed.

For a new installation, provision both services and reserve the Chrome item as described below. Follow the [hosted beta setup](access.md#one-time-cloudflare-setup). Configure these values in **Settings → Environments → production** and restrict deployments to the main branch. Then set the **repository variable** `SAMECOUCH_DEPLOY_ENABLED` to `true` to enable delivery.

| Kind                  | Values                                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access secrets        | `SAMECOUCH_ALLOWED_EMAILS`, `SAMECOUCH_ACCESS_AUD`, `SAMECOUCH_ACCESS_POLICY_ID`, `SAMECOUCH_POLICY_TOKEN`                                                           |
| Deployment secrets    | `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`                                                                                                                   |
| Environment variables | `SAMECOUCH_JOIN_ORIGIN`, `SAMECOUCH_RELAY_ORIGIN`, `SAMECOUCH_ACCESS_ORIGIN`, `SAMECOUCH_PAGES_PROJECT`, `SAMECOUCH_PAGES_BRANCH` (`main`), `SAMECOUCH_EXTENSION_ID` |

Use a dedicated [account token](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/). Track the actual policy and expiration in the private release record. For rotation, create the replacement first, update the environment secret through Settings or standard input to `gh secret set`, run a manual release, verify its endpoints, then revoke the old credential. Keep Cloudflare credentials out of repository files and command arguments.

Chrome Web Store review is separate. The `store-submission-0.1.1` tag preserves the original source for that ZIP. The current candidate is 0.1.3. Before comparing a release with an independent digest, check out the matching source version. Keep the submitted ZIP and its checksum separate from candidate builds.

## 1. Verify locally

```sh
pnpm bootstrap
SAMECOUCH_IDLE_TEST=1 pnpm verify
pnpm audit:deps
```

The local extension is in `apps/extension/dist`. **Never upload it.** It has loopback permissions and a test-only panel tab selector. The preview in `artifacts/preview` uses reserved invalid origins and a dummy listing ID. It tests the production manifest, the real toolbar action and the package layout without publishing anything. Only `artifacts/store` is for a real release.

## 2. Provision the relay and invitation origin

The Worker uses one Durable Object class with a SQLite-backed migration. Room and pairing instances have independent names. No SQL or storage calls are needed. Review [the Worker configuration](../apps/worker/wrangler.jsonc) before the first deployment. If that name already belongs to another application, choose a new dedicated name before deploying.

Authenticate to the selected account. Verify the account in your own terminal. The following commands create or change public services.

```sh
pnpm --filter @samecouch/worker exec wrangler login
pnpm --filter @samecouch/worker exec wrangler whoami
pnpm run deploy worker --dry-run
```

In the Cloudflare dashboard, choose **Workers & Pages**, create a **Pages** project using [Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/) and use production branch `main`. For an existing project, check its production branch. Use the **assigned** Pages hostname, which can include a suffix. A custom domain is optional. Confirm you control both hosts and intend to keep them stable before issuing invitations.

Use one of the two provisioning methods. With the pinned Wrangler 4.177.0, an agent terminal can redirect a new Pages project to a Worker. A relay configuration in the working directory can then publish a second copy of the relay. Check the project list first. For **a brand-new Pages project only**, the following command explicitly selects Direct Upload. Use an unused name. Check the assigned hostname in the dashboard before packaging.

```sh
pnpm --filter @samecouch/worker exec wrangler pages project create "$PROJECT" --production-branch main --cwd "$PWD/apps/web" --force
```

In this pinned CLI the Pages `--force` flag keeps provisioning on Pages. Recheck its meaning before upgrading Wrangler. `pnpm run deploy pages` also runs in the validated static assets directory to isolate the Worker configuration.

Copy [.env.example](../.env.example) to an ignored `.env` and set the public values. The release commands read public settings from environment variables. Wrangler handles authentication separately.

| Variable                  | Value                                                                       |
| ------------------------- | --------------------------------------------------------------------------- |
| `SAMECOUCH_JOIN_ORIGIN`   | The assigned HTTPS Pages origin, with no path or trailing slash             |
| `SAMECOUCH_ACCESS_ORIGIN` | HTTPS Zero Trust team origin for the login checks, without a trailing slash |
| `SAMECOUCH_RELAY_ORIGIN`  | The deployed Worker origin using WSS, with no path or trailing slash        |
| `SAMECOUCH_PAGES_PROJECT` | Existing Pages project name                                                 |
| `SAMECOUCH_PAGES_BRANCH`  | Production branch of that project. Defaults to main.                        |
| `SAMECOUCH_EXTENSION_ID`  | Leave empty until the first draft has an ID.                                |

An optional `SAMECOUCH_SUBMITTED_SHA256` pins the ZIP digest from a separate submission record. Before testing a new candidate, clear the prior version's digest. At submission, retain the actual ZIP and its hash separately from the build output and pin that value when testing again. A checksum generated alongside a rebuild cannot identify the original upload on its own.

Load your locally edited settings in a POSIX shell, then run the checks below. The health route should return a successful JSON response after the first configured production delivery. A live Worker deploy needs the private membership binding. For initial provisioning, reserve the relay hostname and configure Access before deploying through Actions.

```sh
set -a
. ./.env
set +a
pnpm package:store
```

The archive contains the extension at the ZIP root with a SHA-256 sidecar. The archive builder checks permissions, approved origins, CSP, icon sizes, page assets, site-script isolation, local-only URLs and source maps. Verification cannot prove that you own a hostname or that the site serves your code. Inspect the final manifest and confirm both destinations.

## 3. Reserve the extension ID and deploy Pages

1. In the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole), create a draft using the ZIP from `artifacts/store`. Keep it unpublished. Record the 32-character item ID.
2. Set `SAMECOUCH_EXTENSION_ID` locally, reload the environment, run `pnpm package:store` again, then configure the [private Access application](access.md#one-time-cloudflare-setup) and run the production workflow with deployment enabled. For a local rehearsal use `pnpm run deploy pages --dry-run`. Both deployment targets reject unknown flags before starting work. The Pages rehearsal builds and validates the site without uploading. The extension ID controls the install link on the authenticated Worker page.
3. Verify the **production** alias serves `/privacy.html` and rewrites `/j/<room-id>` to the static entry point. Test a throwaway invitation with no extension installed. The Sign in link should open the relay’s `/v1/sign-in` page without the invitation key. After verification, its install button should link to that exact ID. An unpublished item may be unavailable to ordinary profiles until approved. Test with an authorized publisher or tester profile.
4. Check the deployed HTTP responses for `Referrer-Policy: no-referrer` and a CSP with `connect-src 'none'`. Keep the invitation site free of analytics and third-party JavaScript. A script running there could read the fragment. Use a dedicated trusted origin.
5. With the same settings loaded, run `pnpm smoke:deployed` in a terminal. Enter the approved email and one-time PIN for each temporary profile when prompted. Both can use the same approved mailbox. The prompts hide input. To type directly into Cloudflare’s login page instead, run `SAMECOUCH_BROWSER_LOGIN=1 pnpm smoke:deployed`. Complete the host profile first. The guest window then comes to the front. Each sign-in has a ten-minute limit. Never supply those values in command arguments or CI. The command checks the ZIP checksum, compares every packaged file with the unpacked extension and verifies the two production HTML responses, privacy headers and Worker health. Two disposable Chromium profiles then use the [W3C media page](https://www.w3.org/2010/05/video/mediaevents.html). The guest opens a real invitation before installation. Only same-origin requests for expected files are allowed while the key is present. The check verifies live asset bytes without following redirects, the Store destination and automatic panel opening on join. Both profiles must control playback across a reload. Each session checkpoint count must go from one to zero after leaving. This requires network access, sends test traffic to the configured deployment and never needs a saved login. Disable tracing and debug logging to keep temporary invites out of reports.

## 4. Publish and verify distribution

Set the item to **Unlisted** under [distribution](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution/). A listing link permits installation by anyone with that link. It grants no room access. Complete the publisher, contact, privacy, permission and testing disclosures. The product has a single purpose of synchronizing playback for invited viewers. Use the deployed privacy URL and prepare current screenshots from a disposable room with no invitation visible.

| Requested access            | Reviewer explanation                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `activeTab` and `scripting` | Inspect and control the selected media when the user clicks the extension action.                     |
| `sidePanel`                 | Present shared controls, room participants, local alignment and chat.                                 |
| `offscreen`                 | Start a dedicated worker for room processing and connection continuity through tab and panel changes. |
| `storage`                   | Session-only recovery, plus the latest nickname in local storage.                                     |
| Required invite host        | Hand off the user's clicked private invitation to the extension.                                      |
| Optional host access        | Ask for specific player hosts or authorized series recovery only when requested.                      |

The beta update must disclose Cloudflare Access email verification, authentication data, nicknames, room access credentials, chat, IP addresses, selected pages, playback interactions and page metadata. The connection IP falls under Chrome’s Location category. SameCouch performs no geolocation. Keep the [privacy page](../apps/web/privacy.html) and form consistent when any data flow changes. The invitation homepage must link to the [Limited Use disclosure](https://developer.chrome.com/docs/webstore/program-policies/limited-use). Use the canonical `/privacy` address in the Store. Pages redirects `/privacy.html` there.

Before submitting this update, arrange owner-approved reviewer access through the Store testing instructions. No public bypass is available. An approved reviewer can install the item in two profiles, sign in to the hosted relay in each, and open the W3C example. Click `play()` then `pause()`. In the first profile, use the toolbar icon, **Create room**, **Share current video** and **Copy invite**. In the other, open the extension from the video tab, paste the invitation, choose **Join** and **Attach my video**. Check play, guest pause, guest seek, chat, refresh and explicit leave. The local build remains account-free.

After review and publication, install by unlisted link in two fresh Chrome profiles. Check join, code approval, playback, navigation, recovery and a full [live-site pass](../apps/playground/README.md#live-site-checks). Try installation while an invite tab remains open. Check browser requests for unexpected parameters and analytics using throwaway data.

For updates, increase the extension package version and keep the root and extension versions aligned. Rebuild, validate and [upload a new package](https://developer.chrome.com/docs/webstore/update) to the same item. Verify on two installed copies after Chrome has a chance to become idle. Chrome controls [update timing](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle). Unpacked builds have no Store update path. A rollback uses another higher version built from the last good code. Keep older clients compatible during rollout.

### Optional room expiry check

With the matching release ZIP, unpacked extension, Pages build and release variables, run `SAMECOUCH_EXPIRY_TEST=1 pnpm smoke:deployed`. After the normal join, playback and refresh checks, it closes both video tabs, keeps both Chrome profiles open, and waits through the ten-minute no-player interval. It checks that each profile clears the room checkpoint and releases the offscreen document. This exercises a real room without inspecting Cloudflare memory. Run the default smoke separately for explicit leave.

## Operating cost and failure limits

[Cloudflare’s Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) applies a 20-to-1 request ratio to incoming WebSocket messages. At one application clock probe every 20 seconds, steady clock traffic alone is about nine Durable Object request units per connected browser-hour. Handshakes, interactions, pairing, abuse, Worker requests and active execution add usage. Check current limits and the deployed account's dashboard before promising a cost. The design targets free-tier use for a private group. A zero bill is not guaranteed.

The hosted service requires Access before upgrading any socket. Per-room limits cannot cap traffic from an approved client across many room IDs. Public health and sign-in endpoints remain reachable. Review request counts and alerts, especially before widening distribution. Keep production logs free of payloads, full invitation links and personal data. Revoking a leaked invite requires a new room. If the deployment is degraded, stop issuing new invitations and use a fresh room after recovery. There is no persistent chat or playback history to restore.

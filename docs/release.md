# SameCouch builds and releases

**27 December 2026.** Cloudflare is serving the production relay and invitation pages. Chrome accepted version 0.1.1 for review as **Unlisted**, with automatic publication on approval. The [deployed checks](live-sites.md#production-relay-and-the-submitted-package) use the unpacked release. Installation through Chrome Web Store is a separate check after approval.

For an update, use the existing Cloudflare projects and the same Chrome item. The local `.env` holds endpoint names and the item ID. This repository keeps those values and the private release record out of version control. For a first deployment under a different publisher, follow the provisioning steps below.

## Install the GitHub release

The [latest GitHub release](https://github.com/yicheny0580/SameCouch/releases/latest) is a public download. Each participant needs an [invited Gmail or Google Workspace account](access.md) to use the hosted relay. To run independently, use the [local setup](../README.md#try-it-locally).

1. Download `SameCouch-VERSION.zip` and its `.zip.sha256` file. Use the named extension ZIP. GitHub’s automatic source archives contain unbuilt TypeScript.
2. Check the checksum and, with a signed-in GitHub CLI, the build provenance. Substitute the release version below.
3. Extract the ZIP into a permanent folder. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`. Open SameCouch on a video tab and sign in when prompted. Each browser profile signs in separately.
4. For updates, replace the files in that folder, reload the extension, then refresh existing video tabs. Avoid enabling two copies of the extension in the same profile. Chrome updates the Store install automatically once published.

```sh
version=0.1.4
repo=yicheny0580/SameCouch
archive="SameCouch-$version.zip"
shasum -a 256 -c "$archive.sha256"
revision=$(gh api "repos/$repo/git/ref/tags/v$version" --jq .object.sha)
gh attestation verify "$archive" --repo "$repo" \
  --signer-workflow "$repo/.github/workflows/quality.yml" \
  --source-ref refs/heads/main --source-digest "$revision" --deny-self-hosted-runners
```

## GitHub Actions

[Quality](../.github/workflows/quality.yml) verifies PRs and `main`. The [trunk rules](../CONTRIBUTING.md) require the combined `verify` job, a current base and resolved review threads. The default token is read-only. Pull requests receive no Cloudflare credentials. The `production` and `release` environments accept only `main`.

| Stage                      | What runs                                                                                                                                                    | Output                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Every PR and push to main  | Actionlint, frozen install, formatting, boundaries, types, lint, links, dependency audit, unit and integration coverage on pinned Node and 24.15.0           | Coverage for 7 days                             |
| Chromium and preview       | Build all apps. Run the compiled Worker in workerd. Exercise the playback lab and toolbar in sandboxed Chromium.                                             | Preview with reserved domains for 7 days        |
| Verified main              | Reuse the tested Worker. Build the extension and Pages with public production origins. Validate the files, version, permissions and license.                 | Production bundle and hash manifest for 30 days |
| Changed Cloudflare targets | Check the trunk tip and file hashes on a fresh runner. Deploy the prebuilt files and check the live service.                                                 | Deployment record in `production`               |
| Version change             | Attest the ZIP, upload a draft, compare GitHub asset digests and publish. Download without credentials and verify the ZIP, license, manifest and provenance. | Permanent versioned GitHub Release              |

The staging jobs pass an artifact ID and an independent digest to each consumer. CI rejects missing, additional or modified files. Deployment and publication read the same production artifact. Every file in that artifact is public. Membership, tokens, invitations, profiles and traces stay out of it. GitHub Release publication installs no project dependencies.

[Extended playback](../.github/workflows/playback.yml) runs the eight-viewer scenario and two full episodes with both panels closed. Start it from Actions or run `gh workflow run playback.yml --ref main`. Enable `live` to add the [public player checks](live-sites.md) from a hosted runner. External account gates, ads, regional restrictions and media availability vary. A failed page response or a missing playable video fails the live check before toolbar activation. Verify the site works in a clean profile before investigating room sync. The [signed-in production check](#3-reserve-the-extension-id-and-deploy-pages) needs interactive Google sign-in in two temporary profiles.

The public repository has Dependabot alerts, security update pull requests, secret scanning and push protection enabled. Keep these on in GitHub’s code security settings. [Weekly checks](../.github/dependabot.yml) also cover the workspace and pinned actions. Review each patch and its lockfile, and wait for Quality before merging.

After verification, [the deployment plan](../scripts/ci-targets.ts) checks that the commit is still the tip of `main` and compares it with the last production deployment. A new repo, a failed deployment or an explicit manual release selects both services. Changing just the extension and root version does not redeploy the room relay. On a hybrid Worker deployment, the production job checks the admin Access application and the D1 database, applies pending migrations and uploads the verified Worker without rebundling. It leaves membership changes to [the owner](access.md#change-who-can-use-the-service). The [final check](../scripts/check-deployment.ts) verifies Worker health, admin redirects, the Google sign-in response, anonymous WebSocket denials, the invitation rewrite, privacy headers and deployed files. It allows up to a minute for propagation. Before distribution, also run the signed-in browser check below.

Use **Actions → Quality → Run workflow** on `main`. By default the manual run verifies only. Select **Verify main and deploy the configured access mode, Worker and Pages** for a deliberate redeploy, for example after rotating a credential. To retry a failed release, check the current main commit and address the failure first. The Worker and Pages uploads are independent. A failure after one upload can leave a partial deployment. Revert the offending source on `main` and verify both endpoints after the next run if rollback is needed.

For a new installation, provision both services, reserve the Chrome item and follow [Google sign-in and D1 setup](identity-deploy.md). Configure **Settings → Environments → production** and restrict deployments to `main`. Then set the **repository variable** `SAMECOUCH_DEPLOY_ENABLED` to `true` to enable delivery.

| Kind                          | Values                                                                                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployment secrets            | `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`                                                                                                                                                 |
| Identity and database secrets | [Owner, admin audience, Google web client and D1 settings](identity-deploy.md#provision-once)                                                                                                      |
| Environment variables         | `SAMECOUCH_AUTH_MODE=hybrid`, `SAMECOUCH_JOIN_ORIGIN`, `SAMECOUCH_RELAY_ORIGIN`, `SAMECOUCH_ACCESS_ORIGIN`, `SAMECOUCH_PAGES_PROJECT`, `SAMECOUCH_PAGES_BRANCH` (`main`), `SAMECOUCH_EXTENSION_ID` |

Set the mode explicitly. An unset or empty mode preserves the [legacy PIN deployment](access.md#legacy-access-rollback) for older installations. The hybrid deployment does not read or sync a GitHub member list.

Use a dedicated [account token](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/). Track the actual policy and expiration in the private release record. For rotation, create the replacement first, update the environment secret through Settings or standard input to `gh secret set`, run a manual release, verify its endpoints, then revoke the old credential. Keep Cloudflare credentials out of repository files and command arguments.

## Release a version

1. Run [Prepare release](../.github/workflows/prepare-release.yml) from `main`. Choose `patch`, `minor` or `major`. For example, `gh workflow run prepare-release.yml --ref main -f bump=patch`. Allow GitHub Actions to create pull requests in the repository's Actions settings.
2. Review the generated PR. The [generator](../scripts/prepare-release.ts) updates both manifests and prepends a section to `CHANGELOG.md`. [git-cliff](../cliff.toml) groups merged titles since the previous `vX.Y.Z` tag and links to full commits. The first entry covers the available trunk history. Earlier Store tags do not mark GitHub releases. Keep the notes concise and correct for readers.
3. Approve the PR workflow run if GitHub requests it for a bot-created PR. If main advances, regenerate the PR to include the new changes. A stale release branch is never overwritten. Close its PR and delete that branch before preparing the same version again.
4. Squash once `verify` passes. [Quality](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml) reruns on main, checks the live service even on an extension-only change and publishes the ZIP, checksum and license. Check the final public download job. There is no separate tag push.

For a transient failure, rerun the failed jobs on the same revision. To repeat the full release check from the current trunk, run `gh workflow run quality.yml --ref main -f release_version=0.1.4` with its current version. Add `-f deploy=true` if the Cloudflare rollout also needs repair. The publisher can resume a matching draft. A different tag target, mismatched notes or changed assets stop publication. Investigate a mismatch before retrying. If code changes after publication, ship a higher version.

If creating a PR failed after the branch was pushed, run Prepare release again. It will reuse an identical branch from the same base. If main moved during publication, Quality warns about the missing tag on the next push. Inspect the release list and tag first. If the previous run left an unpublished draft for the old commit, preserve any edits before discarding that draft. Review the changelog against the new tip and update it through a PR as needed. Retry the current version from main. Never move a published tag.

GitHub Releases and unlisted Chrome Web Store submissions have independent lifecycles. The `store-submission-0.1.1` tag identifies the original submission. Keep that ZIP and its checksum separate from new builds. Use the attested GitHub ZIP when submitting an update after the Store checks below.

## 1. Verify locally

```sh
pnpm bootstrap
SAMECOUCH_IDLE_TEST=1 pnpm verify
pnpm audit:deps
```

The local extension is in `apps/extension/dist`. **Never upload it.** It has loopback permissions and a test-only panel tab selector. The preview in `artifacts/preview` uses reserved invalid origins and a dummy listing ID. It tests the production manifest, the real toolbar action and the package layout without publishing anything. Only `artifacts/store` is for a real release.

## 2. Provision the relay and invitation origin

The Worker uses one Durable Object class for independently named rooms and pairing requests. D1 stores membership and session records separately. The database holds no room keys, chat or playback history. Verify that the [configured Worker](../apps/worker/wrangler.jsonc) is dedicated to SameCouch before deploying. The hybrid deploy script checks the names `samecouch-relay` and `samecouch-members`.

Authenticate to the selected account. Verify the account in your own terminal. The dry run checks the build without uploading it.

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

| Variable                  | Value                                                                   |
| ------------------------- | ----------------------------------------------------------------------- |
| `SAMECOUCH_AUTH_MODE`     | Set to `hybrid` for Google sign-in during the deployed check.           |
| `SAMECOUCH_JOIN_ORIGIN`   | The assigned HTTPS Pages origin, with no path or trailing slash         |
| `SAMECOUCH_ACCESS_ORIGIN` | HTTPS Zero Trust team origin for admin checks, without a trailing slash |
| `SAMECOUCH_RELAY_ORIGIN`  | The deployed Worker origin using WSS, with no path or trailing slash    |
| `SAMECOUCH_PAGES_PROJECT` | Existing Pages project name                                             |
| `SAMECOUCH_PAGES_BRANCH`  | Production branch of that project. Defaults to main.                    |
| `SAMECOUCH_EXTENSION_ID`  | Leave empty until the first draft has an ID.                            |

An optional `SAMECOUCH_SUBMITTED_SHA256` pins the ZIP digest from a separate submission record. Before testing a new candidate, clear the prior version's digest. At submission, retain the actual ZIP and its hash separately from the build output and pin that value when testing again. A checksum generated alongside a rebuild cannot identify the original upload on its own.

Load your locally edited settings in a POSIX shell, then run the checks below. The health route should return a successful JSON response after the first configured production delivery. Reserve the relay hostname before registering the Google callback and the owner-only Access application. Keep identity credentials and the database ID in the production environment.

```sh
set -a
. ./.env
set +a
pnpm package:store
```

The archive contains the extension at the ZIP root with a SHA-256 sidecar. The archive builder checks permissions, approved origins, CSP, icon sizes, page assets, site-script isolation, local-only URLs and source maps. Verification cannot prove that you own a hostname or that the site serves your code. Inspect the final manifest and confirm both destinations.

## 3. Reserve the extension ID and deploy Pages

1. In the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole), create a draft using the ZIP from `artifacts/store`. Keep it unpublished. Record the 32-character item ID.
2. Set `SAMECOUCH_EXTENSION_ID` locally, reload the environment, run `pnpm package:store` again, then complete [identity provisioning](identity-deploy.md#provision-once) and run the production workflow with deployment enabled. For a local rehearsal use `pnpm run deploy pages --dry-run`. Both deployment targets reject unknown flags before starting work. The Pages rehearsal builds and validates the site without uploading. The extension ID controls the install link on the authenticated Worker page.
3. Verify the **production** alias serves `/privacy.html` and rewrites `/j/<room-id>` to the static entry point. Test a throwaway invitation with no extension installed. The Sign in link should open the relay’s `/v1/sign-in` page without the invitation key. After verification, its install button should link to that exact ID. An unpublished item may be unavailable to ordinary profiles until approved. Test with an authorized publisher or tester profile.
4. Check the deployed HTTP responses for `Referrer-Policy: no-referrer` and a CSP with `connect-src 'none'`. Keep the invitation site free of analytics and third-party JavaScript. A script running there could read the fragment. Use a dedicated trusted origin.
5. With the release settings loaded, run the [deployed check](../e2e/deployed.ts) from an interactive desktop.

   ```sh
   SAMECOUCH_AUTH_MODE=hybrid pnpm smoke:deployed
   ```

   Complete Google sign-in in the host window, then in the guest window. Each has a ten-minute limit. The same invited Gmail or Google Workspace account can sign in to both temporary profiles. Enter credentials only in the browser. Keep tracing and debug logging off. For a [legacy PIN deployment](access.md#legacy-access-rollback), use `SAMECOUCH_AUTH_MODE=access SAMECOUCH_BROWSER_LOGIN=1 pnpm smoke:deployed` instead.

The check compares the ZIP, checksum and unpacked files, then verifies the deployed services. The guest opens a real invitation before installation. While the key is present, only expected same-origin assets can load. The check verifies the Store destination, automatic panel opening on join, playback control across reloads on the [W3C media page](https://www.w3.org/2010/05/video/mediaevents.html) and cleanup of both profile checkpoints after leaving.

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

Keep the Store disclosure current for Google sign-in, verified email and Google account ID, member and session records, owner administration through Cloudflare Access, nicknames, room access credentials, chat, IP addresses, selected pages, playback interactions and page metadata. The connection IP falls under Chrome’s Location category. SameCouch performs no geolocation. Keep the [privacy page](../apps/web/privacy.html) and form consistent when any data flow changes. The invitation homepage must link to the [Limited Use disclosure](https://developer.chrome.com/docs/webstore/program-policies/limited-use). Use the canonical `/privacy` address in the Store. Pages redirects `/privacy.html` there.

Before submission, [set up the reviewer account](access.md#chrome-web-store-reviewer) through the Store's private Test instructions. A new reviewer claims the link once. For repeat reviews or a second Chrome profile, use the same Google account to sign in normally. Only the owner can replace the reviewer. Include the following playback steps in the instructions.

Install the item, sign in and open the [W3C example](https://www.w3.org/2010/05/video/mediaevents.html) in both profiles. Click `play()` then `pause()`. In the first profile, use the toolbar icon, **Create room**, **Share current video** and **Copy invite**. In the other, open the extension from the video tab, paste the invitation, choose **Join** and **Attach my video**. Check play, guest pause, guest seek, chat, refresh and explicit leave. The local build remains account-free.

After review and publication, install by unlisted link in two fresh Chrome profiles. Check join, code approval, playback, navigation, recovery and a full [live-site pass](../apps/playground/README.md#live-site-checks). Try installation while an invite tab remains open. Check browser requests for unexpected parameters and analytics using throwaway data.

For updates, [release a higher version](#release-a-version), verify the download and [upload that package](https://developer.chrome.com/docs/webstore/update) to the same item. Verify on two installed copies after Chrome has a chance to become idle. Chrome controls [update timing](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle). Unpacked builds have no Store update path. A rollback uses another higher version built from the last good code. Keep older clients compatible during rollout.

### Chrome Web Store workflow

Run `gh workflow run store.yml --ref main -f version=0.1.4` with the current GitHub release number. By default [Chrome Web Store](../.github/workflows/store.yml) only downloads and verifies the release. It checks that the tag is on main, the version is current, the license and checksum match and the attestation names the right commit. This path runs without Google access.

To enable automated **updates** after the first Store publication, create a main-only GitHub environment named `chrome-web-store`. Set its `SAMECOUCH_EXTENSION_ID` variable to the existing item ID from `production`. Keep it separate from deployment credentials.

1. Enable the Chrome Web Store API in the publisher's Google Cloud project and [link a dedicated service account](https://developer.chrome.com/docs/webstore/service-accounts) in the Store dashboard. The service account can manage the publisher’s items. Confirm the intended publisher before linking it.
2. Configure [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) for service account impersonation. Restrict the provider's [GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc) to the numeric repository and owner IDs, `ref` equal to `refs/heads/main`, `environment` equal to `chrome-web-store`, and `workflow_ref` equal to `OWNER/REPO/.github/workflows/store.yml@refs/heads/main`. Grant the matching principal permission to impersonate just that account.
3. Store the provider resource name, service account email and publisher ID as environment secrets `CWS_IDENTITY_PROVIDER`, `CWS_SERVICE_ACCOUNT` and `CWS_PUBLISHER_ID`. The workflow requests a five-minute token. Keep private keys and personal refresh tokens out of Actions.
4. Verify the dashboard still says **Unlisted**, review disclosures, check reviewer access and complete the signed-in smoke test. The [status API](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus) does not report listing visibility. Explicitly select **Submit for staged review** in the manual run. The job rejects a pending submission, warning, takedown or non-increasing version. It uploads the exact attested ZIP and requests [staged review](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish). Approval holds the update for a separate publisher decision in the dashboard.
5. On an asynchronous upload, timeout or unexpected response, inspect the draft and review state in the dashboard before making another change. The workflow never cancels an existing submission, skips review, changes visibility or requests immediate distribution.

### Optional room expiry check

With the matching release ZIP, unpacked extension, Pages build and release variables, run `SAMECOUCH_AUTH_MODE=hybrid SAMECOUCH_EXPIRY_TEST=1 pnpm smoke:deployed`. After the normal join, playback and refresh checks, it closes both video tabs, keeps both Chrome profiles open, and waits through the ten-minute no-player interval. It checks that each profile clears the room checkpoint and releases the offscreen document. This exercises a real room without inspecting Cloudflare memory. Run the default smoke separately for explicit leave.

## Operating cost and failure limits

[Cloudflare’s Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) applies a 20-to-1 request ratio to incoming WebSocket messages. At one application clock probe every 20 seconds, steady clock traffic alone is about nine Durable Object request units per connected browser-hour. Handshakes, interactions, pairing, abuse, Worker requests and active execution add usage. Check current limits and the deployed account's dashboard before promising a cost. The design targets free-tier use for a private group. A zero bill is not guaranteed.

The Worker checks a member session before each WebSocket upgrade. D1 queries also run when an active room or pairing request has sessions due for [revalidation](architecture.md#hosted-access). Monitor D1 usage separately. Per-room limits cannot cap traffic across many room IDs. Health and sign-in routes remain public. Review request counts and alerts, especially before widening distribution. Keep production logs free of payloads, full invitation links and personal data. Revoking a leaked invite requires a new room. If the deployment is degraded, stop issuing new invitations and use a fresh room after recovery. There is no persistent chat or playback history to restore.

# Chrome Web Store distribution

[Handbook](README.md) · [GitHub releases](release.md) · [Reviewer access](access.md#chrome-web-store-reviewer)

The [publisher dashboard](https://chrome.google.com/webstore/devconsole) is the authority for review status, listing visibility and whether approval will publish immediately. Updating the Worker or publishing a ZIP on GitHub leaves this item alone. Use the same item ID for updates.

## Before submission

1. For a first publication, [reserve the item ID and deploy](identity-deploy.md#public-settings). For every submission use the [verified release ZIP](release.md#verify-the-download), with `manifest.json` at its root. The [validator](../scripts/artifacts.ts) checks origins, permissions, content security policy, icons, privacy assets and development-only files. Verify that you control the configured hosts.
2. Save the exact ZIP, checksum and source revision outside the build directory. Set `SAMECOUCH_SUBMITTED_SHA256` in the local `.env` to the independently recorded digest when retesting it. Clear the old pin before testing a different candidate. A checksum from a new build alone cannot identify a previous submission.
3. Run the [two-profile production check](operations.md#two-profile-playback) against the matching package and deployed site. Try a throwaway invitation before installing the extension. The **Sign in** link opens `/v1/sign-in` without the room key. The signed-in page should link to the correct Store ID. An unpublished listing may be unavailable to ordinary profiles.
4. Compare the description, single purpose, privacy form, screenshot and private test steps with the live sign-in flow. If review is pending, check which fields the dashboard allows you to edit. Updating **Test instructions** does not update public copy.

## Listing and privacy

Set the item to **Unlisted** under [distribution](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution/). A listing link permits installation by anyone with that link. It grants no room access. Complete the publisher, contact, privacy, permission and testing disclosures. Describe the single purpose as synchronizing playback for invited viewers. Use the deployed privacy URL and prepare current screenshots from a disposable room with no invitation visible.

| Requested access            | Reviewer explanation                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `activeTab` and `scripting` | Inspect and control the selected media when the user clicks the extension action.                     |
| `sidePanel`                 | Present shared controls, room participants, local alignment and chat.                                 |
| `offscreen`                 | Start a dedicated worker for room processing and connection continuity through tab and panel changes. |
| `storage`                   | Session-only recovery, plus the latest nickname in local storage.                                     |
| Required invite host        | Hand off the user's clicked private invitation to the extension.                                      |
| Optional host access        | Ask on click for one video site to cover future tabs, or for a specific embedded player host.         |

Keep the Store disclosure current for Google sign-in, verified email and Google account ID, member and session records, owner administration through Cloudflare Access, nicknames, room access credentials, chat, IP addresses, selected pages, playback interactions and page metadata. The connection IP falls under Chrome’s Location category. SameCouch performs no geolocation. Keep the [privacy page](../apps/web/privacy.html) and form consistent when any data flow changes. Confirm that **Privacy** on the invitation page opens the notice with its [Limited Use disclosure](https://developer.chrome.com/docs/webstore/program-policies/limited-use). Use the canonical `/privacy` address in the Store. Pages redirects `/privacy.html` there.

## Reviewer checklist

Before submission, [set up the reviewer account](access.md#chrome-web-store-reviewer) through the Store's private Test instructions. A new reviewer claims the link once. For repeat reviews or a second Chrome profile, use the same Google account to sign in normally. Only the owner can replace the reviewer. Include the following playback steps in the instructions.

Install the item, sign in and open the [W3C example](https://www.w3.org/2010/05/video/mediaevents.html) in both profiles. Click `play()` then `pause()`. In the first profile, use the toolbar icon, **Create room and share video** and **Copy invite**. When reviewing **0.1.4**, use **Create room** and **Share current video** as separate actions. In the other profile, open the extension from the video tab, paste the invitation, choose **Join** and **Sync this tab** (**Attach my video** in 0.2.5). Start and pause from the guest’s web player, then repeat from the panel. Check guest seek, chat, refresh and explicit leave. The local build remains account-free.

Share the enrollment link only in the confidential [Test instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions). Never put it in a public listing, issue, build, screenshot or this repository. Record the item version and verify the saved instructions in the dashboard. For manual submission, confirm whether publication after approval is automatic or staged.

## Chrome Web Store workflow

To ship a new version end to end, use the [release command](release.md#start-from-the-command-line) with `--submit`. For an existing public release or a status check, use the commands below.

Run [Chrome Web Store](../.github/workflows/store.yml) from a checkout of this repository with the GitHub CLI. The [workflow run](https://github.com/yicheny0580/SameCouch/actions/workflows/store.yml) reports the result. A dispatch alone confirms only that GitHub queued the work.

| Task                                  | Command                                                                     | Google access                                                                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Verify the latest public ZIP          | `gh workflow run store.yml --ref main -f operation=verify`                  | None. This is the default.                                                                                                          |
| Check the live and submitted versions | `gh workflow run store.yml --ref main -f operation=status`                  | Read-only. Works while a release is pending.                                                                                        |
| Submit the latest release             | `gh workflow run store.yml --ref main -f operation=submit -f version=0.2.3` | Uploads the ZIP and requests review. Replace the example with the exact release number. Google publishes automatically on approval. |

Before submitting, follow the [checklist](#before-submission), confirm the item is still **Unlisted**, and check reviewer access and disclosures. Google’s [status response](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus) omits listing visibility. A package update keeps the existing distribution and listing. Publishing a GitHub release alone never submits to the Store.

- **Verify** checks the latest release against the version on main, tag ancestry, license, checksum, manifest and GitHub-hosted build provenance. It runs outside the publisher environment.
- **Status** only calls `fetchStatus`. Read the job summary or use `gh run view RUN_ID --log` with the ID from the dispatch. Look for `Published` and `Submission`. `PENDING_REVIEW` means Google is still reviewing the update. A public listing or update server may take longer to change.
- **Submit** verifies the pinned release, then checks the tip of main and the existing item. An outstanding submission, warning, takedown or version that fails to increase stops the upload. The [client](../scripts/chrome-store.ts) checks the returned version on a synchronous upload. Once the upload is confirmed it requests [normal review](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish) with `DEFAULT_PUBLISH`. It blocks on validation warnings, never requests a review exemption and never cancels a submission.
- When an [upload is asynchronous](https://developer.chrome.com/docs/webstore/using-api), the workflow reads status immediately and then every five seconds, up to 18 reads within 90 seconds. The API reports the latest async result for up to 24 hours and omits the draft version. If a successful result existed before this upload, the client must see processing begin before accepting success. A new submission, policy issue or changed published revision stops the run. Avoid editing the draft in the dashboard during a submission.
- If a write times out or Google returns an ambiguous state, run **status**. Inspect the draft in the [publisher dashboard](https://chrome.google.com/webstore/devconsole) before retrying. The script does not replay a write.

### Set up the publisher once

1. In Google Cloud, enable Chrome Web Store API, IAM, Resource Manager, IAM Service Account Credentials and Security Token Service. Create a dedicated service account with no project roles or key file. [Link it to the intended publisher](https://developer.chrome.com/docs/webstore/service-accounts) under **Account** in the Store dashboard. Google grants access to all items owned by that publisher. The workflow targets only the configured extension.
2. Create a dedicated [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) pool. Add the OIDC issuer `https://token.actions.githubusercontent.com` with the default provider audience. Map `google.subject` to `assertion.sub` and `attribute.repository_id` to `assertion.repository_id`. Replace all four placeholders in the condition below using the exact repository name and the numeric IDs returned by `gh api repos/{owner}/{repo} --jq '[.full_name, .id, .owner.id]'`. Check the [GitHub claims](https://docs.github.com/en/actions/reference/security/oidc) after a transfer or rename.

```text
assertion.repository_id == 'REPOSITORY_ID' &&
assertion.repository_owner_id == 'OWNER_ID' &&
assertion.ref == 'refs/heads/main' &&
assertion.workflow_ref == 'OWNER/REPO/.github/workflows/store.yml@refs/heads/main' &&
assertion.environment == 'chrome-web-store' &&
assertion.event_name == 'workflow_dispatch' &&
assertion.runner_environment == 'github-hosted'
```

3. On the service account grant **Workload Identity User** to the pool principal set filtered by `attribute.repository_id` equal to this repository’s numeric ID. Keep the pool dedicated to that provider. Review workflow changes as production access changes.
4. Limit the GitHub environment `chrome-web-store` to the `main` branch. Set `SAMECOUCH_EXTENSION_ID` to the existing production item ID. Store the full provider resource name, service account email and Store publisher ID as environment secrets `CWS_IDENTITY_PROVIDER`, `CWS_SERVICE_ACCOUNT` and `CWS_PUBLISHER_ID`. No private key or personal refresh token is needed.
5. Run **status** and match the versions to the dashboard. Actions requests a five-minute token with the `chromewebstore.readonly` scope for this check. Only **submit** requests the write scope. To stop future publishing, unlink the service account from the publisher and disable the provider. Check any existing submissions separately.

## Verify navigation choices

From **0.2.0**, check the hosted [privacy notice](../apps/web/privacy.html) against [the guest controls](watch.md#when-the-host-changes-videos). The package check requires both switch names. The deployment check compares the entire notice with the build. Verify the behavior separately.

1. With both switches off, have the host browse, refresh, then share a different video. The guest stays on their page until they choose **Open and sync**.
2. Turn on **Auto-open new videos from the host** (**Follow host** in 0.2.5) in a connected guest tab. Only an explicit host share can open a supported video there. Check that leaving and joining a new room resets the choice.
3. Turn off automatic opening. Test **Follow this series** at the end of a recognized episode. Confirm that neither switch silently grants additional site access.

## After approval

A submission made with **submit** publishes automatically after approval. If a publisher manually staged a different update, release it from the dashboard. When review is complete, [revoke the unused link or remove the reviewer](access.md#chrome-web-store-reviewer).

After review and publication, install by unlisted link in two fresh Chrome profiles. Check join, code approval, playback, navigation, recovery and a full [live-site pass](../apps/playground/README.md#live-site-checks). Try installation while an invite tab remains open. Check browser requests for unexpected parameters and analytics using throwaway data.

For updates, [release a higher version](release.md#release-a-version), verify the download and [upload that package](https://developer.chrome.com/docs/webstore/update) to the same item. Verify on two installed copies after Chrome has a chance to become idle. Chrome controls [update timing](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle). Unpacked builds have no Store update path. A rollback uses another higher version built from the last good code. Keep older clients compatible during rollout.

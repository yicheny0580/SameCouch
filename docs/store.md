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
| Optional host access        | Ask for specific player hosts or authorized series recovery only when requested.                      |

Keep the Store disclosure current for Google sign-in, verified email and Google account ID, member and session records, owner administration through Cloudflare Access, nicknames, room access credentials, chat, IP addresses, selected pages, playback interactions and page metadata. The connection IP falls under Chrome’s Location category. SameCouch performs no geolocation. Keep the [privacy page](../apps/web/privacy.html) and form consistent when any data flow changes. Confirm that **Privacy** on the invitation page opens the notice with its [Limited Use disclosure](https://developer.chrome.com/docs/webstore/program-policies/limited-use). Use the canonical `/privacy` address in the Store. Pages redirects `/privacy.html` there.

## Reviewer checklist

Before submission, [set up the reviewer account](access.md#chrome-web-store-reviewer) through the Store's private Test instructions. A new reviewer claims the link once. For repeat reviews or a second Chrome profile, use the same Google account to sign in normally. Only the owner can replace the reviewer. Include the following playback steps in the instructions.

Install the item, sign in and open the [W3C example](https://www.w3.org/2010/05/video/mediaevents.html) in both profiles. Click `play()` then `pause()`. In the first profile, use the toolbar icon, **Create room and share video** and **Copy invite**. When reviewing **0.1.4**, use **Create room** and **Share current video** as separate actions. In the other profile, open the extension from the video tab, paste the invitation, choose **Join** and **Attach my video**. Check play, guest pause, guest seek, chat, refresh and explicit leave. The local build remains account-free.

Share the enrollment link only in the confidential [Test instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions). Never put it in a public listing, issue, build, screenshot or this repository. Record the item version and verify the saved instructions in the dashboard. For manual submission, confirm whether publication after approval is automatic or staged.

## Chrome Web Store workflow

Run `gh workflow run store.yml --ref main -f version=0.1.4` replacing the example with the current GitHub release number. By default [Chrome Web Store](../.github/workflows/store.yml) only downloads and verifies the release. It checks that the tag is on main, the version is current, the license and checksum match and the attestation names the right commit. This path runs without Google access.

To enable automated **updates** after the first Store publication, create a main-only GitHub environment named `chrome-web-store`. Set its `SAMECOUCH_EXTENSION_ID` variable to the existing item ID from `production`. Keep it separate from deployment credentials.

1. Enable the Chrome Web Store API in the publisher's Google Cloud project and [link a dedicated service account](https://developer.chrome.com/docs/webstore/service-accounts) in the Store dashboard. The service account can manage the publisher’s items. Confirm the intended publisher before linking it.
2. Configure [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) for service account impersonation. Restrict the provider's [GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc) to the numeric repository and owner IDs, `ref` equal to `refs/heads/main`, `environment` equal to `chrome-web-store`, and `workflow_ref` equal to `OWNER/REPO/.github/workflows/store.yml@refs/heads/main`. Grant the matching principal permission to impersonate just that account.
3. Store the provider resource name, service account email and publisher ID as environment secrets `CWS_IDENTITY_PROVIDER`, `CWS_SERVICE_ACCOUNT` and `CWS_PUBLISHER_ID`. The workflow requests a five-minute token. Keep private keys and personal refresh tokens out of Actions.
4. Verify the dashboard still says **Unlisted**, review disclosures, check reviewer access and complete the signed-in smoke test. The [status API](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus) does not report listing visibility. Explicitly select **Submit for staged review** in the manual run. The job rejects a pending submission, warning, takedown or non-increasing version. It uploads the exact attested ZIP and requests [staged review](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish). Approval holds the update for a separate publisher decision in the dashboard.
5. On an asynchronous upload, timeout or unexpected response, inspect the draft and review state in the dashboard before making another change. The workflow never cancels an existing submission, skips review, changes visibility or requests immediate distribution.

## Verify navigation choices

From **0.2.0**, check the hosted [privacy notice](../apps/web/privacy.html) against [the guest controls](watch.md#when-the-host-changes-videos). The package check requires both switch names. The deployment check compares the entire notice with the build. Verify the behavior separately.

1. With both switches off, have the host browse, refresh, then share a different video. The guest stays on their page until they choose **Open and sync**.
2. Turn on **Follow host** in a connected guest tab. Only an explicit host share can open a supported video there. Check that leaving and joining a new room resets the choice.
3. Turn off **Follow host**. Test **Follow this series** at the end of a recognized episode. Confirm that neither switch silently grants additional site access.

## After approval

If staged, the publisher must release the approved update. When review is complete, [revoke the unused link or remove the reviewer](access.md#chrome-web-store-reviewer).

After review and publication, install by unlisted link in two fresh Chrome profiles. Check join, code approval, playback, navigation, recovery and a full [live-site pass](../apps/playground/README.md#live-site-checks). Try installation while an invite tab remains open. Check browser requests for unexpected parameters and analytics using throwaway data.

For updates, [release a higher version](release.md#release-a-version), verify the download and [upload that package](https://developer.chrome.com/docs/webstore/update) to the same item. Verify on two installed copies after Chrome has a chance to become idle. Chrome controls [update timing](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle). Unpacked builds have no Store update path. A rollback uses another higher version built from the last good code. Keep older clients compatible during rollout.

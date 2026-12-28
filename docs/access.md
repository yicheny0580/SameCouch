# Hosted beta access

Anyone can [download the extension](release.md#install-the-github-release). Hosts and guests need a membership to use the hosted relay. Joining a specific room also requires its invitation or an approved pairing code. [Local development](../README.md#try-it-locally) requires no account.

## Sign in

1. Ask the owner to add the exact Gmail or Google Workspace address shown on your Google account. Google accounts backed only by a third-party mailbox are ineligible.
2. In the Chrome profile where you installed SameCouch, choose **Sign in** and select that account. The first successful sign-in links your invitation to your Google account ID. If you see **Invitation required**, check the account and ask the owner to confirm the invitation.
3. Return to your video and open SameCouch. If you started with a room invitation, return to its tab and choose **Join room**.

A profile stays signed in for up to 24 hours, subject to membership expiry or revocation. You can join more rooms in that time. Sign in separately on another profile. **Sign out** on the relay's `/account` page ends the current profile's session. **Leave room** only leaves that room.

## Change who can use the service

Open **Members** on the owner's account page or go to `https://<relay-host>/admin`. Use the hostname from `SAMECOUCH_RELAY_ORIGIN`. Cloudflare Access checks the owner separately. A member session alone cannot open this page.

Enter the person's **Google email**, optionally choose an expiry date, then select **Add member**. No email is sent. Right-click **sign-in link**, copy the address and share it privately. Changes go straight to D1 without a deployment. The owner's row is read-only.

| Under **Manage**                   | Effect                                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Revoke sessions**                | Signs out every profile for that member. They can sign in again while eligible.                                       |
| **Suspend** / **Resume**           | Suspension revokes sessions and blocks sign-in. Resume permits sign-in again if membership has not expired.           |
| **Save expiry** / **Clear expiry** | A date runs through the end of that day in UTC. Extending or clearing it leaves existing session deadlines unchanged. |
| **Remove member**                  | Confirm removal to delete the member and their sessions. A new invitation is needed to return.                        |

New connections check membership immediately. Existing room and pairing sockets recheck on the first incoming request or message after their 30-second check interval. A revoked profile may still receive messages before that check. A quiet room has no background timer. See [hosted access](architecture.md#hosted-access) for retained records and session limits.

## Chrome Web Store reviewer

1. In **Chrome Web Store review**, select **Create review link**. Copy it immediately into the Store's private [Test instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions). The dashboard shows it once. The link stays valid until claimed or revoked. Revoke an unused link if it is lost or exposed.
2. Ask the reviewer to open the complete link, select **Continue with Google** and claim it using an eligible account that is new to SameCouch. The first successful claim consumes the link.
3. For a second Chrome profile or later reviews, sign in normally with **the same account**. Reviewer membership has no automatic expiry. Ordinary profile sessions still expire. The reviewer has member privileges only.

Only one reviewer account is allowed at a time. **Suspend** pauses its access. To switch reviewers, remove the current reviewer, create another link and update the private instructions. Keep reviewer links, email addresses, cookies and sign-in codes out of issues, screenshots, logs and workflow inputs.

## Legacy Access rollback

Use the [hybrid deployment guide](identity-deploy.md) for Google sign-in. The following settings apply only when restoring the previous email PIN service.

1. Restore the [hostname-based Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) on the relay at `/v1` and descendants. Keep `/health`, Pages and the separate admin policy outside this rule. Disable preview URLs. Select **One-time PIN** with a 24-hour session. Use an HttpOnly [cookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/) with the application path and SameSite None.
2. Attach only the reusable **SameCouch beta** Allow policy with exact email rules and one associated app. In GitHub's `production` environment restore `SAMECOUCH_ACCESS_AUD`, `SAMECOUCH_ACCESS_POLICY_ID` and a dedicated `SAMECOUCH_POLICY_TOKEN` with Access Policies Write permission. Keep the HTTPS team origin in `SAMECOUCH_ACCESS_ORIGIN`.
3. Review the entire legacy `SAMECOUCH_ALLOWED_EMAILS` secret against current membership before restoring it. Use one literal address per line, at most 50, without duplicates, blank lines or wildcards. The Worker binding must fit 5,000 bytes. The old list is independent of D1.
4. Set `SAMECOUCH_AUTH_MODE=access` and run [Quality on main](release.md#github-actions) with deployment enabled. Check the Access login, the updated policy and an approved profile. The workflow checks the audience and policy before deploying the Worker, then reconciles the allowlist. If policy sync fails, inspect the policy and retry. A failed Worker upload leaves the previous version in service.

In this mode, changes to the GitHub list require redeployment. On the next room event a changed policy revision retires older sockets. Restoring this mode preserves D1 data. Follow [the cutover steps](identity-deploy.md#switch-a-running-beta) to return to Google sign-in.

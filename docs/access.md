# Hosted beta access

[Handbook](README.md) · [Watch with friends](watch.md) · [Sign-in architecture](architecture.md#hosted-access)

Anyone can [download the extension](release.md#install-the-github-release). Hosts and guests need a membership to use the hosted relay. Joining a specific room also requires its invitation or an approved pairing code. [Local development](../README.md#try-it-locally) requires no account.

## Sign in

1. Ask the owner to add the exact Gmail or Google Workspace address shown on your Google account. Google accounts backed only by a third-party mailbox are ineligible.
2. In the Chrome profile where you installed SameCouch, choose **Sign in** and select that account. The first successful sign-in links your invitation to your Google account ID. If you see **Invitation required**, check the account and ask the owner to confirm the invitation.
3. Return to your video and open SameCouch. If you started with a room invitation, return to its tab and choose **Join room**.

Each sign-in lasts up to 180 days in that Chrome profile. Opening another room does not extend it. An earlier membership expiry, revocation or clearing the site's cookies can end it sooner. A session issued under the old one-day limit keeps its original deadline until you sign in again.

When you reopen the start screen, SameCouch can reuse a successful check for 15 minutes. If you signed out elsewhere, you may still see **Create room**. The relay checks your session when you connect. If you see **Sign in**, sign in again. Use **Check again** to retry immediately.

On a shared computer, choose **Sign out** on the [relay account page](#find-the-dashboard) when you finish. **Exit SameCouch** disconnects all rooms in this profile and keeps you signed in. The owner dashboard has its own Cloudflare Access sign-in.

## Find the dashboard

After sign-in, the account page offers **Sign out** and, for the owner, **Members**. To return later, use `https://<relay-host>/account`. The owner can find the hostname in the production variable `SAMECOUCH_RELAY_ORIGIN`. Replace `wss://` with `https://` when opening a page in the browser.

## Change who can use the service

Open **Members** on the owner's account page or go to `https://<relay-host>/admin`. Cloudflare Access checks the owner separately. A member session alone cannot open this page.

Enter the person's **Google email**, optionally choose an expiry date, then select **Add member**. No email is sent. Right-click **sign-in link**, copy the address and share it privately. Include the [installation instructions](watch.md#install-and-sign-in). Changes go straight to D1 without a deployment. The owner's row is read-only.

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

After review, choose **Revoke link** if it still says **Unclaimed**. Once the reviewer has signed in, use **Manage → Remove member** and confirm. Revoking sessions alone lets the reviewer sign in again.

Only one reviewer account is allowed at a time. **Suspend** pauses its access. To switch reviewers, remove the current reviewer, create another link and update the private instructions. Keep reviewer links, email addresses, cookies and sign-in codes out of issues, screenshots, logs and workflow inputs.

## Legacy Access rollback

Only operators restoring the old email-code deployment need the [rollback procedure](operations.md#restore-the-legacy-pin-service). For the current service, manage members in **Members**. Changes to the old GitHub list have no effect in Google sign-in mode.

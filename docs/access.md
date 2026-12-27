# Hosted beta access

The source is public. Every hosted user, including a guest with a full invitation or pairing code, needs an approved email. Local development uses a separate loopback relay and requires no account. Install links and extension IDs are never credentials.

## Change who can use the service

1. Open **Settings → Environments → production → Environment secrets → SAMECOUCH_ALLOWED_EMAILS** in GitHub. Replace the entire value with one address per line, including everyone who should stay. Keep the master list private. GitHub cannot show a saved secret again.
2. Run **Actions → Quality → Run workflow** on `main` with **Verify main, apply beta access and deploy both Cloudflare services** checked. Editing a secret alone does not trigger a deployment. An intervening Worker release also picks up the updated list.
3. Check **Deploy Cloudflare** for successful relay deployment, policy verification and anonymous endpoint checks. Confirm the email rules in **SameCouch beta** in Cloudflare Zero Trust. A new member should sign in in the same Chrome profile they use for SameCouch.

An operator using a private, local file can replace the secret and start the release from the CLI.

```sh
gh secret set SAMECOUCH_ALLOWED_EMAILS --env production < "$PRIVATE_MEMBERS_FILE"
gh workflow run quality.yml --ref main -f deploy=true
```

Use literal addresses. Case and surrounding spaces are ignored. Plus aliases are distinct. No blank lines between addresses, domains, wildcards or duplicates. The small-group limit is 50 addresses and the whole Worker binding must fit 5,000 bytes. Empty input fails deployment and leaves the last successful configuration live. Never put addresses, codes or tokens in workflow inputs, issues, commits, screenshots or test logs.

## What changes on deployment

Before writing, the production job checks each route’s login domain, relay hostname and Access audience, then checks the dedicated policy. It verifies the public redirect against `SAMECOUCH_ACCESS_ORIGIN` and the `kid` parameter against `SAMECOUCH_ACCESS_AUD`. A Cloudflare redirect format change stops deployment until reviewed. The production job attaches one private binding to the new Worker version. It contains the approved addresses, relay hostname, application audience, listing ID and a revision of those settings. The Worker requires a verified [Access context](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) for that application and a member on the list. The Durable Object receives a deadline and policy revision. Its room logic still checks the separate encrypted invitation or pairing protocol.

The policy step reads the dedicated reusable policy, updates exact email rules only when needed, and reads back any change. It refuses a different policy name, shared policy or unexpected rules. If policy sync fails after the Worker release, additions may have to wait. Removed addresses already fail the new Worker check. Inspect the policy, then rerun the release. If the Worker release failed, the old list can still be in force. For urgent removals also revoke affected sessions in Zero Trust. Changing a policy alone cannot withdraw an already upgraded WebSocket.

When the revision changes, sockets from the old policy retire on their next room event, including messages from another peer. This can briefly reconnect other members. No room timer polls for changes. The relay also closes expired sessions on activity and limits an upgrade to 24 hours.

## One-time Cloudflare setup

- Create a [hostname-based, self-hosted Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) for the relay hostname at `/v1` including descendants. Worker-level policies reject WebSocket upgrades. Leave `/health` and the static invitation and privacy pages outside the sign-in flow. Disable preview URLs.
- Select only **One-time PIN**, use a 24-hour app session, and attach only the reusable **SameCouch beta** Allow policy. Use exact email rules, no other conditions, and one associated app. Record the application audience and reusable policy ID privately. Set `SAMECOUCH_ACCESS_ORIGIN` to the HTTPS origin of your Zero Trust team, such as `https://example.cloudflareaccess.com`.
- Set [cookie attributes](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/) to HttpOnly, application path and SameSite None for the cross-site extension socket. Cloudflare serves it over HTTPS. The Worker restricts WebSocket browser origins to Chrome extensions. Neither the extension nor the invitation page reads the cookie.
- In [release settings](release.md#github-actions), keep deployments restricted to `main`. Use a dedicated Access Policies Write token for the policy step. Keep the Worker and Pages delivery credential separate. Track both expirations privately. Forks run verification without production credentials.
- Exercise a real approved browser as well as anonymous failures. See [release checks](release.md#3-reserve-the-extension-id-and-deploy-pages). A successful health check alone cannot verify sign-in.

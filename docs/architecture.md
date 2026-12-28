# Playback and recovery

## Trust and ownership

| Owner              | Lifetime                      | Responsibility                                                                                                                              |
| ------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Video page         | One navigation                | Its own media, accounts, decoding and ad playback                                                                                           |
| MAIN adapter       | One authorized document       | Verified player requests for YouTube seeks and Bilibili play, pause and seek                                                                |
| Isolated driver    | One selected media generation | Element observation, ad quarantine, pitch-preserving corrections and gesture recovery                                                       |
| Side panel         | Disposable                    | User commands and room snapshots. It can close at any time.                                                                                 |
| Service worker     | Restartable                   | Trusted sender and frame identity, tab events, injection, optional access, session checkpoints                                              |
| Offscreen document | Active extension session      | A dedicated worker hosts the encrypted clients, clocks and room controllers. Empty sessions release the document after a short idle period. |
| Cloudflare Worker  | Each HTTP request or upgrade  | Account routes, admin checks, session validation and routing to the right Durable Object                                                    |
| D1                 | Across requests and releases  | Member identities, session and reviewer credential digests, and recent membership changes                                                   |
| Durable Object     | One room or pairing request   | WebSocket admission, order, timestamps, bounded opaque replay and live membership                                                           |
| Each participant   | Current browser session       | One identity in a room, optionally bound to one player. The live room can outlast one person's browser.                                     |

The [Chrome offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) is used with the worker reason. The document handles runtime messages. The worker performs room computation. The panel never owns a socket. The [toolbar action](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) grants temporary access to the current tab’s origin. An embedded host can require a second, user-approved grant. The Store build has one required site, the invite host. The local build grants both loopback origins for the fixtures.

## Hosted access

The [hosted beta](access.md) separates the right to use the service from the credentials for a particular room. The owner manages membership on the relay at `/admin`. Cloudflare Access protects that path and its descendants. The [admin handler](../apps/worker/src/admin.ts) checks the runtime's Access identity, the admin application audience and the exact owner address. A member cookie grants no admin rights. Writes require a same-origin form with a matching anti-forgery token.

1. Chrome opens `/v1/sign-in` in a normal tab. The [Google sign-in flow](../apps/worker/src/google.ts) requests `openid email`, uses PKCE and checks the callback against short-lived browser state. The Worker verifies Google's signed identity token and accepts a verified Gmail address or Google Workspace account. It discards the Google tokens. A room invitation stays out of this flow.
2. On first sign-in, an invitation binds the exact email to Google's stable account ID. Later sign-ins require both. A [review link](access.md#chrome-web-store-reviewer) can enroll one new account. A successful claim consumes the link, and the same account can then sign in across profiles until removal. Suspension blocks access without freeing the reviewer slot.
3. The [session service](../apps/worker/src/members.ts) sets a Secure, HttpOnly, SameSite=None cookie for at most 24 hours, shortened by membership expiry. It keeps up to eight sessions per member. D1 stores SHA-256 digests of random session and review tokens. It also holds the email, Google account ID, membership state, dates and recent activity. Cleanup on sign-in and dashboard visits trims activity to the latest 100 changes from the past 30 days. Older entries may remain until cleanup.
4. For each new WebSocket, the Worker requires the configured relay host, a Chrome extension origin and an active session in D1. The extension can probe `/v1/session` without opening a room. Room and pairing upgrades carry a lease with an internal session ID, expiry and recheck time. The Worker strips cookies and identity headers. The session ID alone cannot sign in.

The [Durable Object](../apps/worker/src/index.ts) checks hard expiry on incoming requests and messages. Every socket is due for a D1 recheck 30 seconds after admission or its last check. On the first such event after a check is due, one query covers all due sessions, including idle recipients. A revoked user can exchange messages before that check. Revoked or unverifiable sessions close before the triggering message is forwarded. A quiet object has no polling timer.

A signed-out join keeps its fragment until the person returns and chooses **Join room**. Failed upgrades back off to roughly one attempt a minute. Sign-in immediately retries offline rooms. A disconnected profile with no player drops its local room session after ten minutes. The [legacy PIN deployment](access.md#legacy-access-rollback) uses Access on `/v1` and a policy revision in place of D1 rechecks.

## From a click to a new frame

1. The isolated script reports a likely user action only after a trusted recent gesture and the matching native media event. It suppresses startup events, action echoes and programmatic seeks. A panel command can also originate directly in the extension.
2. The service worker obtains the tab, frame and document from Chrome. It validates the report. The room controller matches all three identifiers plus the video, local generation and room episode. A local seek maps back to room seconds by subtracting that participant's offset. The ten-second buttons send relative steps so rapid clicks and commands from other viewers compose in relay order.
3. The offscreen worker validates and seals the operation. The relay authenticates the connection and orders opaque envelopes. Every recipient checks identity and decrypts locally, validates the application schema and applies the same operation at the same ordered server timestamp.
4. The pure reducer combines intent, holds, speed and the current anchor. It ignores stale revisions, previous episodes and unauthorized control changes. During a temporary wait, a deliberate pause still clears play intent. Releasing a wait cannot undo that pause.
5. The selected player receives local seconds, speed and desired state. It receives no invite, credentials, participant list, private messages or another viewer’s URL. The local controller corrects the element and reports readiness. Corrections stay local.

See the [reducer](../packages/sync-core/src/room.ts), [clock](../packages/protocol/src/clock.ts), [driver](../apps/extension/src/content/driver.ts), [selection](../apps/extension/src/offscreen/selection.ts) and [room session](../apps/extension/src/offscreen/session.ts).

## Clock and drift

The relay stamps receipt in milliseconds. The client estimates server time against a monotonic clock with a rolling window of nine observations and the median offset of the five lowest round trips. An initial burst is followed by 20-second probes. The controller runs at local player cadence and uses event-driven anchor updates.

```text
elapsed = playing ? max(0, serverNowMs - anchorServerTime) / 1000 : 0
roomSeconds = anchorMediaTime + elapsed × rate
localSeconds = max(0, roomSeconds + localOffsetSeconds)
```

The driver keeps the signed target until playback reaches the start of a shorter copy. Where the decoder snaps short of the last keyframe, the player can run through the final 2.5 seconds and signal its own end. The first shared duration is useful for the panel's timeline. A player with longer credits keeps running after that reference duration. Each physical player bounds its own seeks.

| Condition                                                                                   | Action                                                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Under 150 ms of drift at normal speed                                                       | Hold the agreed rate. An active correction exits at a lower threshold to avoid oscillation.                   |
| 150 ms through 2.5 s                                                                        | Adjust playback rate by 4–6% with pitch preservation.                                                         |
| More than 2.5 s, attachment, explicit seek, or a paused player that cannot converge by rate | Seek. Bound repeated attempts for the same correction with a 2.5-second cooldown.                             |
| Player cannot honor corrections                                                             | Offer local alignment or another player. A snapped HLS target cannot cause an endless sequence of hard seeks. |

When preparing a paused video at the start, request the first frame once even if the site's own autoplay got less than 150 ms ahead. Likewise a viewer may intentionally adjust a local offset by less than the drift threshold. Each edit gets one precise adjustment. Following ticks and small differences after a native seek use the usual tolerance to prevent feedback and repeated jumps.

**Tighter sync** uses a 60 ms entry threshold. A per-player tolerance is different from a bound on the distance between two viewers. See the [measured differences](../packages/sync-core/decisions.md#reproducing-the-playback-measurements). Hardware render paths, network asymmetry and audio output add variability.

## Ad and player changes

- YouTube's ad classes and Bilibili player signals take precedence. A duration collapse on the selected main element, or a spontaneous pause with an overlapping ad, can also trigger quarantine. Short clips cannot replace a lost long player automatically.
- The driver stops applying room actions during an ad. A local automatic detection takes precedence over the manual control, even before the relay acknowledges the change. The viewer cannot accidentally leave a second hold active or align to the ad clock.
- For [Google DAI HLS](https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/timed-metadata) the [adapter](../apps/extension/src/content/stitched.ts) requires both an ID3 metadata track with cues and the specific visible SDK iframe covering at least three quarters of the player. It observes the layer in the player's container. It reads no iframe content, cue payloads or tracking IDs, and requests no permission for the ad host. Its timing comes from the **media clock** on each visibility transition. An active break blocks initial discovery until the video returns.
- A viewer's ad stops the room clock immediately. If that is the only reason for a wait, a playing, visible DAI stream with a cue from 150 ms behind through one second ahead can wait up to 250 ms for its own marker. At higher speed this window shortens. Without a visible marker the player pauses. A user pause, seek or new stall cancels the wait. Ordinary players pause immediately.
- The [insert map](../packages/sync-core/src/advertising.ts) accounts for complete observed breaks on that stream. Compare drift on the movie clock. Convert a real seek back to the stream clock, including observed inserts before that point. A small alignment discrepancy after an ad must not replay it. A deliberate rewind can still cross the boundary. Completed ranges survive ordinary updates on that binding. A different stream, a replacement document or a different episode gets a fresh map. The extension cannot reconstruct breaks that predate attachment. The shared slider retains the initial reference duration until the next shared episode.
- Two inserts can last exactly the same time while the player layers appear a few frames apart. If a paused player is already at the far edge of a completed insert and the room clock has yet to reach it, wait for that movie frame to be due. The existing half-second boundary guard limits this wait in media time. A new pause, seek or detach cancels the scheduled start. Normal playback retains the 150 ms tolerance.
- Unmarked footage can present exactly the same browser signals as the movie. **Hold for ad** allows the affected player to continue while the room waits in Couch mode. Pressing it late simply holds the room later. A known shift can be entered directly in **My offset**. Without a known shift, pause on the same scene to align. Precision then depends on the chosen frame. SameCouch never infers an offset from the wall time between manual clicks. Each change to the manual hold carries a local revision. Releasing it waits for the driver to confirm readiness on the new revision, even if a new HLS segment must load first.
- Keep the old player while checking a replacement. A candidate without metadata or with a known error cannot displace a working binding. Give the promoted element a fresh generation, retire the old one and pause the old copy where safe. An explicit picker, a cancelled scan and a timed-out scan have distinct behavior.
- A paused Bilibili player with a visible sign-in dialog can still report a full buffer. Suspend local retries and gestures until the site releases the player. A visibly failed YouTube player with no decoded media also needs attention. The local panel identifies the problem. The room receives the existing blocked state.
- Site adapters rely on current page structure. A protected media path, an ad indistinguishable from content, a changed private player API or a frame without permission can require user intervention. A local offset represents one constant translation at a time.

## Everyday interruptions

| Event                                                   | Behavior                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate invitation, player tab or panel               | Reuse the room and selected player. Only explicit handoff transfers playback while the selected copy still exists.                                                                                                                        |
| Refresh, discarded tab, replaced iframe, missing driver | Give the player two seconds to recover. Then wait in Couch mode for up to 30 seconds for a missing player. Continue releases temporary waits without forcing play.                                                                        |
| Late join or returning viewer                           | Catch up from the newest authenticated snapshot. A participant who has yet to become ready cannot interrupt the current viewers.                                                                                                          |
| Closed player or unrelated destination                  | Keep membership and offer explicit reopening. A recent, unambiguous match may reattach when access remains. Never create a replacement tab on a close event.                                                                              |
| No player left                                          | Pause, retain the live session for ten minutes, then expire it. Returning to an empty viewing session requires an explicit play.                                                                                                          |
| Room network loss                                       | Stop accepting local commands while unsynchronized. Obtain current state from a surviving peer. With only a recoverable creator, pause at the last checkpoint. If all live connections disappear, a new guest cannot revive a room alone. |
| Host disconnect                                         | Release the disconnected player's hold after the roster grace period. Preserve a host lock for 30 more seconds, then return to shared control if the creator stays absent. An explicit host leave releases the lock immediately.          |
| Explicit leave                                          | Release the driver, cancel pairing and remove the room from the browser-session checkpoint. Other participants retain their copies.                                                                                                       |

## When a room ends

| Situation                                    | Cleanup                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Last live member leaves                      | The [relay](../apps/worker/src/index.ts) replaces the departing WebSocket attachment with a retired marker. The encrypted replay tail has no remaining member copy. A guest cannot reopen an empty room with an old invitation. A creator with a valid local checkpoint can re-establish a session. |
| Everyone has closed or detached their videos | After player-loss detection, the [room clock](../packages/sync-core/src/room.ts) pauses. A connected, synchronized client leaves after ten minutes with no players. A new room without a selected video uses the same limit. A paused, blocked, buffering or ended player still counts as attached. |
| Offline detach                               | From 0.1.2, a participant that reconnects without a player reports its absence after the relay echoes its join. A new binding or a pending recovery takes priority. Disconnected profiles may retain local session checkpoints until reconnection, explicit leave or browser shutdown.              |
| A socket goes silent                         | On the next request or inbound frame for that object, the relay retires a member with over 65 seconds of silence or an unfinished handshake older than 15 seconds. Pairing codes have a two-minute lifetime. A completely quiet object has no scheduled purge.                                      |
| All local sessions end                       | After about 15 idle seconds the extension can release its offscreen document.                                                                                                                                                                                                                       |

The [Cloudflare lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) is separate. An eligible Durable Object can hibernate after roughly ten seconds of inactivity while its WebSockets remain connected. The runtime can discard the JavaScript instance and later recreate it from the socket attachments. There are no room rows, recurring alarms or periodic server jobs. Incoming frames, including client clock probes, can wake the object. Neither an idle browser nor a missing frame proves a specific Cloudflare eviction time.

## Next episode

A finished player can offer a successor. Following is opt-in. A recognized same-series increment plus finish evidence allows automatic agreement. An unrelated navigation, a YouTube recommendation or two different proposed episodes cannot silently change the room. A new episode can be held locally at zero while friends finish. A participant can confirm the match, match a different local copy or detach.

The coordinator can advance only after all active participants have finished or agreed and selected the same next identity. The relay orders one transition for the current episode. Old reports, alignment and temporary holds expire. Players enter preparation together. If the site advanced ahead of confirmation, re-read its current tab before any navigation. A blocked participant can ask others to continue. A deliberate pause remains in force.

## Privacy and limits

The fragment carries the AES key and pinned creator public key. A one-time code uses an approved encrypted exchange. The static site never parses the fragment, and the extension removes it from the current history entry after handoff. The person or service operating that origin must still be trusted. Its scripts could read an invitation. Protect the origin as carefully as the extension.

Content is encrypted with Web Crypto AES-GCM. Connections prove possession of their local participant credentials. The room relay sees network metadata, random identifiers, public verification data, join proofs, sizes, timing, live participants and ordering. The account service handles identity separately. Neither component receives plaintext room messages or the room key. A participant can forward the invite or retain decrypted material. A relay can delay or deny service. The design assumes trusted friends and an available relay. It has no account recovery, moderation service or independent security audit.

Server replay uses a rolling encrypted tail associated with live sockets. Hibernation can discard an object's in-memory fields, so the relay recovers from [WebSocket attachments](https://developers.cloudflare.com/durable-objects/best-practices/websockets/). A client keeps up to 50 recent entries in session memory. The last chosen nickname is the only persistent user preference. No server-side watch or chat database is used.

Read the [relay decisions](../apps/worker/decisions.md) for bounds, failure cases and pairing details.

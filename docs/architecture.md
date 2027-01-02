# How SameCouch works

[Handbook](README.md) · [Run the demo](../README.md#try-it-locally) · [Playback details](playback.md) · [Decisions](decisions.md)

Two friends open a movie on their own computers. If one pauses, both should see the same frame. The hard part is agreeing **which command happened when**, even if someone refreshes, a player buffers or one copy has a longer intro.

SameCouch shares a timeline and small encrypted messages. Each browser streams the video directly from its provider. The relay establishes the order and time of events. The browsers interpret those events, enforce controls and adjust their own players.

[Code map](#trust-and-ownership) · [Pause and seek](#from-a-click-to-a-new-frame) · [Tab recovery](#everyday-interruptions) · [Room cleanup](#when-a-room-ends) · [Sign-in](#hosted-access) · [Privacy](#privacy-and-limits)

## A room from start to finish

```mermaid
sequenceDiagram
    participant G as Guest browser
    participant W as HTTP Worker
    participant D as D1
    participant R as Room object
    participant H as Host browser
    Note over G,H: The host is connected. A guest joins the same room.
    G->>W: WebSocket upgrade
    W->>D: Check session
    D-->>W: Active
    W->>R: Route by room ID
    R-->>G: Accept socket
    Note over G,H: After admission and sync, the guest presses pause.
    G->>R: Encrypted message
    R-->>H: Ordered event
    R-->>G: Same event
```

1. **Sign in.** On the hosted service the Worker checks Google identity against a membership in D1, Cloudflare's SQL database. The local stack skips accounts on loopback.
2. **Create.** The host extension creates room credentials. An ordinary HTTP request to the Worker upgrades to a WebSocket. The Worker verifies the browser session and forwards the upgrade to the Durable Object named for this room.
3. **Join.** The extension's isolated script reads the invitation in the landing tab. When the guest clicks **Join room**, it hands the link to the Chrome service worker. The guest connects to the same object and requests a current snapshot from a live peer. The static invitation page on Cloudflare Pages never needs the room key on the server.
4. **Watch.** The object receives messages over the accepted sockets. Each browser receives the same ordering and updates its own timeline. A player can disappear without taking the viewer's chat or connection with it.
5. **Leave.** Each departing browser clears its local room credentials. After the last connection is gone the relay has no replay copy. A surviving creator checkpoint can re-establish the room. An old guest link alone cannot.

### Why use a Durable Object?

Sign-in and membership edits fit a familiar request, database query and response. Playback needs one ordering decision shared by every connected viewer. A process-local list inside an HTTP handler would be incomplete whenever requests reach different instances. A Durable Object gives one addressable coordinator per room. Separate rooms can run independently. Short-code pairing uses a separate object name for each pending exchange.

The HTTP Worker finishes once the connection is handed off. Cloudflare keeps the accepted sockets open while an eligible object [hibernates](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/). On the next event, the runtime can create a fresh JavaScript instance. The [relay](../apps/worker/src/index.ts) reads the live sockets and their attached records to recover sequence numbers, membership, session checks and a small encrypted replay buffer. Hibernation, room expiry and signing out are three different events.

## Trust and ownership

| Code                                                                                                                           | Owns                                                                                                | Lifetime                                         |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| [Video driver](../apps/extension/src/content/driver.ts) and [site adapters](../apps/extension/src/content/site.ts)             | One selected video, frame observations and local corrections. The site owns decoding and streaming. | An authorized document and one player selection  |
| [Side panel](../apps/extension/src/sidepanel/index.tsx)                                                                        | React controls, participants and chat views                                                         | Disposable. Reopening requests a snapshot.       |
| [Chrome service worker](../apps/extension/src/background/index.ts)                                                             | Browser events, sender identity, permissions, script injection and session checkpoints              | Restartable                                      |
| [Offscreen document](../apps/extension/src/offscreen/document.ts) and [room engine](../apps/extension/src/offscreen/engine.ts) | A dedicated browser worker runs room sessions, encrypted clients and clocks                         | Shared across this profile's rooms while active  |
| [Sync core](../packages/sync-core/src/room.ts)                                                                                 | Pure TypeScript state transitions, control policy and timing                                        | One local copy of the room state per participant |
| [Protocol](../packages/protocol/src)                                                                                           | Browser client, media identifiers, validation, keys, pairing, clocks and wire format                | Each connection and its room credentials         |
| [Invitation site](../apps/web) and [join script](../apps/extension/src/content/join.ts)                                        | Static instructions and privacy notice. The extension submits the invitation on a user click.       | One invitation tab                               |
| [Cloudflare Worker](../apps/worker/src/index.ts)                                                                               | HTTP routes, login, admin checks and WebSocket upgrades                                             | Each request                                     |
| [Room class](../apps/worker/src/index.ts)                                                                                      | WebSocket admission, ordered timestamps, live roster and bounded replay                             | One named room or pairing exchange               |
| [D1 schema](../apps/worker/migrations)                                                                                         | Member identities, session and review credential digests, recent membership changes                 | Across requests and deployments                  |

Chrome creates the [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen) with the `WORKERS` reason. The [toolbar action](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) grants temporary access to the current tab’s origin. An [open panel](../apps/extension/src/sidepanel/active-tab.ts) refreshes its target when tabs or permissions change. A toolbar click that reveals a previously unreadable tab keeps it open. A repeat click hides just that window’s panel. It checks the tab ID, actual origin and canonical media ID again before creating a room with a video. A room can always start empty. The [site access button](../apps/extension/src/sidepanel/site-access.tsx) asks Chrome for a single scheme and hostname on a direct click. A grant changes which pages Chrome exposes. When the viewer already requested a particular video, the extension can resume that search. An embedded host can require a second, user-approved grant. The Store build has one required site, the invite host. The local build grants both loopback origins for the fixtures.

## From a click to a new frame

Imagine the guest presses pause on the site while the host is playing. Both panels can be closed.

1. The isolated script reports a likely user action only after a trusted recent gesture and the matching native media event. It suppresses site autoplay, action echoes and programmatic seeks. A [native Play during loading](playback.md#native-play-and-pause) on the selected video waits for playback after alignment. The panel sends the current player generation and episode with each transport command. The session checks them again before dispatch.
2. The service worker obtains the tab, frame and document from Chrome. It validates the report. The room controller matches all three identifiers plus the video, local generation and room episode. A local seek maps back to room seconds by subtracting that participant's offset. The ten-second buttons send relative steps so rapid clicks and commands from other viewers compose in relay order.
3. The offscreen worker validates and seals the operation. The relay authenticates the connection and orders opaque envelopes. Every recipient checks identity and decrypts locally, validates the application schema and applies the same operation at the same ordered server timestamp.
4. Each browser applies a reducer, a pure function of the previous state and an ordered event. It combines intent, holds, speed and the current anchor. It ignores stale revisions, previous episodes and unauthorized control changes. During a temporary wait, a deliberate pause still clears play intent. Releasing a wait cannot undo that pause.
5. The selected player receives local seconds, speed and desired state. It receives no invite, credentials, participant list, private messages or another viewer’s URL. The local controller corrects the element and reports readiness. Corrections stay local.

See the [reducer](../packages/sync-core/src/room.ts), [clock](../packages/protocol/src/clock.ts), [driver](../apps/extension/src/content/driver.ts), [selection](../apps/extension/src/offscreen/selection.ts) and [room session](../apps/extension/src/offscreen/session.ts).

## Clock and drift

The **anchor** records a position, rate, server timestamp and playing state. Between operations the browser advances that position using its estimate of server time. One person's extra intro changes only their local target. Small errors normally need no correction, medium errors use temporary rate changes and large errors can require a seek. See the [worked example and thresholds](playback.md#clock-and-drift).

## Ad and player changes

A detected ad isolates the affected player from room commands. In Couch mode the others can wait while it plays. A replacement player gets a new selection identifier so that events from a retired player cannot take over. See [markers, insert mapping and manual alignment](playback.md#ad-and-player-changes).

### Which video is active?

The room remembers the shared timeline. Each participant separately selects one local player. Closing a tab clears the local player immediately. The panel hides the old timeline when no other player or pending next episode needs it. When someone else is still watching, the panel labels the shared video **Room**. With a different cut attached, the main heading names the local video and **Room timeline** identifies the shared clock.

The [picker](../apps/extension/src/sidepanel/picker.tsx) lists accessible tab titles locally and asks for players on the expanded tab. A preview outlines one element briefly. Playback scores rank automatic choices. Manual rows keep discovery order. A known alternative on the same page cannot inherit control when the chosen player disappears.

**Match room time** binds a player to the current clock. **Set room video** proposes a new timeline using the chosen player’s own time, duration, rate and play state. For a manual selection, the [selector](../apps/extension/src/offscreen/selection.ts) samples the chosen player again. The [session](../apps/extension/src/offscreen/session.ts) waits for the relay to order the change before binding it. A late seek for the previous episode cannot reach the destination.

A page can reload at a different URL with the same video ID, as Bilibili does when choosing a locale. On a matching navigation, the router checks whether the selected document still answers. If it has gone away, the session looks for the same video again. A failed check for an earlier document cannot replace a newer selection.

**Open and sync** reserves one new tab for the requested room, episode and canonical page. Chrome can withhold its address. The guest can grant temporary access via the toolbar or choose to remember the destination site in the panel. After a grant, the panel re-reads that exact tab and passes only its canonical identity. A different destination, an expired request, a newer selection or an episode change cancels the attempt. Switching focus never shares a video.

A room connection enables chat. Playback controls need a local player report. A healthy two-viewer start from the panel first asks the initiating player to start. Once the local media clock advances, that driver sends Play against the same clock revision. A seek, replacement or host lock invalidates the pending start. A replay, a deliberate hold or a local copy waiting for its first frame can require the room clock to move first.

### Following a host

The guest can opt in separately for each room. The [session](../apps/extension/src/offscreen/session.ts) checkpoints this setting in Chrome session storage. Leaving drops it. An accepted live `media` operation from the room’s authenticated creator can move the guest’s connected tab. The [transport](../apps/extension/src/offscreen/transport.ts) applies reconnect history before reporting a single state without an operation. A snapshot, replay, guest share, playback control or series vote cannot trigger this path.

The [browser router](../apps/extension/src/background/driver.ts) derives the link from the media identity. It accepts canonical YouTube and Bilibili videos, Kubb play links and matching player routes on the same HTTPS origin. It checks the tab’s current page, pending navigation and discard status before updating that tab. It never creates or activates a tab for this setting. Other links need a click. The panel derives the destination label from the same cleaned link.

The [selector](../apps/extension/src/offscreen/selection.ts) reserves the tab while Chrome loads the page or waits for a toolbar grant. Only a matching page and unambiguous player can bind automatically. The guest can cancel, choose a player or switch off. A newer share supersedes a pending selection. Failures from another room or episode cannot cancel the current request. The guest catches up on attachment without holding up the host.

## Next episode

A viewer opts in to share the next link. The room advances when the active viewers finish or agree on a compatible successor. A site recommendation alone is insufficient. See [episode transitions](playback.md#next-episode).

## Everyday interruptions

| Event                                                   | Behavior                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate invitation, player tab or panel               | Reuse the room and selected player. Only explicit handoff transfers playback while the selected copy still exists.                                                                                                                                        |
| Refresh, discarded tab, replaced iframe, missing driver | Give the player two seconds to recover. Then wait in Couch mode for up to 30 seconds for a missing player. Continue releases temporary waits without forcing play.                                                                                        |
| Late join or returning viewer                           | Catch up from the newest authenticated snapshot. A participant who has yet to become ready cannot interrupt the current viewers.                                                                                                                          |
| Closed player or unrelated destination                  | Keep membership and offer explicit reopening. A recent, unambiguous match may reattach when access remains. Never create a replacement tab on a close event.                                                                                              |
| No player left                                          | Pause, retain the live session for ten minutes, then expire it. Returning to an empty viewing session requires an explicit play.                                                                                                                          |
| Room network loss                                       | Stop accepting local commands while unsynchronized. Obtain current state from a surviving peer. With only a recoverable creator, pause at the last checkpoint. If all live connections disappear, a new guest cannot revive a room alone.                 |
| Host disconnect                                         | Release the disconnected player's hold after the roster grace period. Preserve a host lock for 30 more seconds, then return to shared control if the creator stays absent. An explicit host leave releases the lock immediately.                          |
| Explicit leave                                          | Release the driver, cancel pairing and remove the room from the browser-session checkpoint. **Exit SameCouch** does this for every room in the profile, including pending joins, and closes the initiating panel. Other participants retain their copies. |

## When a room ends

| Situation                                    | Cleanup                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Last live member leaves                      | The [relay](../apps/worker/src/index.ts) replaces the departing WebSocket attachment with a retired marker. The encrypted replay tail has no remaining member copy. A guest cannot reopen an empty room with an old invitation. A creator can re-establish a session from a checkpoint less than ten minutes old when nobody else stayed connected. |
| Everyone has closed or detached their videos | After player-loss detection, the [room clock](../packages/sync-core/src/room.ts) pauses. A connected, synchronized client leaves after ten minutes with no players. A new room without a selected video uses the same limit. A paused, blocked, buffering or ended player still counts as attached.                                                 |
| Attached players with a stopped room clock   | Each client expires the room after 60 minutes of inactivity, even with the panel hidden. The last minute shows a toolbar badge and **Stay in room**. A running room clock has no deadline.                                                                                                                                                          |
| Offline detach                               | A participant that reconnects without a player reports its absence after the relay echoes its join. A new binding or a pending recovery takes priority. A disconnected profile stops retrying after an hour, or ten minutes without a local player, whichever comes first. Neither limit ends a surviving peer’s session.                           |
| A socket goes silent                         | On the next request or inbound frame for that object, the relay retires a member with over 65 seconds of silence or an unfinished handshake older than 15 seconds. Pairing codes have a two-minute lifetime. A completely quiet object has no scheduled purge.                                                                                      |
| All local sessions end                       | After about 15 idle seconds the extension can release its offscreen document.                                                                                                                                                                                                                                                                       |

The [ordered reducer](../packages/sync-core/src/room.ts) tracks the start of a pause, shared playback commands, changes to room settings and an explicit **Stay in room**. [Live chat and reactions](../apps/extension/src/offscreen/transport.ts) renew a stopped room using the message’s existing relay timestamp. Replayed messages, player reports, reconnects and panel opens do not renew it. This works without a list of open panels, an additional heartbeat or a server that can read the room. All viewers should use the same extension build for consistent expiry.

The [Cloudflare lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) is separate. An eligible Durable Object can hibernate after roughly ten seconds of inactivity while its WebSockets remain connected. The runtime can discard the JavaScript instance and later recreate it from the socket attachments. There are no room rows, recurring alarms or periodic server jobs. Incoming frames, including client clock probes, can wake the object. Neither an idle browser nor a missing frame proves a specific Cloudflare eviction time.

## Hosted access

The [hosted beta](access.md) separates the right to use the service from the credentials for a particular room. The owner manages membership on the relay at `/admin`. Cloudflare Access protects that path and its descendants. The [admin handler](../apps/worker/src/admin.ts) checks the runtime's Access identity, the admin application audience and the exact owner address. A member cookie grants no admin rights. Writes require a same-origin form with a matching anti-forgery token.

1. Chrome opens `/v1/sign-in` in a normal tab. The [Google sign-in flow](../apps/worker/src/google.ts) requests `openid email`, uses PKCE and checks the callback against short-lived browser state. The Worker verifies Google's signed identity token and accepts a verified Gmail address or Google Workspace account. It discards the Google tokens. A room invitation stays out of this flow.
2. On first sign-in, an invitation binds the exact email to Google's stable account ID. Later sign-ins require both. A [review link](access.md#chrome-web-store-reviewer) can enroll one new account. A successful claim consumes the link, and the same account can then sign in across profiles until removal. Suspension blocks access without freeing the reviewer slot.
3. The [account handler](../apps/worker/src/account.ts) sets a Secure, HttpOnly, SameSite=None cookie with a fixed 180-day limit, shortened by membership expiry. D1 enforces the same deadline. Opening a room never renews it. The separate Cloudflare Access policy for the admin dashboard is unchanged. The [session service](../apps/worker/src/members.ts) keeps up to eight sessions per member. D1 stores SHA-256 digests of random session and review tokens. It also holds the email, Google account ID, membership state, dates and recent activity. Cleanup on sign-in and dashboard visits trims activity to the latest 100 changes from the past 30 days. Older entries may remain until cleanup.
4. For each new WebSocket, the Worker requires the configured relay host, a Chrome extension origin and an active session in D1. The extension can probe `/v1/session` without opening a room. Room and pairing upgrades carry a lease with an internal session ID, expiry and recheck time. The Worker strips cookies and identity headers before routing to the object. The session ID alone cannot sign in.

The side panel waits for the room list before deciding whether to show the start screen. Reopening an online room and closing the panel on exit need no session probe. For the start screen the [service worker](../apps/extension/src/background/access.ts) can reuse the time of a successful probe for 15 minutes in [Chrome session storage](https://developer.chrome.com/docs/extensions/reference/api/storage#property-session). Reads never extend that window. The timestamp survives service worker suspension and clears on browser restart or extension reload. There is no refresh timer.

The timestamp only controls which form appears. A landing-page invitation, a sign-in result, **Check again** and recovery from a lost connection require a live probe. Simultaneous probes share a request. A failed probe clears the timestamp. If a well-formed pairing code fails before a fingerprint appears, the extension also checks sign-in because there is no room yet to report a lost connection. A new room or pairing socket still needs the server checks above. See [the trade-offs](decisions/18-panel-access.md).

The [Durable Object](../apps/worker/src/index.ts) checks hard expiry on incoming requests and messages. Every socket is due for a D1 recheck 30 seconds after admission or its last check. On the first such event after a check is due, one query covers all due sessions, including idle recipients. A revoked user can exchange messages before that check. Revoked or unverifiable sessions close before the triggering message is forwarded. A quiet object has no polling timer.

A signed-out join keeps its fragment until the person returns and chooses **Join room**. Failed upgrades back off to roughly one attempt a minute. Sign-in immediately retries offline rooms. The [room timeouts](#when-a-room-ends) also bound retries. The [legacy PIN deployment](access.md#legacy-access-rollback) uses Access on `/v1` and a policy revision in place of D1 rechecks.

## Privacy and limits

The [privacy notice](../apps/web/privacy.html) describes [what participants see](watch.md#what-friends-receive). The fragment after `#` in a room link carries the AES key and pinned creator public key. A one-time code uses an approved encrypted exchange. The static site never parses the fragment, and the extension removes it from the current history entry after handoff. The person or service operating that origin must still be trusted. Its scripts could read an invitation. Protect the origin as carefully as the extension.

Content is encrypted with Web Crypto AES-GCM. Connections prove possession of their local participant credentials. The room relay sees network metadata, random identifiers, public verification data, join proofs, sizes, timing, live participants and ordering. The account service handles identity separately. Neither component receives plaintext room messages or the room key. A participant can forward the invite or retain decrypted material. A relay can delay or deny service. The design assumes trusted friends and an available relay. It has no account recovery, moderation service or independent security audit.

Server replay uses a rolling encrypted tail associated with live sockets. Hibernation can discard an object's in-memory fields, so the relay recovers from [WebSocket attachments](https://developers.cloudflare.com/durable-objects/best-practices/websockets/). A client keeps up to 50 recent entries in session memory. The last chosen nickname is the only persistent user preference. No server-side watch or chat database is used.

Read the [relay decisions](../apps/worker/decisions.md) for bounds, failure cases and pairing details.

For a failure in production, start with the [route checks](operations.md#verify-a-deployment). For a code change, find the [test for that behavior](verification.md#requirements-and-evidence).

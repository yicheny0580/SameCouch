# Room relay and browser protocol decisions

[Decision index](../../docs/decisions.md) · [Architecture](../../docs/architecture.md) · [Current access](../../docs/access.md)

This log covers `apps/worker`, `packages/protocol` and the offscreen room transport. Keep the alternatives and consequences current when a contract changes. Run the [checks below](#verification) from the repository root.

## What crosses the network

### Room isolation

Use one SQLite-backed Durable Object class, with a separate named instance per room or expiring pair request.

Independent rooms need a single sequencer each. The [free plan](https://developers.cloudflare.com/durable-objects/platform/pricing/) supports SQLite-backed classes. The app never writes the room or chat to SQLite. A public endpoint can still run out of free quota.

_Alternatives considered_ — A long-running server, a shared global object, or a database for the relay.

### Routing

Route room and pairing upgrades on versioned, identifier-only paths. Handle health, sign-in, reviewer enrollment and administration separately in the HTTP Worker.

Proxies can log URLs. Early route validation and opaque identifiers keep secrets out of those paths. Public health confirms the Worker responds. The integration suite separately verifies a complete room.

_Alternatives considered_ — Send access tokens in query parameters, route all HTTP traffic through a room, or expose room listings.

### Private invitations

Carry the 32-byte random AES key and creator public key in the private fragment. Bind their admission digest and creator key to the room ID. Send the admission digest after upgrade.

Friends can share the whole invitation again. Someone who copies just the path cannot join. Relay operators can see the admission digest, random participant identifiers, network and timing metadata, message sizes, ordering and room occupancy. They never need the AES key. The landing origin and browser extension must be trusted because scripts there can read the fragment. Share the entire invite only with intended recipients.

_Alternatives considered_ — Derive a room key from a human code, accept anyone who knows a public path, or let the server create the key.

### Secure transport

Require secure origins for real invitations and relay connections. Allow HTTP and WebSocket only on loopback for development.

This supports two-browser local reproduction without sending secrets on an unencrypted public connection. The permitted production landing origin must also be checked at the extension entry point.

_Alternatives considered_ — Permit arbitrary insecure origins or require local certificates.

### Payload encryption

Use Web Crypto AES-256-GCM with a fresh random 96-bit IV for every frame. Authenticate the room, sender, socket challenge and per-socket counter as additional data.

Only authorized clients decrypt the application payload. Random IVs do not require devices to coordinate counters. This is a shared room secret with no individual revocation. Start a fresh room and distribute a fresh invite if a link leaks. See [AES-GCM parameters](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams).

_Alternatives considered_ — Send readable JSON or reuse counters across independent devices as IVs.

### Sender identity and host authority

Give each participant a per-room P-256 ECDSA signing key. Verify a random challenge before replacing a live identity and verify each signed ciphertext before delivering an event.

All friends possess the group key. The pinned creator public key independently attests which commands came from the host. The extension applies lock policy after decryption. The relay still controls delivery, membership reporting, ordering and timestamps. It could delay, suppress, reorder or replay traffic. This design protects content and sender identity without promising availability or protection from an actively dishonest sequencer. See [Web Crypto signatures](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign). The browser exposes the pinned creator identity after handshake, even during a host disconnect. It reports the live host only when the creator is in the current roster.

_Alternatives considered_ — Trust a display name, a client-supplied host flag or possession of the shared AES key.

### Credential lifetime

Keep the JSON credentials in trusted extension session memory.

Navigation and player replacement do not change identity. Clearing session state removes the private identity, so joining with the original invitation grants guest privileges. Explicitly leaving should discard the whole credential object. Never log it or pass it to a content script.

_Alternatives considered_ — Persistent storage, tab-local state, accounts, or the invitation carrying the host private key.

### Short-code approval

Use a 12-character, case-insensitive random rendezvous code for one recipient and a two-minute window. Send only a digest in the pairing endpoint path.

An online inviter is required for this fallback. The recipient displays an ephemeral public-key fingerprint in four groups. The inviter compares all four groups over a trusted channel before approval. The code locates the pending transfer. It grants no membership by itself. A competing claim can force a retry, so cancel and issue a fresh code on mismatch.

_Alternatives considered_ — A reusable numeric PIN, deriving the room key directly from the code, or exchanging keys without visual verification.

### Key transfer

Encrypt an approved invitation to the recipient's ephemeral public key with [JOSE Compact JWE](https://github.com/panva/jose/blob/main/docs/jwe/compact/encrypt/classes/CompactEncrypt.md), ECDH-ES and A256GCM. Bind the invitation to its one-use code through a random secret inside the grant.

The browser library handles key agreement and authenticated encryption. The public key fingerprint uses a [JWK thumbprint](https://github.com/panva/jose/blob/main/docs/jwk/thumbprint/functions/calculateJwkThumbprint.md). The relay permits one pending recipient, one grant and one acknowledgement. Approval depends on a human checking the fingerprint. Closing a pairing dialog before approval cancels it.

_Alternatives considered_ — A relay-held invite, custom key wrapping, or sending the invitation as plaintext over TLS.

## Order, retention and recovery

### Message ordering

Serialize sends and receives separately per socket. Have the room echo all messages, including a sender's own, with a single increasing sequence and a server timestamp in milliseconds.

Web Crypto completion order can differ from user intent. The relay assigns the greater of its millisecond clock scaled by 1,000 or the previous sequence plus one, using a synchronous step after admission. Treat the result as an ordered integer with gaps. Use the separate timestamp for playback math.

_Alternatives considered_ — Optimistic local commits, wall-clock order from clients, or parallel decryption callbacks.

### Reconnection

Replace a proved returning identity atomically, marking the old connection retired before closing it.

A delayed close cannot remove a replacement. Old outgoing work fails when the original socket changes. The client retries transient disconnects with bounded exponential backoff and jitter. It rejects offline commands and stops on replacement, bad room credentials, capacity or flooding. An expired or revoked service session closes the socket with code `4001`. The client retries with backoff. Repeated rejected upgrades slow to roughly one attempt a minute, and the service requires a valid sign-in to admit the client again. If a previously connected guest reaches an empty relay first, retry after 0.6, 1.2 and 2.4 seconds to let the creator reconnect. A fresh invitation to an empty room fails immediately.

_Alternatives considered_ — Allow duplicate members or let every close callback evict a peer by ID.

### In-memory retention

Keep a byte-bounded ring of opaque frames and the last sequence on every active WebSocket attachment.

[Hibernation discards JavaScript memory](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/). Replication keeps a copy if any one friend leaves. At most 20 eligible envelopes totaling 7,000 ASCII characters are retained, leaving room for per-socket data below the [attachment limit](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocketserializeattachment). Skip bodies with over 6,000 encoded characters so a large state snapshot cannot flush all small messages. Churn can evict recent chat. The extension keeps its own session copy too.

_Alternatives considered_ — A JavaScript-only buffer, writing persistent chat history, or giving the relay message categories.

### Late joins

Make replay opt-in and explicitly mark it. Require a live peer snapshot for playback recovery.

The relay cannot identify state versus chat. Only a chat view should consume replay. A joiner needs the current episode, revision and waits from a live participant. A recovered host must preserve its own control policy. A fallback snapshot from another friend assumes that friend is trusted.

_Alternatives considered_ — Apply the last encrypted message as a snapshot or replay an arbitrary tail of playback commands.

### Getting a consistent snapshot

Ask for live state with a fresh random token when a connection opens. Send the same token every two seconds until a usable response arrives. The first request includes the newest saved room revision. A guest with a connected creator only accepts the creator's response. When the creator is reconnecting, or is offline, collect eligible peer responses over 250 milliseconds. Choose the greatest revision and break ties by peer ID. Drop future revisions, stale copies and incorrect creator flags.

A delayed response can complete a later retry. The short collection window gives simultaneous replies a chance to arrive without imposing delay on the normal creator path. This cannot establish the honesty of a friend's fallback copy. The creator reaffirms the lock on the ordered stream after joining.

_Alternatives considered_ — Accept the first response regardless of identity, rotate the token on every retry, or revert to a local copy on timeout.

### Snapshot reply limits

Each synchronized browser sends at most one snapshot per requesting peer per second. It forgets the deadline when that peer leaves or the local socket changes. A request from another friend has its own budget. The normal two-second retry interval leaves time for the limit to clear.

One small request can trigger a large encrypted response from several surviving peers. A separate budget per requester limits that amplification without delaying everyone else. A genuinely lost response can cost a retry. The limit applies in each browser, so a room with multiple responders can still produce several copies.

_Alternatives considered_ — Reply to every request, deduplicate a token forever, or impose one shared deadline on all friends.

### Simultaneous recovery

Require every other connected endpoint to report that it too is waiting before choosing a saved copy. Prefer the highest revision, then the creator at equal revision, then the lowest peer ID. A guest with a newer copy returns it to the recovering creator for confirmation. If a first-time guest loses the only other endpoint before receiving any snapshot, close the connection and explain that the room ended.

A normal active peer does not advertise itself as recovering, so waiting alone cannot grant permission to overwrite a live room. A connected endpoint that never answers can delay recovery until a liveness check removes it. A room that's lost every socket first needs the creator to re-establish the relay.

_Alternatives considered_ — Treat all returning browsers as authoritative, pick the first connected browser, or require a new invitation after every interruption.

### Commands in flight

Hold up to 128 ordered operations and their original socket rosters while a snapshot is in flight. If this queue fills, request a new baseline with a different token. Reduce the buffered tail atomically before notifying the player. Ignore duplicate operations by sender and operation ID using a bounded 512-entry set.

The order of a departure and a reconnect determines which person is still active. Looking only at the final roster can undo a legitimate departure. Holding intermediate player updates avoids seeking through every historical position during recovery.

_Alternatives considered_ — Drop the oldest buffered commands on overflow, apply changes immediately to stale state, or deduplicate a UUID across all senders.

### Delayed playback controls

After connecting, compare an authenticated echo of the browser's own operation with the estimated relay time at the midpoint of its round trip. A round trip under one second and a difference of at most 250 milliseconds qualify the clock. Recheck on later echoes and reset confidence on a connection change or a long gap between timer ticks.

With a qualified clock, include `sentAt` in the signed, encrypted play, pause, seek, speed, continue, couch-mode and host-lock commands. Every participant drops a command in this group when its send time differs from the relay's receipt time by more than five seconds. Only the sender sees the retry notice. Comparing the same two timestamps on each replica avoids different outcomes when downstream delivery times differ.

Older and uncalibrated clients can send untimed controls. Membership, presence and episode changes use their existing checks, since the session also relies on those echoes to finish pending actions. This filter limits accidental delays. A sender chooses its own timestamp and a slow downstream connection can still deliver an accepted command late.

_Alternatives considered_ — Expire every operation, compare with each recipient's wall clock, or wait for timer calibration before accepting any controls.

### Host absence and controller limits

Apply explicit host leave immediately. For unplanned loss, wait two seconds before the coordinator sends an ordered departure. This removes the missing member and any playback hold. If the room is locked, preserve the lock and record that command's server timestamp. After another 30 seconds of absence, a second ordered departure for the same pinned creator releases the lock. A reconnect before the second departure cancels it. Both the sender and the missing member are checked against the roster at receipt.

The creator coordinates while present. Otherwise the lowest ID among established online members coordinates. A late arrival without a member record cannot preempt a working coordinator. Missing acknowledgements get another attempt after two seconds. A replacement coordinator inherits the original timestamp. The client timers only propose operations, while shared state changes on the relay echo. The 32-second interval starts after the relay reports disconnection and can be longer during network loss.

_Alternatives considered_ — Clear host authority on the first socket error, preserve an unreachable host's lock indefinitely, or have each browser independently unlock on a local timer.

### Room expiry

Keep the connection independent of all video tabs. Only a creator can establish a room with no surviving sockets.

The extension enforces the ten-minute no-player policy while sessions survive. [Socket attachments disappear on disconnect](https://developers.cloudflare.com/durable-objects/best-practices/websockets/). Loss of all sockets erases the relay copy. A surviving creator session can establish service again with its local state. If every copy disappears, the invitation alone cannot restore history or the host identity.

_Alternatives considered_ — End a room on a video tab closing, reopen a blank room from an old guest URL, or keep a database checkpoint after everyone goes offline.

### Local recovery checkpoints

Keep `lastServerTime` with the room in trusted browser-session memory. Update it from live deliveries and the synchronized clock while online. Save changes normally and request a local save every 15 seconds during quiet playback. This interval adds no relay traffic. If timer ticks stop for over 30 seconds, defer clock-based updates for 35 seconds or until a fresh live delivery arrives. That gives the network heartbeat and timeout a chance to detect a dead connection after sleep.

An abrupt restart can lose roughly one save interval of progress, and suspended browsers can lose more. The relay's 20-second clock probes have a separate purpose. At steady state each endpoint sends approximately 180 application messages per hour for those probes alone. At Cloudflare's [current request ratio](https://developers.cloudflare.com/durable-objects/platform/pricing/#compute-billing) those probes account for about nine Durable Object request units per endpoint-hour. Connections, other messages, Worker requests and active duration count separately.

_Alternatives considered_ — Save every timer tick, send periodic room snapshots, or save only when someone presses a control.

### Recovery with one remaining copy

First consult the live roster. When another endpoint survives, request its state even if the local checkpoint is old. When only this endpoint remains, discard an expired room or a checkpoint that has been offline for at least ten minutes. Clear the local chat and close the expired session. A surviving, unexpired copy resumes paused at the position computed from the saved anchor, its speed and `lastServerTime`. If the time is missing, keep the anchor position. A person must press play to restart.

This keeps an offline interval from advancing through unwatched scenes. A sole viewer also has to press play after brief reconnects. A running group can keep watching while an individual browser recovers.

_Alternatives considered_ — Extrapolate playback through the outage, discard the room on every interruption, or let an expired local checkpoint override a surviving peer.

### Capacity and stale peers

Limit a room to eight active members and sixteen total open connections including pending handshakes. Check pending connections after 15 seconds and stale peers after 65 seconds on incoming activity.

This allows replacements and constrains memory. Pruning on activity lets the room hibernate. A silent dead socket can remain until a subsequent event. These are per-room guardrails, so production operators should monitor account-wide request rates too.

_Alternatives considered_ — Unlimited pending sockets, an interval per room, or relying only on close events.

### Backpressure

Limit plaintext to 32 KiB and wire frames to 46 KiB. Keep a 40-message client queue cap and reject new sends above 256 KiB of socket backlog. The relay permits a burst of 60 messages and refills at 10 per second per peer.

The protocol supports snapshots, chat and bursts of simultaneous actions. These starting figures leave space for encoding and signatures. A rejected oversized send does not block the queue. Revisit these numbers with realistic eight-peer snapshots.

_Alternatives considered_ — Unlimited messages or a tiny command-only budget.

### Shared time

Take a handshake time estimate, three quick probes and a fresh timestamp every 20 seconds. Use the median offset among the five fastest recent samples in a rolling window of nine.

A monotonic browser clock limits wall-clock jumps. The rolling estimator ages out old measurements and rejects round trips over five seconds. A 12-second watchdog drives reconnect. Dynamic replies carry actual server event time, unlike [static replies](https://developers.cloudflare.com/durable-objects/api/state/#setwebsocketautoresponse). The estimate can still be biased by asymmetric networks. [Cloudflare timers](https://developers.cloudflare.com/workers/runtime-apis/performance/) behave differently locally and in deployment.

_Alternatives considered_ — One permanently fastest sample, the last probe alone, static automatic pong replies, or a server timer.

## Repository and compatibility choices

### Package boundaries

Expose the high-level browser client and a separate `@samecouch/protocol/wire` entry point. Keep application message validation in `@samecouch/protocol/messages`.

Only transport validation and admission primitives need to run on the relay. The Worker has its own TypeScript environment. Its integration tests use Node and browser types to exercise real clients, keeping incompatible globals apart.

_Alternatives considered_ — Share a single browser-heavy import with the Worker or duplicate frame validation.

### Media identity

Canonicalize YouTube by validated 11-character ID and Bilibili by BV plus part, defaulting to part one. Use normalized origin, path and a small allowlist of episode query keys for other sites.

Tracking and known signing parameters would leak unnecessary data and split equivalent media. Generic identity remains a local heuristic. Different cuts or sites can require manual confirmation and alignment. A comparison key alone cannot establish safe sharing or permission to navigate.

_Alternatives considered_ — Raw URLs, every query parameter, or path alone.

### Testing

Use Web Crypto unit tests plus Wrangler's local in-process server on an ephemeral loopback port. Keep the long idle-window test opt-in.

Local tests drive the real upgrade and hibernating-socket APIs without an account or contention with development servers. The optional test adds 14 seconds of silence. It verifies behavior across the idle window and does not prove that a particular runtime chose to evict the object. A deployed timing and lifecycle smoke test remains useful before broad release.

_Alternatives considered_ — A fake Worker only, a fixed development port, or a cloud deployment for routine CI.

## Verification

Run the default suite with `pnpm exec vitest run packages/protocol apps/worker/test apps/extension/src/offscreen/transport.test.ts`. Run the longer idle case and the same suite with `SAMECOUCH_IDLE_TEST=1 pnpm exec vitest run packages/protocol apps/worker/test apps/extension/src/offscreen/transport.test.ts`.

For a manual smoke test, start `pnpm --filter @samecouch/worker dev`, then request `http://127.0.0.1:8787/health`. Open two extension profiles from the local build. Create a room in one, join with the private URL in the other, and send a chat message. Refresh the video tab and verify the participant stays unique. Repeat with a fresh code, compare both fingerprints and approve the transfer. Canceling a second request must reveal no invitation.

Run `pnpm typecheck`, `pnpm lint` and `pnpm --filter @samecouch/worker build` for the production bundle checks. The Worker build is a local dry run. These commands do not deploy.

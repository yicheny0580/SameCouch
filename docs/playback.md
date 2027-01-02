# Playback timing and player changes

[Handbook](README.md) · [System architecture](architecture.md) · [Playback lab](../apps/playground/README.md) · [Timing evidence](verification.md#interpreting-sync-numbers)

The room describes where the movie should be. Each browser decides how to reach that point on its own copy. This separation lets two people watch different cuts or use different sites.

An **anchor** records a media position in seconds, the server timestamp at which it applied, the playback rate and whether the clock is advancing. A **hold** stops that clock during a temporary wait. Play intent is separate. If someone presses pause while a friend buffers, the end of buffering cannot start the movie again.

At normal speed, an anchor of 120 seconds at server time 10,000 ms projects to 123 seconds at 13,000 ms. A viewer with 15 seconds of extra intro targets 138 seconds. If that viewer seeks to 140, the operation sent to the room refers to 125. Everyone else keeps their own offset.

## Clock and drift

The [relay](../apps/worker/src/index.ts) stamps receipt in milliseconds. The client estimates server time against a monotonic clock with a rolling window of nine observations and the median offset of the five lowest round trips. An initial burst is followed by 20-second probes. The controller runs at local player cadence and uses event-driven anchor updates.

```text
elapsed = playing ? max(0, serverNowMs - anchorServerTime) / 1000 : 0
roomSeconds = anchorMediaTime + elapsed × rate
localSeconds = max(0, roomSeconds + localOffsetSeconds)
```

When a viewer shares a video, wait 200 ms for other frames to report. Take one more reading from the chosen player before sending its position, speed and playing state. Using the initial position of a running video can cause an immediate rewind because the discovery delay exceeds the usual drift tolerance. If that choice becomes ambiguous, reopen the picker.

During discovery, a page can reload without changing its video ID. On a matching tab update, [selection](../apps/extension/src/offscreen/selection.ts) checks whether the original document still responds. If it disappeared, discard its candidates and any unfinished clock read. A replacement must match the requested tab and page, and a change of embedded video requires a choice. The original one-minute deadline still applies. A cancelled search, a different page or an already submitted share cannot start another share.

The driver keeps the signed target until playback reaches the start of a shorter copy. Where the decoder snaps short of the last keyframe, the player can run through the final 2.5 seconds and signal its own end. The first shared duration is useful for the panel's timeline. A player with longer credits keeps running after that reference duration. Each physical player bounds its own seeks.

| Condition                                                                                   | Action                                                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Under 150 ms of drift at normal speed                                                       | Hold the agreed rate. An active correction exits at a lower threshold to avoid oscillation.                   |
| 150 ms through 2.5 s                                                                        | Adjust playback rate by 4–6% with pitch preservation.                                                         |
| More than 2.5 s, attachment, explicit seek, or a paused player that cannot converge by rate | Seek. Bound repeated attempts for the same correction with a 2.5-second cooldown.                             |
| Player cannot honor corrections                                                             | Offer local alignment or another player. A snapped HLS target cannot cause an endless sequence of hard seeks. |

When preparing a paused video at the start, request the first frame once even if the site's own autoplay got less than 150 ms ahead. Likewise a viewer may intentionally adjust a local offset by less than the drift threshold. Each edit gets one precise adjustment. Following ticks and small differences after a native seek use the usual tolerance to prevent feedback and repeated jumps.

**Tighter sync** uses a 60 ms entry threshold. A per-player tolerance is different from a bound on the distance between two viewers. See the [measured differences](../packages/sync-core/decisions.md#reproducing-the-playback-measurements). Hardware render paths, network asymmetry and audio output add variability.

## Slow playback

The [pace check](../packages/sync-core/src/pace.ts) runs before ordinary drift correction on the selected player. It measures **content seconds advanced** against elapsed monotonic time at the room’s requested rate. A player running at 0.5× should advance half a second each second. Pauses, buffering and seeks interrupt sampling. Hidden players still have a clock but their discarded frames are unreliable.

After 200 ms, weak progress can suppress a correction. An imposed speed below 75% of the requested rate can suppress it sooner. A full window of at least one second below 75%, or at least 20% dropped frames out of 12 or more visible frames, suspends automatic seeks and nudges. The driver can undo its own nudge once. It does not keep overriding the site’s lower speed. An explicit speed change, seek or offset still works.

Only a meaningful timing gap merits a local hint. The hint does not change presence, start a wait or travel to other viewers. Three good windows restore ordinary correction for small gaps. Above 2.5 seconds, or during a room pause that would move a struggling player outside its tolerance, the local **Match room time** button offers a single jump. It checks the selected player generation and episode again. A new selection starts fresh. A player that actually stalls still goes through ordinary buffering.

## Native play and pause

A selected video can display Play before it has metadata. If a viewer with control clicks the player and that same element emits a trusted play event, the driver preserves the request through the initial seek. It samples the media clock after the target frame is available. Once the clock advances, it publishes Play for the same generation, episode and clock revision. A seek alone cannot start the room. An unconfirmed start expires after eight seconds. A browser permission or autoplay prompt still requires a user action.

The same progress check protects an ordinary shared Play from the panel. A site that immediately pauses again leaves the other player stopped. When autoplay is blocked, the viewer can click the prompt or use the site's own Play button. A trusted `playing` event clears the block on the selected video. A mute prompt stays until the viewer enables sound. A new command or a lost binding cancels a pending start. See [the two-profile regression checks](../e2e/watch.spec.ts).

A click can change the player’s `paused` value before Chromium delivers the corresponding media event. If a viewer can control the room and the player matched the room before the gesture, the [driver](../apps/extension/src/content/driver.ts) gives the event up to 160 ms to arrive before correcting that change. A new room playback command takes effect immediately. A click alone cannot move the room.

With **Host-only controls** enabled, a guest can still click the site's own pause button. The [driver](../apps/extension/src/content/driver.ts) checks the selected player immediately on the first matching pause event. A healthy player resumes locally while the host keeps playing. The driver recognizes a pause within 350 ms of a click or 160 ms of a key press. A later event waits for the normal playback check. Those windows recognize input without delaying the host’s commands. Ads, stalls, seeks, completed videos and site sign-in prompts keep their usual handling. [D244–D246](decisions/12-guest-pause.md) explain the timing and limits.

For a viewer with control, a standalone Play or Pause waits 50 ms for cancellation. A held slider keeps control until release. Seeks, speed changes and combined actions get 160 ms to settle. See [D190–D192](decisions/08-video-selection.md#native-play-and-pause) and [D201–D204](decisions/08-video-selection.md#keeping-a-paused-frame-still).

If a viewer with a local sync warning presses Pause on the video while a friend has a player, send the same pause as the panel. This stops the room and preserves the lagging viewer’s frame without replaying missed seconds for everyone else. No health information is added to the room message.

Otherwise a native pause sends the stopped position with the revision of the clock that was playing. The driver removes known stitched ads and the session subtracts the viewer’s offset. If a ready viewer stops at 121.015 s and the relay receives the action when the clock would read 121.460 s, everyone freezes the room at 121.015 s. The original player already matches the target. Other players retain their normal correction thresholds.

The [room reducer](../packages/sync-core/src/room.ts) uses this position only for that running clock. After a newer seek, speed change or hold, a valid pause still stops playback on the newer timeline. An old episode or a locked guest cannot control it. A pause from the panel has no stopped frame, so the room computes its position at ordered receipt.

A viewer can change their mind while the first action travels to the room. If you press Play and then quickly Pause, the old room snapshot can still say “paused.” The [driver](../apps/extension/src/content/driver.ts) keeps the second input during its existing 900 ms wait. The first reply cannot restart the player before it reports the pause. The same rule handles a quick resume. Replacing the player, losing control or a newer seek cancels the pending input. See [D209](decisions/08-video-selection.md#quick-play-and-pause).

## Ad and player changes

- YouTube's ad classes and Bilibili player signals take precedence. A duration collapse on the selected main element, or a spontaneous pause with an overlapping ad, can also trigger quarantine. Short clips cannot replace a lost long player automatically.
- The driver stops applying room actions during an ad. A local automatic detection takes precedence over the manual control, even before the relay acknowledges the change. The viewer cannot accidentally leave a second hold active or align to the ad clock.
- For [Google DAI HLS](https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/timed-metadata) the [adapter](../apps/extension/src/content/stitched.ts) requires both an ID3 metadata track with cues and the specific visible SDK iframe covering at least three quarters of the player. It observes the layer in the player's container. It reads no iframe content, cue payloads or tracking IDs, and requests no permission for the ad host. Its timing comes from the **media clock** on each visibility transition. An active break blocks initial discovery until the video returns.
- In Couch mode, an established viewer's ad stops the room clock when the hold reaches the ordered timeline. If that is the only reason for a wait, a playing, visible DAI stream with a cue from 150 ms behind through one second ahead can wait up to 250 ms for its own marker. At higher speed this window shortens. Without a visible marker the player pauses. A user pause, seek or new stall cancels the wait. Ordinary players pause immediately.
- The [insert map](../packages/sync-core/src/advertising.ts) accounts for complete observed breaks on that stream. Compare drift on the movie clock. Convert a real seek back to the stream clock, including observed inserts before that point. A small alignment discrepancy after an ad must not replay it. A deliberate rewind can still cross the boundary. Completed ranges survive ordinary updates on that binding. A different stream, a replacement document or a different episode gets a fresh map. The extension cannot reconstruct breaks that predate attachment. The shared slider retains the initial reference duration until the next shared episode.
- Two inserts can last exactly the same time while the player layers appear a few frames apart. If a paused player is already at the far edge of a completed insert and the room clock has yet to reach it, wait for that movie frame to be due. The existing half-second boundary guard limits this wait in media time. A new pause, seek or detach cancels the scheduled start.
- An already playing stream may still be a few frames out after a late marker. For the first **one second of movie time** after a newly measured insert, a healthy running player can correct a gap of 60 to under 150 ms with a 4% speed change. The normal 150 ms setting resumes after that window. A pause or stall disables this adjustment, a seek cancels the window and an incomplete or duplicate insert cannot start one. The adjustment never seeks or changes the viewer’s **Tighter sync** preference.
- Unmarked footage can present exactly the same browser signals as the movie. **Hold for ad** allows the affected player to continue while the room waits in Couch mode. Pressing it late simply holds the room later. A known shift can be entered directly in **My offset**. Without a known shift, pause on the same scene to align. Precision then depends on the chosen frame. SameCouch never infers an offset from the wall time between manual clicks. Each change to the manual hold carries a local revision. Releasing it waits for the driver to confirm readiness on the new revision, even if a new HLS segment must load first.
- Keep the old player while checking a replacement. A candidate without metadata or with a known error cannot displace a working binding. Give the promoted element a fresh generation, retire the old one and pause the old copy where safe. An explicit picker, a cancelled scan and a timed-out scan have distinct behavior.
- A paused Bilibili player with a visible sign-in dialog can still report a full buffer. Suspend local retries and gestures until the site releases the player. A visibly failed YouTube player with no decoded media also needs attention. The local panel identifies the problem. The room receives the existing blocked state.
- Site adapters rely on current page structure. A protected media path, an ad indistinguishable from content, a changed private player API or a frame without permission can require user intervention. A local offset represents one constant translation at a time.

## Next episode

A finished player can offer a successor. Following is opt-in. A recognized same-series increment plus finish evidence allows automatic agreement. An unrelated navigation, a YouTube recommendation or two different proposed episodes cannot silently change the room. A new episode can be held locally at zero while friends finish. A participant can confirm the match, match a different local copy or detach.

The coordinator can advance only after all active participants have finished or agreed and selected the same next identity. The relay orders one transition for the current episode. Old reports, alignment and temporary holds expire. Players enter preparation together. If the site advanced ahead of confirmation, re-read its current tab before any navigation. A blocked participant can ask others to continue. A deliberate pause remains in force.

## Trace a playback bug

| Symptom                                       | Inspect first                                                                                                                   | Reproduce                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A remote seek becomes a second local command  | [Gesture and echo checks](../packages/sync-core/src/intent.ts) and [driver](../apps/extension/src/content/driver.ts)            | [Native seek tests](../e2e/player.spec.ts)                         |
| A click on Play or Pause seems to undo itself | [Native play and pause](#native-play-and-pause)                                                                                 | [Guest click during sync](../e2e/watch.spec.ts)                    |
| Repeated seeks or changing speed              | [Drift controller](../packages/sync-core/src/controller.ts) and [server clock](../packages/protocol/src/clock.ts)               | [Controller tests](../packages/sync-core/tests/controller.test.ts) |
| Waiting at the wrong movie frame after an ad  | [Marker observations](../apps/extension/src/content/stitched.ts) and [insert mapping](../packages/sync-core/src/advertising.ts) | [Ad scenarios](../e2e/advertising.spec.ts)                         |
| A tab takes over or the wrong episode starts  | [Selection](../apps/extension/src/offscreen/selection.ts) and [room reducer](../packages/sync-core/src/room.ts)                 | [Continuity tests](../e2e/continuity.spec.ts)                      |

The [viewer guide](watch.md#different-intros-and-ads) explains the controls. The [site report](live-sites.md#when-a-manual-hold-matters) distinguishes a reproduced failure from an unmarked break simulated in the lab.

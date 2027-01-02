# SameCouch decision log

[Handbook](README.md) · [Current design](architecture.md) · [Requirements and tests](verification.md)

The brief called for an independent Chromium extension, Cloudflare hosting, encrypted rooms, everyday tab recovery and episode continuity. Later the owner chose public source, invite-only hosting, Google sign-in and a separate admin gate. The records below explain the choices made along the way, the alternatives and what each choice costs.

For **current setup** use [First deployment](identity-deploy.md). D93–D98 describe the old email-code beta. [D136–D159](decisions/06-membership.md) explain what replaced it.

## Workspace and ownership

[D01–D10](decisions/01-foundations.md#workspace-and-ownership) cover build tools and room ownership. Start at D04–D08 for why closing a video tab leaves the room alive and how other viewers can keep watching.

## Experience and consent

[D11–D20](decisions/01-foundations.md#experience-and-consent) explain the side panel, what a user must approve and what other viewers can see.

## Build and validation

[D21–D29](decisions/01-foundations.md#build-and-validation) cover local profiles, packaging and the first browser checks.

## Recovery, release and real sites

[D30–D66](decisions/02-recovery.md) follow player replacement, tests against real sites and alignment across different cuts. For ads, read [detection and timing](decisions/02-recovery.md#interruptions-and-ad-timing) together with [D132–D133](decisions/05-releases.md#timing-regression-and-release-recovery) on the first frame after an ad.

## First Unlisted submission

[D67–D79](decisions/03-delivery.md#first-unlisted-submission) cover initial publication, privacy and checking a release package. The [current Store guide](store.md) covers updates.

## GitHub delivery

[D80–D91](decisions/03-delivery.md#github-delivery) explain CI, production credentials, deployment checks and a cleanup fix after submission. D82 records the original private repository. The source is now public.

## Private beta, public source

[D92–D115](decisions/04-early-beta.md) document the first access policy, compatibility with installed clients and further recovery work. D109 and D112 revisit the time limits in D06–D07.

## Trunk, releases and licensing

[D116–D135](decisions/05-releases.md) explain protected main, release PRs, build attestations, the license, Store staging and failed-release recovery.

## Google sign-in and member management

[D136–D159](decisions/06-membership.md) cover D1 membership, Google sign-in, Cloudflare Access for the owner, reviewer enrollment and session revocation. See [access](access.md) to invite or remove someone.

## Documentation and handoff

[D160–D164](decisions/07-documentation.md) explain the reading paths, historical evidence and offline checks.

## Choosing and changing videos

[D165–D178](decisions/08-video-selection.md) cover closed tabs, room playback, the video picker and regression checks. [D179–D189](decisions/08-video-selection.md#following-the-host) cover host browsing, guest consent and when a shared video can open automatically.

[D190–D192](decisions/08-video-selection.md#native-play-and-pause) cover clicks in the site’s player, the delay before sharing Play and how to reproduce the timing in Chromium.

[D193](decisions/08-video-selection.md#waiting-for-a-shared-player) explains what a guest sees when a page opens before its video is ready.

[D194–D195](decisions/08-video-selection.md#shipping-the-new-controls) cover release numbering and how we check the privacy notice.

[D196](decisions/08-video-selection.md#keyboard-focus-in-the-picker) covers keyboard focus while changing tabs and why the test uses Chrome’s native panel.

[D197–D200](decisions/08-video-selection.md#collapsing-tabs-and-explaining-controls) cover tab collapse, stable ordering, video choices and the Tighter sync explanation.

[D201–D204](decisions/08-video-selection.md#keeping-a-paused-frame-still) cover the native pause position, competing playback commands and how to test for movement after a pause. [D205](decisions/08-video-selection.md#when-to-show-a-choice) explains when the picker omits the two actions.

[D206–D207](decisions/08-video-selection.md#page-replacement-during-playback) cover recovery when a site replaces the document without changing the video ID and the browser test for that case.

[D208](decisions/08-video-selection.md#cost-of-a-preview) covers the local cost of highlighting a video. [D209](decisions/08-video-selection.md#quick-play-and-pause) explains two clicks during one round trip.

## Slow playback and panel colors

[D210–D216](decisions/09-slow-playback.md#slow-playback) cover detection, recovery, private hints and browser checks. [D217–D218](decisions/09-slow-playback.md#colors) cover the light and dark colors and the toolbar icon. [D219–D220](decisions/09-slow-playback.md#first-share-and-regression-checks) cover the automatic share and theme tests. [D221](decisions/09-slow-playback.md#pausing-a-slow-copy) covers a native pause when one viewer is already behind.

[D222–D225](decisions/09-slow-playback.md#reload-during-first-share) cover the same video reloading before the first attachment, the limits on retrying and the cases that still require a choice.

## Signing in and starting a room

[D226–D228](decisions/10-room-start.md#member-sessions) cover session limits and sign-in confirmation.
[D229](decisions/10-room-start.md#worker-verification) covers the simulator dependency patch.
[D230–D236](decisions/10-room-start.md#starting-with-a-video) cover room creation, optional site access, returning from sign-in and browser checks.

## Chrome Web Store publishing

[D237–D243](decisions/11-store-publishing.md) cover the release command, Store identity, read-only checks, asynchronous uploads, approval and failures. These choices replace the staging behavior in D130.

## Guest pauses with host-only controls

[D244–D246](decisions/12-guest-pause.md) cover local recovery, delayed site clicks and the two-player regression test.

## Verification time

[D247–D251](decisions/13-verification.md) cover the browser runners, lab dependencies, version-only changes, local checks and native panel input.

## Release command

[D252–D255](decisions/14-release-command.md) cover version selection, checking the generated PR, handling an interrupted submission and the final version check.

## Timing after a marked insert

[D256–D257](decisions/15-insert-exit.md) cover the brief playback correction and how to check the held frame and room display independently.

## Side panel and site access

[D258–D260](decisions/16-side-panel.md) cover the installed version, the second toolbar click and embedded site prompts.

## Leaving a room and idle cleanup

[D261–D270](decisions/17-room-lifetime.md) cover exit, the last-minute warning, room activity, bounded retries and the playback comparison.

## Reopening the side panel

[D271–D276](decisions/18-panel-access.md) cover when to check sign-in, how long to reuse a success and how to verify the request count. D277 explains when the panel needs a header.

## Starting a shared video

[D278–D287](decisions/19-guest-playback.md) explain what a guest sees before player access, how a page Play survives loading and why the room can still wait.

## Component decisions

These records live next to the code. They go deeper into the implementation than the project-wide decisions.

- [Player and sync](../packages/sync-core/decisions.md) covers intent, drift, ads and the measurements behind thresholds.
- [Relay and protocol](../apps/worker/decisions.md) covers admission, encryption, hibernation, reconnection and limits.
- [Playback lab](../apps/playground/decisions.md) covers fixtures, isolated profiles and browser test reliability.

## Add a decision

Append the next project ID if the latest chapter covers the same topic. Otherwise start a numbered chapter under [decisions/](decisions/) and link it here. Keep IDs stable. Record the choice, alternatives and practical downside. When a decision changes, point readers from the earlier chapter to its replacement. Keep component-specific details in the relevant component log.

Run `pnpm check:docs` to check local links and build a single searchable copy at `artifacts/SameCouch-decisions.md`. Edit the source chapters. The combined copy is generated and ignored by Git.

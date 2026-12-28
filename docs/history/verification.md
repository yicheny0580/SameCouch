# Recorded verification runs

[Handbook](../README.md) · [Requirements and tests](../verification.md) · [Public player observations](../live-sites.md) · [Prior site runs](live-sites.md)

These dated results describe specific builds and environments. Check [Quality](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml) for the latest commit. The [current commands](../verification.md#reproduce) reproduce the test setup. Builds, Store submissions and actual installations have separate evidence.

## Fresh checkout on 28 December 2026 (UTC)

[Quality on main](https://github.com/yicheny0580/SameCouch/actions/runs/52227200918) at `f621e62` passed and built the same production files as `e79ddd8`. No deployment or release ran. The local verification on macOS passed 579 unit and integration tests, 20 compiled Worker checks and 41 Chromium scenarios. The dependency audit passed.

- A clean clone started the [local demo](../../README.md#try-it-locally) without a settings file. Two profiles used the visible controls to share, join, play, pause, refresh, resume and leave. An isolated test clipboard kept the room link off the system clipboard.
- `pnpm test:soak` played two 204-second episodes at normal speed with both panels closed. The largest median gap over nine samples was 39.9 ms. The panels reopened on episode three with chat and controls intact.
- `pnpm test:group` exercised eight profiles. The largest of the 28 pairwise median gaps was 20.0 ms at the start and 20.2 ms after the ad. Both extended checks used local media on one machine.
- The [real-site comparison](../live-sites.md#membership-rollout-on-28-december-2026-utc) records the separate YouTube, Bilibili, Kubb and Google ad tests. These used disposable profiles and the local relay.

## Google sign-in rollout on 28 December 2026

- [Production deployment](https://github.com/yicheny0580/SameCouch/actions/runs/52219215291) at `c33ef58` applied the D1 migration and delivered the Worker and Pages. Anonymous checks passed from Actions and again against the downloaded production bundle. Both admin paths redirected to Access, member sign-in redirected to Google and unauthenticated socket upgrades were denied.
- The owner opened **Members**, signed in through Google as a member, signed out and signed in again. The private reviewer instructions were saved and checked after a reload. At that check, the unlisted 0.1.4 item was pending review. The reviewer link was still unclaimed. No real reviewer sign-in was observed.
- [Quality on main](https://github.com/yicheny0580/SameCouch/actions/runs/52220390615) at `e79ddd8` included the new [two-profile test](../../e2e/membership.spec.ts). The corresponding full macOS run passed 573 unit and integration tests, 20 compiled Worker checks and 41 Chromium scenarios. The dependency audit passed. The verified bundle contents matched the preceding deployment. The public ZIP matched both the attestation and the archived Store submission.
- The [public player suite](../live-sites.md#membership-rollout-on-28-december-2026-utc) passed four of seven checks. A separate two-profile W3C check used a local Worker and simulated identity providers. Production playback with two independent Google sign-ins, a Store installation and an in-place Store update still need separate evidence.

## Reading the earlier results

[Local builds](#local-results-on-27-december-2026) · [Hosted builds](#hosted-results) · [Timing investigations](#interpreting-sync-numbers) · [Original brief references](#original-brief-references)

## Local results on 27 December 2026

For 0.1.0 the primary workspace ran `CI=true SAMECOUCH_IDLE_TEST=1 pnpm verify` on macOS with Node 26.0.0, pnpm 11.3.0 and Chromium 148.0.7778.96. All 307 unit and integration tests across 21 files and all 33 local browser tests passed. The browser stage took 5.3 minutes with one worker and no automatic retries. The run included strict types, formatting, lint, dependency use, coverage thresholds, an idle relay check, a Worker dry run and package validation. `pnpm audit:deps` reported no known vulnerabilities.

A separate clean checkout ran `pnpm bootstrap`, `pnpm check` with the idle case enabled and `pnpm package:preview` on Node 24.15.0. All 307 tests passed. The two preview ZIPs were byte-for-byte identical, with SHA-256 `1219bc6c04f3c886560da77921e6d624ae9485655eb59282407df71048808cc4`. This archive uses reserved origins and must never be published.

For the earlier release, five of seven [live checks](live-sites.md#earlier-combined-runs) passed in each of two runs. The public-site suite is separate from the 33 local scenarios. These checks used temporary profiles on one Mac with a local relay. Different physical devices, installation through the unlisted Store item and an update from an earlier release remain unverified.

For **0.1.1**, `CI=true SAMECOUCH_IDLE_TEST=1 pnpm verify` on Node 26.0.0 passed all 314 unit and integration tests across 22 files and all 33 Chromium scenarios in the browser stage (5.3 minutes). `pnpm audit:deps` found no known vulnerabilities. The checks include a mismatched archive and the arguments used to deploy the Worker and Pages separately. The packaging tool compares the archive, its sidecar and an optional independently retained submission digest.

A clean Node 24.15.0 copy using the frozen lockfile passed the 310 tests available before the four deployment argument checks were added. It produced the same 0.1.1 ZIP byte-for-byte as Node 26 and passed the deployment check. [Production results](live-sites.md#production-relay-and-the-submitted-package) cover the submitted package with Cloudflare, W3C, YouTube, Kubb, Bilibili, consecutive episodes and a full eight-person room.

For **0.1.3**, `SAMECOUCH_IDLE_TEST=1 pnpm verify` passed 417 unit and integration tests across 31 files and all 33 browser tests at `4cf58bb`. The browser stage took 4.3 minutes with Chrome for Testing 161.0.8219.4 and no retries. The dependency audit reported no known vulnerabilities. A fresh public clone on Node 24.15.0 passed the same 417 checks with a frozen lockfile and produced preview and Store archives identical to those on Node 26.0.0. The separate eight-profile run measured a maximum pairwise median of 20.0 ms before and after an ad. Both [preview tests](../../e2e/permissions.spec.ts), including the new 34th browser scenario for signed-out invitations, also passed locally.

The **0.1.4** release commit `af7eb04` passed `CI=true SAMECOUCH_IDLE_TEST=1 pnpm verify` on macOS. This covered 469 tests across 36 files, 2 checks against the compiled Worker and 35 browser scenarios. The high-severity dependency audit passed. Two separate local builds produced identical production ZIPs. In the [real-site run](live-sites.md#github-release-on-27-december-2026), the updated driver passed both ad cases, the buffered YouTube seek and Kubb. Signed-out production invitations worked on both the 0.1.1 submission and the 0.1.4 package. At the time, the last full two-person signed-in production check used 0.1.3.

## Hosted results

The dated results below predate the Google sign-in rollout. They cover the earlier packages and Access policies. To check a hybrid deployment, follow the [two-profile Google sign-in steps](../operations.md#two-profile-playback) and [dashboard checks](../identity-deploy.md#switch-a-running-beta). The public probes stop before Google authentication.

The [0.1.4 PR](https://github.com/yicheny0580/SameCouch/actions/runs/52167299863) passed coverage on both Node lines, the compiled Worker checks and 35 Chromium scenarios. The [deployment](https://github.com/yicheny0580/SameCouch/actions/runs/52163909973) built the Worker once, checked its digest, applied the private membership policy and verified the live endpoints. The [playback fix](https://github.com/yicheny0580/SameCouch/actions/runs/52167227994) left both Cloudflare targets unchanged. The [version merge](https://github.com/yicheny0580/SameCouch/actions/runs/52168202599) runs the workflow that checks live service health, publishes the GitHub ZIP and verifies its provenance.

The [updated extended suite](https://github.com/yicheny0580/SameCouch/actions/runs/52166407019) measured all 28 pairs among eight viewers. The largest pair median was 40.0 ms both at the opening and after an ad. The longest two-profile test played two 204-second episodes with the panels closed, entered episode three, checked chat and tested remote pause. The largest of nine sampled median gaps was 40.1 ms. These measurements used isolated Chromium profiles and a local relay on the same GitHub-hosted machine.

The [0.1.3 deployment](https://github.com/yicheny0580/SameCouch/actions/runs/52157709700) verified the Access configuration before the Worker upload, checked the email policy afterward and validated the live relay and Pages responses. The [browser and live-site report](live-sites.md#private-beta-on-27-december-2026) separates two approved profiles on the hosted service from the public video tests using a local room.

On 27 December 2026, `8d5df55` passed the complete `Quality` workflow on GitHub’s Ubuntu 24.04 runner. Its 314 unit and integration tests and 33 browser scenarios included the idle relay case, a native side panel and a sandboxed Chromium executable. The initial run failed to launch sandboxed Chromium. The replacement profile is scoped to the installed Playwright binary on that runner.

The first deployment from `main` published the relay and Pages for `f240d59` and passed all public endpoint checks. Both local macOS and hosted Ubuntu passed 341 unit and integration tests, 33 browser scenarios and the dependency audit for **0.1.2** at `790fef3`. The hosted job ran actionlint and selected neither Cloudflare target. Updating the extension version left the active relay deployment in place. The [cleanup results](live-sites.md#room-cleanup-and-offline-detach) distinguish the submitted extension from this candidate.

## Interpreting sync numbers

The original handoff specifies no correction under 150 ms of drift. That threshold measures one player against its local projection. The simulation also records the distance between the earliest and latest viewers. With the prescribed default, these two viewers reached **306.170 ms** apart. Enabling **Tighter sync** for everyone limited the observed spread to **131.789 ms** in the same two-hour simulation. More frequent speed changes are the cost. Neither number is a guarantee for physical displays.

On 27 December 2026 the opt-in `pnpm test:group` ran eight isolated Chromium profiles on one Mac at default settings. Across 28 pairs the largest median gap was **19.9 ms** before the overlay ad and **28.0 ms** after the room resumed. An independent repeat measured **19.9 ms** and **31.7 ms** respectively. Every pair had at least 89 matched frames in each window. Chat reached all eight viewers and a simultaneous refresh and seek converged at 74 s.

The first full two-episode run exposed a **228.3 ms** median gap in episode three. A shorter diagnostic captured site autoplay at 149 ms when the driver paused a new episode. This was within the ordinary drift tolerance. The driver now asks for the opening frame once while preparing the next episode. In a follow-up with 12 automatic transitions using the lab's final-three-seconds control and both panels closed, the highest observed median was about 8 ms. The [controller case](../../packages/sync-core/tests/controller.test.ts) exercises the 149 ms boundary. The standard [paired test](../../e2e/watch.spec.ts) checks presented frames after the transition.

A separate [toolbar test](../../e2e/native.spec.ts) failed in a fresh profile. In an instrumented development build the click arrived 113 ms before Chrome registered the action listener. The test launcher now checks registration before sending the single toolbar click. Twelve consecutive fresh profiles then passed the full handoff and leave test.

A [main run](https://github.com/yicheny0580/SameCouch/actions/runs/52164928862) measured **159.9 ms** after two equal-length inserts with staggered markers. In an isolated Chrome run a 160 ms marker delay produced a 156.5 ms median in two consecutive windows. Both players restarted together at different movie frames. Waiting for the later frame's due time reduced those medians to 80.1 and 80.0 ms. With a 200 ms marker delay the medians fell from 200 ms to 63.2 and 60.0 ms. These are individual measurements. CI retains the 150 ms bound and covers both six-frame and eight-frame differences at 50 fps. [Driver tests](../../apps/extension/src/content/stitched.test.ts) cover timing at two playback rates and cancellation on pause, seek and close.

In the [local ad tests](../../e2e/advertising.spec.ts), a viewer entered an 80 ms adjustment while held. It applied on release and survived a reload. Another test stopped HLS loading before a local 60-second adjustment, ended the hold and checked for a single premature play event on the waiting browser. None occurred. The room resumed together once the missing segments arrived.

The full rerun with `SAMECOUCH_SOAK_TEST=1 pnpm test:e2e soak.spec.ts` played two 204-second episodes at normal speed with both panels closed. It made both transitions without scripted jumps or user input. All nine windows had 89 to 91 matched frame pairs on one machine. The highest median difference was **49.9 ms**. The opening samples on episodes two and three measured **0.1 ms** and **0.3 ms** respectively. On reopening the panels, both still showed the chat and the guest paused both players.

For the browser check, compare nearby presented video frames on the shared host clock. Require at least three pairs within 40 ms of one another and a median projected gap no greater than 150 ms in the observation window. A stalled decoder or missing frames cannot pass by sharing a timestamp. A short passing window cannot certify an entire movie.

## Original brief references

These numbers preserve the original handoff line references for maintainers with that document. [The requirements matrix](../verification.md#requirements-and-evidence) defines every behavior in the repository itself. R20–R24 were added after the initial brief.

| ID  | Original lines       |
| --- | -------------------- |
| R01 | 9–13, 63–85, 135–138 |
| R02 | 20–22, 52, 79–81     |
| R03 | 23, 53–54, 82        |
| R04 | 25, 77               |
| R05 | 26–27, 67, 78        |
| R06 | 29, 55               |
| R07 | 30                   |
| R08 | 31                   |
| R09 | 33, 88–101           |
| R10 | 34, 107–111          |
| R11 | 35                   |
| R12 | 36, 41               |
| R13 | 22, 37               |
| R14 | 55–57, 87–106        |
| R15 | 115–122              |
| R16 | 123–126              |
| R17 | 127–129              |
| R18 | 130–131              |
| R19 | 39–45, 49–57         |

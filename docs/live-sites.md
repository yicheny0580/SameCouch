# Real video sites

[Handbook](README.md) · [Past runs and failure analysis](history/live-sites.md) · [Production checks](operations.md#two-profile-playback)

The live suite asks whether two fresh browsers can play, control and recover a real video. It uses a **local relay**. An [authenticated production check](operations.md#two-profile-playback) tests a different boundary. Test results depend on the site, account, region, media availability and browser.

## Embedded site prompts on 31 December 2026 (UTC)

Two fresh Chrome 161 profiles on macOS opened a public Bilibili video with the local relay. Each attached the main player and sought to 42 seconds with no additional site permission. The page embedded two invisible frames with zero width and height from one origin. The picker originally offered access to that host and omitted it after the visibility check. This does not identify every frame on a signed-in page. The [frame tests](../apps/extension/src/background/driver.test.ts) cover a visible player inside an open shadow root.

## After a marked insert on 31 December 2026 (UTC)

With the [post-insert adjustment](playback.md#ad-and-player-changes), two temporary Chrome profiles used Google's public DAI HLS example and a local relay. A local reference held at 79.3 seconds while the other profile played an insert. In two runs with two live streams the median gap after the break was **41.6 ms over 43 paired frames** each time. Seeking to 102 movie seconds put the streams at 111.826 and 111.822 seconds in the first run and 111.820 and 111.819 in the second. This SDK example demonstrates one marker format. It cannot establish how any individual publisher marks ads.

In the [controlled case](../e2e/advertising.spec.ts), five repetitions delayed one layer by eight frames. An additional reading after each successful assertion measured 59.9, 60, 80, 20 and 59.9 ms. The 150 ms test limit was unchanged. On Bilibili and YouTube, clicking or pressing Space to pause left the paused frame in place without a seek.

The first four live checks passed. A second set passed six of seven, including closing Bilibili before sharing Kubb and guest recovery with host-only controls on Bilibili and YouTube. In the seventh check Bilibili required sign-in before the first pause. An isolated run in a new temporary profile played the video and passed both pause gestures. Keep the sign-in failure visible when comparing runs.

## Host-only playback on 31 December 2026 (UTC)

In two disposable Chromium profiles on macOS, the guest clicked the playing video with **Host-only controls** enabled. Bilibili and YouTube took about 205 and 215 ms respectively to emit the pause event. A 160 ms input window missed both. The next playback check could leave the guest behind. [Guest recovery](decisions/12-guest-pause.md) now recognizes a click for 350 ms. The normal correction interval and drift thresholds are unchanged.

With the updated local build, the host kept playing on the W3C example, YouTube and Bilibili. The guest paused once and resumed without a seek. The first complete sample after the click measured a median frame difference of 67, 42 and 42 ms respectively. A subsequent pause from the host stopped both players. These measurements describe individual runs. A Bilibili sign-in prompt blocked some clean profiles before playback.

Use `pnpm smoke:live --grep 'host-only'` for the two public video sites or `pnpm test:e2e together.spec.ts -g 'a late viewer'` for a controlled reproduction. The [site tests](../e2e/watch.live.ts) require a real guest pause, a local restart and a frame difference within 150 ms. A site that requires sign-in fails the live check.

## Page changes during attachment on 30 December 2026 (UTC)

The Bilibili page for the autoplay test replaced its document between the first decoded frame and a second check 1.6 seconds later in each of two fresh profiles. A test that waited for the page to settle could seek past both buffers to 265.6 seconds, resume with a 16.8 ms median gap over 42 pairs and refresh. A separate early attempt failed to attach the guest.

The [local regression](../e2e/selection.spec.ts) isolates the timing. Replacing the page or reloading it immediately after the first candidate left the original request pointing to a document that could no longer respond. Both cases passed after [checking the document during discovery](decisions/09-slow-playback.md#reload-during-first-share). On a subsequent Bilibili check with no extra delay, both profiles attached. A sign-in prompt blocked playback before the seek. The original long-seek clip also required sign-in, so neither early attempt establishes that signed-out playback will work.

## Sharing and slow playback on 30 December 2026 (UTC)

Using isolated Chromium profiles on macOS, I started each video **before installing the local preview**. I measured 12 seconds, loaded the extension, shared the running player through Chrome’s side panel and measured another 12 seconds. The room used a disposable relay and simulated membership. I counted media events from the share click, including the time before the second sample.

| Site     | Dropped frames before | Dropped frames while sharing | Seeks or waits on initial share before the fix | After the fix |
| -------- | --------------------: | ---------------------------: | ---------------------------------------------: | ------------: |
| Bilibili |              0 of 288 |                     0 of 288 |                              1 seek and 1 wait |             0 |
| YouTube  |              0 of 288 |                     0 of 288 |                              1 seek and 1 wait |             0 |
| Kubb     |              0 of 300 |                     0 of 300 |                              1 seek and 1 wait |             0 |

All six timing samples advanced at 1×. [Reading the player again](decisions/09-slow-playback.md#first-share-and-regression-checks) removed the discovery delay from the initial position. The [one-click regression](../e2e/selection.spec.ts) counts seeks even when a player immediately recovers.

In a separate test, only the disposable browser and its test runner ran at reduced scheduling priority. A local clip advanced **4.40 s before**, **4.43 s while attached** and **4.61 s after leaving** in three roughly 20-second windows. The player reported a full buffer throughout. SameCouch showed the local hint and issued no seeks, pauses or rate changes during the attached window.

With the same constraint, YouTube and Bilibili also progressed slowly before installation. Repeated short samples showed about 0.23× before and 0.22× during sharing on YouTube and about 0.22× in both conditions on Bilibili. Neither site recorded a correction seek or speed change. The longer YouTube run lost its media source. Bilibili showed a sign-in prompt and paused and resumed once. The estimates exclude those interrupted windows. These samples test how the player responds under strain. They cannot establish zero overhead or predict performance on a specific device.

## Native pause on 30 December 2026 (UTC)

In isolated Chromium profiles on macOS, clicking a playing video or pressing Space could leave its player paused **and still move it forward**. The published 0.2.0 build issued a seek 164–173 ms after the pause event in the four cases below. We measured the element's media clock at the first pause and again after the room had responded. Each cell describes one successful trial with a public video. Network latency and the player’s prior drift can change the size of the jump.

| Site and control       | 0.2.0 movement after pause | Updated build |
| ---------------------- | -------------------------: | ------------: |
| Bilibili video surface |                    +221 ms |          0 ms |
| Bilibili Space         |                    +183 ms |          0 ms |
| YouTube video surface  |                    +233 ms |          0 ms |
| YouTube Space          |                    +191 ms |          0 ms |

The published package and the preview ran with Chrome’s native side panel, a disposable relay and simulated membership. The site pause button and the panel pause button also held steady in both builds. We measured no seeks after the updated player's pause. The [browser test](../e2e/watch.live.ts) checks the stopped position and counts subsequent seeks. The [local test](../e2e/watch.spec.ts) checks a second viewer, an intentional seek and resume.

On a separate Bilibili run, the site replaced the document but kept the same video ID. A click stopped the player while the room kept playing. After the [reconnection change](decisions/08-video-selection.md#page-replacement-during-playback), a run confirmed both click and Space controlled the room after that replacement. In other signed-out profiles Bilibili required sign-in before we could test pause or the next part. Those attempts stopped at the prompt.

The cross-site tests passed in the same development round. Closing a Bilibili tab cleared the old clock, Kubb used its own position, and a guest followed an explicit YouTube-to-Kubb switch while the Bilibili preview stayed private. Two viewers also paused, sought, resumed and refreshed on YouTube and Kubb. The median gaps after a seek were 16.6 ms and 16.8 ms respectively, on one computer using a local relay.

## Following the host on 28 December 2026 (UTC)

**Development build · Chromium 161.0.8219.4 on macOS.** Two temporary profiles played YouTube. The guest enabled **Follow host**. The host opened and refreshed Bilibili without sharing. The guest stayed on YouTube. When the host explicitly shared Kubb, the guest’s existing tab opened it. Clicking the toolbar icon once granted access. The guest then paused both players.

The [cross-site test](../e2e/watch.live.ts) measured a median gap of 8.5 ms over 43 matched YouTube frames and 102.6 ms over 45 Kubb frames in one run. An earlier trial starting both viewers on Bilibili stalled on the guest’s player before switching could be tested. The cause was unresolved. The passing run used Bilibili only as a preview. All these windows used a local relay and one machine.

## Video selection on 28 December 2026 (UTC)

**Development build · Chromium 161.0.8219.4 on macOS.** In a fresh profile, the [cross-site case](../e2e/watch.live.ts) shared Bilibili, set the room to 0:42, closed the tab and checked that the panel removed its playback section. After one share on Kubb, the room used Kubb’s own title, duration and position. A ten-second skip moved the decoded Kubb video. The case passed in four runs using public sample pages.

All five cases in `pnpm smoke:live --grep 'Bilibili|Kubb|YouTube buffered'` passed in one run. The four two-profile cases measured the following median gaps between corresponding video frames on the same computer.

| Site     | What the viewers did                               | Median gap              |
| -------- | -------------------------------------------------- | ----------------------- |
| YouTube  | Guest pause, seek to 12 s, resume and refresh      | 16.7 ms after seek      |
| Bilibili | Guest pause, seek to 431.3 s, resume and refresh   | 33.0 ms after seek      |
| Bilibili | Let both players advance to the next numbered part | 49.7 ms on the new part |
| Kubb     | Guest pause, seek to 2,937.1 s, resume and refresh | 40.1 ms after seek      |

Bilibili requested sign-in during earlier autoplay and long-seek checks. Results can vary by profile. A browser-test failure locating a panel also led to a [duplicate-tab check](../e2e/selection.spec.ts). The test helper now uses the active tab ID from the normal test window.

## Membership rollout on 28 December 2026 (UTC)

**0.1.4 · Chromium 161.0.8219.4 on macOS.** Four of seven cases passed during rollout. Six of seven passed in a [fresh checkout](https://github.com/yicheny0580/SameCouch/commit/f621e6215222443177491289a4e3a2ee63169ee0) later that day. Both checks used two disposable, signed-out profiles per case. The second check split the same cases across three filtered runs. Gaps are medians over short windows of overlapping presented frames on one machine.

| Player                                   | Rollout                                                                                       | Fresh checkout                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| YouTube, buffered seek                   | Passed · 16.7 ms after seek and successful refresh                                            | Passed · 12 s seek, 16.6 ms after seek, recovered on refresh             |
| YouTube, long seek                       | Failed · both adapters accepted 431 s, media returned HTTP 403 and both players showed errors | Failed · both adapters accepted 431 s, both players lost decoded video   |
| Bilibili, long seek                      | Blocked by sign-in                                                                            | Passed · both sought to 431.3 s and the refreshed player caught up       |
| Bilibili, next part                      | Blocked by sign-in                                                                            | Passed · both browsers advanced to the next part without a manual change |
| Kubb                                     | Passed · 2,937.1 s seek and refresh, 16.8 ms after seek                                       | Passed · same seek and refresh, 23.4 ms after seek                       |
| Google Dynamic Ad Insertion, one stream  | Passed · reference waited during the marked break                                             | Passed · reference held and resumed automatically                        |
| Google Dynamic Ad Insertion, two streams | Passed · 16.6 ms over 43 frame pairs after the break                                          | Passed · 16.7 ms over 42 frame pairs after the break                     |

**Bilibili.** A sign-in prompt in a fresh profile can block either check even when the same video plays in a personal browser. The rerun needed no sign-in. See [how to compare profiles](../apps/playground/README.md#when-a-site-asks-you-to-sign-in).

**YouTube.** In a separate Chromium profile without the extension, the same video played at the start. Using YouTube’s timeline to seek to about 431 seconds produced a player error and an HTTP 403 response. This failure can occur independently of SameCouch. The long seek remains unverified.

A separate manual check used the public W3C media page, two preview profiles, a compiled local Worker over HTTPS and simulated identity providers. One synthetic reviewer enrolled and signed in again, then the profiles shared a room. Play, guest pause, reload recovery and leave passed. The [repeatable browser check](../e2e/membership.spec.ts) uses local media to remove the site's availability from the required CI job.

Earlier sessions include [successful Bilibili playback](history/live-sites.md#earlier-combined-runs) and [a full hosted room](history/live-sites.md#production-relay-and-the-submitted-package). Keep results tied to their browser, site session and build.

## When a manual hold matters

No observed break on the three target sites required a precisely timed click. In earlier runs, Kubb changed sources and the Google sample exposed an ad layer and media cues. The manual control covers an insert with no observable marker. We reproduce that case in the [lab](../apps/playground/README.md#reproduce-a-report). Its frequency on real sites is unknown.

See [how to align](watch.md#different-intros-and-ads), [how the adapter works](playback.md#ad-and-player-changes) and [the original experiments](history/live-sites.md#when-a-manual-hold-matters).

## What the failures revealed

Check that the same video and target frame load without the extension, using an authorized profile. A site error before any decoded frame prevents a timing measurement. Compare the [earlier diagnostics](history/live-sites.md#what-the-failures-revealed) and reproduce the control in the [playback lab](../apps/playground/README.md) before changing sync thresholds.

## Run again

```sh
pnpm bootstrap
pnpm smoke:live
pnpm smoke:live --grep Bilibili
pnpm smoke:live --grep 'Bilibili to Kubb'
pnpm smoke:live --grep 'Follow host'
pnpm smoke:live --grep 'Google DAI'
pnpm smoke:live --grep 'YouTube buffered'
```

The [separate live suite](../e2e/watch.live.ts) builds locally, starts or reuses the lab services and opens five watch pages across three sites plus the public SDK example. A paused player may receive one trusted click on SameCouch’s own play prompt per playback check. No site sign-in or ad controls are clicked. The multipart case requires actual site navigation to the second part and playback there. The YouTube long seek uses Big Buck Bunny. The buffered seek uses Sintel. The additional Sintel long-seek recovery and the longer Kubb observation were manual diagnostics. The suite returns a failure if a site cannot play, even when other sites pass. It runs only on request. The [Extended playback workflow](../.github/workflows/playback.yml) can include it with `live=true`. It is outside `pnpm verify` and the required Quality jobs. Run only with access to these videos. Use [two interactive profiles](../apps/playground/README.md#live-site-checks) for different videos, a trusted opt-in blocker or a site that needs a human gesture.

Before a release, repeat on two physical machines against production origins and the unlisted installation. Confirm ordinary playback works on each site without the extension first. Keep invitations, identifiers, account details and signed media requests out of reports.

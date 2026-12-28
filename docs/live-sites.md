# Real video sites

[Handbook](README.md) · [Past runs and failure analysis](history/live-sites.md) · [Production checks](operations.md#two-profile-playback)

The live suite asks whether two fresh browsers can play, control and recover a real video. It uses a **local relay**. An [authenticated production check](operations.md#two-profile-playback) tests a different boundary. Test results depend on the site, account, region, media availability and browser.

## Membership rollout on 28 December 2026 (UTC)

**0.1.4 · Chromium 161.0.8219.4 on macOS · four of seven checks passed.** Two temporary signed-out profiles ran `pnpm smoke:live`. Gaps below are median differences between overlapping presented frames after the indicated action. They describe short windows on a single machine.

| Player                                   | Outcome | Observation                                                                                                  |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| YouTube, buffered seek                   | Passed  | Playback and refresh worked. Gap after the seek was 16.7 ms.                                                 |
| YouTube, long seek                       | Failed  | Both adapters accepted the jump to 431 s. The media server returned HTTP 403 and both players showed errors. |
| Bilibili, long seek                      | Blocked | Site sign-in dialog prevented verification.                                                                  |
| Bilibili, next part                      | Blocked | Same sign-in requirement. Automatic advancement remains unverified in this run.                              |
| Kubb                                     | Passed  | Seek to 2,937.1 s and refresh. Gap after the seek was 16.8 ms.                                               |
| Google Dynamic Ad Insertion, one stream  | Passed  | The unaffected reference waited during the marked break.                                                     |
| Google Dynamic Ad Insertion, two streams | Passed  | The viewers resumed with a 16.6 ms gap over 43 frame pairs.                                                  |

A separate manual check used the public W3C media page, two preview profiles, a compiled local Worker over HTTPS and simulated identity providers. One synthetic reviewer enrolled and signed in again, then the profiles shared a room. Play, guest pause, reload recovery and leave passed. The [repeatable browser check](../e2e/membership.spec.ts) uses local media to remove the site's availability from the required CI job.

Earlier sessions include [successful Bilibili playback](history/live-sites.md#earlier-combined-runs) and [a full hosted room](history/live-sites.md#production-relay-and-the-submitted-package). Older successes do not clear the blocked checks above.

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
pnpm smoke:live --grep 'Google DAI'
pnpm smoke:live --grep 'YouTube buffered'
```

The [separate live suite](../e2e/watch.live.ts) builds locally, starts or reuses the lab services and opens five watch pages across three sites plus the public SDK example. A paused player may receive one trusted click on SameCouch’s own play prompt per playback check. No site sign-in or ad controls are clicked. The multipart case requires actual site navigation to the second part and playback there. The YouTube long seek uses Big Buck Bunny. The buffered seek uses Sintel. The additional Sintel long-seek recovery and the longer Kubb observation were manual diagnostics. The suite returns a failure if a site cannot play, even when other sites pass. It runs only on request. The [Extended playback workflow](../.github/workflows/playback.yml) can include it with `live=true`. It is outside `pnpm verify` and the required Quality jobs. Run only with access to these videos. Use [two interactive profiles](../apps/playground/README.md#live-site-checks) for different videos, a trusted opt-in blocker or a site that needs a human gesture.

Before a release, repeat on two physical machines against production origins and the unlisted installation. Confirm ordinary playback works on each site without the extension first. Keep invitations, identifiers, account details and signed media requests out of reports.

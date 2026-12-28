# SameCouch playback lab

[Handbook](../../docs/README.md) · [Set up a checkout](../../docs/development.md) · [Test evidence](../../docs/verification.md)

Run commands from the repository root. All generated clips and player code stay local. The first run needs ffmpeg with libx264 and AAC.

| Task                                                              | Command                                   |
| ----------------------------------------------------------------- | ----------------------------------------- |
| Generate the movie and HLS renditions                             | `pnpm media`                              |
| Start only the two fixture origins                                | `pnpm --filter @samecouch/playground dev` |
| Build the development extension and start all services            | `pnpm dev`                                |
| Run the Chromium suite from a clean checkout after setup          | `pnpm test:e2e`                           |
| Recheck only a changed fixture while its servers are running      | `pnpm e2e playground.spec.ts`             |
| Run the two-profile manual check instead of a separate dev server | `pnpm dev:dual`                           |

The fixture server reserves ports 4100 and 4101. The local relay uses 8787 and the invitation page uses 4173. Stop a standalone lab before starting the full stack. A full dev stack can stay running for local Playwright runs. Run `pnpm test:e2e` to build local and preview files before using `pnpm e2e`. Rebuild the extension after editing its source. The lab does not hot-reload. Restart it after editing fixtures. Move the generated `apps/playground/.media/media` folder aside before regenerating a changed clock.

## Read the clock

The clock displays minutes, seconds and milliseconds at 20 ms steps. The mint marker travels across the bar once per second. Each flash and click marks a whole second. Amber indicates a simulated advertisement. At a paused frame, compare the burned stamps to check what was displayed. The small number below each player reports the media element's current timeline position. During a stitched ad experiment, those values should differ.

## Reproduce a report

Open [the lab](http://localhost:4100/basic) in both temporary profiles. Click the extension icon on the left, create a room and attach the video. Join with the private invitation in the right profile and attach its copy. For normal playback leave both profiles on the same route. For separate playback sources explicitly attach each one. Refreshing or closing the room panel should preserve the selected player.

| Page                                                                                    | Exercise                                                                                                                                                                                                                                                    | Check                                                                                                                                          |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [/basic](http://localhost:4100/basic)                                                   | Seek to 01:14, pause, refresh one side, replace its player, then close and reopen the same page.                                                                                                                                                            | Only the selected copy controls the room. The reattached player uses the latest shared position.                                               |
| [/iframe-host](http://localhost:4100/iframe-host)                                       | Replace the embedded frame during a pause.                                                                                                                                                                                                                  | The controlled video lives at 127.0.0.1 on port 4101. One permission for localhost cannot stand in for access to this player in a Store build. |
| [/shadow-dom](http://localhost:4100/shadow-dom) and [/late](http://localhost:4100/late) | Replace a shadow player or attach before the main video appears.                                                                                                                                                                                            | The full-sized movie wins over hidden previews.                                                                                                |
| [/strict-csp](http://localhost:4100/strict-csp)                                         | Share, seek and refresh.                                                                                                                                                                                                                                    | Room traffic continues outside the origin's connection policy.                                                                                 |
| [/ads](http://localhost:4100/ads)                                                       | Trigger a source swap or overlay on the right. Press pause on the left before the ad ends.                                                                                                                                                                  | The ad runs locally. The room stays paused when it ends.                                                                                       |
| [/ads](http://localhost:4100/ads)                                                       | For the unmarked lab case only, use **Hold for ad** on the right, start the stitched clip and align on a shared paused scene after the insert. If both are past the break you can also click **My offset** and enter the known difference of `+15` seconds. | The right player shows movie content 15 seconds behind its local clock. Recheck alignment when seeking back before the insertion.              |
| [/hls](http://localhost:4100/hls)                                                       | Stop loading on one side and play through the buffer. Resume loading.                                                                                                                                                                                       | The stalled side reports buffering. In Couch mode the other side waits and then resumes unless someone chose pause.                            |
| [/spa/episode/1](http://localhost:4100/spa/episode/1)                                   | Enable series following in both profiles, play, then play the final three seconds. Switch lines once after transition.                                                                                                                                      | Both end up in episode 2 with the same room. A line switch leaves the episode unchanged.                                                       |

The manual exercise deliberately removes every marker. A person does not need to measure 15 seconds. The [marked insert tests](../../e2e/advertising.spec.ts) check automatic recovery, including separate breaks. See the [real-site observations](../../docs/live-sites.md) for what was actually seen.

## Live-site checks

Use a URL you are authorized to watch. Both profiles start from clean temporary storage. For a different licensed playback line on the right, set `SAMECOUCH_RIGHT_URL`. To compare with a trusted unpacked extension on the left, set `SAMECOUCH_LEFT_EXTENSION` to its directory. No blocker is downloaded. Closing either browser closes the other and releases both profiles.

```sh
SAMECOUCH_DUAL_URL='https://www.youtube.com/' pnpm dev:dual
SAMECOUCH_DUAL_URL='https://www.bilibili.com/' pnpm dev:dual
SAMECOUCH_DUAL_URL='https://www.kubb.tv/play/kkWWso8gOyG' pnpm dev:dual
```

For YouTube, seek beyond the buffered region and verify no timestamp navigation. On Bilibili, try two distinct numbered parts. On Kubb, note whether the selected source is a delayed player, separate frame or different line. For every site record the browser and extension builds, attach steps, stall duration, whether playback resumed intentionally, and any manual intervention. Exclude invitations, private URLs and account data from reports.

### When a site asks you to sign in

A personal Chrome window can already play a Bilibili video while the test reports a sign-in prompt. Both `pnpm smoke:live` and `pnpm dev:dual` start separate profiles. Neither inherits the site's cookies.

1. Check the exact title, part and seek position in a browser where you normally watch. This tests the site's ability to play that copy.
2. For a signed-in comparison, use the interactive launcher above. If the site requires it, sign in directly in each temporary window where you have access. Keep personal profiles, cookies and credentials out of the project.
3. Confirm each copy plays independently, then create and join a room. For a series, enable **Follow this series** in both profiles and check the next part on both sides. Record whether each profile was signed in, without account details.

The local relay skips SameCouch sign-in. A video site's sign-in is independent of [hosted membership](../../docs/access.md). Compare the [recorded runs](../../docs/live-sites.md#membership-rollout-on-28-december-2026-utc).

See [implementation decisions](./decisions.md) for test scope and limitations.

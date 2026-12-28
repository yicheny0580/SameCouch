# SameCouch

A Chromium extension that synchronizes existing video players for two to eight friends. Each person needs their own playable copy. Playback, per-viewer alignment, chat and reactions live in the side panel. Rooms run through an encrypted Cloudflare relay.

[Download the latest ZIP](https://github.com/yicheny0580/SameCouch/releases/latest) · [Install and verify](docs/release.md#install-the-github-release) · [Changelog](https://github.com/yicheny0580/SameCouch/blob/main/CHANGELOG.md) · [Builds](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml)

The hosted service is an **invite-only beta**. Hosts and guests sign in with an approved Gmail or Google Workspace account. To join someone else's room, you also need an invitation or an approved pairing code. The owner [manages members](docs/access.md) at `/admin` on the relay.

## Try it locally

Use Node from `.node-version`, pnpm 11.3.0 and ffmpeg with libx264 and AAC. Node 24.15+ on the 24 line is also supported by the workspace. No account, domain, secrets or published extension are needed.

```sh
pnpm bootstrap
pnpm dev:dual
```

Bootstrap installs pinned dependencies, Playwright Chromium and the local clock clips. The dual launcher builds the extension, starts the local services and opens two temporary browser profiles. Closing either profile ends the run.

1. On the left, click the SameCouch toolbar icon. Choose **Create room**, then **Share current video**.
2. Choose **Copy invite**. Open SameCouch on the right, paste under **Invite link or code**, choose **Join**, then **Attach my video**.
3. Play, seek, pause and refresh either side. Use **Click to unmute** on a muted player. Try **Couch mode** during a stall. Trigger an overlay on [the ad fixture](http://localhost:4100/ads) to test an automatic wait.
4. Try both sides on [episode one](http://localhost:4100/spa/episode/1). Enable **Follow this series** and use **Play final 3 seconds**. The first player waits for the other.

For one existing development profile, run `pnpm dev`. In `chrome://extensions`, turn on Developer mode, click **Load unpacked**, then select `apps/extension/dist`. Open [the local player](http://localhost:4100/basic) and click the extension action. After editing extension code, run `pnpm build:local`, reload the extension and reload the player tabs. The two development launchers use the same ports, so run one at a time.

| Service              | Local address                                            |
| -------------------- | -------------------------------------------------------- |
| Durable Object relay | [Health check](http://127.0.0.1:8787/health)             |
| Invitation page      | [localhost on 4173](http://localhost:4173/)              |
| Player lab           | [localhost on 4100](http://localhost:4100/basic)         |
| Embedded player      | [127.0.0.1 on 4101](http://127.0.0.1:4101/iframe-player) |

The local build grants access to the lab and points at localhost. It works across two profiles **on the same machine**. Approved testers on separate computers can use the [production ZIP](docs/release.md#install-the-github-release). The unlisted Chrome Web Store item has a separate review and update process.

## Using the controls

- **Choose a video manually** lists players on the tab. Allow a specific embedded host if the main player is missing. After switching sites, click the toolbar icon on the video tab to grant temporary access.
- **Use current tab** moves your selected player. Choose a different CDN or local cut without changing anyone else's source. **Share as a new episode** changes the room for everyone.
- **Couch mode** holds playback during ads and buffering. Turn it off for solo catch-up. **Continue now** releases current waits. A deliberate pause survives recovery.
- **Ad detected** means the player handles the break automatically. Leave it playing. SameCouch will wait and resume sync without a click.
- **Hold for ad** is an optional fallback if the room misses a break on your copy. In Couch mode the others wait while your ad plays. **End hold** keeps your current offset. You can start a hold late.
- **My offset** is local. Click its number to enter a known difference in seconds. For example, if your copy has 15 extra seconds before the current scene, enter `+15` and press Enter. No timed action is needed. If the difference is unknown, pause on the same scene as your friends and choose **Align from here**. This sets the offset and releases a hold. Accuracy depends on matching the scene. Unmarked edits may need realignment after a rewind.
- **Follow this series** is per viewer. Sequential episode numbers on the same site can be recognized. Ambiguous recommendations require a choice. Access to a site and consent to advance are separate.
- **Detach** releases your player. **Leave room** clears that room's session in this profile. Closing the panel or the video alone keeps membership. Losing every copy of a session can end it.
- A full invite is a private credential. **Code** offers a two-minute, single-use alternative. Read the comparison string to each other before approving.

## Check a change

| Command               | Checks                                                                                                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm doctor`         | Runtime, package manager, media codecs and Chromium                                                                                                                                                |
| `pnpm test`           | Controller, virtual peers, adapters, room logic, extension and local Wrangler tests                                                                                                                |
| `pnpm check`          | Formatting, strict types, lint, unused dependencies, coverage, builds and artifact rules                                                                                                           |
| `pnpm test:group`     | Eight temporary Chromium profiles and all 28 viewer pairs in one local room. Opt in on a machine with enough memory to decode all eight videos.                                                    |
| `pnpm test:e2e`       | Fresh local and Store-style builds, real Chromium, local relay and multi-origin playback                                                                                                           |
| `pnpm verify`         | Doctor, check, production-shaped preview and the standard local browser suite                                                                                                                      |
| `pnpm audit:deps`     | Registry advisory check. Requires network access.                                                                                                                                                  |
| `pnpm check:docs`     | Check local links and export all decisions and alternatives to `artifacts/SameCouch-decisions.md`                                                                                                  |
| `pnpm smoke:live`     | Opt-in tests on three video sites and Google's ad insertion demo in two fresh profiles. See [live results](docs/live-sites.md).                                                                    |
| `pnpm smoke:deployed` | Set `SAMECOUCH_AUTH_MODE=hybrid` for interactive Google sign-in in two fresh profiles against the hosted relay. See [release checks](docs/release.md#3-reserve-the-extension-id-and-deploy-pages). |

Run `pnpm format` to apply formatting. `SAMECOUCH_IDLE_TEST=1 pnpm verify` includes the slower idle relay test. For two 204-second episodes at normal speed with both panels closed, use `pnpm test:soak`. Playwright requires the full Chromium binary. On Linux use `pnpm exec playwright install --with-deps chromium` for browser system libraries.

## Reference

- [Contributing on main](CONTRIBUTING.md)
- [Agent workflow](AGENTS.md)
- [Architecture and failure handling](docs/architecture.md)
- [Original requirements and verification](docs/verification.md)
- [Real websites and observed limits](docs/live-sites.md)
- [Design decisions and alternatives](docs/decisions.md)
- [Two-origin playback lab](apps/playground/README.md)
- [Release steps and remaining live checks](docs/release.md)
- [Privacy notice](apps/web/privacy.html)

The hosted service keeps [membership and session records](docs/architecture.md#hosted-access). It stores no watch or chat history in the database. The v1 boundary excludes capture and screen sharing, shared playlists, DRM adapters, userscripts, other browsers and video overlays beyond a required playback or unmute prompt.

## License

SameCouch is source-available under the [MIT + No Capture License 1.1](LICENSE) (`LicenseRef-MITNC-1.1`). Its conduct restrictions apply to reuse and distribution. See the license for the exclusions and notice requirements.

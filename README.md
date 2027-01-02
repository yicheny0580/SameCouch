# SameCouch

Watch the same video with two to eight people in Chrome. Each person opens a playable copy. SameCouch shares playback controls, a timeline, chat and reactions. Video and audio stay on the sites that serve them.

**[Watch with friends](docs/watch.md)** · [Download the latest ZIP](https://github.com/yicheny0580/SameCouch/releases/latest) · [Documentation](docs/README.md) · [Changelog](CHANGELOG.md) · [Builds](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml)

The hosted beta is **invite-only**. Both hosts and guests need an [approved Google account](docs/access.md#sign-in). To join a particular room you also need its private link or an approved pairing code. Anyone can run the local demo without an account.

## Try it locally

Use the Node version in [.node-version](.node-version), pnpm 11.3.0 and FFmpeg with libx264 and AAC. Use a desktop with a display for the two browser windows. See [setup and troubleshooting](docs/development.md) for supported versions and headless checks.

```sh
git clone https://github.com/yicheny0580/SameCouch.git
cd SameCouch
pnpm bootstrap
pnpm dev:dual
```

Two temporary Chromium profiles open the same test movie. Open SameCouch from the toolbar in each one.

1. **Left** — Choose **Create room and share video**, then **Copy invite**.
2. **Right** — Paste into **Invite link or code**, choose **Join**, then **Sync this tab**. From an invitation page, **Open and sync** opens the shared video instead.
3. Once you see **Synced**, press Play on the right-hand video itself. Pause on the left. Both clocks should stop together. If Chrome blocks playback, choose **Click to play** on the affected video. Refresh one video and check that it returns to the room.

Closing either browser ends the demo. The local relay is reachable only on this machine. For two computers, use the [hosted build](docs/release.md#install-the-github-release).

## Using the controls

The [viewer guide](docs/watch.md) covers permissions, ads, different intros, closed tabs and the next episode. Try [the two-person checks](docs/watch.md#try-it-with-a-friend) to see shared controls and host-only playback. On `main`, guests can opt in to [follow videos the host shares](docs/watch.md#when-the-host-changes-videos). Browsing and refreshing stay private.

## How it works

The extension keeps the room connection outside the video tab. A Cloudflare Worker checks membership, then connects each browser to one Durable Object for that room. It orders encrypted messages. Every browser computes the shared position and adjusts its own player. D1 stores member and session records. Room messages and viewing history stay out of the database.

Follow [one pause from click to screen](docs/architecture.md#from-a-click-to-a-new-frame) or see [what friends receive](docs/watch.md#what-friends-receive).

## Check a change

Start with the [development guide](docs/development.md) and [contribution workflow](CONTRIBUTING.md). From the repository root, run `pnpm verify` for the local checks or [choose a focused test](docs/verification.md).

## Reference

- [Documentation by task](docs/README.md) and [engineering instructions](AGENTS.md)
- [Decisions and alternatives](docs/decisions.md) and [real-site results](docs/live-sites.md)
- [Manage members](docs/access.md#change-who-can-use-the-service), [deploy](docs/identity-deploy.md) or [release a version](docs/release.md#release-a-version)

## License

SameCouch is source-available under the [MIT + No Capture License 1.1](LICENSE) (`LicenseRef-MITNC-1.1`). Read the conduct restrictions, exclusions and notice requirements before reuse or distribution.

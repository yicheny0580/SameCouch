# SameCouch handbook

[Project home](../README.md) · [Local demo](../README.md#try-it-locally) · [Release downloads](https://github.com/yicheny0580/SameCouch/releases/latest)

A **room** is a shared playback timeline. A **player** is the video each viewer connects to it. A room can survive a page refresh because the extension owns the connection. The video site still handles the stream, account access, ads and playback restrictions.

## Start here

| If you want to…                     | Start with                                                          | Then check                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Watch together                      | [Install, create and join](watch.md)                                | [Fix a missing player, drift or a closed tab](watch.md#when-something-goes-wrong)                   |
| Invite a friend or a Store reviewer | [Who can join](access.md)                                           | [End reviewer access](access.md#chrome-web-store-reviewer)                                          |
| Understand the design               | [Follow a room through the system](architecture.md)                 | [Clock, ads and recovery](playback.md) · [Why these choices](decisions.md)                          |
| Make a change                       | [Run the project](development.md)                                   | [Find the responsible code](architecture.md#trust-and-ownership) · [Contribute](../CONTRIBUTING.md) |
| Check a claim                       | [Requirements and tests](verification.md#requirements-and-evidence) | [Real sites](live-sites.md) · [Recorded test runs](history/verification.md)                         |
| Set up a deployment                 | [Cloudflare, Google and GitHub](identity-deploy.md)                 | [Verify the service](operations.md#verify-a-deployment)                                             |
| Maintain a deployment               | [Diagnose and recover](operations.md)                               | [Manage membership](access.md#change-who-can-use-the-service)                                       |
| Ship a change                       | [Actions and GitHub releases](release.md)                           | [Chrome Web Store review and updates](store.md)                                                     |

## Four things that look similar

- **Service owner and room host.** The owner approves accounts. Any approved viewer can create a room and become its host. Hosting confers control over that room only.
- **Membership and room invitations.** Membership lets a profile connect. A private room invitation gives the profile the information needed to decrypt that room. The Store reviewer enrollment link has a third, separate purpose.
- **Browser service worker and Cloudflare Worker.** Chrome runs the first to handle browser events. Cloudflare runs the second to authenticate requests and route connections. The room WebSocket lives outside both short-lived handlers.
- **Deployment and release.** Updating the relay or invitation site changes the hosted service. A GitHub release distributes a ZIP. Chrome review and installation are separate steps.

## Scope

SameCouch targets Chromium Manifest V3 and existing web players. Each participant needs independent access to their video. The project excludes screen sharing, public room discovery, shared playlists, persistent watch or chat history, DRM-specific adapters, userscripts and other browser builds. See [what is stored and shared](architecture.md#privacy-and-limits).

For maintenance, update the guide that owns the behavior. Record alternatives in [decisions](decisions.md), measurements in the [test history](history/verification.md) or [site report](live-sites.md), and release notes through [Prepare release](release.md#release-a-version). Run `pnpm check:docs` before opening a PR.

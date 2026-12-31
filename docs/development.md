# Local development

[Handbook](README.md) · [Architecture](architecture.md) · [Playback lab](../apps/playground/README.md) · [Contributing](../CONTRIBUTING.md)

Start with the [two-window demo](../README.md#try-it-locally). The default stack runs the full extension, player pages, invitation site and a local relay on one computer. It bypasses hosted sign-in on loopback only. You need no Cloudflare account, Google client, Store registration or `.env`.

## Set up a checkout

Run commands in a POSIX shell from the repository root. The [workspace manifest](../package.json) pins pnpm 11.3.0 and supports Node 26 or Node 24.15 and newer 24.x. Prefer the exact version in [.node-version](../.node-version). Install FFmpeg with the `libx264` and `aac` encoders. If you manage Node with npm and need pnpm, `npm install --global pnpm@11.3.0` installs the pinned version for that Node environment.

```sh
node --version
pnpm --version
pnpm bootstrap
```

Bootstrap uses the frozen lockfile, installs Playwright Chromium, checks tools and generates the test movie and streams. The first run needs network access for dependencies and the browser. In an existing checkout use `pnpm doctor` to check the toolchain and `pnpm media` to generate missing clips.

## Choose how to run

| Goal                                    | Command                                                               | What to expect                                                                                     |
| --------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Two temporary profiles                  | `pnpm dev:dual`                                                       | Two copies of the test movie. Closing either browser stops both and the servers.                   |
| Keep a disposable profile between edits | `pnpm dev`                                                            | Builds the extension, then runs the servers. Load the unpacked folder as described below.          |
| Check a headless setup                  | `SAMECOUCH_DUAL_CHECK=1 pnpm dev:dual`                                | Loads the extension and the 204-second movie in both profiles, prints a success message and exits. |
| Test a problematic site                 | [Dual-profile options](../apps/playground/README.md#live-site-checks) | Temporary profiles on real pages with a local relay. Use a page you have permission to watch.      |

For `pnpm dev`, open `chrome://extensions` in a disposable Chrome profile. Enable **Developer mode**, select **Load unpacked** and choose `apps/extension/dist`. Open [the basic player](http://localhost:4100/basic). Click SameCouch in that tab to open the side panel. After editing extension code, run `pnpm build:local`, reload the extension on the extensions page and refresh affected tabs. Restart the lab after editing fixtures.

Run one launcher at a time. To stop `pnpm dev`, press Ctrl+C in its terminal. The dual launcher can print termination notices as it closes its child processes. Check the first failing service if the launcher exits before both movies appear.

## Check the local services

| Open this address                                                   | Expected result                                                                       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [127.0.0.1:8787/health](http://127.0.0.1:8787/health)               | Wrangler's local Worker returns `{"ok":true}`.                                        |
| [localhost:4173](http://localhost:4173/)                            | Invitation page. Its root alone carries no room key.                                  |
| [localhost:4100/basic](http://localhost:4100/basic)                 | Timecoded video with a moving marker and one click per second.                        |
| [127.0.0.1:4101/iframe-player](http://127.0.0.1:4101/iframe-player) | Separate player origin for the [embedded example](http://localhost:4100/iframe-host). |

- **Missing Chromium or system libraries.** Run `pnpm exec playwright install chromium`. On Linux, `pnpm exec playwright install --with-deps chromium` installs system dependencies too. Check the [Ubuntu runner setup](../.github/actions/browser/action.yml) if sandbox startup fails.
- **Missing media.** Fix the codec reported by `pnpm doctor`, then run `pnpm media`. The [lab guide](../apps/playground/README.md) explains how to regenerate changed fixtures.
- **Wrong build or a sign-in prompt in the lab.** Check that Chrome loaded **SameCouch · Local** from this checkout. In a fresh shell, run `pnpm build:local` and reload. Production origins are compiled into a separate package.
- **Port already in use.** Stop the other launcher first. Outside CI, Playwright can reuse a running stack. An unrelated server on port 4100 can make that check misleading.

## Choose a test

Start with the smallest case that reproduces the behavior. The [requirements matrix](verification.md#requirements-and-evidence) links each feature to its tests. For example, to work on recovery after a tab closes, inspect [the session](../apps/extension/src/offscreen/session.ts), reproduce with [two tabs closing](../e2e/cleanup.spec.ts), then check the full suite.

```sh
pnpm exec vitest run apps/extension/src/offscreen/session.test.ts
pnpm test:e2e cleanup.spec.ts
```

| Command                              | Scope                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`                          | Vitest unit and integration tests, including the local relay.                                                                          |
| `pnpm check:docs`                    | Check local links and build the [decision report](decisions.md#add-a-decision).                                                        |
| `pnpm static`                        | Formatting, documentation, TypeScript boundaries, lint and unused dependencies. Use `pnpm format` to apply formatting.                 |
| `pnpm check`                         | Static checks, coverage, builds, artifact validation and compiled Worker tests.                                                        |
| `pnpm test:e2e`                      | Rebuild local and preview targets and run the standard Chromium scenarios. `pnpm e2e` reuses built files.                              |
| `pnpm test:e2e membership.spec.ts`   | Local HTTPS, real browser sessions and simulated Google and Access identities.                                                         |
| `pnpm verify`                        | Doctor, checks, preview packaging and the standard browser suite.                                                                      |
| `pnpm audit:deps`                    | Query the registry for known dependency advisories. CI fails at high severity or above.                                                |
| `pnpm test:soak -g footprint`        | [Compare playback](verification.md#playback-footprint) in two temporary profiles, outside a room and inside one with the panel closed. |
| `pnpm test:group` / `pnpm test:soak` | Eight profiles in one room / two full episodes with both panels closed. Run separately on a machine with enough resources.             |
| `pnpm smoke:live`                    | [Public players](live-sites.md) in clean profiles, local relay. Outside the required suite.                                            |
| `pnpm smoke:deployed`                | [Production check](operations.md#two-profile-playback) with a matching package and interactive Google sign-in.                         |

Before opening a PR, choose the [smallest local check](verification.md#reproduce) that exercises the change. The [trunk workflow](../CONTRIBUTING.md) checks the full revision. To repeat the entire suite locally, stop local servers and run the commands below in order. Avoid overlapping builds that write the same Vite output.

```sh
SAMECOUCH_IDLE_TEST=1 pnpm verify
pnpm audit:deps
```

## Build outputs

| Build                  | Output                                    | Destination                                                                                                                                                                      |
| ---------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build:local`     | `apps/extension/dist` and `apps/web/dist` | Loopback services, lab grants and development controls. Local use only.                                                                                                          |
| `pnpm package:preview` | `artifacts/preview`                       | Reserved invalid hosts and a dummy Store ID. Tests permission boundaries and packaging without contacting production.                                                            |
| `pnpm package:store`   | `artifacts/store`                         | Requires [public deployment settings](identity-deploy.md#public-settings). This builds files without publishing. Use the attested [GitHub release](release.md) for distribution. |

The [extension build](../apps/extension/build.ts) uses Vite for the pages and esbuild for standalone scripts. The [Worker build](../apps/worker/package.json) runs a Wrangler dry run. The player lab and generated clips stay outside the release ZIP.

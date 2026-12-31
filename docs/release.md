# GitHub builds and releases

[Handbook](README.md) · [First deployment](identity-deploy.md) · [Production checks](operations.md) · [Chrome Web Store](store.md)

SameCouch ships through three channels. Check the right one before deciding what a version number means.

| Channel              | What changes it                                                      | Where to check                                                                                            |
| -------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Hosted service       | A verified change to Worker or Pages inputs, or a requested redeploy | [Quality](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml) → **Deploy Cloudflare** |
| Public extension ZIP | A verified version change on `main`                                  | [GitHub Releases](https://github.com/yicheny0580/SameCouch/releases) and [changelog](../CHANGELOG.md)     |
| Unlisted Store item  | A separate publisher submission and review                           | [Publisher dashboard](https://chrome.google.com/webstore/devconsole)                                      |

## Install the GitHub release

The [latest GitHub release](https://github.com/yicheny0580/SameCouch/releases/latest) is a public download. Each participant needs an [invited Gmail or Google Workspace account](access.md) to use the hosted relay. To run independently, use the [local setup](../README.md#try-it-locally).

1. Download `SameCouch-VERSION.zip` and its `.zip.sha256` file. Use the named extension ZIP. GitHub’s automatic source archives contain unbuilt TypeScript.
2. Verify the download in the folder containing both files. The [commands below](#verify-the-download) use a SHA-256 checksum and GitHub's signed build record.
3. Extract the ZIP into a permanent folder. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`. Open SameCouch on a video tab and sign in when prompted. Each browser profile signs in separately.
4. For updates, replace the files in that folder, reload the extension, then refresh existing video tabs. Avoid enabling two copies of the extension in the same profile. Chrome handles [Store updates](store.md#after-approval).

### Verify the download

Replace the example version with the one you downloaded. On Linux you can substitute `sha256sum -c` for `shasum -a 256 -c`. The last two commands need a signed-in GitHub CLI.

```sh
version=0.1.4
repo=yicheny0580/SameCouch
archive="SameCouch-$version.zip"
shasum -a 256 -c "$archive.sha256"
revision=$(gh api "repos/$repo/commits/v$version" --jq .sha)
gh attestation verify "$archive" --repo "$repo" \
  --signer-workflow "$repo/.github/workflows/quality.yml" \
  --source-ref refs/heads/main --source-digest "$revision" --deny-self-hosted-runners
```

Return to [your first room](watch.md#start-a-room) once installed.

## GitHub Actions

[Quality](../.github/workflows/quality.yml) runs on pull requests into `main`, pushes to `main` and manual requests. [Trunk rules](../CONTRIBUTING.md) require `verify` on an up-to-date base with review threads resolved. The default token is read-only. PR tests need no Cloudflare credentials.

| Stage                      | What it establishes                                                                                                                                                                                   | Output                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Checks                     | Unit, integration and coverage on both the pinned Node version and 24.15.0. The pinned job also runs actionlint, static checks and the high-severity dependency audit.                                | Coverage for 7 days                           |
| Browser checks and preview | Two isolated runners divide the playback scenarios. The first also builds and validates every app and exercises the compiled Worker.                                                                  | Preview with reserved origins for 7 days      |
| `verify`                   | Requires both browser groups and Node checks, with one [version-only exception](#browser-checks). Uses Node without a dependency install to validate release notes and select any deployment targets. | Required PR result                            |
| Build production artifacts | On enabled `main` runs, reuses the tested Worker and packages the extension and Pages with public origins.                                                                                            | Production bundle and file hashes for 30 days |
| Deploy Cloudflare          | Verifies the current trunk and bundle. For a hybrid Worker, verifies admin Access and D1, applies migrations and uploads the prebuilt file. Uploads Pages when selected.                              | Deployment record after live checks           |
| Publish GitHub Release     | Attests, publishes and independently downloads the ZIP. Checks the manifest, license, checksum and provenance.                                                                                        | Versioned ZIP, SHA-256 file and license       |

Delivery requires [protected environments and the repository switch](identity-deploy.md#configure-github). Each stage passes the selected artifact ID and an independent digest to the consumer. Missing, added or modified files stop delivery. Treat all bundle contents as public. The publishing job installs no project dependencies.

### Browser checks

Two Ubuntu runners each use one sandboxed Chromium worker and independent ports. [Long scenarios](../e2e/long-scenarios.txt) share the first runner with the compiled Worker tests. The second runs the inverse list, including new files. These [Playwright filters](https://playwright.dev/docs/test-cli) reproduce the groups separately on a built checkout.

```sh
pnpm e2e --test-list e2e/long-scenarios.txt
pnpm e2e --test-list-invert e2e/long-scenarios.txt
```

Add `--list` to inspect the partition. If the time split drifts, move a whole spec file between groups. Keep one worker per machine.

[Lab setup](../.github/actions/browser/action.yml) has a four-minute limit. It installs the pinned Chromium build and checks for missing shared libraries. Only the generated movies and HLS segments enter the [cache](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching). A cold cache or a checksum mismatch triggers regeneration using FFmpeg from a [SHA-256 pinned Linux archive](https://pypi.org/project/imageio-ffmpeg/0.8.2/#files). No system package update is needed for FFmpeg. If the download fails, inspect the setup step and rerun that job on the same commit. Investigate failed playback assertions separately.

For a same-repository release PR opened by GitHub Actions, [check the Git objects](../scripts/release-scope.ts) against the precise base with a successful push run on main. A single conventional version increment in both manifests and a prepended changelog entry can skip browser playback on that PR. Static checks, both Node suites, compiled Worker tests and preview validation still run. Other changes and uncertain comparisons get both groups. Every main push runs the full suite before delivery.

### What will a merge deploy?

The [target selector](../scripts/ci-targets.ts) compares the current tip with the latest production deployment. A missing or unsuccessful deployment record selects both services. A superseded run cannot publish an outdated revision.

| Change                                                           | Normal result on enabled `main`                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Handbook, browser tests, extension UI                            | Check and package. No service upload for these paths alone. A new public ZIP still requires a version change.  |
| Worker source, migrations, protocol source, access settings code | Deploy Worker and verify the live service.                                                                     |
| Invitation site or artwork                                       | Deploy Pages and verify the live service.                                                                      |
| Shared build inputs such as the lockfile                         | Deploy both targets. A root version-only edit is excluded.                                                     |
| Version PR                                                       | Publish a release after any required deployments. If neither service changed, check the live deployment first. |

A manual run with no inputs verifies and builds. Select `deploy=true` for a [deliberate redeploy](operations.md#redeploy). For credentials or membership changes follow [operations](operations.md). A failed final check can follow a successful upload.

### Optional checks and maintenance

[Extended playback](../.github/workflows/playback.yml) runs the [playback comparison](verification.md#playback-footprint), eight-viewer and two-episode suites on demand. Run `gh workflow run playback.yml --ref main`. Add `-f live=true` to include the [public players](live-sites.md#run-again) on a hosted runner. This uses a local relay and disposable profiles. [Two-profile production checks](operations.md#two-profile-playback) require interactive sign-in.

Keep [weekly Dependabot updates](../.github/dependabot.yml), security alerts, secret scanning and push protection enabled. Review dependency, lockfile and pinned-action diffs before merging. Check the PR and the merged commit.

## Release a version

The repository needs its full history and tags. If you have just made an independent copy, check that the current `vX.Y.Z` tag belongs to your history and that the [changelog](../CHANGELOG.md) starts with the version in [package.json](../package.json). For a copy without that tag, verify the release notes for your current code and use the [manual release procedure](#recover-a-failed-release) to publish the current version before requesting a bump.

### Start from the command line

Use a clean, up-to-date `main` with the pinned dependencies, a single GitHub origin and a signed-in GitHub CLI with permission to run and approve workflows and merge. Allow Actions to create pull requests. Replace the example with the next exact patch, minor or major version. Choose **one** publishing option after checking the preview.

```sh
node scripts/ship.ts 0.2.4
node scripts/ship.ts 0.2.4 --github
node scripts/ship.ts 0.2.4 --submit
```

- With no flag, [the command](../scripts/ship.ts) prints release notes in a temporary local clone. It does not contact GitHub.
- `--github` runs Prepare release, compares the generated tree with the local preview, approves the matching bot workflow if required and waits for `verify`. It fast-forwards the tested single commit under the [normal branch rules](../CONTRIBUTING.md) and waits for the verified public download.
- `--submit` runs the entire GitHub path and then requests Chrome Web Store review of that same revision. Complete the [Store checks](store.md#before-submission) first. Approval by Google will publish the update. To review the public ZIP first, use `--github` and the [separate submission command](store.md#chrome-web-store-workflow) later.

Keep the terminal open. Each [workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) returns a run ID. The command prints its link and waits up to 300 polls, eight seconds apart. It stops on unexpected changes or errors and never retries writes. If interrupted, inspect the last run and the PR, release or Store status before [resuming manually](#recover-a-failed-release). Local files stay untouched. Use `git pull --ff-only` to bring the new version into your checkout.

### Step through a release manually

1. Run [Prepare release](../.github/workflows/prepare-release.yml) from `main`. Choose `patch`, `minor` or `major`. For example, `gh workflow run prepare-release.yml --ref main -f bump=patch`. Allow GitHub Actions to create pull requests in the repository's Actions settings.
2. Review the generated PR. The [generator](../scripts/prepare-release.ts) updates both manifests and prepends a section to `CHANGELOG.md`. [git-cliff](../cliff.toml) groups merged titles since the previous `vX.Y.Z` tag and links to full commits. The first entry covers the available trunk history. Earlier Store tags do not mark GitHub releases. Keep the notes concise and correct for readers.
3. Approve the PR workflow run if GitHub requests it for a bot-created PR. If main advances, regenerate the PR to include the new changes. A stale release branch is never overwritten. Close its PR and delete that branch before preparing the same version again.
4. Squash once `verify` passes. [Quality](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml) reruns on main, checks the live service even on an extension-only change and publishes the ZIP, checksum and license. Check the final public download job. There is no separate tag push.

### Recover a failed release

For a transient failure, rerun the failed jobs on the same revision. To repeat the full release check from the current trunk, run `gh workflow run quality.yml --ref main -f release_version=0.1.4` substituting its current version. Add `-f deploy=true` if the Cloudflare rollout also needs repair. The publisher can resume a matching draft. A different tag target, mismatched notes or changed assets stop publication. Investigate a mismatch before retrying. If code changes after publication, ship a higher version.

If creating a release PR failed after the branch was pushed, run Prepare release again. It will reuse an identical branch from the same base. If main moved during publication, Quality warns about the missing tag on the next push. Inspect the release list and tag first. If the previous run left an unpublished draft for the old commit, preserve any edits before discarding that draft. Review the changelog against the new tip and update it through a PR as needed. Retry the current version from main. Never move a published tag.

For a Store update, follow the [submission checklist](store.md#before-submission) and use the separate [Chrome Web Store commands](store.md#chrome-web-store-workflow). The historical `store-submission-0.1.1` tag identifies the original submission. Keep old submissions and checksums outside the build directory.

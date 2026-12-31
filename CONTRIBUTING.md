# Contributing to SameCouch

Read the [license](LICENSE) and [engineering guide](AGENTS.md) first. The [development guide](docs/development.md) covers prerequisites, focused tests and troubleshooting. Use a disposable profile and local rooms for development. A public ZIP or a pull request grants no beta access.

## Work from main

`main` is the single trunk. Start a small branch from the current tip. Open a pull request as soon as the change is reviewable. Aim to merge within a day. Split larger work into independently safe changes. Keep incomplete paths disabled until they work.

```sh
git switch main
git pull --ff-only
git switch -c fix/restore-player
pnpm bootstrap
```

1. Reproduce the issue in the [playback lab](apps/playground/README.md) or an isolated test. Add a regression case and run the smallest relevant check while editing.
2. Give the PR a short title that explains the result. Examples include `fix(player): resume after a tab reload` and `feat(panel): show the active player`. Prefixes group the [release notes](docs/release.md#release-a-version). Other titles appear under Changes.
3. Run the [focused checks](docs/verification.md#reproduce) for the change locally. Let CI cover the full PR revision. Use `SAMECOUCH_IDLE_TEST=1 pnpm verify` and `pnpm audit:deps` to reproduce the suite locally. Include concrete evidence and any untested behavior. Keep personal profiles, account details, chat, room links and tokens out of the PR and test output.
4. Resolve review threads and update from `main` when it advances. GitHub requires the `verify` check against the current trunk. Squash once and delete the branch. The repository owner can merge a passing change without a second maintainer.
5. Check [Quality](https://github.com/yicheny0580/SameCouch/actions/workflows/quality.yml) on the merged commit. If a regression reaches trunk, fix it immediately or revert through a short PR. Keep the relay compatible with installed versions.

For a PR with a single commit, a maintainer may fast-forward the exact reviewed head after GitHub marks the PR clean. Check the latest main is its only parent, the tree equals GitHub’s tested merge and `verify` succeeded on the current PR. This preserves a GitHub private commit address when a server-side squash would substitute a personal one. Keep all branch rules active and confirm GitHub recorded the merge.

There is no integration branch or release branch to maintain. [Prepare release](.github/workflows/prepare-release.yml) creates a short-lived PR to update the versions and changelog. Ordinary changes should leave those to the release PR.

## Review boundaries

- Changes to a browser permission, invitation flow or membership rule need a rejected case as well as a successful one.
- Keep release workflows on full action SHAs. Review workflow and dependency changes for data leaving the runner. Do not debug with real production secrets or switch to a privileged pull request trigger.
- Report sensitive issues privately through the repository's security reporting channel when available. Avoid posting working credentials, invitations or private logs.

## Maintain the handbook

Find the guide for your task in the [handbook](docs/README.md). Link new guides from an existing page so readers can reach them from the README. Keep setup instructions in one place and link there from other guides. Update [requirements and evidence](docs/verification.md) when coverage changes. Date results from a particular run, record any limits, and keep them separate from instructions. Add [design decisions](docs/decisions.md#add-a-decision) with alternatives and trade-offs.

Run `pnpm check:docs` for local links, headings and the combined decision report. Check external references and try changed commands yourself. The checker cannot tell whether a live site or the product UI has changed.

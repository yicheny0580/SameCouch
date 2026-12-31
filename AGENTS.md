# Working in SameCouch

Start with the [README](README.md), use the [handbook](docs/README.md) to find the task, then open the relevant row in [verification](docs/verification.md). Local development needs no other repository, personal profile or live credential.

## Start on trunk

Use a short-lived branch from `main` and follow [the contribution guide](CONTRIBUTING.md). Keep PR titles useful as release notes. Let [Prepare release](.github/workflows/prepare-release.yml) change the extension version and `CHANGELOG.md`. Production builds and public GitHub releases come from verified `main`. Keep Chrome Web Store changes separate.

## Reproduce before editing

- Use the package manager and Node versions pinned in `package.json` and `.node-version`. Use `pnpm bootstrap` for a clean checkout and `pnpm doctor` for an existing one.
- For a timing issue, start with a deterministic case in `packages/sync-core/tests`. For a real player issue, use the matching [fixture](apps/playground/README.md). Add a failing case before changing behavior where practical.
- Install with `pnpm install --frozen-lockfile`. For an intentional dependency change, use exact versions, update the lockfile with pnpm and review the diff. Native build scripts are individually allowed in `pnpm-workspace.yaml`.
- Run from the root. `pnpm exec vitest run <file-or-folder>` is the fast feedback loop. `pnpm test:e2e <spec-name>` rebuilds both browser targets. For a running local stack, rebuild first, then use `pnpm e2e <spec-name>`.
- Run the relevant local checks and wait for the required `verify` result on the exact PR revision. CI runs the idle relay case and `pnpm audit:deps`. For a full offline check use `SAMECOUCH_IDLE_TEST=1 pnpm verify` and `pnpm audit:deps`. Preserve browser failures, inspect clocks and reproduce in isolation. Keep the full suite for a changed revision or evidence of a wider issue. Avoid parallel local builds writing the same output.

## Where changes belong

| Path                                | Owns                                                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `packages/sync-core`                | Ordered reducer, drift, intent, ad policy and browser-independent interfaces. Keep it compilable with the ES library alone.   |
| `packages/protocol`                 | Wire validation, key handling, canonical IDs, clock and authenticated client. Validate decrypted payloads too.                |
| `apps/worker`                       | Sign-in, admin routes, D1 membership and the hibernating relay. Import only the protocol’s wire module.                       |
| `apps/extension/src/background`     | Trusted Chrome events, scoped access and document routing. Validate sender metadata here.                                     |
| `apps/extension/src/offscreen`      | Room ownership, reconnects, player handoff, recovery and ephemeral checkpoints.                                               |
| `apps/extension/src/content`        | Local element adapters and gesture recovery. The page must never receive invite data, chat, identities or a relay connection. |
| `apps/extension/src/sidepanel`      | Compact controls and actionable exceptions. Keep labels literal, status specific and settings discoverable.                   |
| `apps/web`                          | Static join and privacy pages. Keep fragments out of the site's JavaScript and all requests.                                  |
| `apps/playground`, `e2e`, `scripts` | Reproduction fixtures, browser checks, tooling and packaging.                                                                 |

## Invariants to keep

1. Only the selected tab, document, frame, element, generation and current episode can publish an action. Loading, reattachment and correction are silent.
2. A participant can have no player. Never grant control based on focus. Explicit leave stops discovery and clears recovery. A closed tab stays closed.
3. The relay orders opaque messages. Keep plaintext room content and room keys off the server. Keep room history out of D1 and avoid scheduled keepalives. Derive decisions from the same ordered stamps on every replica. Check control restrictions in the reducer as well as the UI.
4. Keep intended play separate from holds. A late joiner cannot stall the room. Recheck unequal cuts, conflicting recommendations and stale events when touching episodes.
5. Keep required host permissions narrow. Run the toolbar regression on the preview build. Never add autoplay bypasses, permissive CSP, remote code or broad required hosts to make tests pass.
6. Keep full invitations, authentication material, receiver settings, real viewing details and browser profiles out of logs, fixtures, screenshots, commits and CI artifacts.
7. Build output, reports, generated clips, local Worker state and local secrets are ignored. Use the source files to make changes. Deployments and Store publication are separate release operations.

## Handoff

Update the guide that describes the behavior. Run `pnpm check:docs` to check the handbook and rebuild the decision report. Document any new discretionary decision with alternatives and the practical downside in [the decision log](docs/decisions.md). Report the exact checks run, remaining live checks and any changed constraints. Keep local evidence separate from Chrome Web Store, Cloudflare production and live-site results.

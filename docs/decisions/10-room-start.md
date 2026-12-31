# Signing in and starting a room

[Decision index](../decisions.md) · [Account access](../access.md) · [Verification](../verification.md)

## Member sessions

| Decision                                                              | Alternatives considered                                                                             | Reason and trade-off                                                                                                                                                                                                       |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D226 · Keep a member signed in for up to 180 days from Google sign-in | Keep the daily limit, use 30 days or extend the session after each visit                            | Frequent viewers can return without a daily login. A lost profile stays usable longer, so D1 still enforces expiry, sign-out, membership changes and the eight-session cap. The separate admin login keeps its own policy. |
| D227 · Apply the new limit on sign-in                                 | Extend existing D1 rows, renew cookies on every visit or sign everyone out immediately              | Browsers already hold an earlier cookie deadline. Keeping both original deadlines avoids stale records and extra writes. An existing viewer may need to sign in once more.                                                 |
| D228 · Keep sign-in confirmation independent of tab access            | Always tell the viewer to click the toolbar, or try to detect extension state from the account page | The account page knows who signed in. Only the extension knows which video tab still needs access. Viewers with a closed panel need to know how to open it.                                                                |

## Worker verification

| Decision                                                                | Alternatives considered                                                            | Reason and trade-off                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D229 · Update only Miniflare’s exact `ws@8.23.1` dependency to `8.23.4` | Waive the audit, wait for a new simulator, or force all consumers onto one version | The simulator pins a version affected by four high-severity advisories. A scoped patch keeps the audit on and leaves production code untouched. Remove the override when Miniflare updates its pin. |

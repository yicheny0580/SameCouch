# Documentation and handoff

[Decision index](../decisions.md) · [Handbook](../README.md) · [Contribution guide](../../CONTRIBUTING.md)

These decisions keep procedures usable by someone who has never seen the original brief or a private release record.

## Navigation and evidence

| Decision                                                                            | Alternatives considered                                                              | Reason and trade-off                                                                                                                                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D160 · Start with a two-profile demo and separate guides by task                    | Lead with the package tree or keep every workflow in the root README                 | A viewer can join without installing development tools. A maintainer follows one extra link to each specialized procedure.                                                                |
| D161 · Explain the room through a guest connection and one pause                    | Show only the source tree or draw the entire extension and cloud deployment together | The sequence shows when HTTP hands off to sockets. The prose must still explain local control and session rechecks.                                                                       |
| D162 · Keep dated results separate from instructions and requirements               | Prepend test logs to each guide or replace old runs with the newest totals           | Failures and prior measurements remain available. An older passing run can describe a different build, identity provider or deployment.                                                   |
| D163 · Keep stable decision IDs in topic chapters and mark superseded choices       | Renumber by topic, erase old policies or maintain one chronological table            | Existing IDs remain searchable and original trade-offs survive. A reader sometimes needs the index to follow a later change.                                                              |
| D164 · Check nested guides and build the combined report from the decision chapters | Rely on manual link review or maintain a second list of export files                 | New chapters participate in the offline checks. The checker covers the Markdown patterns used here. External URLs, interface labels and live rollout status still need a separate review. |

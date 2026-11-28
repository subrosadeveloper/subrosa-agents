# Review history

There has been no external audit of Subrosa. Every review below was internal: run by the team with automated review
agents, on commits in this repository. None of them is a substitute for an independent audit, and no grade here is a
claim that the code is safe.

The self-grade uses a fixed rubric (seven categories A to G, weighted, with caps for open findings). The latest report,
its evidence and proofs of concept are in [`.audit-grade/`](../.audit-grade/): `REPORT.md` (latest), `findings.tsv`
(every finding and its status), `history.tsv` (every grade) and `history/` (older reports). The scope list a reviewer
starts from is [AUDIT-SCOPE.md](AUDIT-SCOPE.md).

| Date | Commit | Kind | Result |
| --- | --- | --- | --- |
| 2026-11-12 | `e412d55` | Internal full review (rubric v2) | 6.9 / 10; findings fixed in the rescores that followed |
| 2026-11-12 to 2026-11-25 | `53467c9` to `073edb8` | Internal rescores, each with an independent check by a second agent | 8.8 to 9.2; where the check found an open Medium, its lower grade was adopted (`history.tsv`) |
| 2026-11-27 | `e670266` | Internal full review after the move to Elysium (every category re-measured) | 9.1 / 10, no open Critical, High or Medium (`.audit-grade/REPORT.md`) |
| 2026-11-27 | review round 1 | Internal port review, three fix lanes | Fixes merged; findings and status in `findings.tsv` |
| 2026-11-28 | delta review | Internal review of the changes since the full review | Fixes merged; the enclave image re-pinned after them |

What each review checks: the contracts line by line, the invariant and fuzz suites (INVARIANTS.md), sampled mutation
testing, static analysis (slither, semgrep, gitleaks in CI), the owner scripts, the enclave, relayer and statements
services, and the exit path with nothing of ours running.

Open items are listed in `.audit-grade/REPORT.md` and SECURITY.md "Accepted risks". No external audit is scheduled. If one is done, its report goes in this file with the commit it reviewed.

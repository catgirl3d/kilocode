---
"@kilocode/cli": patch
"@kilocode/kilo-memory": patch
"kilo-code": patch
---

Keep most task details out of automatic project memory: the memory model is now asked to save at most two records per turn and to treat relayed agent reports, specs, reviews, and plans as task material, keeping only standing rules and task-independent facts from them. Far fewer commit hashes, renamed tests, branch states, and report contents end up in memory. Facts mentioned only inside a long relayed report are saved less often.

---
name: gh-issues
description: Use when creating, triaging, or commenting on GitHub issues with `gh`. Issues go to the fork `catgirl3d/kilocode`, never upstream.
---

# GitHub Issues

Pass `-R catgirl3d/kilocode` on every `gh` call. `AGENTS.md` forbids posting anywhere else without approval.

## Before Filing

1. File only what the user asked for. One request is one issue. If it should be split, ask the user first; an advisor's advice is not approval.
2. Search for duplicates: `gh issue list -R catgirl3d/kilocode --state all --search "<words>"`.
3. Find out whose bug it is. Check that the file exists upstream (`git cat-file -e upstream/main:<path>`) and compare the code. State the result in one line, or write that it was not checked.

## Title and Labels

- Use a plain, descriptive title without prefixes such as `[VS Code]`.
- Use one label: `bug`, `enhancement`, `documentation`, or `chore`. Do not create new labels.

## Body

- Bug: component, description, steps to reproduce, expected and actual behavior, then the cause with file paths if known.
- Enhancement: what is wrong now, the proposal, open questions.
- Say what was reproduced, what was measured, and what was only read in the code.

This repository is public. Leave out session IDs, local paths, emails, tokens, config contents, chat text, and names of other projects.

## Create

```bash
gh issue create -R catgirl3d/kilocode --label bug --title "..." --body-file <file>
```

Return the issue URL and name the repository in the reply.

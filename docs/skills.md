# Skills

Skills are versioned instruction packages following the Agent Skills standard. They teach an Agent how to perform specialized work; unlike Tools, they are not themselves callable functions.

## Package

```text
concise-review/
├── SKILL.md
├── scripts/
├── references/
└── assets/
```

```markdown
---
name: concise-review
description: Review an upstream artifact and produce a short evidence-based verdict. Use for review nodes.
---

# Concise Review

1. Read the task.
2. Read the artifact.
3. Check explicit requirements.
4. Write a concise verdict.
```

`name` and `description` are required. Names use lowercase letters, numbers, and single hyphens.

## Commands

```bash
buddy help skill
buddy skill validate ./concise-review/SKILL.md
buddy skill create --file ./concise-review/SKILL.md       # project by default when present
buddy skill update --file ./concise-review/SKILL.md
# Add --global to a mutation to target the global home.
buddy skill list
buddy skill export concise-review
buddy skill delete concise-review
```

The full directory is installed under the active project `.buddy/definitions/skills/concise-review/`, or under the global home's equivalent when no project exists or `--global` is supplied. Reads resolve project-first and each Run freezes the selected package into global runtime storage.

## Agent reference

```json
{
  "id": "reviewer",
  "version": "1.0.0",
  "tools": ["read", "write"],
  "skills": ["concise-review"]
}
```

Buddy validates referenced Skills when creating a Run and freezes each package into the Run Snapshot.

## Pi SDK integration

Buddy creates official Pi SDK `Skill` metadata through `DefaultResourceLoader.skillsOverride`. The initial system context contains Skill names and descriptions. The Agent uses the `read` Tool to load the complete `SKILL.md` when relevant, preserving Pi's progressive-disclosure behavior.

Only Skills explicitly named by the Agent are exposed. Buddy does not scan `~/.pi`, `.pi`, `.agents`, or unrelated global Skill directories.

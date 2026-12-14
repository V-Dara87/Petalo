---
name: petalo-make-skill
description: Turns an editing procedure into a Petalo Library Skill, or improves an existing one. Use when the user says to make, save or update a skill from what was just done.
---

# Make or improve a Skill

Follow `{{LIBRARY}}/RULES.md`, section "Changing Skills, Scripts and Styles": everything you write here is a proposal until the user says yes.

## Steps

1. **Collect what was really done.** From this conversation, list the steps in the order they happened, each with the commands that worked and the check that proved it worked. Leave out dead ends. Done when every step has a command and a check.
2. **Separate values from steps.** A number the user picked or corrected (a threshold, an amount, a timing) is a Lesson, not Skill text: record it with `bb lesson add --key ... --value ...` and let the Skill rely on the CLI default. A fact about one video stays out.
3. **Extend before adding.** `bb skill list`. If an existing Skill covers the same goal, edit its SKILL.md instead of making a new one. Otherwise `bb skill new <name> --description "<what it does>. Use when <the words the user says>."`; names start with `petalo-`.
4. **Write the SKILL.md.**
   - Start with the RULES.md line used by the other Skills.
   - Write numbered steps. Each step ends on a "Done when" the agent can observe: a command's output, `bb review`, or a frame it looked at.
   - Write the positive instruction (what to do); keep it short.
   - Use `bb` for the CLI.
5. **Get the yes.** Show the user `bb library diff` and explain the change in two or three lines. On yes: `bb library accept -m "<why>"`, then `bb library link` so Claude Code finds a new Skill. On no: `bb library reject --yes`.

Done when the change is accepted and `bb skill list` shows it, or it was rejected and `bb library status` is clean.

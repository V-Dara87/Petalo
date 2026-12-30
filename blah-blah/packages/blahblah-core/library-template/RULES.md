# Session rules for every Petalo Skill

The CLI is `{{CLI}}`, written `bb` below. Give every command `--dir <project folder>`; `bb help` lists them all.
The Library is `{{LIBRARY}}`.

## Start of a session

1. `bb checkpoint create --label "<skill>: <goal>"`: the user's one-step undo for the whole session. Note its name for the report.
2. `bb lesson list`: read every Lesson. A Lesson overrides any Skill step it contradicts. Preference keys (below) are already the CLI's defaults.
3. Read `<project>/.petalo/skills/<skill name>.md` if it exists: project notes for this Skill that win where they differ.

## While editing

- Edits that remove or replace work stop with exit code 2 and print what they would do: read it, then rerun with `--yes`. Add `--dry-run` to any edit you are unsure of.
- After each big step (silence cut, a new Script, re-timed subtitles): `bb review`, and clear its errors and warnings before the next step.
- See what you made: `bb render frame --time <sec> --out <file.png>` (needs the app open on the project). Open the image and look at it.

## End of a session

1. Get the exported video: ask the user to export in the app (Loudness: -14 LUFS (YouTube)), or use the file they name.
2. `bb review --video <file>` and open the contact sheet (sheet.jpg) yourself. Fix what you can; say what you could not.
3. Report to the user: what changed, the review result, the Lessons you recorded, and the checkpoint name ("say undo and I restore it").
4. The user answers with Notes (`<project>/ai-notes/notes.json`, with frames in `ai-notes/frames/`). Fix each Note, then go to Lessons.

## Lessons

After fixing a Note or any correction, judge it: would the same fix apply to the next video?

- Yes: `bb lesson add --text "<what to do, one sentence>" [--key <key> --value <v>] [--skill <skill name>]`
- Only for this video: add `--project`.
- A one-off fix of one clip is no Lesson.

List every Lesson you recorded in your report.

Preference keys: `cut-silence.noise-db`, `cut-silence.min-silence`, `cut-silence.pad`, `cut-silence.min-keep`, `cut-fillers.sensitivity`, `duck.amount`, `duck.attack`, `duck.release`, `fade.in`, `fade.out`, `review.target-lufs`, `review.subtitle-max-chars`, `review.long-pause`.

## Changing Skills, Scripts and Styles in the Library

A change you write in the Library is a proposal. Show the user `bb library diff`; run `bb library accept -m "<why>"` only after they say yes, `bb library reject --yes` if they say no. Lessons are the exception: they are kept at once.

---
name: petalo-devlog-edit
description: Edits a Petalo (BlahBlah) devlog video from a voice-over recording to an upload-ready export. Use when the user asks to edit, cut or finish a devlog, or a voice-over video in a Petalo project.
---

# Devlog edit

Follow `{{LIBRARY}}/RULES.md` for the whole session: it opens with a Checkpoint and Lessons, which come before step 1.

When the user names a style or gives videos to copy, apply the petalo-copy-style Skill, part B, through steps 2–5.

The project folder is the one holding `project.json`. `bb project inspect` shows its tracks and clips; `bb help` the commands.

## Steps

1. **Voice and silence.** Find the voice-over clip(s). For each: `bb timeline cut-silence --id <clip> --dry-run`, read how much it would remove, then run it without `--dry-run`. Done when `bb review` shows no long-pause or child-outside-parent warnings caused by the cut.
2. **Game footage along the voice.** Read the subtitles (`bb subtitle list`) to know what is said when. Place footage from `media/` on the video track so each shot shows what the voice talks about (`bb clip add --file <media> --track <id> --start <sec> --duration <sec>`). Done when every second of the voice has a picture: check frames at the start of each sentence with `bb render frame`.
3. **Subtitles.** If there is no subtitle clip, ask the user to run the app's automatic subtitles (Inspector → generate subtitles) and wait. Then `bb subtitle snap --id <subtitle clip> --file <voice media>` and `bb review`: split subtitles it flags as too long and fix flashes. Done when review shows no subtitle warnings.
4. **Music.** Place the BGM on its own track. `bb audio fade --id <bgm>` (fade lengths come from Lessons, else 2 s in / 3 s out) and `bb audio duck --track <music track> --under <voice track>`. Done when `bb project inspect --json` shows the fade on the BGM clip and `ducking` on the music track.
5. **Titles and emphasis.** For a section title or a moment to stress, first look in the Script Catalog (`bb catalog`) and reuse a Script that fits. Only when none fits, make a new one with the petalo-recreate-reference Skill (it compares against an example the user gives). Done when each title shows in `bb render frame` at its time.
6. **Export and extras.** Ask the user to export (Loudness: -14 LUFS). Then `bb review --video <file>`, `bb subtitle export --out <name>.srt`, `bb chapters`, and `bb render thumbnail --time <sec>` at the strongest frame. Done when review has no errors and the SRT, chapters text and thumbnail exist.

Then finish with the End-of-session part of RULES.md.

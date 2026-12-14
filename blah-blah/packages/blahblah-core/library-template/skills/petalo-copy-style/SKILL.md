---
name: petalo-copy-style
description: Captures the editing style of Reference videos as a Style Profile, and edits a Petalo project in that style. Use when the user gives example videos and asks to copy their style, feel, pacing or look, or names a saved style to use.
---

# Copy a style

Follow `{{LIBRARY}}/RULES.md` for the whole session.

A style is copied as numbers and rules: cut tempo, subtitle look, title and emphasis motion, music and sound-effect use. The Reference's footage, music, logos and characters stay out of the project; the user's own media carries the style.

## A. Capture the style (skip if `bb style list` already has it)

1. **Measure.** The user gives local video files. `bb style analyze --name <style> --file <a.mp4>[,<b.mp4>]`. Done when STYLE.md shows the measured numbers.
2. **Look and fill.** Open `sheet.jpg`, every image in `frames/`, and `waveform.png` in the style folder (`bb library path` + `/styles/<style>/`). For each look field (subtitles, titles, emphasis, music, sfx, layout), write what you see, with numbers where you can: size as % of frame height, colours as hex, position as % from an edge, seconds for motion. To look closer, `bb reference frame --file <video> --time <sec> --out <png>`. Save with `bb style set <style> --look '<json>' --rules '<json array>'`; rules are short instructions such as "a zoom punch-in on every joke". Done when every look field holds a value or "none".
3. **Confirm.** Show the user STYLE.md in a few lines. On yes: `bb library accept -m "style <style>"`.

## B. Edit a project in the style

1. **Read it.** `bb style show <style>`. Its rules join the Lessons for this session.
2. **Tempo.** Place and trim footage so shots run about `shotMedian` seconds, faster in the first minute when `hookCutsPerMinute` is higher. Match voice pacing with `bb timeline cut-silence` (a lower `--min-silence` tightens it).
3. **Subtitles, titles, emphasis.** Check `bb catalog` for a Script that already has this look; set its props to the style's values. Otherwise build one with the petalo-recreate-reference Skill, using the style's frames as the Reference.
4. **Music and sound effects.** Duck the music to the style's level (`bb audio duck --amount <dB>`), and place sound effects where the style's `sfx` field says.
5. **Check.** After the user exports: `bb review --video <file> --style <style>`. Fix every style note until the numbers fall within the tolerance, or say why a difference is right for this video. Put your contact sheet next to the style's sheet and compare the look by eye. Done when review shows no style notes left unexplained.

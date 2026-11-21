# 07: Colour swatches and picker

**What to build:** A small colour swatch sits next to every `#rrggbb` colour in the code. Clicking it opens the existing colour picker; picking a colour rewrites the text and updates the preview as the author picks, using the same auto-save as a Scrub. Colours in other forms (`#rgb`, `#rrggbbaa`, `rgb()`, named colours) are left alone.

**Blocked by:** 05 (Scrub numbers with Alt+drag)

**Status:** implemented — needs manual check (the picker opens and stays open while the preview follows)

- [x] Every `#rrggbb` string in code shows a swatch of that colour
- [ ] Clicking a swatch opens the existing colour picker
- [ ] Picking a colour rewrites the text and the preview follows, using the same auto-save as a Scrub
- [x] A swatch does not appear for colours in other forms or for `#rrggbb` text inside comments
- [x] Changing a colour never leaves a syntax error behind
- [x] Tests cover finding `#rrggbb` colour targets and rewriting them (the colour module is covered with the Scrub engine tests)
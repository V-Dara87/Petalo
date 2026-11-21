# 09: Member completion for props references

**What to build:** After typing `props.` followed by a declared reference name and a dot, the editor lists the methods of that reference (for example an entity reference's transform methods), based on the Script's declared `static props`. References themselves stay bound in the Inspector; the editor does not bind them.

**Blocked by:** 08 (SDK completion and hover)

**Status:** implemented — needs manual check (in the real editor: `props.`, `props.<entity>.`, `props.<asset>.`)

- [x] `props.` offers the Script's declared props
- [x] After a declared entity reference, the entity reference's methods are offered
- [x] After a declared asset reference, the asset reference's members are offered
- [x] Props with plain types (number, boolean, colour) offer their normal members
- [x] Renaming or removing a declared prop updates the offered names after the next save

Note: the offered names follow the text as typed (they update before the next save, not only after it). `import typescript` in `scriptProps.test.js` needs the `typescript@^5` dependency from ticket 08.
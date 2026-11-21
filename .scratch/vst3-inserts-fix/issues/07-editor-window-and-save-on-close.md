# 07: Editor window behaves like a real plugin window

**What to build:** The editor window is sharp on high-DPI screens, follows resize requests from the Plugin and forwards manual resizing to it. The window says that closing it saves the settings and rebuilds the Wet Bounce. Closing saves the state; the changed state hash rebuilds the Wet Bounce.

**Blocked by:** 01

**Status:** done

- [ ] The window is not blurry at 150% display scaling
- [x] Resizing the window resizes the Plugin interface, and a Plugin resize request resizes the window
- [x] A note in the editor window says that closing rebuilds the Wet Bounce
- [x] After closing, the Insert's state hash changes if settings changed and the Wet Bounce rebuilds once
- [x] Closing without changes does not trigger a rebuild

## Result

The Windows frame is per-monitor-v2 DPI aware, carries a footer saying closing saves the settings and rebuilds the Wet Bounce, applies a plugin's `IPlugFrame` resize request to the window, and forwards a manual window resize through `IPlugView::onSize`. Closing writes state; `editFxSlot` returns the new hash in one track update, so a changed hash rebuilds the Wet Bounce once (after the 550 ms debounce) and an unchanged hash does not. High-DPI sharpness was not visually checked at 150% on this machine.

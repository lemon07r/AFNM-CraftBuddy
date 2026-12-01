---
name: craftbuddy-runtime
description: Use for ModAPI lookup, state extraction, auto-craft dispatch, replay capture, and installed-client testing.
---

# Runtime integration

1. Check [runtime evidence](../../../docs/RUNTIME_EVIDENCE.md#current-state), then look up the exact symbol in the installed bundle. Set `AFNM_GAME_DIR` for another install. Keep runtime code in the [adapter](../../../docs/DEVELOPMENT.md#runtime-adapter) and preserve guarded fallbacks.
2. Test extraction and dispatch seams first. Use the UI skill for visual questions the harness can answer. Launch AFNM only for a question those checks cannot answer.
3. For live testing, run `bun run build` and copy `builds/afnm-craftbuddy.zip` to the installed game's `mods/` directory. Launch `./launch-native.sh` **from the game directory**; for a direct launch use `disable_steam` only with guaranteed cleanup. Add `--remote-debugging-port=9222` only for CDP inspection.
4. Apply Mod Manager changes with CONTINUE before loading a save. For browser automation read `agent-browser skills get electron`, use `agent-browser --session <name>` for every interaction, and end with `agent-browser --session <name> close`. Save the relevant replay or screenshot, then remove the sentinel.

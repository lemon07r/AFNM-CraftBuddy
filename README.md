# CraftBuddy

A crafting assistant for **Ascend From Nine Mountains**. It reads your live craft, searches ahead and recommends the next technique, with optional auto-crafting.

CraftBuddy **7.7.0**, built for AFNM **0.7.27-4a77660**. [What's changed](CHANGELOG.md).

![CraftBuddy Workshop preview](pictures/workshop_preview.png)

## Install

Subscribe on the [Steam Workshop](https://steamcommunity.com/sharedfiles/filedetails/?id=3661729323), or install manually:

1. Download `afnm-craftbuddy.zip` from [GitHub Releases](https://github.com/lemon07r/AFNM-CraftBuddy/releases).
2. Create a `mods` folder next to the game executable.
3. Copy the zip into it **without unzipping**, then launch the game.

## During a craft

The panel shows the next action's gains and costs, upcoming conditions, the target tier and the bar holding the next tier back. Expand the plan or ranked alternatives for more detail. Search accounts for buffs, masteries, toxicity and all nine harmonies; random and triggered gains are shown as expectations, not guaranteed rolls.

Use **Auto/Stop** to let CraftBuddy play. Choose whether to pause before a craft-ending technique, allow it, or also use quick-access items. When the game's native auto-use loadout is active, it handles covered items. There is no manual Finish button: crafts resolve when stability runs out or both bars reach their actual caps.

![CraftBuddy panel](pictures/gui.png)

| Shortcut     | Action                                    |
| ------------ | ----------------------------------------- |
| Ctrl+Shift+C | Toggle panel                              |
| Ctrl+Shift+M | Toggle compact mode                       |
| Ctrl+Shift+Y | Export a replay snapshot for a bug report |

## Settings

Open settings from the panel's gear icon or the game's mod options. Drag the header to move the panel, use the bottom-left grip to resize, or double-click the header to reset the layout.

![CraftBuddy settings](pictures/settings.png)

- **Fast** is the default, at up to 0.7 s per turn. Instant takes up to 0.3 s, Balanced 1.5 s, High accuracy 3.5 s and Max 8 s. A search also stops at a set number of states, so small crafts answer sooner.
- **Skill rules** are saved for every craft. Set a skill to **Never**, or **Opener only** to block a recast while everything it grants is still active. **Keep active** asks plans to refresh a buff before it lapses, unless that would cost the craft its result. Auto mode pauses when your rules leave nothing to play.
- **Prefer perfection or completion** biases search without changing tier gates. **Aim for extra bands** rewards progress after the tier is secured; set a **Perfection band goal** or **Completion band ceiling** to adjust that ambition. Sublime needs two bands per bar, about 230% of the recipe target.
- **Appearance** controls text size and spacing. **Panel content** controls forecast and plan visibility and how many alternatives appear.

## Reporting a problem

Press **Ctrl+Shift+Y during the craft** and attach the exported snapshot to a [GitHub issue](https://github.com/lemon07r/AFNM-CraftBuddy/issues). Include the action you expected and why; a replay is much more useful than a screenshot alone.

Previews use expected values, not predictions of hidden rolls. The panel is English-only. Some runtime effects and the survivability floor remain approximate; [known gaps](docs/MECHANICS_PARITY.md#known-gaps) lists them explicitly.

## Development

[Development guide](docs/DEVELOPMENT.md): Bun setup, tests and runtime integration. [Optimizer design](docs/OPTIMIZER_DESIGN.md) explains recommendation behavior. Agents start with [AGENTS.md](AGENTS.md).

## Other mods

- [ElderGPT Spirit Ring](https://github.com/lemon07r/ElderGPT-Spirit-Ring) — an AI-powered contextual advisor overlay.
- [Lucky All Around](https://github.com/lemon07r/LuckyAllAround) — configurable pity-event luck weighting.
- [All my AFNM mods](https://steamcommunity.com/sharedfiles/filedetails/?id=3704747572).

Want to make a mod? [AFNM Agent Mod Template](https://github.com/lemon07r/AfnmAgentModTemplate) provides a starting scaffold.

## License

MIT.

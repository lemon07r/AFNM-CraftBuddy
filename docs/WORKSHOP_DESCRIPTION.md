[h1]CraftBuddy[/h1]
[b]A crafting optimizer for Ascend From Nine Mountains.[/b]

CraftBuddy reads your live craft, simulates possible continuations, and recommends the next action — and [i]why[/i].

[b]CraftBuddy 7.6.0 — for game version 0.7.23.[/b]

[hr][/hr]

[h1]What's New in v7[/h1]
Latest in 7.6.0 (for game version 0.7.23):

[list]
[*] [b]Closer to the game[/b] — multiplicative masteries, buff-count conditions, buff-type variables, pill buffs and toxicity, Turbid Qi and action gates now follow the 0.7.23 rules.
[*] [b]Wait is always considered[/b] — with its masteries, as on the game's action bar.
[*] [b]Deeper search[/b] — forecast conditions past the search horizon no longer split the search, so the same budget looks further ahead.
[*] [b]More reliable background search[/b] — cancelling or replacing a search is handled between passes, and stale replies are ignored.
[/list]

CraftBuddy models buffs, mastery, toxicity and all nine harmonies. It reads the condition forecast and considers probabilities beyond it.

[hr][/hr]

[h1]How to Use[/h1]
Open any crafting activity and CraftBuddy appears automatically. The panel shows:
[list]
[*] [b]Recommended action[/b] — the highest-ranked action found within the search budget
[*] [b]Gains and costs[/b] — progress, Qi and stability previews; hidden rolls are estimates
[*] [b]Outcome[/b] — the tier you are on track for, each bar's band count, and which bar is blocking the next tier
[*] [b]Reasoning[/b] — why this action was chosen, including when it is setting up a gated technique
[*] [b]Plan and alternatives[/b] — expand to see follow-up actions and ranked choices
[/list]
Use [b]Auto/Stop[/b] to let CraftBuddy play. Settings control whether it pauses before a craft-ending action or can use quick-access items. The game's active auto-use loadout handles covered items. The craft resolves automatically when stability runs out or both bars reach their caps; there is no manual Finish button.

[h2]Keyboard Shortcuts[/h2]
[list]
[*] [b]Ctrl+Shift+C[/b] — toggle panel visibility
[*] [b]Ctrl+Shift+M[/b] — toggle compact mode
[*] [b]Ctrl+Shift+Y[/b] — export an optimizer replay snapshot
[/list]

[hr][/hr]

[h1]Settings & Configuration[/h1]
Open settings from the panel gear or the game's mod options. Drag the header to move the panel, resize from the bottom-left grip, or double-click the header to reset it.

[h2]Search Presets[/h2]
Pick a preset to adjust all four search parameters together.
[list]
[*] [b]Instant[/b] — lowest search budget
[*] [b]Fast[/b] — default for quick recommendations
[*] [b]Balanced[/b] — more search time than Fast, for harder crafts
[*] [b]High accuracy[/b] — deeper search for complex or high-value crafts
[*] [b]Max[/b] — maximum depth, may take several seconds per recommendation
[/list]

[h2]Advanced Search[/h2]
These sliders work together; pushing one far above the others can waste search time.
[list]
[*] [b]Turns to look ahead[/b]
[*] [b]Time per turn[/b]
[*] [b]States to explore[/b]
[*] [b]Branches to keep[/b]
[/list]
Search stops as soon as either the time budget or the node budget is reached. Results vary with craft complexity and machine speed, since the time budget is wall-clock based.

[h2]Ambition Targets[/h2]
Both use bands ("stars") and default to [b]Auto[/b], following your target outcome tier.
[list]
[*] [b]Perfection band goal[/b] — aim for extra perfection bands, bounded by the recipe cap, without lowering the tier requirement.
[*] [b]Completion band ceiling[/b] — stop rewarding completion past your chosen band, never below what the target tier needs.
[/list]
[b]Aim for extra bands[/b] rewards progress beyond the secured tier. Sublime needs two bands on both bars, about 230% of the recipe target, because band widths grow by 1.3x.

[h2]Display Options[/h2]
Adjust text size and spacing, choose which forecast and plan details appear, and set how many alternatives the panel lists.

[hr][/hr]

[h1]Snapshots — Help Improve CraftBuddy[/h1]
Press [b]Ctrl+Shift+Y[/b] during a craft to export its state, techniques and reasoning for a replayable bug report.

Attach it to a [url=https://github.com/lemon07r/AFNM-CraftBuddy/issues]GitHub issue[/url] and say what you expected to happen.

[hr][/hr]

[h1]Manual Installation[/h1]
If you would rather not use the Workshop:
[list]
[*] Download the latest [b]afnm-craftbuddy.zip[/b] from [url=https://github.com/lemon07r/AFNM-CraftBuddy/releases]GitHub Releases[/url]
[*] Create a [b]mods[/b] folder in your game install directory, next to the game executable
[*] Copy the zip into [b]mods[/b] — do not unzip it
[*] Launch the game
[/list]

[hr][/hr]

[h1]My Other Mods[/h1]
[list]
[*] [url=https://steamcommunity.com/sharedfiles/filedetails/?id=3701616500]ElderGPT Spirit Ring[/url] — an AI-powered contextual advisor overlay; chat with any AI model inside the game
[*] [url=https://steamcommunity.com/sharedfiles/filedetails/?id=3694065051]Lucky All Around[/url] — configurable pity-event luck weighting for Explore events
[/list]
[url=https://steamcommunity.com/sharedfiles/filedetails/?id=3704747572]View all my mods[/url]

[h1]Make Your Own Mod[/h1]
[url=https://github.com/lemon07r/AfnmAgentModTemplate]AFNM Agent Mod Template[/url] — a ready-to-go scaffold with ModAPI references, runtime checks, Workshop packaging and coding-agent workflows.

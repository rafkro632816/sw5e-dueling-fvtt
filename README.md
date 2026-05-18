# SW5e Dueling

SW5e Dueling is a Foundry VTT module for running cinematic duels using the SW5e variant rule for **Attack / Defend / Feint** dueling.

The module adds a GM token-control tool that starts a duel between exactly two selected tokens, prompts each side for secret choices, resolves the contest, and displays a small animated duel arena.

## Dueling Rules

This module is based on the SW5e Dueling variant rule:

https://sw5e.com/rules/variantRules/Dueling

The core action relationship is:

| Action | Beats | Loses To |
|--------|-------|----------|
| Attack | Feint | Defend |
| Feint | Defend | Attack |
| Defend | Attack | Feint |

The winning relationship grants advantage in the attack contest. Extra Attack can add another advantage level when enabled by the GM.

## Weapon Handling

Each duelist can use a weapon from their actor inventory.

The module attempts to detect:

- weapon name,
- attack bonus,
- melee vs blaster style.

If no explicit weapon attack bonus is found, the module estimates:

- blaster: proficiency + Dexterity modifier,
- melee: proficiency + the better of Strength or Dexterity modifier.

The GM can still override the attack bonus and weapon style manually unless `Player chooses weapon` is enabled.

## Player Weapon Choice

For player-owned characters, the GM can enable **Player chooses weapon**.

When enabled:

- GM weapon, bonus, style, and Extra Attack controls are hidden for that duelist.
- The player receives a weapon selection dialog before the arena appears.
- The duel arena waits until required weapon choices are complete.

NPCs without an active player owner do not show this option.

## Journal Logs

Combat logs are not sent to chat.

Instead, the module creates or reuses one journal:

```text
SW5e Duel History
```

Each duel creates a new page with:

- duelists' names,
- start time,
- round-by-round results,
- final winner.

## Settings

The module adds client-side settings:

| Setting | Description |
|---------|-------------|
| Duel dialog size | Compact, Standard, or Wide dialog layout |
| Show rules triangle | Shows or hides the action relationship triangle |
| Compact action cards | Uses smaller action choice cards |

## Compatibility

- Foundry VTT minimum: `13`
- Foundry VTT verified: `13`
- Intended module: SW5e

*You could probably launch this modul on just DnD*

The module reads common actor and item fields and should fail gracefully if some SW5e item data differs between versions.

## Installation

Install from the Foundry VTT module installer using the manifest URL from the latest GitHub release:

```text
https://github.com/rafkro632816/sw5e-dueling-fvtt/releases/latest/download/module.json
```

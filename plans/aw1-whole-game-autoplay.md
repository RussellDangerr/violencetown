# AW1 — the autoplay plays from a new game until all three Act 2 items are in the bag

**Card:** AW1 (approved by Caelan 2026-12-07). **Rests on:** AW1R1 = a, picked 2026-12-07: the run
is a `game` entry in `tools/autoplay-golden.json`, recorded in its own commit citing AW1R1 and
checked by `npm run autoplay:check` with quest, sneak and loops. **Next:** AW2 carries the same run
through the vault to the credits.

## Why

The quest-1 autoplay (`plans/quest1-autoplay.md`) is the only proof the game can be played, and
it stops when the taxi runs. Nothing checks that the road from there to the finale is still
walkable after a change. The Act 2 bosses are all due a redesign (BG1R1, RM2R1, DY1R1), and each
one should show up as a measured change, not a guess.

## The route, read off the code on 2026-12-07 (dev 0f5a688)

| Step | What the player does | Where it is decided |
|---|---|---|
| quest 1 | `fix_car`, played by the existing route (`route.js`) | `quests.js` `fix_car` |
| bridge | walk onto the bridge mouth (Town row 0, x 14-19). No alcohol in the tank, so the taxi crashes into the Canyon and `canyon_escape` starts. The boss hands over the burger first (FD3), so `get_burger` settles itself | `main.js` `_doMove`, `_playBridgeCutscene`, `_crashToCanyon` |
| canyon | kill the canyon critters (tag `canyon_critter`), talk to Pike and take the deal: the critters are dead, so he gives the grappling hook | `dialogue.js` `pike.deal` |
| climb out | the hook-gated exit to Downtown; arriving completes `canyon_escape` and starts `deliver_burger` | `canyon-map.json` transitions |
| ice cone | Downtown → Town (taxi) → Factory → Frozen; kill the frozen boss, take its drop, the Tiger's Blood Ice Cone | `slots.js` `frozen.boss` |
| delivery | back to Downtown over the bridge mouth (a taxi ride now), into the bank, talk to the Financier, "Hand over the delivery order" | `dialogue.js` `banker.deliver` |
| Act 2 | Factory, then the Carnival, then the Graveyard: kill each zone's boss, then E on its claim spot | `quests.js` `ACT2_QUESTS` |

The run ends with `act2_item_a`, `act2_item_b` and `act2_item_c` in the bag.

**Choices made for the bot, not for the game:** the crash route (the HUD points at it; the
alcohol ramp needs a shop errand), the frozen boss for the cone (the Factory bill costs 100 GP,
which the ruling on it expected most players to skip), and Factory, Carnival, Graveyard as the
Act 2 order (the shortest walk). Any of these can change; each is one line in the script.

## How

- **One new script, `game`, in `game/autoplay/run.js`, as a list of steps** like the loops run.
  Each step is scored as a stage: turns, deaths, gold.
- **A `route` step** plays a quest route the existing way, so quest 1 is played exactly as the
  `quest` script plays it; its stages are kept in the `game` run's stage list.
- **A `talk` step:** walk beside the NPC, press E (a vendor's offer screen opens, so T is its Talk
  button), walk the cursor to the choice by its id, Space, then E to leave.
- **Goals steps may retry.** A goals step fails on its first death today, because the loops run is
  about the bag. A `retry` step keeps going after a death, by the same rule the quest route uses
  (ruling Q1-10): stop only when an attempt changed nothing, or at the backstop.
- **Two goal fields in `player.js`:**
  - `via`: tiles to walk onto instead of a map's exits, for the bridge mouth, which is not a
    transition;
  - `gives` on a `use` goal: done once that item is in the bag (a claim spot's use has no stage of
    its own to end it).
- **`tools/autoplay.mjs`** checks `game` with the others, on the golden's seed. It is not added to
  the 50-seed sim.
- **Watch it:** `?autoplay&script=game&speed=2` (the card said `?autoplay=game`; the URL form the
  autoplay already uses is `script=`).

## Acceptance

From the card, unchanged except the watch URL:

- The `game` script plays from a new game: quest 1, the delivery to the Financier, then the
  Factory, Carnival and Graveyard quests, and ends with the three required items in the bag.
- Each quest, and each Act 2 boss fight, is its own stage.
- Two runs on one seed give the same result.
- A run that gets stuck names the stage and goal it stuck on.
- The quest, sneak and loops entries do not move.
- Checked as AW1R1 ruled; the run's wall-clock time is in the summary. Not in the sim.
- `?autoplay&script=game&speed=2` plays it to watch.
- `npm test`, `balance:check`, the naming grep and `autoplay:check` pass.
- Evidence: a 3440x1440 frame of the bag holding the three items at the end of the run.

**If the bot cannot get through a step** (a boss it cannot beat), that is the run's first
finding, not a bug to hide: the golden records the unfinished run and where it stopped, the way
ruling Q1-8 recorded the fighter's failure, and the card says so.

## Out of scope

The vault, the finale and the credits (AW2); the sim; the sneak and caster profiles; the ramp
route, the Factory bill and the other Act 2 orders.

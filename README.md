# Noctambule

```bash
npm install
npm run dev      # http://localhost:5173/ChronoParty/
npm run build
npm run lint
```


A single-player, browser-native, first-person stealth heist with a horror problem, rendered in real-time 3D. You are
the thief. The thing hunting you through the building is **the Warden** — not a
guard and not the police, but something the bank's insurers keep on retainer
for nights like this one.

You are inside Meridian Trust at 03:40. Take **six pieces** out of the building,
at least **two of them data**, and reach the fire stairwell.

### Three tiers of threat

| | Behaviour | What it costs you |
|---|---|---|
| **Cameras** | Sweep a fixed arc; fill a detection meter rather than tripping instantly | Information |
| **Drones** | Patrol corridors, hear every noise event, chase on sight | Your position |
| **The Warden** | patrol → investigate → stalk → hunt → perch, and it checks lockers | The run |

The Warden is **faster than a sprinting player, on purpose.** You cannot win a
footrace. You break line of sight, kill the torch, crouch, and let it lose the
thread. Its signature move is to close in a wide arc, stop somewhere you can
just barely see it, hold for a beat, and be gone — then reappear somewhere you
were not looking.

Being caught is not death. It takes the bag, puts everything back where it was,
and leaves you at the loading dock for the police. Run out of strikes and you
are arrested.

### It comes through the ceiling

Its entrance is not a walk down the corridor. When it has a fix on you and a
clear spot ahead of you, the building starts to complain overhead — dust comes
down, the concrete groans, and you get about a second to work out that the
ceiling is the problem. Then it drops, coat blown open, into a crouched landing
two metres in front of you: screen shake, a dust and ember burst, and the room
flashing cold violet off its lens.

The one-second warning is the whole design. A jump scare you could not have
seen coming is just a noise; one you *could* have read is a mistake you made.

### The Warden

An original design built to read at a glance in the dark: far too tall and too
thin, arms that hang past the knee, a greatcoat whose hem has rotted into
strips, a deep hood around a smooth mask, and instead of eyes a single vertical
slit of three lenses. At corridor distance you see a hunched column and a
vertical line of light — and that is the thing you learn to fear.

It wakes at a different far perch every run, so the opening is never solved.

### Lockers

Thirteen lockers and cabinets, one per room and a few in the corridors. Climb in
(`E`) and the Warden, the drones and the cameras lose you — you look out
through the vent slats, the mix goes muffled, and you get your stamina and
battery back.

A locker is a bet, not a panic button:

- **If it watched you get in, it walks over and drags you out.**
- Having lost you, it may decide to check the lockers nearest to where it last
  had you (more often on harder contracts). You hear the door wrenched open.
  So hiding right where you were seen is the worst place to do it; break line
  of sight first, then hide somewhere else.

### Contract piece and grade

One data item per run is the piece the client actually wants. It pays triple,
it glows, and it is somewhere different every time.

Getting out with the quota ends the run; the **grade** (S to D) is what makes
the next one worth doing. It adds the take, a stealth bonus that is docked
every time something gets a proper look at you, and a clock bonus; it
subtracts strikes used and leaving Wren behind; then it is scaled by contract
difficulty. Every term pulls against another — greed slows you down, speed
costs you stealth — and the best score per contract is kept in the browser.

### Wren

You get a partner. Wren is physically in the level with you. She
talks — actual speech, via the browser's own speech synthesis, with subtitles
and a radio click either side — and she acts:

- calls what she sees: loot, drones, cameras, your torch, how lit up you are,
  and the ceiling when it starts moving
- pockets anything she walks over, which counts toward the take
- freezes and goes quiet on her own when it gets close
- **on `3`, goes and makes noise somewhere else.** The Warden hears it and
  goes to look. This is the only way to move it off you on purpose.

She is a target too, which is what makes any of that matter. If it reaches her
she goes down; hold `E` over her to bring her round. Leave her there and it
comes back for her, and then you have lost the eyes, the second pair of hands,
and the only thing in the building that is on your side.

Her voice can be turned down to subtitles-only in the pause menu, which is also
the accessible path when speech synthesis is unavailable.

### Controls

| Key | |
|---|---|
| `W A S D` / `Z Q S D` | Move |
| Mouse | Look — click the canvas to capture the pointer |
| `Shift` | Sprint. Loud, and it burns stamina |
| `Ctrl` / `C` | Crouch. Quiet, slow |
| `F` | Torch. It lets you see; it also lets you be seen |
| `E` | Take loot · hide in / step out of a locker · hold to hack a terminal or revive Wren · extract |
| `G` | Throw a bolt — a loud noise somewhere you are not |
| `1` `2` `3` | Wren: follow / hold position / go make noise elsewhere |
| `Tab` | Tactical tablet: floorplan, remaining take, contact sector |
| `Esc` | Pause |

On coarse-pointer devices a touch layer appears: the left half of the screen is
a virtual stick, the right half is look, and the action buttons sit bottom-right.

### How it is built

React shell, three.js renderer, and **no binary assets** — every surface
texture, normal map, character, light fixture and sound is generated at
runtime. The simulation (AI, pathing, light, stealth, scoring) is renderer-
agnostic: it emits a scene description every frame and either renderer draws it.

```
src/games/noctambule/
  NoctambuleGame.jsx  React shell: title, loading, HUD, pause, results
  i18n.js             French / English; engine lines are translated at the boundary
  TabletMap.jsx       the in-fiction floorplan
  noctambule.css      all styling, scoped under .nct
  engine/
    game.js           simulation, input, objectives, HUD bridge
    level.js          the building as a grid — rooms, doors, obstacles, light list
    ai.js             the Warden's FSM (ceiling drop, locker search), drones, cameras
    companion.js      Wren: behaviour, orders, and her bark book
    pathfind.js       binary-heap grid A*
    score.js          end-of-run grade and per-contract best
    voice.js          speech synthesis (fr-FR / en-GB) with priorities and subtitles
    audio.js          WebAudio synthesis — oscillators and one noise buffer
    particles.js      dust, sparks and debris
    textures.js       procedural surface painter (+ sprites for the retro path)
    renderer.js       software raycaster (Retro, and the no-WebGL2 fallback)
    three/
      ThreeRenderer.js  frame orchestration, torch, fixture light pool, eye adaptation
      space.js          grid ↔ metres, per-zone ceiling heights
      world.js          the building as geometry: walls, lintels, trims, furniture, fixtures
      materials.js      PBR texture sets + the high-resolution light bake
      actors.js         procedural 3D rigs: the Warden, Wren, drones, cameras, lockers, loot
      atmosphere.js     dust motes in the torch, debris and sparks
      post.js           GTAO → bloom → grade → ACES → SMAA → film grain
```

#### The 3D renderer

The grid stays the single source of truth — the AI paths on it, line of sight
is traced through it, collisions resolve against it — and `three/world.js`
turns it into a building in metres (1 cell = 1.25 m): walls with skirting,
ceilings at the height each space deserves (the lobby is 6.4 m, the stairwell
8.5 m, the sub-level 2.75 m), steel lintels over every door, fluted marble
columns, a teller counter with glass to the ceiling, archive shelving full of
boxes, server racks under cable trays, ductwork and pipes overhead, and a
visible fixture for every light. Static geometry is merged per material, so
the whole building is a few dozen draw calls.

- **Light is gameplay, so the picture uses the gameplay light.** The stealth
  model reads `brightnessAt()` from a bake of the fixture list. The renderer
  re-bakes the same list, with the same falloff and line-of-sight test, at
  four texels per cell, and every material reads it as indirect irradiance
  (plus a broad sheen as indirect specular, so marble picks up a lit room).
  Where it looks dark, you are hard to see; where it looks bright, you are not.
- The four nearest fixtures also get real-time point lights from a fixed pool
  (no shader recompiles), faded in and out by distance, for highlights and shape.
- **The torch is a shadow-casting spotlight** held in the right hand, so the
  Warden throws a long shadow down the corridor when you catch it.
- **Eye adaptation** is driven by the same bake at the player's position:
  quick to stop down in the lobby, slow to open up in the dark.
- **Characters are procedural rigs**, animated from the simulation — gait
  phase from distance travelled, lean from speed, head tracking from what the
  AI attends to. The Warden's greatcoat is a deforming surface whose hem is cut
  into strips; it trails, flares on the ceiling drop and pools when it lands.
  The lens slit is emissive and carries its own light.
- Post: GTAO, bloom, a grade pass (rotational motion blur, chromatic aberration
  and cold desaturation that rise with dread, heartbeat vignette, strobe
  white-out, locker slats, screen-space torch haze), ACES, SMAA, film grain and
  dither. Quality presets scale resolution, shadow map size, GTAO and SMAA, and
  the adaptive governor still steps detail down on a slow GPU.

**Retro** is the original software raycaster, kept as a deliberate look and as
the automatic fallback when WebGL2 is unavailable.

#### Language

French by default, English if the browser asks for it, switchable on the
title screen and in the pause menu. Wren speaks through the browser's speech
synthesis in the chosen language; subtitles-only is always available.

In development, `window.__NCT__` exposes the running `Game` instance for
poking at from the console.

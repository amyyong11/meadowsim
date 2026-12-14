# Meadow

A dreamy alpine-meadow world at dusk (pink peaks, a mirror lake, lupines) where you play as a 3D `.glb` character who can walk, gallop, jump and fly.

```bash
npm install
npm run dev
```

## Controls
| | Keyboard / mouse | Gamepad | On-screen pad |
|---|---|---|---|
| Move | WASD / arrows | Left stick / D-pad | Joystick (bottom right) |
| Look | Drag, wheel = zoom | Right stick | Drag the world |
| Jump · fly up | Space | A | Jump / Up |
| Take off · land | F, or jump twice | X / Y | Fly / Land |
| Fly down | C / Q | B / LT | Down |
| Gallop · boost | Shift | RT / RB / L3 | Run (toggle) |

H toggles the help card.

## Characters
- The default character is `public/models/character.glb`, currently the chibi white pegasus pony.
- **Load character** (or drag-and-drop a `.glb`) swaps characters at any time. The upload is remembered across reloads; *Settings → Use default sprite* clears it.
- Models are auto-scaled. Animation clips are auto-matched to idle/walk/run/jump/fall/fly and can be remapped in Settings.
- Models without clips get procedural animation. Meshes named `*wing*` flap on a hinge, `*tail*` meshes sway, and the body gallops and hovers.

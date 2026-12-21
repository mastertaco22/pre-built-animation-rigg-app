# Creature Animation Studio

Rig and animate a 3D creature in your browser, then export one `.glb` file that
works in **Godot 4**. It runs on your own computer with no cloud services,
accounts or paid APIs.

The workflow:

1. **Import** a model (GLB/GLTF recommended; FBX and OBJ also work), or pick a sample.
2. **Place markers**: drag a few colored dots onto the snout, shoulders, knees, feet, tail and so on. Most are placed for you.
3. **Generate rig**: the app builds a skeleton from the markers and computes skin weights automatically.
4. **Animate & export**: choose animations, preview and tweak them, then click **Export GLB**.

![workflow: import, markers, rig, animate](docs/screenshot.png)

---

## Install and run (Windows 11)

1. Install **Node.js 22 LTS or newer** from https://nodejs.org (use the default options).
2. Download this project (green **Code** button → *Download ZIP*, then unzip it), or clone it with Git.
3. Open the project folder, click the address bar, type `cmd` and press Enter. A terminal opens in that folder.
4. Install the dependencies (needed once):

   ```bash
   npm install
   ```

5. Start the studio:

   ```bash
   npm start
   ```

   Your browser opens at http://127.0.0.1:5173. If it doesn't, open that address yourself.
   Keep the terminal open while you work, and press `Ctrl+C` in it to stop the studio.

The same commands work on macOS and Linux. A recent Chrome, Edge or Firefox with WebGL2 is required.

### Production build (optional)

```bash
npm run build
```

`dist/` then holds a static site. Serve it with `npm run preview` or any static web server.

---

## Using the studio

| Step | What you do |
|---|---|
| **1 Import** | Drop a file on the viewport or click *Choose files*. With a `.gltf`, also select its `.bin` and texture files; with an `.obj`, its `.mtl` and textures. Check that the blue arrow points where the creature faces; if not, use the *Turn* buttons. The model is scaled and centred for you. |
| **2 Markers** | Drag each dot to the right spot. With *Symmetry* on, the matching left/right marker follows. With *Snap to mesh* on, dots stay inside the body. The checklist shows which markers you have confirmed. |
| **3 Rig & skin** | Click **Generate rig**. Turn on *Show weights* and click a bone to see what it moves (red = fully, blue = not at all). If a region moves with the wrong bone, use *Paint mode* (add / remove / smooth). |
| **4 Animate & export** | Click an animation to preview it. Tick the ones you want in the file. Per clip you can rename it and change its speed, intensity and looping, then save the settings as a preset. Click **Export GLB**. |

Shortcuts: `Ctrl+Z` / `Ctrl+Y` undo/redo, `Space` play/pause, `F` frame the creature.

### Animation library (quadruped)

Core: **Idle, Walk, Attack, Hurt, Faint**.
Also: Idle_Breathe, Idle_Look, Idle_Tail, Idle_Fidget, Run, Jump, Land, Turn_Left, Turn_Right,
Bite, Claw_Swipe, Charge, Special_Attack, Victory, Sleep, Wake_Up.

The animations are procedural templates, not fixed keyframes. They are generated from your
creature's skeleton: leg length, body length, hip height and the direction each joint bends.
A short-legged dog and a tall horse therefore get strides that fit their bodies.

### Using the export in Godot 4

1. Copy the `.glb` into your Godot project folder.
2. Drag it into a scene, or double-click it → *New Inherited Scene*.
3. The `AnimationPlayer` holds every clip: `$AnimationPlayer.play("Walk")`.

Looping clips are saved as `Idle-loop`, `Walk-loop` and so on. Godot's importer removes the `-loop` suffix and turns
looping on, so in Godot the clips are named `Idle`, `Walk`, `Run`, `Attack`, `Hurt`, `Faint`.
To keep plain names in the file, choose *Plain names* next to the Export button, then set looping in Godot's import dock.

Before the download starts, every export is read back and checked: one skin, all joints, weights that sum to 1,
and every clip present with keyframes. If a check fails, no file is downloaded and the
error is shown.

---

## Tests

```bash
npm test             # unit/pipeline tests: rig → skin → 21 clips → GLB → Khronos glTF validator
npm run typecheck    # TypeScript
npm run test:e2e     # drives the real app in Chromium: import, drag, undo, rig, play, export, validate
npm run test:godot   # loads exported files in a real Godot 4 engine (headless)
```

* `test:e2e` needs Playwright: `npm i -D playwright` and then `npx playwright install chromium`.
* `test:godot` needs a Godot 4.x executable. Set `GODOT_BIN` to its path (on Windows use the
  `_console.exe` build: `set GODOT_BIN=C:\Godot\Godot_v4.4-stable_win64_console.exe`). It checks every
  `.glb` in `test-output/` (written by `npm test`) twice. First it loads the file at runtime with `GLTFDocument`.
  Then it loads it through the editor importer: one `Skeleton3D`, skinned mesh, one `AnimationPlayer`,
  each clip with real bone motion, and the correct loop mode.

Last verified with Godot **4.7 stable** (headless, Linux). The sample fox passed both checks with all 21 clips.

---

## What works now, and limitations

**Working:** import of GLB/GLTF/FBX/OBJ; the full quadruped workflow; automatic bone-heat skinning
in a background worker; weight view and paint brush; undo/redo; symmetry; 21 procedural
animations with speed, intensity and loop settings; presets; validated GLB export for Godot 4.

**Not done yet / limitations (honest list):**

* Only the **Quadruped** body type is available. Humanoid, Biped creature, Dragon, Bird, Serpent,
  Insect, Spider, Fish and Blob are the next phase. Their buttons show "coming soon" and don't pretend to work.
* There is no saving and reopening of projects, no batch import or batch export yet (planned for phase 8).
  Your animation presets are saved in the browser.
* **Existing rigs are replaced.** If a model already has a skeleton, the mesh is frozen in its bind
  pose and a new rig is built. Existing animations in the file are not kept.
* **Morph targets / blend shapes** are removed from the export.
* Automatic weights need a reasonably clean mesh. Separate loose parts (eyes, armor pieces) get weights from the nearest
  bone. Very thin or intersecting parts may need a few brush strokes.
* Animations are procedural and stay on the spot (no root motion). Move the creature in your game code.
* FBX files from some tools import with odd scale or orientation. Use the Turn and Scale controls, or convert to GLB in Blender.
* Very large meshes (over about 150k vertices) work but skinning can take a while. A decimated copy is recommended for games.

---

## Project structure

```
src/core/import     model loading (GLB/GLTF/FBX/OBJ) and clean-up
src/core/rig        body templates (markers + bones), rig builder, marker suggestions
src/core/skin       bone-heat automatic weights (Web Worker), weight brush
src/core/anim       rig analysis, pose/curve helpers, clip builder, animation templates
src/core/export     GLB writer/reader, export + validation report
src/viewer          Three.js viewport (markers, bones, weights, playback)
src/state           app state (zustand) and controller
src/ui              React panels
tests/unit          pipeline tests (Vitest + Khronos glTF validator)
tests/e2e           browser end-to-end test
tools/godot         headless Godot 4 verification project + runner
```

Credits and licenses for the sample models and libraries: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

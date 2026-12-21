# Creature Animation Studio

Rig and animate a 3D creature in your browser, then export one `.glb` file that
works in **Godot 4**. It runs on your own computer with no cloud services,
accounts or paid APIs. Ten body types are included: quadruped, humanoid, biped creature, dragon,
bird, serpent, insect, spider, fish and blob.

The workflow:

1. **Import** a model (GLB/GLTF recommended; FBX and OBJ also work), or pick a sample.
2. **Place markers**: drag a few colored dots onto the snout, shoulders, knees, feet, tail and so on. Most are placed for you.
3. **Generate rig**: the app builds a skeleton from the markers and computes skin weights automatically.
4. **Animate & export**: choose animations, preview and tweak them, then click **Export GLB**.

![workflow: import, markers, rig, animate](docs/screenshot.png)

---

## Desktop app for Windows (easiest)

Download it from the repository's **Releases** page, under **Desktop app (latest)**:

* `CreatureAnimationStudio-Setup-<version>.exe` is an installer. It adds Start menu and desktop shortcuts.
* `CreatureAnimationStudio-<version>-portable.exe` needs no install. Just double-click it.

The app runs fully offline. The files are not code-signed, so Windows SmartScreen may say
"Windows protected your PC": click **More info** → **Run anyway**. Saving and exporting opens the
normal Windows *Save as* dialog.

A GitHub Actions workflow (`.github/workflows/desktop-windows.yml`) builds these files on Windows on every push.
To build them yourself on Windows, follow the steps below, then run `npm run dist:win`. The files appear in `release/`.
`npm run desktop` builds and opens the desktop app without packaging it.

## Run from source (Windows 11)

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

### Body types

| Body type | Markers | Sample | Notes |
|---|---|---|---|
| Quadruped | 19 | Fox, Dog, Cat, Horse | Four legs, neck, tail. |
| Humanoid | 19 | Human | T-pose or A-pose. Arms modelled sideways are lowered to hang beside the body in every animation. |
| Biped creature | 21 | Kaiju | Two legs, arms and a tail (dinosaurs, lizard-folk). |
| Dragon | 27 | Dragon | Quadruped plus two 3-segment wings; long neck and tail. |
| Bird | 21 | Bird | Two legs, two wings, beak, tail feathers. |
| Serpent | 7 | Snake | Markers along the body from head to tail. |
| Insect | 27 | Beetle | Six legs, antennae, abdomen. |
| Spider | 28 | Spider | Eight legs numbered front to back. |
| Fish | 9 | Shark | Side-to-side swimming tail, pectoral fins. |
| Blob | 3 | Slime | Squash & stretch instead of limbs. |

With *Symmetry* on you only place the left side, so the right-side markers follow. Every body type
gets a first guess from simple shape analysis (feet from the lowest points, hands, wing tips and
leg tips from the outermost points). Check it, and drag whatever is off.

### Animation library

Core: **Idle, Walk, Attack, Hurt, Faint**.
Also: Idle_Breathe, Idle_Look, Idle_Tail, Idle_Fidget, Run, Jump, Land, Turn_Left, Turn_Right,
Bite, Claw_Swipe, Charge, Special_Attack, Victory, Sleep, Wake_Up, plus **Fly** and **Glide** for
creatures with wings.

The animations are procedural templates, not fixed keyframes. They are generated from your
creature's skeleton: leg length, body length, hip height and the direction each joint bends.
A short-legged dog and a tall horse therefore get strides that fit their bodies. The same
template adapts to each body type:

* Walk is a four-beat walk for quadrupeds and a left/right step for bipeds.
* Insects use a tripod gait, and spiders alternate their legs.
* Serpents slither with a wave from head to tail, and fish sweep their tail.
* Blobs hop with squash and stretch.

### Projects, reuse and batch work

* **Project → Save project** (Ctrl+S) downloads a `.creature` file. It holds the original model
  files, orientation, body type, markers, the rig, the skin weights (including your brush
  corrections) and the animation settings. **Project → Open project…** brings it all back. A
  `.creature` file is an ordinary ZIP: the original model is inside, in `model/`.
* **Animation presets** (right panel) save which clips are selected, their names, speeds,
  intensities and loop settings. **Marker layouts** (in *Joint markers*) save a marker placement
  and scale it onto other models of the same body type. Both are stored in your browser.
* **Several creatures at once:** drop several model files, or use **Project → Add models to
  queue…**, and they appear in the *Creature queue* at the top of the left panel.
  * **Auto-rig all** rigs every creature without a rig. It either reuses the markers of the
    creature on screen (scaled to each model) or uses the automatic suggestions.
  * Click a creature to check or fix it.
  * **Export all as ZIP** exports every rigged creature with the current animation settings and
    downloads one `creatures.zip`. Each GLB is validated before it is added.

  Auto-rigging is only as good as the marker guess, so look at each creature before you ship it.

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
npm test             # all 10 body types: rig → skin → every clip → GLB → Khronos validator; project save/open; batch
npm run typecheck    # TypeScript
npm run test:e2e     # drives the real app in Chromium: import, drag, undo, rig, play, export, save/reopen, queue + batch ZIP
npm run test:godot   # loads exported files in a real Godot 4 engine (headless)
```

* `test:e2e` needs Playwright: `npm i -D playwright` and then `npx playwright install chromium`.
* `test:godot` needs a Godot 4.x executable. Set `GODOT_BIN` to its path (on Windows use the
  `_console.exe` build: `set GODOT_BIN=C:\Godot\Godot_v4.4-stable_win64_console.exe`). It checks every
  `.glb` in `test-output/` (written by `npm test`) twice. First it loads the file at runtime with `GLTFDocument`.
  Then it loads it through the editor importer: one `Skeleton3D`, skinned mesh, one `AnimationPlayer`,
  each clip with real bone motion, and the correct loop mode.

Last verified with Godot **4.7 stable** (headless, Linux). All ten body-type sample exports passed both
checks, with every clip moving bones (21 clips each, 23 for winged creatures). So did the three
GLBs from a batch-exported `creatures.zip`.

---

## What works now, and limitations

**Working:** import of GLB/GLTF/FBX/OBJ. The full workflow works for all ten body types. Automatic
bone-heat skinning runs in a background worker. You also get project save/open, marker layouts,
and multi-model import with batch auto-rig and batch export. Plus:

* a weight view and paint brush, undo/redo and symmetry;
* 21 procedural animations (23 with wings), each with speed, intensity and loop settings;
* presets;
* validated GLB export for Godot 4.

**Not done yet / limitations (honest list):**

* Presets and marker layouts live in this browser's storage. Clearing site data removes them.
  Projects are files, so keep those.
* The creature queue is not saved as a whole. Save each creature as a project if you want to come back to it.
* **Existing rigs are replaced.** If a model already has a skeleton, the mesh is frozen in its bind
  pose and a new rig is built. Existing animations in the file are not kept.
* **Morph targets / blend shapes** are removed from the export.
* Marker suggestions are heuristics tuned on the samples. Unusual poses (a coiled snake, a spider
  with tucked legs, folded wings) need more manual dragging.
* Fish swim side to side; dolphins and whales, which swim up and down, will look like fish.
* Wings are rigged as a single chain each, so feathers and membranes bend with it.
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
src/core/project    .creature project files, headless auto-rig / export for batches
src/viewer          Three.js viewport (markers, bones, weights, playback)
src/state           app state (zustand), controller, projects/queue
src/ui              React panels
electron            desktop app shell (Electron) and icon
tests/unit          pipeline tests (Vitest + Khronos glTF validator)
tests/e2e           browser end-to-end test
tools/godot         headless Godot 4 verification project + runner
tools/samples       script that generates the original beetle and slime samples
```

Credits and licenses for the sample models and libraries: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

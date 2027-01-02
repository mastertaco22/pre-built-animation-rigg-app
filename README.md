# Creature Auto Rigger

A small desktop app that rigs 3D characters for you. Open a model and it:

1. **works out what kind of character it is**: humanoid, two-legged creature, four-legged animal,
   dragon, bird, snake, insect, spider, fish or blob;
2. **turns it to face forward**;
3. **places the joints** from the body shape and builds a skeleton;
4. **skins the mesh** to the skeleton with automatic weights;
5. lets you **save it** as **GLB**, **FBX** or **glTF**, ready for Unity, Unreal, Godot, Blender and so on.

There are no animations, just the rig. Everything runs on your own computer: no account, no uploads, no
internet needed.

It can also **make a model from one photo** (optional, Windows with an NVIDIA graphics card): see
[Create from photo](#create-from-photo).

![Creature Auto Rigger with a rigged kaiju](docs/screenshot.png)

---

## Download (Windows)

Get it from the repository's **Releases** page, under **Creature Auto Rigger (Windows, latest)**:

* `CreatureAutoRigger-Setup-<version>.exe` is an installer. It adds Start menu and desktop shortcuts.
* `CreatureAutoRigger-<version>-portable.exe` needs no install. Just double-click it.

The files are not code-signed, so Windows SmartScreen may say "Windows protected your PC". Click
**More info**, then **Run anyway**.

A GitHub Actions workflow (`.github/workflows/desktop-windows.yml`) builds both files on Windows on
every push and publishes them to that release.

## Using it

* **Open models…** (or drag files onto the window). You can open several at once; each one appears
  in the list on the left and is rigged automatically. With a `.gltf`, also select its `.bin` and texture
  files; with an `.obj`, its `.mtl` and textures. Compressed glTF/GLB files are read too: meshopt
  (`EXT_meshopt_compression`, used by glTF-Transform and many web exporters), Draco and quantized
  vertices. KTX2/Basis, WebP and AVIF textures are not: the app says so and how to re-export.
* **Check the result.** The right panel shows the detected body type ("Detected" when the evidence
  was clear, "Best guess" otherwise). *Why …?* lists what it based that on. Drag the **Test pose**
  slider to bend the skeleton and see the skinning work. **Weights** in the view toolbar shows what each
  bone moves: click a bone, red = fully, blue = not at all.
* **Fix it if needed:**
  * wrong body type → pick the right one in the list; the character is re-rigged;
  * facing the wrong way (the purple arrow should point where the character looks) → **Turn left / right / around**;
  * lying down or upside down → *Lying down or upside down?* → tip / roll / flip;
  * a joint in the wrong place → **Adjust joints**, drag the dots (left and right mirror each other), then **Apply & re-rig**.
    Each dot has its name next to it ("Left elbow", "Front-right knee"; *left* is the character's own
    left). Where names would overlap, some hide until you zoom in or point at the dot. **Names** in the view
    toolbar turns them off.
* **Pose.** For humanoids, two-legged creatures, four-legged animals and dragons, the rigger first
  reads the pose: it rigs the model once, then compares the left and right limbs and the arms with a
  T-pose. Then it **straightens** the model and rigs it again in the new pose:
  * a humanoid's arms are raised to a **T-pose** (when they are arms that hang free of the body);
  * a model that is **not symmetric** (one leg forward, one arm lower) has its left and right limbs
    turned to meet in the middle, the body is turned straight up, and the feet are put back on the floor.
    This is kept only if the model really becomes more symmetric.

  The **Pose** section says what was done, or why the model was kept as it is (it was already
  symmetric, the arms are pressed into the body, the left and right limbs don't look like a pair, or
  bending would tear the model). **Use the original pose** rigs the model as it came. The saved file is
  the straightened model. On a model that is already symmetric, the left and right joints are also
  mirrored onto each other, so the rig comes out symmetric.
* **Save.** Pick a file format and click **Save as …** to get the normal Windows *Save as*
  dialog. **Save all to folder…** saves every rigged character into a folder you choose. After saving,
  *Show in folder* opens Explorer at the file.

| Format | What you get | Good for |
|---|---|---|
| GLB | One file: mesh, textures, skeleton, skin | Godot, Blender, three.js, Unity (with glTFast) |
| FBX | Binary FBX 7.4 with textures embedded | Unity, Unreal, Blender, Maya |
| glTF (ZIP) | `.gltf` + `.bin` + texture images | Tools that want separate files |

**Bone names:** humanoids can be saved with **Mixamo** bone names (`mixamorig:Hips`,
`mixamorig:LeftArm`, …), so Mixamo-style animation retargeting picks them up. Other characters
use descriptive names (`hips`, `leg_l_upper`, `tail_3`, …).

Files are in meters, Y up, with the character facing +Z and standing on the floor at the origin.
Models made in centimeters (common for FBX) are converted to meters.

### Body types

| Body type | Skeleton | Sample |
|---|---|---|
| Humanoid | hips, spine, chest, neck, head, shoulders, arms, hands, legs, feet, toes | human |
| Biped creature | like humanoid plus a tail | kaiju |
| Quadruped | four legs, neck, head, jaw, ears, tail | fox, horse |
| Dragon | quadruped plus two wings | dragon |
| Bird | two legs, two wings, tail | bird |
| Serpent | a long spine chain | snake |
| Insect | six legs, antennae, abdomen | beetle |
| Spider | eight legs | spider |
| Fish | spine, tail, fins | shark |
| Blob | a few body bones | slime |

## View models

The **View models** tab opens files just to look at them: GLB, glTF, FBX or OBJ, by button or by dragging
them onto the window. Drag turns the model, the wheel zooms, the right button moves it. The toolbar has fixed
views, a slow spin, a plain grey view without textures, the wireframe, and the skeleton if the file has one;
the corner lists triangles, vertices, textures, bones and size. The files on your disk are never changed;
**Rig this model** sends the open one to the rigger. Animations in a file are counted but not played.

## Edit a model

**Edit model** (on the Create tab's result card, and in *View models*) fixes small things without making the
model again. The right mouse button turns the view while a tool is active.

* **Remove a part:** *Circle a part* selects the part nearest to you inside the line, through to its back, but not
  what stands behind it; *Brush a part* adds or, with *Take away*, removes from the selection. **Remove selected
  part** cuts it off and closes the hole with a patch that carries on the curve of the body, in the colours
  around the hole. The patch has no fine pattern (scales, fur); paint or copy some over it if you need it.
* **Fix the texture**, painting straight onto the model: **Paint** a colour (Alt+click picks one), **Copy other
  side** (a bad eye becomes the mirror image of the good one), **Copy a spot** (Alt+click the place to copy),
  **From picture** (put a circle around an eye in the photo, click where it goes on the model), and **Soften**.
* Undo and redo cover everything. **Keep changes** puts the edited model on the result card, or in the viewer as
  a copy to save as GLB. In a rigged model the skeleton, weights and animations stay (also the bones of a
  removed leg).

The editor cannot add new parts or reshape the body. Painting needs a model with a texture, and on models whose
parts share spots of one texture (small colour palettes) paint shows in every place that shares them; the
editor warns about that.

## Create from photo

The **Create from photo** tab turns one picture into a textured, low-poly 3D model, which you can then
rig with one click or save as a GLB. It runs **Tencent Hunyuan3D 2.0** on your own graphics card:

1. the picture is prepared (`engine/photo_prep.py`); "What the model sees" shows the result:
   - the background is removed (rembg). On a plain background (a render or drawing on white), parts
     rembg drops but that are clearly colourful, such as flames and glows, are added back by colour;
     rembg's cut stays the base, so a white crest touching a white background is not cut away, and
     grey ground shadows are not added;
   - **Remove stray objects** (option): pieces not attached to the subject (part of another picture
     at the edge, specks) are removed; separate parts at least 8 % of the subject's size stay;
   - **Sharpen small pictures** (option): if the subject is under 512 px, it is made 4 times bigger
     with **Real-ESRGAN** (x4plus anime 6B; 18 MB, downloaded once). The models see a 512 px picture,
     so a 150 px screenshot otherwise reaches them as a blur. It sharpens edges and flat colours; it
     cannot invent detail that is not in the picture;
   - checks, shown as notes: subject cut off at the picture's edge, blurry picture;
   - **Touch up…** opens a brush on the prepared picture: *Erase* paints out what should not be on
     the model (an extra leg, a second flame, a piece of another picture), *Fill* paints over a spot
     with the colours around it (where a removed leg crossed the body; a pull-push fill from the
     subject's own pixels, never the background), *Restore* paints the original back, with undo. The
     models (shape and the photo bake) use the touched-up picture.
     The app does **not** judge anatomy or perspective by itself (an extra leg, a body seen from two
     angles at once): that needs a large image-understanding and image-editing model, which does not
     fit next to Hunyuan3D on an 8 GB card and would guess; the brush is the honest tool for it. (An
     animal pose model that fits, ViTPose+ with the AP-10K animal skeleton, was tried on a cartoon
     dragon: it put the tail on the mouth and the paws mid-body, so it is not used.)
2. **Hunyuan3D-DiT-v2-mini-Turbo** builds the shape (with FlashVDM for fast surface extraction);
3. loose bits are removed and the mesh is reduced to the triangle count you chose (*Low poly* = 3,400,
   about what Meshy's low-poly models have);
4. **Hunyuan3D-Paint-v2-0-Turbo** unwraps UVs, removes lighting from the photo and paints six views of
   the model;
5. the app bakes those views into a 2048 × 2048 (or 1024) texture together with **your photo itself**
   (`engine/photo_bake.py`). Tencent's own bake uses only the six painted views, which are 512 × 512 and
   drawn from a washed-out, light-removed copy of the photo, so the front loses detail (eyes, markings)
   and colours drift (pink spikes turn purple). The shape model turns the subject to face forward, so
   the app first finds the camera your photo was taken from (it compares the photo's outline with the
   model seen from every 10° around and from -10° to 30° up, then refines, together with the photo's
   perspective: a creature drawn with a big near foot and a small far one does not fit a flat view). It then lines the photo up,
   corrects small local offsets with optical flow, projects it onto the surfaces that face that camera,
   and colour-matches the painted parts the photo does not show (one colour transform, then per-colour
   corrections, so purple spikes turn pink without changing a green body). Where the photo disagrees
   with the colour-matched model (the shape differs there), the model's own colours are kept. How much
   is used depends on the best outline overlap: 70 % or more, everything; 60–70 %, the colour match
   only; below 60 %, Tencent's bake. A creature looks almost the same in outline from the front-left
   and the back-left, so the camera is chosen by colours as well; if no view looks like the photo,
   the colours disagree, or the photo agrees with the model on less than 70 %, the photo is not used
   at all (a photo placed on the wrong side would repaint the whole model). The result card says what
   happened, and `engine.log` records the camera, overlap and colour error. The option "Match texture
   to photo" turns all of this off.
6. **Both sides the same (clone the best side)** (option, on by default): in a three-quarter photo the far
   eye is squeezed or cut off, and Hunyuan3D guesses it. Creatures are left-right symmetric, so the app
   turns the model to face forward, turns a head that looks aside to the front, swings a tail that curls to
   one side into the middle, cuts the model down its middle and replaces the side the photo shows worst by
   the mirror image of the other: shape, eyes and markings (`src/core/pose/cloneSide.ts`). The creature
   keeps its natural stance (its limbs are not bent first, which could tear them). Nothing here knows
   particular creatures: several facings and cuts are tried, and each clone is compared with the uncut model
   (`src/core/pose/checkClone.ts`). A part that got lost, doubled or left hanging in the air counts against
   it, and the cleanest is used. If even that one is too damaged, the model stays as it was made, and
   "Pose" says so. Both sides use the same place in the texture, so painting an eye in the editor changes
   both. On the result card you can clone the other side instead, or keep both as made (for a creature that
   holds something in one hand, or whose sides should differ). Before that, the engine gives the parts the
   photo does not show the colours of their mirror image, where the model is symmetric
   (`engine/photo_bake.py`).
7. **Clean colours** (option, on by default): the parts painted by Hunyuan3D are flattened with an
   edge-preserving filter (OpenCV mean shift and bilateral), so blotches from blending views become
   clean colour regions while edges, eyes and highlights stay sharp. Parts painted from your photo keep
   its drawing (scales, fur, facets). Where the photo does not reach (the back), its fine drawing is
   continued: pieces of it with the same colours are laid over the plain parts (image quilting,
   `engine/photo_detail.py`). Without the photo, colours are also made 25 % more saturated.
   Turn it off for the raw bake. Before that, the six 512-pixel generated views are enlarged with the
   same upscaler as small photos (Real-ESRGAN) instead of being stretched.

**Side and back pictures (optional).** Under the photo, *More views* takes up to three more pictures of the
same creature: from the side looking left, from behind, and from the side looking right. One works; a side picture helps
most, because without one the side is a guess.

* The shape is then built from all pictures together by **Hunyuan3D-2mv-Turbo**, Tencent's model for
  several views, instead of the single-photo model. It is a separate download (about 5 GB, once), offered
  when you add the first extra picture.
* With a back picture, the model can build the same two legs twice, at the front and at the back. The app
  counts the pairs of legs. With a side picture, a pair that stands where that picture shows nothing is
  wrong, and the shape is built again from the front and the sides (the missing side is the other one,
  mirrored); the back picture is then only painted on. Without one, the shape is compared with one made
  from the front photo alone, and built again without the repeated pair (`engine/double_legs.py`). The
  result card says so. Only legs are checked. Without a side picture, a four-legged creature whose hind
  legs the front photo hides completely can lose them: add a side picture then.
* With one side picture and "Both sides the same", that picture is painted on both sides, mirrored.
* The texture model is shown all the pictures as well, so the parts between them follow them, and the
  pictures' colours are carried over to the generated parts of the same colour beside them.
* Each extra picture is lined up with the model and painted on where it sees the surface best
  (`photo_bake.add_views`). The front photo keeps its own part and sets the brightness.
  A picture whose outline matches the model by less than 70 % is not painted on; the result card says
  which ones were.
* With "Both sides the same" on, the side that has its own picture is the one that is cloned.
* Use the same creature in the same pose in every picture, each taken straight from that side. Pictures
  that contradict each other (a raised wing in one, a folded one in the other) give a muddled shape. A
  sheet with several views in one picture must be cut into separate pictures first.

**Tips for good results:** one subject, seen whole, from the front or at a slight angle, sharp and evenly
lit; a plain background helps the cut-out. If the result has a defect, try another *Variation* number.

**Honest limits:**

* The texture is finished in steps: the colours are cleaned of speckle, and last, the seams of
  the texture are levelled, so both sides of each seam have the same colour (on a test model the typical
  colour jump across a seam went from 10.7 to 4.6).
* The front of the texture comes from your photo, including any lighting and shadows in it (a photo
  with flat, even light gives the cleanest texture). The back and underside are invented by the paint
  model and can be blurrier or different from what you expect; they are colour-matched to the photo, and
  its scales, lines and facets are continued over them, but nothing knows what is really there: a large
  feature (an armour plate, a crystal) that the photo does not show will not appear. A back or side
  picture (*More views*) solves this.
* Cloning is checked by surface only, for any creature. A very lopsided one (one huge arm, a rider, a
  wing on one side) loses that difference, or comes out uncloned; "Keep both as made" keeps it.
* A tail curled in a spiral is not the same left and right: cloning closes it to a ring. "Keep both as made"
  keeps the curl.
* Thin parts (fingers, straps, antennae) can merge or break.
* Hunyuan3D 2.0 is a step behind the newest commercial generators (and behind Hunyuan3D 2.1/3.0,
  which need 16–24 GB or more of graphics memory, or run only in Tencent's cloud). Expect results close to,
  but not always as clean as, Meshy's.
* The app's CI has no NVIDIA GPU: it checks the installer and the CPU parts on Windows on every
  build, but the GPU generation itself was tested on the developer side only on CPU.

**License.** Hunyuan3D 2.0 is made by Tencent and licensed under the
[Tencent Hunyuan 3D 2.0 Community License](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/LICENSE).
It **does not apply in the European Union, the United Kingdom or South Korea**, and services with more
than 1 million monthly active users need a license from Tencent. The app does not ship the models or
Tencent's code: they are downloaded from Tencent's own repositories when you install, and you accept the
license yourself in the app.

## How the detection works (and its limits)

The detection and joint placement are rule-based, not machine learning. The app traces a **curve
skeleton** through the inside of the model (`src/core/rig/curveSkeleton.ts`): it fills the model with
small cubes, measures how deep inside each one is, and follows the middle of every limb from its tip back
to the thickest part of the body (the TEASAR method). That gives one line per leg, arm, tail, head and
horn, whatever the pose.

* **Legs** are lines that end on the floor *and* climb up from it. A tail, a belly or a fish's fin can
  touch the floor too, but runs along it. Short legs pressed together (a mushroom, a chibi character) are
  split at the middle of where the model touches the floor. Slicing the model near the floor and
  counting columns is kept as a second opinion, and decides for insects and spiders, whose legs splay out.
* **Hips** are where the two traced legs come together (the crotch), and a four-legged animal's shoulders
  are where its front legs do. **Arms** are long branches leaving the trunk between the hips and the head.
  A hanging arm traced from inside the chest runs sideways over the shoulder first and then down, so a
  short sideways run before a long drop is read as the shoulder, not an upper arm.
* A **hat brim, mushroom cap or skirt** traces as a ring of branches at one height pointing every way,
  front and back included. Arms never do that, so rings are skipped. With no arms traced, the arms are
  put hanging at the sides of the torso, below the neck and under a cap or hat if there is one (a top part
  much wider than the body below it).
* **Which end is the head:** for four-legged animals and dragons, the head is the thickest thing held up
  at either end (the skull is a big ball). A tail, crest or flame can be held higher, but it is thin. For
  others: toes point forward, an insect's abdomen is bigger than its head, a fish is wider at the head.
* **Ears, leaves and horns are not arms.** The neck is the highest place where the trunk gets thin under
  a much thicker head. Branches that leave the trunk above it grow from the head, so they are not taken
  for arms. This also works for big-headed (chibi) characters, whose neck is low.
* **The photo:** a model made with *Create from photo* is handed to the rigger with the direction the
  photo was taken from. The photo shows the creature's face, so the rigger never leaves it facing away
  from that camera. A side-on photo can't tell front from back, so there the shape decides.

It recognises all 13 bundled samples correctly from any of the four starting directions, and the
automated tests check that. Unusual models can still be misread: a sitting animal, a character holding a large prop, a
snake coiled up, a creature in an odd pose. The app always shows what it decided, and you can change
the type, the facing and the joints.

Other honest limits:

* The model must already stand upright (Y up) for automatic facing. If it is lying down, use the tip and roll buttons.
* An existing skeleton in the file is replaced, and any animations in the file are not kept.
* Morph targets / blend shapes are not exported.
* Automatic weights need a reasonably clean mesh. Separate loose parts (eyes, armor pieces) follow
  the nearest bone. There is no weight paint brush.
* No finger bones: hands are one bone each. Wings are one chain each.
* Humanoid arms are traced in T-pose, A-pose and hanging at the sides. Arms that hold something (a lute,
  a sword across the chest) or are pressed into the body may be missed or rough; check them with
  **Adjust joints**.
* The rigger does not look for eyes or a face in the photo: reliably finding a cartoon creature's face
  would need an image-understanding model. Only the photo's camera direction is used.
* Very large meshes (over about 150k vertices) work, but skinning takes longer.
* **Pose straightening** reads the pose from the 3D model. A model made from a photo is made in the
  photo's pose, so that pose is what gets straightened. It bends the model with its first rig (dual-quaternion
  skinning), so it is only as good as that rig. When the rig looks wrong (the left and right limbs point very
  different ways) or bending would stretch the mesh too much, the model is kept as it is, and the panel says why.
  For big meshes (over 20,000 vertices) the pose is read with quicker weights computed on a simplified
  copy, so it adds seconds rather than minutes; the final rig is always skinned on the full mesh.
  Arms fused to the body (chibi characters) are not raised (a model made from a photo still gets matching sides). Bent elbows and knees are not straightened, and
  clothing bends with the body.

## Run from source

1. Install **Node.js 22 LTS or newer** from https://nodejs.org.
2. Download this project (green **Code** button → *Download ZIP*, then unzip it), or clone it with Git.
3. In a terminal in the project folder:

   ```bash
   npm install
   ```

4. Start the desktop app:

   ```bash
   npm run desktop
   ```

   Or run it in your browser instead (saving then becomes a download):

   ```bash
   npm start
   ```

To build the Windows installer and portable exe yourself (on Windows):

```bash
npm run dist:win
```

The files appear in `release/`.

## Tests

```bash
npm test               # detection, curve skeleton and body reading, full auto-rig of 11 samples, GLB (Khronos validator) / FBX / glTF export, Mixamo names
npm run typecheck      # TypeScript
npm run test:e2e       # drives the app in Chromium: rig, pose, weights, GLB/FBX/glTF downloads, multi-model, re-rig
npm run test:electron  # drives the packaged desktop app: native Save and Save-all write real files (run `npm run build` first)
npm run test:godot     # loads every exported GLB and FBX in a real Godot 4 engine (headless)
```

* `test:e2e` and `test:electron` need Playwright: `npm i -D playwright` and then `npx playwright install chromium`.
  On Linux without a display, run `test:electron` under `xvfb-run -a`.
* `test:godot` needs a Godot 4.x executable in `GODOT_BIN` (on Windows use the `_console.exe` build). It
  checks every `.glb`/`.fbx` in `test-output/` (written by `npm test`) twice. First it loads the file at runtime
  (`GLTFDocument` / `FBXDocument`), then through the editor importer. Each check needs one `Skeleton3D`, skinned meshes,
  weights that sum to 1, and a bone that moves when posed.
* `tools/blender/check_fbx.py` imports FBX files with Blender's own importer and checks the armature,
  vertex groups, weights and that posing moves the mesh. Run it with Blender
  (`blender --background --python tools/blender/check_fbx.py -- file.fbx`) or a Python with `pip install bpy`.

Last verified: all 24 exported GLB and FBX files passed in Godot **4.7** (runtime and editor import).
All 13 FBX files passed in Blender **5.3** (including the textured FBX saved from the app).
The app's FBX UVs match Blender's reading of the original GLB.

## Project structure

```
src/core/detect     character type + facing detection (shape analysis)
src/core/autorig    the one-click pipeline: orient → detect → place joints → rig → skin
src/core/rig        body templates (joints + bones), rig builder, curve skeleton, joint placement
src/core/pose       pose reading and straightening (T-pose, evening out left and right), symmetric shape, mirror symmetry
src/core/skin       bone-heat automatic weights (Web Worker)
src/core/edit       model editor: selecting, cutting and closing holes, painting on the surface, undo
src/core/export     GLB / glTF ZIP export with validation, binary FBX writer, Mixamo naming
src/core/import     model loading (GLB/GLTF/FBX/OBJ) and clean-up
src/viewer          Three.js viewport (skeleton, joints, weights, test pose)
src/state           app state: characters, rigging runs, saving
src/ui              React panels
electron            desktop shell: window, native save dialogs (preload + IPC), icon
tests/unit          pipeline tests (Vitest + Khronos glTF validator)
tests/e2e           browser and desktop end-to-end tests
tools/godot         headless Godot 4 verification project + runner
tools/blender       Blender FBX import check
```

Credits and licenses: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

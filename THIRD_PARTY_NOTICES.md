# Third-party notices

## Mesh2Motion — sample models (CC0 1.0)

The sample creatures in `public/samples/` (fox, horse, dog, cat, dragon, bird,
snake, spider, shark, kaiju, human) come from the Mesh2Motion project
(https://github.com/scottpetrovic/mesh2motion-app). Its 3D models, rigs and
animations are dedicated to the public domain under **CC0 1.0 Universal**:

> All 3d models, blend files, rigs, animations
>
> CC0 1.0 Universal
> By marking the work with a CC0 public domain dedication, the creator is giving
> up their copyright and allowing reusers to distribute, remix, adapt, and build
> upon the material in any medium or format, even for commercial purposes.

`public/samples/beetle.glb` and `public/samples/slime.glb` are original models made for this
project from simple shapes (`tools/samples/make-samples.mjs`), and are also released under CC0.

When a sample is opened, Creature Auto Rigger removes its original
skeleton and builds a new rig. The original Mesh2Motion animations are not used.

## Mesh2Motion — software (MIT)

No Mesh2Motion source files are copied into this project. Two ideas from it are
used here in our own code: snapping a marker to the middle of the mesh along the
view ray, and the joint-marker workflow. The Mesh2Motion software license is
reproduced here as a courtesy:

```
MIT License

Copyright (c) 2025 Scott Petrovic

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Algorithm credit

Automatic skin weights use the "bone heat" method from Ilya Baran and Jovan
Popović, *Automatic Rigging and Animation of 3D Characters*, SIGGRAPH 2007
(the method used by Pinocchio and Blender's "Automatic Weights"). This is a new
implementation written for this project.

## FBX format

The binary FBX writer (`src/core/export/fbx/`) is original code. Its layout follows the
publicly documented structure of FBX 7.4 binary files, as also written by Blender's
`io_scene_fbx` exporter. No Blender source code is copied. A few fixed values (the
file-identifier and footer bytes that every FBX file must contain) are the same constants
Blender uses, so that FBX readers accept the files.

## Draco decoder (Apache-2.0)

`public/draco/` holds the Draco mesh decoder (`draco_decoder.js`, `draco_decoder.wasm`,
`draco_wasm_wrapper.js`), copied unchanged from three.js (`examples/jsm/libs/draco/gltf`).
It decodes glTF files that use `KHR_draco_mesh_compression`.
Copyright Google LLC. Licensed under the Apache License, Version 2.0:
https://www.apache.org/licenses/LICENSE-2.0 — source: https://github.com/google/draco

## meshoptimizer decoder (MIT)

`EXT_meshopt_compression` files are decoded with `MeshoptDecoder` from three.js
(`examples/jsm/libs/meshopt_decoder.module.js`), part of meshoptimizer.
Copyright (C) 2016-2026 Arseny Kapoulkine. MIT License:
https://github.com/zeux/meshoptimizer/blob/master/LICENSE.md

## npm dependencies

The app is bundled with these libraries. Their full license texts are in
`node_modules/<package>/LICENSE` after `npm install`.

| Package | License |
|---|---|
| three (three.js, incl. GLTFLoader/GLTFExporter/FBXLoader/OBJLoader/OrbitControls) | MIT |
| three-mesh-bvh | MIT |
| react, react-dom | MIT |
| zustand | MIT |
| jszip | MIT (dual-licensed MIT / GPLv3; used under MIT) |
| Electron (desktop app only; includes Chromium and Node.js) | MIT. The packaged app ships Electron's `LICENSE.electron.txt` and Chromium's `LICENSES.chromium.html`. |

Development-only tools (not shipped in the app): Vite, Vitest, TypeScript (Apache-2.0),
@vitejs/plugin-react, jsdom, electron-builder (MIT), and the Khronos `gltf-validator` (Apache-2.0).
The optional checks use Godot (MIT) and Blender (GPL); neither is bundled.

## Create from photo (optional engine, downloaded at setup, not shipped in the app)

When the user installs the photo-to-3D engine, the app downloads the following from their original
sources into `%LOCALAPPDATA%\CreatureAutoRigger\engine`. They are not part of the app's installer.

| Component | Source | License |
|---|---|---|
| Hunyuan3D 2.0 code (`hy3dgen`) and models (Hunyuan3D-DiT-v2-mini-Turbo, ShapeVAE mini-Turbo, Hunyuan3D-Delight-v2-0, Hunyuan3D-Paint-v2-0-Turbo; for side and back pictures Hunyuan3D-DiT-v2-mv-Turbo, ShapeVAE v2-0-Turbo) | github.com/Tencent-Hunyuan/Hunyuan3D-2, huggingface.co/tencent | Tencent Hunyuan 3D 2.0 Community License Agreement. Not licensed for use in the European Union, the United Kingdom and South Korea. |
| uv | github.com/astral-sh/uv | MIT or Apache-2.0 |
| CPython 3.11 (python-build-standalone) | via uv | PSF License |
| PyTorch, torchvision | download.pytorch.org | BSD-3-Clause (the CUDA build includes NVIDIA CUDA runtime libraries under the NVIDIA CUDA EULA) |
| diffusers, transformers, accelerate, huggingface_hub, safetensors | PyPI | Apache-2.0 |
| rembg | PyPI | MIT (its U²-Net model: Apache-2.0) |
| trimesh, xatlas (python bindings; xatlas itself MIT), pygltflib, einops, omegaconf, numpy, opencv-python-headless, onnxruntime, pybind11, tqdm | PyPI | MIT / BSD / Apache-2.0 |
| pymeshlab | PyPI | GPL-3.0 |
| Real-ESRGAN weights `RealESRGAN_x4plus_anime_6B.pth` (downloaded on first use of "Sharpen small pictures", checked against its SHA-256) | github.com/xinntao/Real-ESRGAN releases | BSD-3-Clause, Copyright (c) 2021, Xintao Wang. The network (RRDBNet) is re-implemented in `engine/photo_prep.py` after Real-ESRGAN / BasicSR (BSD-3-Clause / Apache-2.0). |

`engine/requirements.lock.txt` lists every package and version.

### Shipped in the app installer

`resources/engine/native/` holds two files compiled by this project's CI from Hunyuan3D-2's source
(pinned commit in `engine/versions.json`): the `custom_rasterizer` wheel and the `mesh_processor`
module. They are Tencent's code, under the Tencent Hunyuan 3D 2.0 Community License, and are only used
after the user accepts that license in the app. The engine's own scripts (`engine/*.py`) are part of
this project.

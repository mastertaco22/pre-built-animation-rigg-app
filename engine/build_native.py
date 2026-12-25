"""
Builds the two native parts of Hunyuan3D 2.0's texture pipeline, so the app's users do not
need Visual Studio or the CUDA toolkit:

  * custom_rasterizer  - CUDA + C++ rasterizer (a wheel, built against the pinned torch/CUDA)
  * mesh_processor     - small C++ helper (pybind11), copied into the Hunyuan3D source at install

Run on Windows in CI (see .github/workflows/desktop-windows.yml) with the pinned torch installed
and the CUDA toolkit + MSVC on PATH:

    python engine/build_native.py --src <Hunyuan3D-2 checkout> --out engine-native

Writes <out>/custom_rasterizer-*.whl, <out>/mesh_processor.*.pyd|so and <out>/native.json.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys


def run(cmd, cwd=None, env=None):
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=cwd, env=env, check=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="Hunyuan3D-2 source checkout at the pinned commit")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    import torch

    here = os.path.dirname(os.path.abspath(__file__))
    versions = json.load(open(os.path.join(here, "versions.json")))
    if not torch.__version__.startswith(versions["torch"]):
        print(f"torch {torch.__version__} does not match the pinned {versions['torch']}", file=sys.stderr)
        return 1
    if torch.version.cuda is None:
        print("A CUDA build of torch is needed to build the rasterizer.", file=sys.stderr)
        return 1

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    env = dict(os.environ)
    env.setdefault("TORCH_CUDA_ARCH_LIST", versions["cudaArchList"])
    env.setdefault("DISTUTILS_USE_SDK", "1")
    env.setdefault("MAX_JOBS", "2")

    texgen = os.path.join(args.src, "hy3dgen", "texgen")
    run([sys.executable, "-m", "pip", "wheel", "--no-build-isolation", "--no-deps", "-w", out, "."],
        cwd=os.path.join(texgen, "custom_rasterizer"), env=env)

    dr = os.path.join(texgen, "differentiable_renderer")
    run([sys.executable, "setup.py", "build_ext", "--inplace"], cwd=dr, env=env)
    built = [p for p in glob.glob(os.path.join(dr, "mesh_processor*")) if p.endswith((".pyd", ".so"))]
    if len(built) != 1:
        print(f"mesh_processor build output not found: {built}", file=sys.stderr)
        return 1
    shutil.copy2(built[0], out)

    wheels = [os.path.basename(p) for p in glob.glob(os.path.join(out, "custom_rasterizer-*.whl"))]
    info = {
        "torch": torch.__version__,
        "cuda": torch.version.cuda,
        "archList": env["TORCH_CUDA_ARCH_LIST"],
        "hunyuan3dCommit": versions["hunyuan3d"]["commit"],
        "python": f"{sys.version_info.major}.{sys.version_info.minor}",
        "rasterizerWheel": wheels[0] if wheels else None,
        "meshProcessor": os.path.basename(built[0]),
    }
    json.dump(info, open(os.path.join(out, "native.json"), "w"), indent=2)
    print(json.dumps(info, indent=2))
    return 0 if wheels else 1


if __name__ == "__main__":
    sys.exit(main())

"""Imports FBX files with Blender's own FBX importer and checks the rig.

Run with a Python that has the `bpy` module (pip install bpy) or with Blender itself:
    python tools/blender/check_fbx.py file1.fbx [file2.fbx ...]
    blender --background --python tools/blender/check_fbx.py -- file1.fbx

For each file: one armature, skinned mesh(es) with an Armature modifier, a vertex group per
deforming bone, every vertex weighted, and posing a bone actually moves vertices.
"""
import sys
import bpy
from mathutils import Euler

files = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
failures = 0


def fail(msg):
    global failures
    failures += 1
    print('FAIL:', msg)


for path in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    print('===', path)
    res = bpy.ops.import_scene.fbx(filepath=path)
    if 'FINISHED' not in res:
        fail(f'import failed: {res}')
        continue
    arms = [o for o in bpy.data.objects if o.type == 'ARMATURE']
    meshes = [o for o in bpy.data.objects if o.type == 'MESH']
    print('ARMATURES', len(arms), 'MESHES', len(meshes))
    if len(arms) != 1:
        fail('expected one armature')
        continue
    arm = arms[0]
    print('BONES', len(arm.data.bones), [b.name for b in arm.data.bones][:8])
    for m in meshes:
        mods = [md for md in m.modifiers if md.type == 'ARMATURE']
        if not mods or mods[0].object != arm:
            fail(f'mesh {m.name} is not deformed by the armature')
            continue
        groups = {g.index: g.name for g in m.vertex_groups}
        unweighted = 0
        for v in m.data.vertices:
            total = sum(g.weight for g in v.groups if groups.get(g.group) in arm.data.bones)
            if total < 0.99:
                unweighted += 1
        print(f'MESH {m.name}: {len(m.data.vertices)} verts, {len(groups)} groups, {unweighted} not fully weighted, materials {[s.material.name if s.material else None for s in m.material_slots]}')
        if unweighted > 0:
            fail(f'{m.name}: {unweighted} vertices without full weight')
        imgs = [n.image.name for s in m.material_slots if s.material and s.material.node_tree for n in s.material.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image]
        print('TEXTURES', imgs)
    # Pose test: rotate one deforming bone and check that the mesh moves.
    dg = bpy.context.evaluated_depsgraph_get()
    m = meshes[0]
    before = [v.co.copy() for v in m.evaluated_get(dg).data.vertices]
    pb = next((p for p in arm.pose.bones if p.name in m.vertex_groups), None)
    if pb is None:
        fail('no posable bone with weights')
        continue
    pb.rotation_mode = 'XYZ'
    pb.rotation_euler = Euler((0.6, 0.0, 0.3))
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    after = [v.co.copy() for v in m.evaluated_get(dg).data.vertices]
    moved = sum(1 for a, b in zip(before, after) if (a - b).length > 1e-4)
    print(f'POSE: rotating {pb.name} moved {moved} vertices')
    if moved == 0:
        fail('posing a bone does not move the mesh')
    dims = arm.dimensions
    print('ARMATURE DIMS', tuple(round(x, 3) for x in dims), 'MESH DIMS', tuple(round(x, 3) for x in m.dimensions))

print('RESULT:', 'PASS' if failures == 0 else f'FAIL ({failures})')
sys.exit(0 if failures == 0 else 1)

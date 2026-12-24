# Headless verification of rigged character files (GLB or FBX) exported by the auto rigger.
# Usage: godot --headless --path tools/godot/project --script res://check_rig.gd -- <file> [--imported]
#  - default: loads the file at runtime (GLTFDocument / FBXDocument), the way a game loads user content
#  - --imported: loads the scene produced by the Godot editor's importer
extends SceneTree

var failures := 0

func fail(msg: String) -> void:
	failures += 1
	print("FAIL: ", msg)

func find_all(node: Node, cls: String, out: Array) -> void:
	if node.is_class(cls):
		out.append(node)
	for c in node.get_children():
		find_all(c, cls, out)

func _init() -> void:
	var args := OS.get_cmdline_user_args()
	if args.is_empty():
		print("usage: -- <file> [--imported]")
		quit(2)
		return
	var path: String = args[0]
	var imported := args.has("--imported")
	var root: Node
	if imported:
		var packed = load(path)
		if packed == null:
			fail("could not load imported scene " + path)
			quit(1)
			return
		root = packed.instantiate()
	else:
		var doc
		var state
		if path.to_lower().ends_with(".fbx"):
			doc = FBXDocument.new()
			state = FBXState.new()
		else:
			doc = GLTFDocument.new()
			state = GLTFState.new()
		var err: int = doc.append_from_file(path, state)
		if err != OK:
			fail("append_from_file error %d" % err)
			quit(1)
			return
		root = doc.generate_scene(state)
	get_root().add_child(root)
	process_frame.connect(func(): _check(root, imported), CONNECT_ONE_SHOT)

func _check(root: Node, imported: bool) -> void:
	var skeletons: Array = []
	find_all(root, "Skeleton3D", skeletons)
	var meshes: Array = []
	find_all(root, "MeshInstance3D", meshes)
	print("MODE: ", "editor-import" if imported else "runtime")
	print("SKELETONS: ", skeletons.size())
	if skeletons.size() != 1:
		fail("expected exactly 1 Skeleton3D, got %d" % skeletons.size())
		quit(1)
		return
	var skel: Skeleton3D = skeletons[0]
	print("BONES: ", skel.get_bone_count())
	if skel.get_bone_count() < 2:
		fail("skeleton has too few bones")
	var skinned := 0
	var bad_weights := 0
	var verts := 0
	for m in meshes:
		var mi: MeshInstance3D = m
		if mi.skin == null or mi.get_node_or_null(mi.skeleton) != skel:
			continue
		skinned += 1
		if mi.skin.get_bind_count() < 1:
			fail("mesh %s has an empty skin" % mi.name)
		for s in mi.mesh.get_surface_count():
			var arrays = mi.mesh.surface_get_arrays(s)
			var bones = arrays[Mesh.ARRAY_BONES]
			var weights = arrays[Mesh.ARRAY_WEIGHTS]
			if bones == null or weights == null:
				fail("mesh %s surface %d has no bone/weight arrays" % [mi.name, s])
				continue
			var n: int = arrays[Mesh.ARRAY_VERTEX].size()
			var per: int = weights.size() / max(n, 1)
			verts += n
			for v in n:
				var total := 0.0
				for k in per:
					total += weights[v * per + k]
				if abs(total - 1.0) > 0.01:
					bad_weights += 1
	print("SKINNED_MESHES: ", skinned, "/", meshes.size(), " VERTICES: ", verts, " BAD_WEIGHT_SUMS: ", bad_weights)
	if skinned == 0:
		fail("no MeshInstance3D is skinned to the skeleton")
	if bad_weights > 0:
		fail("%d vertices have weights that do not sum to 1" % bad_weights)
	# The rest pose must be usable: posing a bone changes its global transform.
	var b := 1 if skel.get_bone_count() > 1 else 0
	var before := skel.get_bone_global_pose(b)
	skel.set_bone_pose_rotation(b, Quaternion(Vector3(1, 0, 0), 0.5) * skel.get_bone_pose_rotation(b))
	var after := skel.get_bone_global_pose(b)
	if before.basis.is_equal_approx(after.basis):
		fail("posing a bone has no effect")
	print("RESULT: PASS" if failures == 0 else "RESULT: FAIL (%d)" % failures)
	quit(0 if failures == 0 else 1)

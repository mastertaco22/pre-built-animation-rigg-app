# Headless verification of exported creature GLB files.
# Usage: godot --headless --path tools/godot/project --script res://check_creature.gd -- <file.glb> [--imported]
#  - default: loads the file with GLTFDocument at runtime (what a game would do for user content)
#  - --imported: loads the editor-imported scene (res://<file>.glb) to check the import pipeline,
#    including loop-mode detection from "-loop" clip names.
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
		print("usage: -- <file.glb> [--imported]")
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
		var doc := GLTFDocument.new()
		var state := GLTFState.new()
		var err := doc.append_from_file(path, state)
		if err != OK:
			fail("GLTFDocument.append_from_file error %d" % err)
			quit(1)
			return
		root = doc.generate_scene(state)
	get_root().add_child(root)
	# Let the scene tree process one frame so the AnimationPlayer and Skeleton3D are ready.
	process_frame.connect(func(): _check(root, imported), CONNECT_ONE_SHOT)

func _check(root: Node, imported: bool) -> void:

	var skeletons: Array = []
	find_all(root, "Skeleton3D", skeletons)
	var meshes: Array = []
	find_all(root, "MeshInstance3D", meshes)
	var players: Array = []
	find_all(root, "AnimationPlayer", players)
	print("MODE: ", "editor-import" if imported else "runtime-gltf")
	print("SKELETONS: ", skeletons.size())
	if skeletons.size() != 1:
		fail("expected exactly 1 Skeleton3D, got %d" % skeletons.size())
		quit(1)
		return
	var skel: Skeleton3D = skeletons[0]
	print("BONES: ", skel.get_bone_count())
	var bone_names := []
	for i in skel.get_bone_count():
		bone_names.append(skel.get_bone_name(i))
	print("BONE_NAMES: ", ",".join(bone_names))
	if skel.get_bone_count() < 2:
		fail("skeleton has too few bones")

	var skinned := 0
	for m in meshes:
		var mi: MeshInstance3D = m
		if mi.skin != null and mi.get_node_or_null(mi.skeleton) == skel:
			skinned += 1
			var arrays = mi.mesh.surface_get_arrays(0)
			if arrays[Mesh.ARRAY_BONES] == null or arrays[Mesh.ARRAY_WEIGHTS] == null:
				fail("mesh %s has no bone/weight arrays" % mi.name)
	print("SKINNED_MESHES: ", skinned, "/", meshes.size())
	if skinned == 0:
		fail("no MeshInstance3D is skinned to the skeleton")

	if players.size() != 1:
		fail("expected 1 AnimationPlayer, got %d" % players.size())
		quit(1)
		return
	var ap: AnimationPlayer = players[0]
	var names := ap.get_animation_list()
	print("ANIMATIONS: ", names.size())
	for n in names:
		var anim: Animation = ap.get_animation(n)
		var loop_str := "none"
		if anim.loop_mode == Animation.LOOP_LINEAR:
			loop_str = "linear"
		elif anim.loop_mode == Animation.LOOP_PINGPONG:
			loop_str = "pingpong"
		# Sample the clip and measure how much the bones actually move.
		ap.play(n)
		ap.seek(0.0, true)
		var max_delta := 0.0
		var max_move := 0.0
		var rest := []
		var rest_pos := []
		var rest_scl := []
		for i in skel.get_bone_count():
			rest.append(skel.get_bone_pose_rotation(i))
			rest_pos.append(skel.get_bone_pose_position(i))
			rest_scl.append(skel.get_bone_pose_scale(i))
		var steps := 8
		for s in range(1, steps + 1):
			ap.seek(anim.length * float(s) / steps, true)
			for i in skel.get_bone_count():
				max_delta = max(max_delta, skel.get_bone_pose_rotation(i).angle_to(rest[i]))
				# Position and squash/stretch count as motion too (e.g. blobs that only scale).
				max_move = max(max_move, skel.get_bone_pose_position(i).distance_to(rest_pos[i]))
				max_move = max(max_move, (skel.get_bone_pose_scale(i) - rest_scl[i]).length())
		print("ANIM: %s length=%.3f tracks=%d loop=%s max_rot_change=%.3f rad max_move=%.3f" % [n, anim.length, anim.get_track_count(), loop_str, max_delta, max_move])
		if anim.get_track_count() == 0:
			fail("animation %s has no tracks" % n)
		if max_delta < 1e-4 and max_move < 1e-4 and not n.begins_with("RESET"):
			fail("animation %s does not move any bone" % n)
		ap.stop()

	if failures == 0:
		print("RESULT: PASS")
	else:
		print("RESULT: FAIL (%d)" % failures)
	quit(0 if failures == 0 else 1)

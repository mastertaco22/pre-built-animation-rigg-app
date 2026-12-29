import {
  NeutralToneMapping, AmbientLight, BufferAttribute, AnimationMixer, Box3, Color, DirectionalLight, Float32BufferAttribute,
  GridHelper, Group, HemisphereLight, LoopOnce, LoopRepeat, MOUSE, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  PCFSoftShadowMap, PerspectiveCamera, Plane, Quaternion, Raycaster, Scene, ShadowMaterial, PlaneGeometry, SRGBColorSpace,
  Vector2, Vector3, WebGLRenderer, type AnimationAction, type AnimationClip, type Bone, type Material, type Object3D, type SkinnedMesh
} from 'three'
import { ArrowHelper } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { MarkerLayer } from './MarkerLayer'
import { LabelLayer } from './LabelLayer'
import { BoneLayer } from './BoneLayer'
import type { MarkerDef, MarkerPositions, RigData } from '../core/rig/types'
import type { SkinnedCreature } from '../core/rig/creature'
import type { CollisionMesh } from '../core/util/CollisionMesh'
import type { Vec3 } from '../core/types'

export interface StudioCallbacks {
  onMarkerDrag?: (id: string, pos: Vec3, phase: 'start' | 'move' | 'end') => void
  onMarkerHover?: (id: string | null) => void
  onMarkerSelect?: (id: string | null) => void
  onPaint?: (point: Vec3, phase: 'start' | 'move' | 'end') => void
  onBonePick?: (index: number) => void
  onTime?: (t: number, playing: boolean) => void
}

/**
 * The 3D viewport: owns the renderer, camera, lights, the creature display, marker and bone
 * overlays, pointer interaction and animation playback. It holds no application state; the
 * controller tells it what to show.
 */
export class Studio {
  readonly renderer: WebGLRenderer
  readonly scene = new Scene()
  readonly camera = new PerspectiveCamera(40, 1, 0.01, 1000)
  readonly controls: OrbitControls
  readonly markers = new MarkerLayer()
  readonly bones = new BoneLayer()
  private readonly labels: LabelLayer
  private jointNames = true
  callbacks: StudioCallbacks = {}

  private readonly displayGroup = new Group()
  private staticMeshes: Mesh[] = []
  private creature: SkinnedCreature | null = null
  private collision: CollisionMesh | null = null
  private mixer: AnimationMixer | null = null
  private action: AnimationAction | null = null
  private readonly grid: GridHelper
  private readonly shadowPlane: Mesh
  private readonly keyLight: DirectionalLight
  /** Shines from the camera; only on in the viewer. */
  private readonly viewLight = new DirectionalLight(0xffffff, 0)
  private size = 1
  private dirty = true
  private raf = 0
  private lastTime = performance.now()
  private disposed = false
  private readonly raycaster = new Raycaster()
  private drag: { id: string, plane: Plane } | null = null
  private painting = false
  private paintCursor: Mesh
  private mode: 'static' | 'skinned' = 'static'
  private interaction: 'markers' | 'paint' | 'bones' | 'none' = 'markers'
  private originalMaterials = new Map<Mesh, Material | Material[]>()
  private weightMaterial: MeshBasicMaterial | null = null
  /** The model's own vertex-color attribute, kept while the weight view borrows "color". */
  private readonly originalColors = new Map<Mesh, BufferAttribute | undefined>()
  private xray = false
  private plain = false
  private plainMaterial: MeshStandardMaterial | null = null
  private wireframe = false
  private resizeObserver: ResizeObserver
  private readonly forwardArrow = new ArrowHelper(new Vector3(0, 0, 1), new Vector3(0, 0.001, 0), 1, 0x8b5cf6)

  constructor (private readonly container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = SRGBColorSpace
    // Keeps the texture's own colours (a film curve bleaches or darkens them).
    this.renderer.toneMapping = NeutralToneMapping
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFSoftShadowMap
    this.renderer.setClearColor(new Color('#0f0e17'))
    container.appendChild(this.renderer.domElement)
    this.labels = new LabelLayer(container)
    this.renderer.domElement.classList.add('viewport-canvas')

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.12
    this.controls.screenSpacePanning = true
    this.controls.addEventListener('change', () => { this.dirty = true })

    this.scene.add(new HemisphereLight(0xe8ecff, 0x5a5268, 1.3))
    this.scene.add(new AmbientLight(0xffffff, 0.25))
    this.keyLight = new DirectionalLight(0xffffff, 1.9)
    this.keyLight.position.set(3, 6, 4)
    this.keyLight.castShadow = true
    this.keyLight.shadow.mapSize.set(2048, 2048)
    this.keyLight.shadow.bias = -0.0005
    this.scene.add(this.keyLight, this.keyLight.target)
    const rim = new DirectionalLight(0x9f7aea, 0.8)
    rim.position.set(-4, 3, -5)
    this.scene.add(rim)
    this.camera.add(this.viewLight)
    this.scene.add(this.camera)

    this.grid = new GridHelper(10, 20, 0x6d5dfc, 0x2b2840)
    ;(this.grid.material as Material).transparent = true
    ;(this.grid.material as Material).opacity = 0.55
    this.scene.add(this.grid)
    this.shadowPlane = new Mesh(new PlaneGeometry(20, 20), new ShadowMaterial({ opacity: 0.35 }))
    this.shadowPlane.rotation.x = -Math.PI / 2
    this.shadowPlane.receiveShadow = true
    this.scene.add(this.shadowPlane)

    this.paintCursor = new Mesh(new PlaneGeometry(2, 2), new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthTest: false }))
    this.paintCursor.visible = false
    this.paintCursor.renderOrder = 1002

    this.forwardArrow.visible = false
    this.scene.add(this.displayGroup, this.bones.group, this.markers.group, this.paintCursor, this.forwardArrow)
    this.camera.position.set(2.5, 1.8, 3.5)
    this.controls.target.set(0, 0.5, 0)

    const el = this.renderer.domElement
    el.addEventListener('pointerdown', this.onPointerDown)
    el.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    el.addEventListener('pointerleave', () => { this.paintCursor.visible = false; this.dirty = true })
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
    this.loop()
  }

  // ------------------------------------------------------------------ display

  showStatic (meshes: Mesh[], collision: CollisionMesh | null): void {
    this.stop()
    this.clearDisplay()
    this.staticMeshes = meshes
    this.collision = collision
    meshes.forEach(m => this.displayGroup.add(m))
    this.mode = 'static'
    this.applyMaterialModes()
    this.dirty = true
  }

  /** Shows a model exactly as it is in its file (the viewer), standing in the middle of the grid. */
  showObject (root: Object3D): void {
    const holder = new Group()
    holder.add(root)
    holder.updateMatrixWorld(true)
    const box = new Box3().setFromObject(holder)
    const center = box.getCenter(new Vector3())
    if (!box.isEmpty()) holder.position.set(-center.x, -box.min.y, -center.z)
    holder.updateMatrixWorld(true)
    const meshes: Mesh[] = []
    const bones: Bone[] = []
    root.traverse(o => {
      if ((o as Mesh).isMesh) { o.castShadow = true; o.receiveShadow = false; meshes.push(o as Mesh) }
      if ((o as Bone).isBone) bones.push(o as Bone)
    })
    const size = box.getSize(new Vector3())
    this.setSceneSize(Math.max(size.x, size.y, size.z), new Vector3(0, size.y / 2, 0))
    this.showStatic([], null)
    // Light from the viewer's side and no shadows on the model itself, so that no part is too dark to check.
    this.viewLight.intensity = 0.7
    // The meshes stay inside the file's own nodes (adding them to the scene directly would take them out).
    this.staticMeshes = meshes
    this.displayGroup.add(holder)
    this.bones.showSkeleton(bones)
    this.setPlain(this.plain)
  }

  /**
   * For the editor: the left button belongs to the tool, the right one turns the view and the middle
   * one moves it. With `leftTurns` the left button turns the view as usual.
   */
  setEditControls (leftTurns: boolean): void {
    this.controls.mouseButtons = { LEFT: leftTurns ? MOUSE.ROTATE : null, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.ROTATE }
  }

  setBonesVisible (on: boolean): void { this.bones.group.visible = on; this.dirty = true }

  /** Turns the model slowly around. */
  setSpin (on: boolean): void { this.controls.autoRotate = on; this.dirty = true }

  /** Shows a static model in plain grey, without its textures: easier to judge the shape. */
  setPlain (on: boolean): void {
    this.plain = on
    this.restoreMaterials()
    if (on) {
      this.plainMaterial ??= new MeshStandardMaterial({ color: 0xc9c5d6, roughness: 0.75 })
      for (const m of this.staticMeshes) { this.originalMaterials.set(m, m.material); m.material = this.plainMaterial }
    }
    this.applyMaterialModes()
  }

  showCreature (creature: SkinnedCreature, collision: CollisionMesh | null): void {
    this.stop()
    this.clearDisplay()
    this.creature = creature
    this.collision = collision
    this.displayGroup.add(creature.root)
    this.mixer = new AnimationMixer(creature.root)
    this.mode = 'skinned'
    this.bones.follow(creature.skeleton.bones, null)
    this.applyMaterialModes()
    this.dirty = true
  }

  private clearDisplay (): void {
    this.restoreMaterials()
    this.originalColors.clear()
    this.displayGroup.clear()
    this.staticMeshes = []
    this.creature = null
    this.mixer = null
    this.action = null
  }

  get skinnedMeshes (): SkinnedMesh[] { return this.creature?.meshes ?? [] }
  get displayMode (): 'static' | 'skinned' { return this.mode }

  setSceneSize (size: number, center: Vector3): void {
    this.size = Math.max(size, 1e-3)
    this.markers.setSize(this.size)
    this.bones.setSize(this.size)
    const s = Math.max(1, Math.pow(10, Math.ceil(Math.log10(this.size * 3))))
    this.grid.scale.setScalar(s / 10)
    this.shadowPlane.scale.setScalar(s / 10)
    this.camera.near = this.size * 0.005
    this.camera.far = this.size * 200
    this.camera.updateProjectionMatrix()
    const cam = this.keyLight.shadow.camera
    const e = this.size * 1.2
    cam.left = -e; cam.right = e; cam.top = e; cam.bottom = -e; cam.near = 0.01; cam.far = this.size * 20
    cam.updateProjectionMatrix()
    this.keyLight.position.copy(center).add(new Vector3(this.size * 1.5, this.size * 3, this.size * 2))
    this.keyLight.target.position.copy(center)
    this.dirty = true
  }

  /** Frames the camera on the visible model. */
  frame (view: 'persp' | 'front' | 'back' | 'side' | 'top' = 'persp', margin = 1.05): void {
    const box = new Box3().setFromObject(this.displayGroup)
    if (box.isEmpty()) return
    const center = box.getCenter(new Vector3())
    const size = box.getSize(new Vector3())
    const radius = Math.max(size.length() * 0.5, 1e-3)
    const dist = radius / Math.sin((this.camera.fov * Math.PI / 180) / 2) * margin / Math.min(1, this.camera.aspect)
    const dirs: Record<string, Vector3> = {
      persp: new Vector3(0.75, 0.45, 0.9),
      front: new Vector3(0, 0.05, 1),
      back: new Vector3(0, 0.05, -1),
      side: new Vector3(1, 0.05, 0),
      top: new Vector3(0, 1, 0.001)
    }
    const d = dirs[view].clone().normalize()
    this.controls.target.copy(center)
    this.camera.position.copy(center).addScaledVector(d, dist)
    this.camera.updateProjectionMatrix()
    this.controls.update()
    this.dirty = true
  }

  setGridVisible (v: boolean): void { this.grid.visible = v; this.dirty = true }

  /** Purple arrow on the ground showing the +Z "front" direction (used while orienting). */
  setForwardArrow (visible: boolean): void {
    const box = new Box3().setFromObject(this.displayGroup)
    const len = this.size * 0.22
    this.forwardArrow.setLength(len, len * 0.3, len * 0.18)
    this.forwardArrow.position.set(0, 0.002, box.isEmpty() ? 0 : box.max.z + this.size * 0.04)
    this.forwardArrow.visible = visible
    this.dirty = true
  }

  setMarkers (defs: MarkerDef[], positions: MarkerPositions, selected: string | null, hovered: string | null, visible: boolean): void {
    this.markers.sync(defs, positions, selected, hovered)
    this.markers.group.visible = visible
    this.markerState = { defs, positions, selected, hovered, visible }
    this.syncLabels()
    this.dirty = true
  }

  /** Shows or hides the joint name tags next to the joint dots. */
  setJointNames (on: boolean): void {
    this.jointNames = on
    this.syncLabels()
    this.dirty = true
  }

  private markerState: { defs: MarkerDef[], positions: MarkerPositions, selected: string | null, hovered: string | null, visible: boolean } | null = null

  private syncLabels (): void {
    const m = this.markerState
    if (m === null) return
    const spots = m.defs.filter(d => m.positions[d.id] !== undefined).map(d => ({ id: d.id, text: d.label, position: m.positions[d.id], color: d.color }))
    this.labels.set(spots, m.visible && this.jointNames, m.selected, m.hovered)
  }

  setPreviewRig (rig: RigData | null, visible: boolean): void {
    if (this.mode === 'static') this.bones.showRig(rig)
    this.bones.group.visible = visible
    this.dirty = true
  }

  setLiveSkeleton (rig: RigData | null, visible: boolean): void {
    if (this.creature !== null) this.bones.follow(this.creature.skeleton.bones, rig)
    this.bones.group.visible = visible
    this.dirty = true
  }

  setHighlightBone (i: number | null): void { this.bones.setHighlight(i ?? -1); this.dirty = true }

  setInteraction (mode: 'markers' | 'paint' | 'bones' | 'none'): void {
    this.interaction = mode
    if (mode !== 'paint') this.paintCursor.visible = false
    this.renderer.domElement.style.cursor = mode === 'paint' ? 'crosshair' : ''
    this.dirty = true
  }

  // ------------------------------------------------------------------ materials

  setXray (on: boolean): void { this.xray = on; this.applyMaterialModes() }
  setWireframe (on: boolean): void { this.wireframe = on; this.applyMaterialModes() }

  /**
   * Shows per-vertex weight colors. `colors` is one RGB array per skinned mesh.
   * Pass null to restore the original materials.
   */
  setWeightColors (colors: Float32Array[] | null): void {
    if (colors === null) {
      this.restoreMaterials()
      // Put back the model's own vertex colors (if it had any).
      for (const [m, attr] of this.originalColors) {
        if (attr !== undefined) m.geometry.setAttribute('color', attr)
        else m.geometry.deleteAttribute('color')
      }
      this.originalColors.clear()
      this.applyMaterialModes()
      return
    }
    if (this.weightMaterial === null) this.weightMaterial = new MeshBasicMaterial({ vertexColors: true })
    this.skinnedMeshes.forEach((m, i) => {
      if (!this.originalMaterials.has(m)) this.originalMaterials.set(m, m.material)
      if (!this.originalColors.has(m)) this.originalColors.set(m, m.geometry.getAttribute('color') as BufferAttribute | undefined)
      const attr = m.geometry.getAttribute('color')
      if (attr !== undefined && attr !== this.originalColors.get(m) && attr.array.length === colors[i].length) {
        (attr.array as Float32Array).set(colors[i]); attr.needsUpdate = true
      } else m.geometry.setAttribute('color', new Float32BufferAttribute(colors[i], 3))
      m.material = this.weightMaterial!
    })
    this.applyMaterialModes()
  }

  private restoreMaterials (): void {
    for (const [m, mat] of this.originalMaterials) m.material = mat
    this.originalMaterials.clear()
  }

  private applyMaterialModes (): void {
    const meshes: Mesh[] = this.mode === 'skinned' ? this.skinnedMeshes : this.staticMeshes
    const seen = new Set<Material>()
    for (const m of meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      for (const mat of mats) {
        if (seen.has(mat)) continue
        seen.add(mat)
        const anyMat = mat as MeshStandardMaterial
        if (anyMat.userData.__origOpacity === undefined) {
          anyMat.userData.__origOpacity = anyMat.opacity
          anyMat.userData.__origTransparent = anyMat.transparent
          anyMat.userData.__origDepthWrite = anyMat.depthWrite
        }
        anyMat.transparent = this.xray ? true : anyMat.userData.__origTransparent
        anyMat.opacity = this.xray ? 0.35 : anyMat.userData.__origOpacity
        anyMat.depthWrite = this.xray ? false : anyMat.userData.__origDepthWrite
        if ('wireframe' in anyMat) anyMat.wireframe = this.wireframe
        anyMat.needsUpdate = true
      }
    }
    this.dirty = true
  }

  // ------------------------------------------------------------------ animation

  play (clip: AnimationClip, loop: boolean, timeScale: number, startTime = 0): void {
    if (this.mixer === null || this.creature === null) return
    this.mixer.stopAllAction()
    this.creature.skeleton.skeleton.pose()
    this.action = this.mixer.clipAction(clip)
    this.action.reset()
    this.action.setLoop(loop ? LoopRepeat : LoopOnce, Infinity)
    this.action.clampWhenFinished = true
    this.action.timeScale = timeScale
    this.action.time = startTime
    this.action.play()
    this.mixer.update(0)
    this.dirty = true
  }

  setPaused (paused: boolean): void {
    if (this.action === null) return
    if (!paused && !this.action.isRunning()) {
      // Restart a finished one-shot clip.
      if (this.action.time >= this.action.getClip().duration - 1e-3) this.action.time = 0
      this.action.paused = false
      this.action.enabled = true
      this.action.play()
    }
    this.action.paused = paused
    this.dirty = true
  }

  setTimeScale (s: number): void { if (this.action !== null) this.action.timeScale = s }
  setLoop (loop: boolean): void { if (this.action !== null) this.action.setLoop(loop ? LoopRepeat : LoopOnce, Infinity) }

  seek (t: number): void {
    if (this.action === null || this.mixer === null) return
    this.action.enabled = true
    this.action.time = Math.max(0, Math.min(t, this.action.getClip().duration))
    this.mixer.update(0)
    this.dirty = true
  }

  /** Stops playback and returns to the rest pose. */
  stop (): void {
    this.mixer?.stopAllAction()
    this.action = null
    this.creature?.skeleton.skeleton.pose()
    this.dirty = true
  }

  get isPlaying (): boolean { return this.action !== null && !this.action.paused && this.action.isRunning() }

  // ------------------------------------------------------------------ pointer interaction

  private ndc (ev: PointerEvent): Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect()
    return new Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1)
  }

  private local (ev: PointerEvent): { x: number, y: number, w: number, h: number } {
    const r = this.renderer.domElement.getBoundingClientRect()
    return { x: ev.clientX - r.left, y: ev.clientY - r.top, w: r.width, h: r.height }
  }

  /** When true, dragging a marker snaps it to the middle of the body part under the cursor. */
  snapToMesh = true

  private readonly onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0) return
    if (this.interaction === 'markers' && this.markers.group.visible) {
      const l = this.local(ev)
      const id = this.markers.pick(this.camera, l.x, l.y, l.w, l.h)
      if (id !== null) {
        const pos = this.markerPos(id)
        if (pos === null) return
        const normal = this.camera.getWorldDirection(new Vector3()).negate()
        this.drag = { id, plane: new Plane().setFromNormalAndCoplanarPoint(normal, pos) }
        this.controls.enabled = false
        this.renderer.domElement.setPointerCapture(ev.pointerId)
        this.callbacks.onMarkerSelect?.(id)
        this.callbacks.onMarkerDrag?.(id, pos.toArray() as Vec3, 'start')
        ev.preventDefault()
        return
      }
    }
    if (this.interaction === 'paint') {
      const hit = this.surfaceHit(ev)
      if (hit !== null) {
        this.painting = true
        this.controls.enabled = false
        this.renderer.domElement.setPointerCapture(ev.pointerId)
        this.callbacks.onPaint?.(hit.toArray() as Vec3, 'start')
        ev.preventDefault()
      }
      return
    }
    if (this.interaction === 'bones' && this.creature !== null) {
      const l = this.local(ev)
      const i = this.pickBone(l.x, l.y, l.w, l.h)
      if (i >= 0) this.callbacks.onBonePick?.(i)
    }
  }

  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (this.drag !== null) {
      const ndc = this.ndc(ev)
      this.raycaster.setFromCamera(ndc, this.camera)
      let p: Vector3 | null = null
      if (this.snapToMesh && this.collision !== null) {
        p = this.collision.slabCenterAlongRay(this.raycaster.ray.origin, this.raycaster.ray.direction)
      }
      if (p === null) {
        p = new Vector3()
        if (this.raycaster.ray.intersectPlane(this.drag.plane, p) === null) return
      }
      this.callbacks.onMarkerDrag?.(this.drag.id, p.toArray() as Vec3, 'move')
      return
    }
    if (this.interaction === 'paint') {
      const hit = this.surfaceHit(ev)
      this.paintCursor.visible = hit !== null
      if (hit !== null) {
        this.paintCursor.position.copy(hit)
        this.paintCursor.quaternion.copy(this.camera.quaternion)
        this.paintCursor.scale.setScalar(this.brushRadius)
        if (this.painting) this.callbacks.onPaint?.(hit.toArray() as Vec3, 'move')
      }
      this.dirty = true
      return
    }
    if (this.interaction === 'markers' && this.markers.group.visible && ev.buttons === 0) {
      const l = this.local(ev)
      const id = this.markers.pick(this.camera, l.x, l.y, l.w, l.h)
      this.renderer.domElement.style.cursor = id !== null ? 'grab' : ''
      this.callbacks.onMarkerHover?.(id)
    }
  }

  private readonly onPointerUp = (ev: PointerEvent): void => {
    if (this.drag !== null) {
      const id = this.drag.id
      this.drag = null
      this.controls.enabled = true
      const pos = this.markerPos(id)
      if (pos !== null) this.callbacks.onMarkerDrag?.(id, pos.toArray() as Vec3, 'end')
      try { this.renderer.domElement.releasePointerCapture(ev.pointerId) } catch { /* not captured */ }
    }
    if (this.painting) {
      this.painting = false
      this.controls.enabled = true
      this.callbacks.onPaint?.([0, 0, 0], 'end')
    }
  }

  brushRadius = 0.1

  private surfaceHit (ev: PointerEvent): Vector3 | null {
    if (this.collision === null) return null
    this.raycaster.setFromCamera(this.ndc(ev), this.camera)
    const hits = this.collision.raycastAll(this.raycaster.ray.origin, this.raycaster.ray.direction)
    return hits.length > 0 ? hits[0].point : null
  }

  private markerPos (id: string): Vector3 | null {
    const obj = this.markers.group.children.find(c => c.userData.markerId === id)
    return obj !== undefined ? obj.position.clone() : null
  }

  private pickBone (x: number, y: number, w: number, h: number): number {
    if (this.creature === null) return -1
    let best = -1
    let bestD = 20
    const a = new Vector3(); const b = new Vector3()
    const bones = this.creature.skeleton.bones
    bones.forEach((bone, i) => {
      if (bone.parent === null || !(bone.parent as any).isBone) return
      a.setFromMatrixPosition(bone.matrixWorld).project(this.camera)
      const child = bone.children.find(c => (c as any).isBone)
      if (child !== undefined) b.setFromMatrixPosition(child.matrixWorld).project(this.camera)
      else b.copy(a)
      const ax = (a.x * 0.5 + 0.5) * w; const ay = (-a.y * 0.5 + 0.5) * h
      const bx = (b.x * 0.5 + 0.5) * w; const by = (-b.y * 0.5 + 0.5) * h
      const d = distToSegment2D(x, y, ax, ay, bx, by)
      if (d < bestD) { bestD = d; best = i }
    })
    return best
  }

  /**
   * Bends the skeleton to check the skinning: limbs fold at their joints, chains (spine, neck,
   * tail) curl. amount in -1..1; 0 is the rest pose.
   */
  setTestPose (rig: RigData | null, amount: number): void {
    if (this.creature === null || rig === null) return
    this.stop()
    if (amount !== 0) {
      const q = new Quaternion()
      const axis = new Vector3(1, 0, 0)
      rig.bones.forEach((b, i) => {
        if (b.parent < 0) return
        let angle = 0
        if (b.role === 'limb') angle = (b.limbSegment ?? 0) === 0 ? 0.5 : (b.limbSegment ?? 0) === 1 ? -0.9 : 0.4
        else if (b.role === 'tail' || b.role === 'spine' || b.role === 'neck' || b.role === 'body' || b.role === 'antenna') angle = 0.25
        else if (b.role === 'head' || b.role === 'jaw') angle = -0.3
        if (angle === 0) return
        this.creature!.skeleton.bones[i].quaternion.multiply(q.setFromAxisAngle(axis, angle * amount))
      })
    }
    this.dirty = true
  }

  markerScreenPosition (id: string): { x: number, y: number } | null {
    const r = this.renderer.domElement.getBoundingClientRect()
    return this.markers.screenPosition(id, this.camera, r.width, r.height)
  }

  /** Marker position in creature space (used by the end-to-end test). */
  markerWorldPosition (id: string): { x: number, y: number, z: number } | null {
    return this.markers.worldPosition(id)
  }

  /** Current animation time in seconds, 0 when nothing plays (used by the end-to-end test). */
  mixerTime (): number { return this.action?.time ?? 0 }

  // ------------------------------------------------------------------ loop

  requestRender (): void { this.dirty = true }

  private resize (): void {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(w, h, false)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.dirty = true
  }

  private readonly loop = (): void => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.loop)
    const now = performance.now()
    const dt = Math.min(0.1, (now - this.lastTime) / 1000)
    this.lastTime = now
    const controlsMoved = this.controls.update()
    let animating = false
    if (this.mixer !== null && this.action !== null && !this.action.paused) {
      this.mixer.update(dt)
      animating = true
      this.callbacks.onTime?.(this.action.time, this.action.isRunning())
    }
    if (this.dirty || animating || controlsMoved) {
      this.scene.updateMatrixWorld()
      if (this.mode === 'skinned') this.bones.update()
      this.markers.faceCamera(this.camera)
      this.renderer.render(this.scene, this.camera)
      const el = this.renderer.domElement
      this.labels.update(this.camera, el.clientWidth, el.clientHeight)
      this.dirty = false
    }
  }

  /** Renders immediately and returns a PNG data URL (used for project thumbnails). */
  snapshot (): string {
    this.renderer.render(this.scene, this.camera)
    return this.renderer.domElement.toDataURL('image/png')
  }

  dispose (): void {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.resizeObserver.disconnect()
    window.removeEventListener('pointerup', this.onPointerUp)
    this.controls.dispose()
    this.markers.dispose()
    this.labels.dispose()
    this.bones.dispose()
    this.plainMaterial?.dispose()
    this.renderer.dispose()
    // Views are opened and closed often: give the graphics memory back at once.
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }
}

function distToSegment2D (px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax; const dy = by - ay
  const l2 = dx * dx + dy * dy
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

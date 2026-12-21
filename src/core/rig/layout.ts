import type { BodyTemplate, BodyTypeId, MarkerPositions } from './types'
import type { Vec3 } from '../types'
import type { CollisionMesh } from '../util/CollisionMesh'
import { boundsOf, guessToPoint, recenterMarkers, type Bounds } from './suggest'

/**
 * A marker layout stored relative to the model's bounding box, so it can be reused on other
 * models of the same body type with different sizes and proportions.
 * Coordinates use the same convention as template guesses: x, z in -1..1 of the half extents,
 * y in 0..1 of the height.
 */
export interface MarkerLayout {
  name: string
  bodyType: BodyTypeId
  markers: Record<string, Vec3>
}

export function normalizeMarkers (markers: MarkerPositions, b: Bounds): Record<string, Vec3> {
  const cx = (b.min[0] + b.max[0]) / 2
  const cz = (b.min[2] + b.max[2]) / 2
  const hw = Math.max((b.max[0] - b.min[0]) / 2, 1e-6)
  const hl = Math.max((b.max[2] - b.min[2]) / 2, 1e-6)
  const h = Math.max(b.max[1] - b.min[1], 1e-6)
  const out: Record<string, Vec3> = {}
  for (const [id, p] of Object.entries(markers)) out[id] = [(p[0] - cx) / hw, (p[1] - b.min[1]) / h, (p[2] - cz) / hl]
  return out
}

export function makeLayout (name: string, template: BodyTemplate, markers: MarkerPositions, collision: CollisionMesh): MarkerLayout {
  return { name, bodyType: template.id, markers: normalizeMarkers(markers, boundsOf(collision.welded.positions)) }
}

/**
 * Places a saved layout on a model: scales it to the model's bounding box, then re-centers the
 * markers inside the mesh. Markers missing from the layout keep their template guess.
 */
export function applyLayout (layout: MarkerLayout, template: BodyTemplate, collision: CollisionMesh): MarkerPositions {
  if (layout.bodyType !== template.id) throw new Error(`This layout is for the "${layout.bodyType}" body type.`)
  const b = boundsOf(collision.welded.positions)
  const out: MarkerPositions = {}
  for (const m of template.markers) out[m.id] = guessToPoint(layout.markers[m.id] ?? m.guess, b)
  recenterMarkers(template, out, collision)
  return out
}

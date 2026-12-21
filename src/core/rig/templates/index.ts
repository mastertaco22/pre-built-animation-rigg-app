import type { BodyTemplate, BodyTypeId } from '../types'
import { quadruped } from './quadruped'

/** All body templates, in the order shown in the body type picker. */
export const TEMPLATES: BodyTemplate[] = [
  quadruped
]

export function getTemplate (id: BodyTypeId): BodyTemplate {
  const t = TEMPLATES.find(x => x.id === id)
  if (t === undefined) throw new Error(`Unknown body type "${id}"`)
  return t
}

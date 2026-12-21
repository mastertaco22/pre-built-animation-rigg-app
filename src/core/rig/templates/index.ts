import type { BodyTemplate, BodyTypeId } from '../types'
import { quadruped } from './quadruped'
import { humanoid } from './humanoid'
import { biped } from './biped'
import { dragon } from './dragon'
import { bird } from './bird'
import { serpent } from './serpent'
import { insect } from './insect'
import { spider } from './spider'
import { fish } from './fish'
import { blob } from './blob'

/** All body templates, in the order shown in the body type picker. */
export const TEMPLATES: BodyTemplate[] = [
  quadruped, humanoid, biped, dragon, bird, serpent, insect, spider, fish, blob
]

export function getTemplate (id: BodyTypeId): BodyTemplate {
  const t = TEMPLATES.find(x => x.id === id)
  if (t === undefined) throw new Error(`Unknown body type "${id}"`)
  return t
}

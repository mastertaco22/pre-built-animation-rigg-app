/** Per-animation settings chosen by the user (stored in projects and presets). */
export interface AnimSetting {
  /** Template id. */
  id: string
  /** Clip name used in the exported file (renameable). */
  name: string
  selected: boolean
  speed: number
  intensity: number
  loop: boolean
}

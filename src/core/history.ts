/** Generic undo/redo stack of reversible commands. */
export interface Command {
  label: string
  undo: () => void
  redo: () => void
}

export class History {
  private past: Command[] = []
  private future: Command[] = []
  constructor (private readonly limit = 100, private readonly onChange?: () => void) {}

  push (cmd: Command): void {
    this.past.push(cmd)
    if (this.past.length > this.limit) this.past.shift()
    this.future = []
    this.onChange?.()
  }

  undo (): Command | null {
    const c = this.past.pop()
    if (c === undefined) return null
    c.undo()
    this.future.push(c)
    this.onChange?.()
    return c
  }

  redo (): Command | null {
    const c = this.future.pop()
    if (c === undefined) return null
    c.redo()
    this.past.push(c)
    this.onChange?.()
    return c
  }

  clear (): void { this.past = []; this.future = []; this.onChange?.() }
  get canUndo (): boolean { return this.past.length > 0 }
  get canRedo (): boolean { return this.future.length > 0 }
}

export class ImportError extends Error {
  readonly detail?: string
  constructor (message: string, detail?: string) {
    super(message)
    this.name = 'ImportError'
    this.detail = detail
  }
}

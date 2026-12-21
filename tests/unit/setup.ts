// Node lacks FileReader, which three.js' GLTFExporter uses to assemble binary output.
if (typeof (globalThis as any).FileReader === 'undefined') {
  class FileReaderPolyfill {
    result: ArrayBuffer | string | null = null
    onloadend: ((ev: any) => void) | null = null
    onload: ((ev: any) => void) | null = null
    onerror: ((ev: any) => void) | null = null
    readAsArrayBuffer (blob: Blob): void {
      blob.arrayBuffer().then(buf => { this.result = buf; this.onload?.({ target: this }); this.onloadend?.({ target: this }) }, err => this.onerror?.(err))
    }
    readAsDataURL (blob: Blob): void {
      blob.arrayBuffer().then(buf => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buf).toString('base64')}`
        this.onload?.({ target: this }); this.onloadend?.({ target: this })
      }, err => this.onerror?.(err))
    }
  }
  ;(globalThis as any).FileReader = FileReaderPolyfill
}

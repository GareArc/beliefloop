// The exact bytes of a chosen file as `content.base64` of a document operation, so that the server can check its encoding.
// Compare `file.size` with `documents.maxBytes` of `getIntakeCapabilities` first.
export function base64Of(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve((reader.result as string).split(",", 2)[1] ?? "")
    reader.readAsDataURL(file)
  })
}

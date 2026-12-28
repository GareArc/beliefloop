// Whether every word of `text` occurs in one of the fields, in any case. Without a text everything matches.
export function matcherOf(text: string | undefined): (...fields: (string | null)[]) => boolean {
  const words = text?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
  return (...fields) => {
    const searched = fields.map(field => field?.toLowerCase() ?? "")
    return words.every(word => searched.some(field => field.includes(word)))
  }
}

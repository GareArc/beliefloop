// A name that a person gave, as it is compared: two are the same if they differ only in case, in the width of a letter or
// in the spaces between words.
export const nameKey = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()

// A value that an Admin can change while the server runs. Whoever decides something asks for it at that moment. A fixed one is
// for a caller without settings.
export type Adjustable<T extends object> = T | (() => Promise<T>)

export const present = async <T extends object>(value: Adjustable<T>): Promise<T> => (typeof value === "function" ? (value as () => Promise<T>)() : value)

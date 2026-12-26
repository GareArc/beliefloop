// What belongs to one request, so that its records can be found together.
export type RequestScope = {
  run<T>(work: () => Promise<T>): Promise<T>
  // Null outside of a request, as in a command or in background work.
  id(): string | null
}

// One event of the process, for an operator. Fields must not hold secrets, connection strings or the content of a model
// call.
export type Log = (event: string, fields?: Record<string, unknown>) => void

export const logToConsole: Log = (event, fields = {}) => {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
}

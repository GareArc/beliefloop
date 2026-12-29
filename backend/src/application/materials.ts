import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { Access, ApiError, ApiErrorCode, type Handlers, isAllowed, type Material, MATERIAL_LIMIT, type MATERIAL_OPERATIONS, type MaterialRequest, MaterialType, type Principal, type PullRequestView } from "@beliefloop/contracts/http"
import { type Material as MaterialRead, type MaterialRequest as ReadRequest, NoMaterial, parsePullRequestUrl, type Sources } from "../modules/sources"
import type { Clock } from "../shared/clock"

// Material for whoever prepares something with a person, such as an interview. Reading takes nothing in. See `materials.ts`
// of the contracts.
export type MaterialReader = {
  // The one place that decides what this member may read, for a request over HTTP and for a caller inside the server alike.
  // Every active member may read what is stored here, as the operations for sources and documents show it already: a capture,
  // a document version and a pull request that was taken in. Only an Admin may read another pull request or an upload. That is
  // refused with `ApiError` before GitHub is asked.
  read(principal: Principal, request: MaterialRequest): Promise<Material>
}

export type MaterialPorts = {
  sources: Pick<Sources, "readMaterial" | "repository">
  // The record of a pull request as this member sees it. Null if it is not known here.
  recordOf(principal: Principal, key: { repository: string; number: number }): Promise<PullRequestView | null>
  clock: Clock
}

function toRequest(request: MaterialRequest): ReadRequest {
  switch (request.type) {
    case MaterialType.PullRequest:
      return { type: "pull_request", ...parsePullRequestUrl(request.url) }
    case MaterialType.Upload: {
      const { name, format, content } = request
      return { type: "upload", name, format, content: "text" in content ? content.text : new Uint8Array(Buffer.from(content.base64, "base64")) }
    }
    default:
      return request
  }
}

function urlOf({ type, origin: { location }, pullRequest }: MaterialRead): string | null {
  if (pullRequest) return `https://github.com/${pullRequest.repository}/pull/${pullRequest.number}`
  return type === "source" && location.startsWith("https://") && URL.canParse(location) ? location : null
}

function toApiError(error: unknown): unknown {
  if (error instanceof NoMaterial) return new ApiError(ApiErrorCode.NotFound, error.message)
  if (error instanceof OperationError && error.code === OperationErrorCode.Forbidden) return new ApiError(ApiErrorCode.Forbidden, error.message)
  return error
}

export function createMaterialReader({ sources, recordOf, clock }: MaterialPorts): MaterialReader {
  async function pullRequestOf(principal: Principal, { refusal, ...facts }: NonNullable<MaterialRead["pullRequest"]>): Promise<Material["pullRequest"]> {
    const { repository, number } = facts
    const [record, known] = await Promise.all([recordOf(principal, { repository, number }), sources.repository(repository)])
    const isArchived = known !== null && known.archivedAt !== null
    return { ...facts, importRefusal: record ? null : (refusal ?? (isArchived ? `The repository ${repository} is archived. Restore it first.` : null)), record }
  }

  return {
    async read(principal, request) {
      try {
        const material = await sources.readMaterial(toRequest(request), { maxBytes: MATERIAL_LIMIT.bytes, mayReadNew: isAllowed(principal, Access.Admin) })
        const { origin, sourceId, pullRequest, ...rest } = material
        return {
          ...rest,
          origin: { ...origin, url: urlOf(material) },
          sourceId,
          isTakenIn: sourceId !== null,
          locators: "lines",
          readAt: clock.now().toISOString(),
          pullRequest: pullRequest && (await pullRequestOf(principal, pullRequest)),
        }
      } catch (error) {
        throw toApiError(error)
      }
    },
  }
}

export const createMaterialHandlers = (reader: MaterialReader): Handlers<typeof MATERIAL_OPERATIONS> => ({
  readMaterial: ({ principal, body }) => reader.read(principal, body),
})

import { type InfiniteData, type QueryClient, type QueryKey, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { beliefKey } from "@beliefloop/contracts"
import { ApiErrorCode, type ApiOperations, type Member, PAGE_LIMIT } from "@beliefloop/contracts/http"
import { z } from "zod"
import { api, type ApiInput, type ApiOutput, ApiRequestError, type CallOptions, hasCode, type OperationName } from "@/api/client"
import { useViewerStore } from "@/api/viewer"

// Only a write has a body.
export type ReadName = { [K in OperationName]: ApiOperations[K]["body"] extends z.ZodUndefined ? K : never }[OperationName]
export type WriteName = Exclude<OperationName, ReadName>

export type ReadOptions = {
  // False while the input is not complete yet, for example before a row was chosen.
  enabled?: boolean
  // Shows the previous answer until the next one is there, for a filter that changes. Leave it off for a detail page.
  keepPrevious?: boolean
  // False for a read that asks somebody outside, such as a provider. It is then only repeated on `refetch` and after a write.
  poll?: boolean
}
type ReadArguments<K extends OperationName> = {} extends ApiInput<K> ? [input?: ApiInput<K>, options?: ReadOptions] : [input: ApiInput<K>, options?: ReadOptions]

// The compiler loses the link between a name and its types once the name is a variable.
const callOf = <K extends OperationName>(name: K) => api[name] as (input: ApiInput<K>, options?: CallOptions) => Promise<ApiOutput<K>>

const ROOT = "api"
const DEFAULT_POLL_SECONDS = 10
// These never change while the server runs, so nobody asks for them again.
const FIXED: ReadonlySet<OperationName> = new Set<ReadName>(["getSourceFragment", "getIntakeCapabilities"])

// The present member is part of every key, because read state, pins and counts are personal.
const keyOf = (memberId: string | null, name: OperationName, input: object = {}) => [ROOT, memberId, name, input] as const

const retry = (failures: number, error: Error) => failures < 2 && error instanceof ApiRequestError && error.retryable

function refreshOf(client: QueryClient, memberId: string | null, name: OperationName) {
  if (FIXED.has(name)) return { staleTime: Number.POSITIVE_INFINITY }
  const refetchInterval = () => (client.getQueryData<ApiOutput<"getSession">>(keyOf(memberId, "getSession"))?.pollSeconds ?? DEFAULT_POLL_SECONDS) * 1000
  return { refetchInterval, refetchOnWindowFocus: "always" as const }
}

// One read. It is repeated every `pollSeconds` of the session, on focus and after every write.
export function useApiQuery<K extends ReadName>(name: K, ...[input, { enabled = true, keepPrevious = false, poll = true } = {}]: ReadArguments<K>) {
  const client = useQueryClient()
  const memberId = useViewerStore(state => state.memberId)
  return useQuery<ApiOutput<K>>({
    queryKey: keyOf(memberId, name, input),
    queryFn: ({ signal }) => callOf(name)((input ?? {}) as ApiInput<K>, { signal, memberId }),
    // The previous answer of another member would show what is personal to that one.
    ...(keepPrevious && { placeholderData: (previous, query) => (query?.queryKey[1] === memberId ? previous : undefined) }),
    enabled,
    retry,
    ...(poll ? refreshOf(client, memberId, name) : { refetchOnWindowFocus: false }),
  })
}

type AnyPagedName = { [K in ReadName]: ApiOutput<K> extends { items: unknown[]; offset: number } ? K : never }[ReadName]
// The lists that a screen reads page by page. Add an operation here and below when a screen needs it.
export type PagedName = Extract<
  AnyPagedName,
  "listFindings" | "listBeliefs" | "listJudgments" | "listActivity" | "listTopics" | "listPullRequests" | "listRepositorySyncs"
>
type Page<K extends PagedName> = Extract<ApiOutput<K>, { items: unknown[] }>
export type ItemOf<K extends PagedName> = Page<K>["items"][number]

const ID_OF: { [K in PagedName]: (item: ItemOf<K>) => string } = {
  listFindings: ({ id }) => id,
  listBeliefs: ({ ref }) => beliefKey(ref),
  listJudgments: ({ operationId }) => operationId,
  listActivity: ({ id }) => id,
  listTopics: ({ id }) => id,
  listPullRequests: ({ repository, number }) => `${repository}#${number}`,
  listRepositorySyncs: ({ id }) => String(id),
}

// A row that arrives between two pages moves another one to the next page, so that one comes twice. The first one stays.
export function uniqueBy<T>(items: T[], idOf: (item: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter(item => seen.size < seen.add(idOf(item)).size)
}

// A list with a "more" button: the pages that were opened, as one array that holds each record once.
export function usePagedApiQuery<K extends PagedName>(name: K, ...[input, { enabled = true, keepPrevious = false } = {}]: ReadArguments<K>) {
  const client = useQueryClient()
  const memberId = useViewerStore(state => state.memberId)
  const { query, ...rest } = (input ?? {}) as { query?: { limit?: number } }
  const limit = query?.limit ?? PAGE_LIMIT.default
  const answer = useInfiniteQuery<Page<K>, Error, InfiniteData<Page<K>, number>, QueryKey, number>({
    queryKey: [...keyOf(memberId, name, input), "pages"],
    queryFn: ({ signal, pageParam }) =>
      callOf(name)({ ...rest, query: { ...query, limit, offset: pageParam } } as unknown as ApiInput<K>, { signal, memberId }) as Promise<Page<K>>,
    initialPageParam: 0,
    getNextPageParam: ({ total }, _pages, offset) => (offset + limit < total ? offset + limit : undefined),
    ...(keepPrevious && { placeholderData: (previous, last) => (last?.queryKey[1] === memberId ? previous : undefined) }),
    enabled,
    retry,
    ...refreshOf(client, memberId, name),
  })
  const pages = answer.data?.pages
  return {
    ...answer,
    // Holds `total`, and the counts that some lists carry.
    first: pages?.[0],
    items: pages && uniqueBy(pages.flatMap(page => page.items as ItemOf<K>[]), ID_OF[name]),
  }
}

// They take a body and change nothing.
const READS_ONLY: ReadonlySet<OperationName> = new Set<WriteName>(["previewDocument", "readMaterial"])

const refetchAll = (client: QueryClient) =>
  client.invalidateQueries({ predicate: ({ queryKey: [root, , name] }) => root === ROOT && !FIXED.has(name as OperationName) })

// One write. It is never repeated by itself, and nothing is shown before the server confirmed it. Afterwards everything
// on the screen is asked for again, also after `conflict` and `not_found`, which say that the screen shows a state that
// is over. The mutation stays pending until that is done.
export function useApiMutation<K extends WriteName>(name: K) {
  const client = useQueryClient()
  const memberId = useViewerStore(state => state.memberId)
  return useMutation<ApiOutput<K>, Error, ApiInput<K>>({
    mutationFn: input => callOf(name)(input, { memberId }),
    // An input can hold a key, so nothing of it outlives the component that sent it.
    gcTime: 0,
    onSuccess: () => (READS_ONLY.has(name) ? undefined : refetchAll(client)),
    onError: error => (hasCode(error, ApiErrorCode.Conflict) || hasCode(error, ApiErrorCode.NotFound) ? refetchAll(client) : undefined),
  })
}

// The present member with the directory. `select` changes a simulated member and leaves every cached answer of this one
// behind. Nobody can be selected after a real sign-in.
export function useViewer() {
  const { memberId, select } = useViewerStore()
  const { data: session, error } = useApiQuery("getSession")
  const { data: directory } = useApiQuery("listMembers")
  // This request has no other input that could be wrong, so the server does not know the simulated member kept here.
  const isUnknown = memberId !== null && hasCode(error, ApiErrorCode.InvalidInput)
  useEffect(() => {
    if (isUnknown) select(null)
  }, [isUnknown, select])
  const members: Member[] = directory?.members ?? []
  return {
    session,
    // Whom the server recognised.
    member: session?.member,
    // Offer the sign-in, see `signInUrl`.
    isSignedOut: hasCode(error, ApiErrorCode.Unauthenticated),
    members,
    groups: directory?.groups ?? [],
    select: (id: string) => select(id),
    // An ID that the directory does not hold stays an ID.
    nameOf: (id: string) => [...members, ...(directory?.historical ?? [])].find(member => member.id === id)?.name ?? id,
  }
}

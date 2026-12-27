// Accounts, roles and attribution over HTTP. The members module, the HTTP layer, M6, Topics and PostgreSQL are real. The
// sign-in is SIMULATED: nobody asked Google, and no test here says that a person can sign in with it.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type HumanSignal, OperationErrorCode } from "../../contracts"
import { API_OPERATIONS, type Directory, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { members as memberTable, memberSessions } from "../../src/infrastructure/postgres/schema/members"
import { ChangeStatus } from "../../src/modules/members"
import { ControlledClock } from "../clock"
import { createFinding, emptyEverything, NOTIFIED, ON_THE_BOARD, publishedBy } from "./interaction-support"
import { ADA, BEN, BOOTSTRAP, CLEO, createStoredMembers, errorOf, identityOf, type Person, serveMembers } from "./member-support"
import { createMigratedDatabase } from "./support"

setDefaultTimeout(30_000)

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyEverything(migrated.database)
  await migrated.database.db.execute(sql`truncate members, member_sessions, groups, group_members`)
})

const rows = () => migrated.database.db.select().from(memberTable)
const sessions = () => migrated.database.db.select().from(memberSessions)

describe("signing in", () => {
  test("many first sign-ins of one identity at once create one account, also in two processes", async () => {
    const other = openDatabase(migrated.url)
    try {
      const processes = [createStoredMembers(migrated.database), createStoredMembers(other)]
      const accounts = await Promise.all(Array.from({ length: 20 }, (_, index) => processes[index % 2]!.signIn(ADA)))
      expect(new Set(accounts.map(({ id }) => id)).size).toBe(1)
      expect(accounts[0]!.id).toMatch(/^member-[0-9a-f-]{36}$/)
      expect(accounts.map(({ role }) => role)).toEqual(accounts.map(() => "admin"))
      expect(await rows()).toHaveLength(1)
    } finally {
      await other.close()
    }
  })

  test("refreshes what Google says and leaves what the member chose and the role", async () => {
    const clock = new ControlledClock()
    const members = createStoredMembers(migrated.database, clock)
    const { id } = await members.signIn(BEN)
    expect(await members.updateProfile(id, { displayName: "Benny", title: "Support" })).toMatchObject({ displayName: "Benny", title: "Support" })
    clock.advance(60_000)
    const later = await members.signIn({ ...BEN, name: "Benjamin Ruiz", email: "benjamin@example.com", avatarUrl: null })
    expect(later).toEqual({
      id,
      role: "member",
      isActive: true,
      email: "benjamin@example.com",
      googleName: "Benjamin Ruiz",
      avatarUrl: null,
      displayName: "Benny",
      title: "Support",
      firstSignedInAt: "2026-01-01T00:00:00.000Z",
      lastSignedInAt: "2026-01-01T00:01:00.000Z",
    })
    expect(await members.find(id)).toEqual(later)
    // An address moves on to somebody else, and the account does not.
    const successor = await members.signIn(identityOf("Bo Lind", BEN.email, "google-another"))
    expect(successor.id).not.toBe(id)
    expect(successor).toMatchObject({ displayName: null, title: null, role: "member" })
  })

  test("stores an account that can be shown whatever the name and the picture are", async () => {
    const { signIn } = serveMembers(migrated.database)
    const person = await signIn({ ...BEN, name: " ", avatarUrl: "no address" })
    expect((await person.get("/api/session")).member).toMatchObject({ name: BEN.email, avatarUrl: null })
  })

  test("only the bootstrap address becomes Admin, whoever comes first", async () => {
    const members = createStoredMembers(migrated.database)
    const [ben, cleo] = [await members.signIn(BEN), await members.signIn(CLEO)]
    expect([ben.role, cleo.role]).toEqual(["member", "member"])
    const ada = await members.signIn({ ...ADA, email: "Ada@Example.com" })
    expect(ada.role).toBe("admin")
    expect([(await members.signIn(BEN)).role, (await members.signIn(ADA)).id]).toEqual(["member", ada.id])
    // Without the setting nobody does.
    await migrated.database.db.execute(sql`truncate members, member_sessions, groups, group_members`)
    expect((await createStoredMembers(migrated.database, undefined, null).signIn(ADA)).role).toBe("member")
  })

  test("a member who is there already becomes Admin at the next sign-in with the bootstrap address", async () => {
    const before = await createStoredMembers(migrated.database, undefined, null).signIn(ADA)
    expect(before.role).toBe("member")
    expect(await createStoredMembers(migrated.database).signIn(ADA)).toMatchObject({ id: before.id, role: "admin" })
  })

  test("the bootstrap happens once: not beside an active Admin, and not twice at once", async () => {
    const members = createStoredMembers(migrated.database)
    const ada = await members.signIn(ADA)
    // Another Google account that holds the same address later.
    expect((await members.signIn({ ...ADA, subject: "google-second" })).role).toBe("member")
    const ben = await members.signIn(BEN)
    await members.update(ada.id, ben.id, { role: "admin" })
    await members.update(ben.id, ada.id, { role: "member" })
    expect((await members.signIn(ADA)).role).toBe("member")

    await migrated.database.db.execute(sql`truncate members, member_sessions, groups, group_members`)
    const rivals = await Promise.all(Array.from({ length: 8 }, (_, index) => members.signIn({ ...ADA, subject: `google-rival-${index}` })))
    expect(rivals.map(({ role }) => role).sort()).toEqual(["admin", ...Array.from({ length: 7 }, () => "member" as const)])
  })

  test("another domain keeps the accounts, whose Admins neither count nor act, and its own bootstrap address becomes Admin", async () => {
    const [before, after] = [createStoredMembers(migrated.database), createStoredMembers(migrated.database, undefined, "eve@example.org", "example.org")]
    const ada = await before.signIn(ADA)
    const [visitor, eve] = [await after.signIn(identityOf("Vic Ames", "vic@example.org")), await after.signIn(identityOf("Eve Lund", "eve@example.org"))]
    expect([visitor.role, eve.role]).toEqual(["member", "admin"])
    // Ada is an active Admin still, and no protection for Eve, who is the last one that can enter.
    expect(await after.find(ada.id)).toMatchObject({ role: "admin", isActive: true })
    expect(await Promise.all([after.isEligible(ada), after.isEligible(eve)])).toEqual([false, true])
    expect(await after.update(ada.id, eve.id, { role: "member" })).toEqual({ status: "not_allowed" })
    expect(await after.update(eve.id, eve.id, { role: "member" })).toEqual({ status: "last_admin" })
    expect(await after.update(eve.id, ada.id, { role: "member" })).toMatchObject({ account: { role: "member" } })
    // Back again: Eve cannot enter, so the first address is the bootstrap once more.
    expect(await before.signIn(ADA)).toMatchObject({ id: ada.id, role: "admin" })
  })

  test("says when nobody is an Admin and nobody can become one", async () => {
    const problemOf = (email: string | null, domain?: string) => createStoredMembers(migrated.database, undefined, email, domain).adminProblem()
    expect([await problemOf(null), await problemOf(BOOTSTRAP)]).toEqual(["no_bootstrap_address", null])
    const members = createStoredMembers(migrated.database)
    const [ben, ada] = [await members.signIn(BEN), await members.signIn(ADA)]
    // An Admin is enough. One of another domain is none, and a Member is none.
    expect([await problemOf(null), await problemOf(null, "example.org")]).toEqual([null, "no_bootstrap_address"])
    await members.update(ada.id, ben.id, { role: "admin" })
    await members.update(ben.id, ada.id, { isActive: false })
    expect(await problemOf(BOOTSTRAP)).toBeNull()
    // Only the database can lead here, and signing in enables nobody.
    await migrated.database.db.execute(sql`update members set role = 'member' where id = ${ben.id}`)
    expect([await problemOf(BOOTSTRAP), await problemOf(null), await problemOf(BEN.email)]).toEqual(["bootstrap_disabled", "no_bootstrap_address", null])
  })

  test("a disabled account comes back as it is", async () => {
    const members = createStoredMembers(migrated.database)
    const [ada, ben] = [await members.signIn(ADA), await members.signIn(BEN)]
    await members.update(ada.id, ben.id, { isActive: false })
    const stored = await members.find(ben.id)
    expect(await members.signIn({ ...BEN, name: "Another name" })).toEqual(stored!)
    expect(stored).toMatchObject({ isActive: false, googleName: "Ben Ruiz" })
    expect(await members.updateProfile(ben.id, { title: "Back" })).toBeNull()
    expect(await members.updateProfile(ben.id, {})).toBeNull()
  })

  test("another process sees the same accounts after a restart", async () => {
    const members = createStoredMembers(migrated.database)
    const ada = await members.signIn(ADA)
    await members.updateProfile(ada.id, { title: "Lead" })
    const reopened = openDatabase(migrated.url)
    try {
      const again = createStoredMembers(reopened)
      expect(await again.list()).toEqual(await members.list())
      expect(await again.signIn(ADA)).toMatchObject({ id: ada.id, role: "admin", title: "Lead" })
    } finally {
      await reopened.close()
    }
  })
})

describe("the own profile", () => {
  test("shows both names, takes a change and gives the name of Google back", async () => {
    const { signIn } = serveMembers(migrated.database)
    const [ada, ben] = [await signIn(ADA), await signIn(BEN)]
    const change = async (body: object) => (await ben.call("PATCH", "/api/me", body)).body
    expect(await ben.get("/api/me")).toMatchObject({ member: { id: ben.id, name: "Ben Ruiz", title: null, email: BEN.email, role: "member" }, googleName: "Ben Ruiz", displayName: null })
    expect(await change({ displayName: "  Benny ", title: "Support" })).toMatchObject({ member: { name: "Benny", title: "Support" }, googleName: "Ben Ruiz", displayName: "Benny" })
    expect(await change({ title: "Support lead" })).toMatchObject({ member: { name: "Benny", title: "Support lead" } })
    expect(await change({})).toEqual(await ben.get("/api/me"))
    expect(await change({ displayName: null })).toMatchObject({ member: { name: "Ben Ruiz", title: "Support lead" }, displayName: null })
    // Nobody else changed.
    expect(await ada.get("/api/me")).toMatchObject({ member: { name: "Ada Osei", title: null } })
    expect((await ada.get("/api/session")).permissions).toEqual(["participate", "manage_workspace", "manage_sources", "manage_members"])
    expect(await ben.get("/api/session")).toMatchObject({ authentication: "google", permissions: ["participate"], member: { id: ben.id, title: "Support lead" } })
  })
})

describe("administration", () => {
  const directoryFor = async (person: Person) => (await person.get("/api/members")) as Directory

  test("a role counts from the next request of a session that is already open", async () => {
    const { signIn } = serveMembers(migrated.database)
    const [ada, ben] = [await signIn(ADA), await signIn(BEN)]
    expect(errorOf(await ben.call("PATCH", `/api/members/${ben.id}`, { role: "admin" }))).toEqual([403, "forbidden"])
    expect(await ada.call("PATCH", `/api/members/${ben.id}`, { role: "admin" })).toMatchObject({ status: 200, body: { id: ben.id, role: "admin", isActive: true } })
    expect(await ben.get("/api/session")).toMatchObject({ member: { role: "admin" } })
    expect((await ben.call("PATCH", `/api/members/${ada.id}`, { role: "member" })).status).toBe(200)
    expect(errorOf(await ada.call("PATCH", `/api/members/${ben.id}`, { role: "member" }))).toEqual([403, "forbidden"])
    expect((await directoryFor(ada)).members.map(({ name, role }) => [name, role])).toEqual([["Ada Osei", "member"], ["Ben Ruiz", "admin"]])
  })

  test("disabling ends every session, and coming back brings none of them back", async () => {
    const { signIn, send, members } = serveMembers(migrated.database)
    const [ada, first, second, cleo] = [await signIn(ADA), await signIn(BEN), await signIn(BEN), await signIn(CLEO)]
    expect(second.id).toBe(first.id)
    const isActive = (value: boolean) => ada.call("PATCH", `/api/members/${first.id}`, { isActive: value })
    expect(await isActive(false)).toMatchObject({ status: 200, body: { isActive: false } })
    for (const { session } of [first, second]) expect(errorOf(await send(session, "GET", "/api/session"))).toEqual([401, "unauthenticated"])
    expect((await sessions()).map(({ memberId }) => memberId).sort()).toEqual([ada.id, cleo.id].sort())
    const [disabled] = (await rows()).filter(({ id }) => id === first.id)
    expect(await isActive(false)).toMatchObject({ status: 200, body: { isActive: false } })
    expect((await rows()).find(({ id }) => id === first.id)).toEqual(disabled!)
    // Everybody still sees whose records these are, after the active ones.
    expect((await directoryFor(cleo)).members.map(({ name, isActive: active }) => [name, active])).toEqual([["Ada Osei", true], ["Cleo Maas", true], ["Ben Ruiz", false]])

    // A sign-in that was under way when the account was disabled can leave a session. It does not count later either.
    const left = { id: "left-behind", publicId: crypto.randomUUID(), memberId: first.id, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-02-01T00:00:00.000Z" }
    await migrated.database.db.insert(memberSessions).values(left)
    expect(await isActive(true)).toMatchObject({ status: 200, body: { isActive: true } })
    for (const session of [first.session, second.session, left.id]) expect(errorOf(await send(session, "GET", "/api/session"))).toEqual([401, "unauthenticated"])
    expect((await signIn(BEN)).id).toBe(first.id)
    expect(await members.find(first.id)).toMatchObject({ isActive: true, role: "member" })
  })

  test("the last active Admin stays, and an empty or unknown change does nothing", async () => {
    const { signIn, logged } = serveMembers(migrated.database)
    const [ada, ben, cleo] = [await signIn(ADA), await signIn(BEN), await signIn(CLEO)]
    // A disabled Admin does not count.
    for (const body of [{ role: "admin" }, { isActive: false }]) await ada.call("PATCH", `/api/members/${cleo.id}`, body)
    const before = await rows()
    for (const body of [{ role: "member" }, { isActive: false }, { role: "member", isActive: false }]) {
      expect(errorOf(await ada.call("PATCH", `/api/members/${ada.id}`, body))).toEqual([409, "conflict"])
    }
    expect(await ada.call("PATCH", `/api/members/${ben.id}`)).toMatchObject({ status: 200, body: { id: ben.id, role: "member" } })
    expect(await ada.call("PATCH", `/api/members/${ada.id}`, { role: "admin", isActive: true })).toMatchObject({ status: 200 })
    for (const id of ["member-unknown", "alex"]) expect(errorOf(await ada.call("PATCH", `/api/members/${id}`, { role: "admin" }))).toEqual([404, "not_found"])
    expect(await rows()).toEqual(before)
    expect(logged).toEqual([])
  })

  test("two Admins who remove each other at once leave one", async () => {
    const other = openDatabase(migrated.url)
    try {
      const [here, there] = [createStoredMembers(migrated.database), createStoredMembers(other)]
      const [ada, ben] = [await here.signIn(ADA), await here.signIn(BEN)]
      for (const change of [{ role: "member" }, { isActive: false }] as const) {
        for (let round = 0; round < 10; round++) {
          await migrated.database.db.execute(sql`update members set role = 'admin', disabled_at = null`)
          const results = await Promise.all([here.update(ada.id, ben.id, change), there.update(ben.id, ada.id, change)])
          // The one who comes second is no active Admin any more.
          expect(results.map(({ status }) => status).sort()).toEqual([ChangeStatus.Changed, ChangeStatus.NotAllowed])
          expect((await here.list()).filter(({ role, isActive }) => role === "admin" && isActive)).toHaveLength(1)
        }
        // Each gives up the own role: the second one has to stay.
        await migrated.database.db.execute(sql`update members set role = 'admin', disabled_at = null`)
        const resigned = await Promise.all([here.update(ada.id, ada.id, change), there.update(ben.id, ben.id, change)])
        expect(resigned.map(({ status }) => status).sort()).toEqual([ChangeStatus.Changed, ChangeStatus.LastAdmin])
      }
    } finally {
      await other.close()
    }
  })

  test("an Admin who leaves while the other ones are demoted never leaves the Workspace without one", async () => {
    const other = openDatabase(migrated.url)
    try {
      const [here, there] = [createStoredMembers(migrated.database), createStoredMembers(other)]
      const [ada, ben, cleo] = [await here.signIn(ADA), await here.signIn(BEN), await here.signIn(CLEO)]
      const everybodyIsAdmin = () => migrated.database.db.execute(sql`update members set role = 'admin', disabled_at = null`)
      const admins = async () => (await here.list()).filter(({ role, isActive }) => role === "admin" && isActive).map(({ id }) => id)
      const [leave, demote] = [{ isActive: false }, { role: "member" }] as const
      for (let round = 0; round < 12; round++) {
        await everybodyIsAdmin()
        await here.update(ada.id, cleo.id, demote)
        // Both orders have to be safe, so each one is sent first in half of the rounds.
        const requests = [() => here.update(ada.id, ada.id, leave), () => there.update(ada.id, ben.id, demote)]
        const [left, demoted] = round % 2 === 0 ? await Promise.all(requests.map(send => send())) : (await Promise.all(requests.toReversed().map(send => send()))).toReversed()
        expect([["changed not_allowed", [ben.id]], ["last_admin changed", [ada.id]]]).toContainEqual([`${left!.status} ${demoted!.status}`, await admins()])
      }
      for (let round = 0; round < 6; round++) {
        // A third Admin demotes the second one. Both changes are fine, and the third one stays.
        await everybodyIsAdmin()
        const both = await Promise.all([here.update(ada.id, ada.id, leave), there.update(cleo.id, ben.id, demote)])
        expect([both.map(({ status }) => status), await admins()]).toEqual([["changed", "changed"], [cleo.id]])
        // Each one leaves and is demoted by the next one at the same time.
        await everybodyIsAdmin()
        const ids = [ada.id, ben.id, cleo.id]
        await Promise.all(ids.flatMap((id, index) => [here.update(id, id, leave), there.update(ids[(index + 1) % 3]!, id, demote)]))
        expect(await admins()).toHaveLength(1)
      }
    } finally {
      await other.close()
    }
  })

  test("a member gets nowhere by any route, field, header or cookie", async () => {
    const { signIn, send, logged } = serveMembers(migrated.database)
    const [ada, ben] = [await signIn(ADA), await signIn(BEN)]
    const before = await rows()
    for (const [name, { method, path, access }] of Object.entries(API_OPERATIONS)) {
      if (access !== "admin") continue
      const { params = {}, body } = EXAMPLES[name as keyof typeof EXAMPLES] as { params?: object; body?: object }
      const url = Object.entries({ ...params, ...("memberId" in params && { memberId: ben.id }) }).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(String(value))), path as string)
      expect([name, ...errorOf(await ben.call(method, url, body))]).toEqual([name, 403, "forbidden"])
      // The simulated header selects nobody here, and neither does the ID of an account as a session.
      expect([name, ...errorOf(await ben.call(method, url, body, { [SIMULATED_MEMBER_HEADER]: ada.id }))]).toEqual([name, 403, "forbidden"])
      expect([name, ...errorOf(await send(ada.id, method, url, body))]).toEqual([name, 401, "unauthenticated"])
      expect([name, ...errorOf(await send(null, method, url, body, { [SIMULATED_MEMBER_HEADER]: "alex" }))]).toEqual([name, 401, "unauthenticated"])
    }
    for (const field of [{ role: "admin" }, { isActive: true }, { email: BOOTSTRAP }, { id: ada.id }, { memberId: ada.id }, { googleName: "Ada" }]) {
      expect(errorOf(await ben.call("PATCH", "/api/me", { title: "x", ...field }))).toEqual([400, "invalid_input"])
    }
    expect(await rows()).toEqual(before)
    expect(logged).toEqual([])
  })
})

describe("attribution", () => {
  async function serveFinding(options?: Parameters<typeof serveMembers>[1]) {
    const finding = await createFinding(migrated.database)
    const server = serveMembers(migrated.database, options)
    const [first, second] = [await publishedBy(server.interaction, await finding.approve(NOTIFIED)), await publishedBy(server.interaction, await finding.approve(ON_THE_BOARD))]
    const people = { ada: await server.signIn(ADA), ben: await server.signIn(BEN), cleo: await server.signIn(CLEO) }
    return { ...server, first, second, ...people }
  }

  test("two viewers have a read state and pins of their own", async () => {
    const { ada, ben, first, second } = await serveFinding()
    const [topicId] = first.tags as [string]
    expect((await ada.call("PUT", "/api/findings/read", { ticketIds: [first.id, second.id], read: true })).status).toBe(200)
    expect((await ben.call("PUT", `/api/topics/${topicId}/pin`, { pinned: true })).status).toBe(200)
    const unread = async (person: Person) => (await person.get("/api/findings/counts")).unread
    const pinned = async (person: Person) => (await person.get("/api/topics?pinned=true")).total
    expect([await unread(ada), await unread(ben)]).toEqual([0, 2])
    expect([await pinned(ada), await pinned(ben)]).toEqual([0, 1])
    // It hangs on the account, so a new name or a new session keeps it.
    await ada.call("PATCH", "/api/me", { displayName: "Somebody else" })
    expect(await unread(ada)).toBe(0)
  })

  test("a comment, a mention and a resolution name the account of the session, and nothing in a request changes that", async () => {
    const { ada, ben, cleo, first } = await serveFinding()
    const comments = `/api/tickets/${first.id}/comments`
    for (const field of [{ speaker: ada.id }, { personId: ada.id }, { memberId: ada.id }]) {
      expect(errorOf(await ben.call("POST", comments, { text: "Hello", ...field }))).toEqual([400, "invalid_input"])
      expect(errorOf(await ben.call("POST", `/api/tickets/${first.id}/resolution`, { conclusion: "Yes", ...field }))).toEqual([400, "invalid_input"])
    }
    const commented = await ben.call("POST", comments, { text: "Cleo knows", mentions: [cleo.id] }, { [SIMULATED_MEMBER_HEADER]: ada.id })
    expect(commented.body.discussion).toMatchObject([{ speaker: { kind: "human", id: ben.id }, mentions: [{ kind: "human", id: cleo.id }] }])
    const resolved = await cleo.call("POST", `/api/tickets/${first.id}/resolution`, { conclusion: "It is intended" })
    expect(resolved.body.resolution.resolver).toEqual({ kind: "human", id: cleo.id })
    expect((await ada.get(`/api/findings?participant=${cleo.id}`)).items.map(({ id }: { id: string }) => id)).toEqual([first.id])
    expect((await ada.get(`/api/findings?participant=${ada.id}`)).total).toBe(0)
  })

  test("only an active account can be mentioned, and a disabled one can still be filtered by", async () => {
    const { ada, ben, cleo, first } = await serveFinding()
    const mention = (...mentions: string[]) => ada.call("POST", `/api/tickets/${first.id}/comments`, { text: "Look", mentions })
    expect((await mention(ben.id)).status).toBe(200)
    expect((await ben.call("POST", `/api/tickets/${first.id}/comments`, { text: "I looked" })).status).toBe(200)
    await ada.call("PATCH", `/api/members/${ben.id}`, { isActive: false })
    // A preset member of workspace.yaml is no account.
    for (const nobody of [ben.id, "alex", "member-unknown"]) expect(errorOf(await mention(cleo.id, nobody))).toEqual([400, "invalid_input"])
    expect((await ada.get(`/api/findings?participant=${ben.id}`)).total).toBe(1)
    expect((await ada.get(`/api/tickets/${first.id}`)).discussion).toHaveLength(2)
    for (const nobody of ["alex", "member-unknown"]) expect(errorOf(await ada.call("GET", `/api/findings?participant=${nobody}`))).toEqual([400, "invalid_input"])
    expect((await ada.get("/api/members")).historical).toEqual([])
  })

  test("a resolution goes to the Human Provider once, names the account, and stays as it is when that changes", async () => {
    const delivered: HumanSignal[] = []
    const failure = { code: OperationErrorCode.Refused, message: "Not today", retryable: false }
    const { ada, ben, first, interaction } = await serveFinding({
      deliver: async signal => {
        delivered.push(signal)
        return { status: "failed", failure }
      },
    })
    await ada.call("POST", `/api/tickets/${first.id}/comments`, { text: "Is it?", mentions: [ben.id] })
    await ben.call("POST", `/api/tickets/${first.id}/resolution`, { conclusion: "It is intended" })
    const stored = () => migrated.database.db.execute(sql`select t.turn::text, r.snapshot::text from ticket_turns t join ticket_resolutions r using (ticket_id)`)
    const before = [...(await stored())]
    await ben.call("PATCH", "/api/me", { displayName: "Benny", title: "Support" })
    await ada.call("PATCH", `/api/members/${ben.id}`, { isActive: false })
    await interaction.processResolutions()
    // Any member can ask for the failed one again, and it stays the resolution of who gave it.
    expect((await ada.call("POST", `/api/tickets/${first.id}/resolution/retry`)).body.resolution.resolver.id).toBe(ben.id)
    await interaction.processResolutions()
    expect(delivered).toHaveLength(2)
    expect(delivered[1]).toEqual(delivered[0]!)
    expect(delivered[0]).toMatchObject({ author: { kind: "human", id: ben.id }, turns: [{}, { speaker: { kind: "human", id: ada.id } }, { speaker: { kind: "human", id: ben.id }, text: "It is intended" }] })
    expect([...(await stored())]).toEqual(before)
    expect((await ada.get(`/api/tickets/${first.id}`)).resolution).toMatchObject({ resolver: { id: ben.id }, conclusion: "It is intended" })
    expect((await ada.get("/api/members")).members.find(({ id }: { id: string }) => id === ben.id)).toMatchObject({ name: "Benny", isActive: false })
  })
})

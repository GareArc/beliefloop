// Which code made the run. A checkout that cannot say it is reported as such.
export async function checkout(): Promise<{ commit: string; dirty: boolean }> {
  const git = (...args: string[]) => Bun.$`git ${args}`.cwd(import.meta.dir).quiet().nothrow().text()
  return { commit: (await git("rev-parse", "HEAD")).trim() || "unknown", dirty: (await git("status", "--porcelain", "--untracked-files=no")).trim() !== "" }
}

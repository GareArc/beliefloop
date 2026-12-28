import project from "../package.json"

// Bundles the server to dist/main.js. The packages of `dependencies` stay outside, because the runtime image installs
// them. Everything else that the server imports, above all the contracts, becomes a part of the file.
const result = await Bun.build({
  entrypoints: [`${import.meta.dir}/../src/main.ts`],
  outdir: `${import.meta.dir}/../dist`,
  target: "bun",
  external: Object.keys(project.dependencies).flatMap(name => [name, `${name}/*`]),
})
for (const { path, size } of result.outputs) console.log(`${path} ${(size / 1024).toFixed(0)} KB`)

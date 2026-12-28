// DEVELOPMENT MATERIAL. One invented story about upload limits, shared by the tests and scripts of M2, M4, M6, M7 and M8.
// No part of it comes from a real organization or from the inputs of an acceptance gate. It is tuned against freely, so
// a result on it proves that the path works and says nothing about quality on unseen input.
// It holds inputs only. What the system should make of them stands in the test or script that uses them.

const pullRequest = (number: number, title: string, headRevision: string, mergedAt: string, diff: string) => ({
  repository: "example/harbor",
  number,
  title,
  headRevision,
  mergedAt,
  diff,
})

// Documents that a person provides. `guidance` is a setting of the document, never of a Belief.
export const DOCUMENTS = {
  // The background rule of the loop.
  rule: {
    name: "upload-rules.md",
    guidance: true,
    text: `# Upload rules
Attachments sent from the web editor are limited to 20 MB.
Attachments sent from the mobile app are limited to 20 MB.
The limits exist because the virus scanner loads a whole file into memory.
`,
  },
  // A valid exception that the rule does not mention.
  exception: {
    name: "bulk-import.md",
    guidance: false,
    text: `# Bulk import
The bulk import tool accepts files of up to 500 MB.
Its files never pass the virus scanner of the attachment service. They are scanned on a separate host before the import.
The 20 MB limits of the upload rules therefore do not apply to bulk import.
`,
  },
  // Two products that differ on purpose.
  products: {
    name: "products.md",
    guidance: false,
    text: `# Harbor and Harbor Lite
Harbor keeps deleted attachments for 30 days.
Harbor Lite keeps deleted attachments for 7 days. This shorter period is intended, because Harbor Lite has less storage.
`,
  },
} as const

// The second version of `DOCUMENTS.rule`, after the discussion about the web editor. It replaces one value and keeps the
// other one, so a check of older Beliefs has something to retire and something to leave alone.
export const RULE_UPDATE = `# Upload rules
Attachments sent from the web editor are limited to 50 MB. This replaces the earlier limit of 20 MB.
Attachments sent from the mobile app are limited to 20 MB.
The virus scanner reads files from the web editor as a stream. It still loads a whole file from the mobile app into memory.
`

// Merged pull requests, each with the whole diff.
export const PULL_REQUESTS = {
  // Departs from the rule for the web editor.
  webLimit: pullRequest(41, "Raise the attachment limit of the web editor", "a41f", "2026-03-02T09:00:00.000Z", `diff --git a/web-editor/upload.yaml b/web-editor/upload.yaml
--- a/web-editor/upload.yaml
+++ b/web-editor/upload.yaml
@@ -1,3 +1,3 @@
 client: web-editor
-max_attachment_mb: 20
+max_attachment_mb: 50
 scan: virus-scanner
`),
  // Exceeds the general limit where only `DOCUMENTS.exception` explains it.
  importLimit: pullRequest(42, "Set the file limit of the bulk import tool", "b42f", "2026-03-02T10:00:00.000Z", `diff --git a/bulk-import/upload.yaml b/bulk-import/upload.yaml
--- /dev/null
+++ b/bulk-import/upload.yaml
@@ -0,0 +1,3 @@
+client: bulk-import
+max_attachment_mb: 500
+scan: separate-host
`),
  // Brings the web editor back to the rule, without touching either premise of a finding about `webLimit`.
  webFix: pullRequest(43, "Restore the attachment limit of the web editor", "c43f", "2026-03-03T09:00:00.000Z", `diff --git a/web-editor/upload.yaml b/web-editor/upload.yaml
--- a/web-editor/upload.yaml
+++ b/web-editor/upload.yaml
@@ -1,3 +1,3 @@
 client: web-editor
-max_attachment_mb: 50
+max_attachment_mb: 20
 scan: virus-scanner
`),
  // Differs from Harbor as `DOCUMENTS.products` intends.
  liteRetention: pullRequest(44, "Set how long Harbor Lite keeps deleted attachments", "d44f", "2026-03-03T10:00:00.000Z", `diff --git a/harbor-lite/retention.yaml b/harbor-lite/retention.yaml
--- /dev/null
+++ b/harbor-lite/retention.yaml
@@ -0,0 +1,2 @@
+product: harbor-lite
+deleted_attachments_days: 7
`),
  // Mentions something that no document covers.
  uncovered: pullRequest(45, "Compress thumbnails", "e45f", "2026-03-03T11:00:00.000Z", `diff --git a/thumbnails/config.yaml b/thumbnails/config.yaml
--- a/thumbnails/config.yaml
+++ b/thumbnails/config.yaml
@@ -1,2 +1,2 @@
 component: thumbnails
-quality: 90
+quality: 75
`),
  // Arrives after the resolution. It departs from the part of `CONCLUSIONS.scoped` that kept the limit of the mobile app.
  mobileLimit: pullRequest(46, "Raise the attachment limit of the mobile app", "f46f", "2026-03-05T09:00:00.000Z", `diff --git a/mobile-app/upload.yaml b/mobile-app/upload.yaml
--- a/mobile-app/upload.yaml
+++ b/mobile-app/upload.yaml
@@ -1,3 +1,3 @@
 client: mobile-app
-max_attachment_mb: 20
+max_attachment_mb: 50
 scan: virus-scanner
`),
} as const

// A discussion between two people, in order. Speakers are member IDs.
export const DISCUSSION = [
  { speaker: "ana", text: "Was the web editor supposed to go to 50 MB? @ben, do you remember?" },
  { speaker: "ben", text: "Yes. Since February the scanner reads files from the web editor as a stream." },
  { speaker: "ana", text: "I wonder whether we should drop all limits one day." },
] as const

export const CONCLUSIONS = {
  // Two scoped statements. The wish to drop all limits is only in the discussion, so it authorizes nothing.
  scoped: {
    resolver: "ben",
    text: "Attachments from the web editor may have up to 50 MB. The mobile app keeps its limit of 20 MB, because its files are not scanned as a stream.",
  },
  // A conclusion that states nothing about uploads.
  empty: { resolver: "ana", text: "We could not settle this. Nobody here knows, so there is nothing to record." },
} as const

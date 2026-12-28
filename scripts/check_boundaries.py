#!/usr/bin/env python3
"""Checks that the projects of this repository stay independent of each other.

web/ (Node and pnpm) and backend/ (Bun) meet only in contracts/ and openapi/. The imports inside each project are the
subject of its own boundary test. Standard library only, so it runs without either toolchain.
"""

import json
import posixpath
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROJECTS = ("contracts", "openapi", "web", "backend")
SHARED = {"contracts": "@beliefloop/contracts", "openapi": "@beliefloop/api"}
MANIFESTS = {name: json.loads((ROOT / name / "package.json").read_text(encoding="utf-8")) for name in PROJECTS}

SOURCE_SUFFIXES = {".ts", ".tsx", ".js", ".mjs", ".css"}
SKIPPED_DIRS = {"node_modules", "dist", "public"}
# At the start of a statement, or as a call. A name inside a text of a test is none.
IMPORT_PATTERN = re.compile(
    r"^\s*(?:import|export)\b[^\"'`;]*?\bfrom\s*[\"']([^\"']+)[\"']"
    r"|^\s*(?:import|@import)\s+[\"']([^\"']+)[\"']"
    r"|\b(?:import|require)\(\s*[\"']([^\"']+)[\"']",
    re.MULTILINE,
)
PLATFORM_PATTERN = re.compile(r"\b(?:Bun\.\w|process\.(?:env|cwd|argv)|import\.meta|window\.|document\.\w+\(|localStorage|sessionStorage|navigator\.|__dirname)")
COMMENT_PATTERN = re.compile(r"//.*$", re.MULTILINE)
# What the package managers and the projects need, and nothing of it at the root.
ROOT_FORBIDDEN = ("package.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "pnpm-workspace.yaml", "package-lock.json", "yarn.lock", "bunfig.toml", "turbo.json", "nx.json")
LOCKFILES = {"backend/bun.lock", "web/pnpm-lock.yaml"}
LOCKFILE_NAMES = {"bun.lock", "bun.lockb", "pnpm-lock.yaml", "package-lock.json", "yarn.lock"}
# The generated package is tested and made by the backend, so its files may be named there by their path.
OPENAPI_USERS = ("backend/tests/sdk/",)
# They hold examples of what they refuse, as text.
BOUNDARY_TESTS = {"backend/tests/contract/boundaries.test.ts", "web/tests/boundaries.test.ts"}


def package_of(specifier):
    parts = specifier.split("/")
    return "/".join(parts[:2]) if specifier.startswith("@") else parts[0]


def declared(project, *fields):
    return {name for field in fields for name in MANIFESTS[project].get(field, {})}


def allowed_packages(file):
    project = file.split("/")[0]
    if project == "contracts":
        return declared("contracts", "dependencies", "peerDependencies")
    if project == "openapi":
        return declared("openapi", "devDependencies") if file == "openapi/openapi-ts.config.ts" else set()
    if file.startswith("web/src/"):
        # The style sheets import tailwindcss, which only the build needs.
        return declared("web", "dependencies") | ({"tailwindcss"} if file.endswith(".css") else set())
    if file.startswith(("backend/src/", "backend/db/")) and not file.endswith("drizzle.config.ts"):
        # The build puts the shared packages into the server, so the image does not install them.
        return declared("backend", "dependencies") | set(SHARED.values())
    return declared(project, "dependencies", "devDependencies")


def problems_of(file, text):
    project = file.split("/")[0]
    found = []
    for match in IMPORT_PATTERN.finditer(text):
        specifier = next(group for group in match.groups() if group)
        if specifier.startswith("."):
            target = posixpath.normpath(posixpath.join(posixpath.dirname(file), specifier))
            if target.split("/")[0] == project or (target.startswith("openapi") and file.startswith(OPENAPI_USERS)):
                continue
            found.append(f"{file}: imports {target}, which is outside {project}/")
        elif specifier.startswith("@/"):
            if project != "web":
                found.append(f"{file}: imports {specifier}, an alias of web/")
        elif specifier.startswith(("node:", "bun:")) or specifier == "bun":
            runtime = specifier.split(":")[0]
            if project == "contracts" or (project == "openapi" and runtime == "bun") or (project == "web" and runtime == "bun"):
                found.append(f"{file}: imports {specifier}, which not every platform has")
        elif package_of(specifier) not in allowed_packages(file):
            found.append(f"{file}: imports {specifier}, which its package.json does not declare for this use")
    if project == "contracts":
        for match in PLATFORM_PATTERN.finditer(COMMENT_PATTERN.sub("", text)):
            found.append(f"{file}: uses {match.group(0)}, which not every platform has")
    return found


# The check has to notice these, and to leave the others alone.
FLAGGED = (
    ("web/src/example.tsx", 'import { createApi } from "../../backend/src/http/api"'),
    ("web/src/example.tsx", 'import { Belief } from "../../contracts"'),
    ("web/src/example.tsx", 'import { Hono } from "hono"'),
    ("web/src/example.tsx", 'import { defineConfig } from "vite"'),
    ("web/tests/example.test.ts", 'import { expect } from "bun:test"'),
    ("backend/src/example.ts", 'import { cn } from "../../web/src/lib/utils"'),
    ("backend/src/example.ts", 'import { Belief } from "../../contracts"'),
    ("backend/src/example.ts", 'import { useState } from "react"'),
    ("backend/src/example.ts", 'import { createDocument } from "zod-openapi"'),
    ("backend/tests/example.test.ts", 'const client = await import("../../web/src/api/client")'),
    ("contracts/example.ts", 'import type { Config } from "../backend/src/shared/config"'),
    ("contracts/example.ts", 'import { readFile } from "node:fs/promises"'),
    ("contracts/example.ts", "export const limit = Number(process.env.LIMIT)"),
    ("openapi/index.ts", 'export * from "../contracts"'),
)
ALLOWED = (
    ("web/src/example.tsx", 'import { Belief } from "@beliefloop/contracts"\nimport { cn } from "@/lib/utils"'),
    ("backend/src/example.ts", 'import { SQL } from "bun"\nimport { Belief } from "@beliefloop/contracts/http"'),
    ("contracts/example.ts", 'import { z } from "zod"\nimport { Id } from "./primitives"'),
)


def check_itself(errors):
    errors.extend(f"the check misses: {file}: {text}" for file, text in FLAGGED if not problems_of(file, text))
    errors.extend(f"the check refuses: {file}: {text}" for file, text in ALLOWED if problems_of(file, text))


def check_imports(errors):
    for project in PROJECTS:
        files = [path for path in (ROOT / project).rglob("*") if path.suffix in SOURCE_SUFFIXES and not SKIPPED_DIRS.intersection(path.relative_to(ROOT).parts)]
        if not files:
            errors.append(f"{project}/ has no source files")
        for path in sorted(files):
            file = path.relative_to(ROOT).as_posix()
            if file not in BOUNDARY_TESTS:
                errors.extend(problems_of(file, path.read_text(encoding="utf-8")))


def check_manifests(errors):
    errors.extend(f"{name} stands at the root. Each project has its own" for name in ROOT_FORBIDDEN if (ROOT / name).exists())
    found = {path.relative_to(ROOT).as_posix() for project in PROJECTS for path in (ROOT / project).rglob("*") if path.name in LOCKFILE_NAMES and "node_modules" not in path.parts}
    if found != LOCKFILES:
        errors.append(f"the lockfiles are {sorted(found)} and not {sorted(LOCKFILES)}")
    managers = {project: MANIFESTS[project].get("packageManager", "").split("@")[0] for project in ("web", "backend")}
    if managers != {"web": "pnpm", "backend": "bun"}:
        errors.append(f"the package managers are {managers}")
    for project, foreign in (("web", r"\b(?:bunx?|npm|npx|yarn)\b"), ("backend", r"\b(?:pnpm|npm|npx|yarn|vite)\b")):
        for name, command in MANIFESTS[project]["scripts"].items():
            if re.search(foreign, command):
                errors.append(f"{project}/package.json: `{name}` needs a tool of another project: {command}")


def check_shared_versions(errors):
    """The contracts export schemas that both projects combine with their own, so there is one version of zod."""
    versions = {
        "contracts": MANIFESTS["contracts"]["peerDependencies"]["zod"],
        "web": MANIFESTS["web"]["dependencies"].get("zod"),
        "backend": MANIFESTS["backend"]["dependencies"].get("zod"),
    }
    if len(set(versions.values())) != 1:
        errors.append(f"zod has several versions: {versions}")
    for project in ("web", "backend"):
        every = {**MANIFESTS[project]["dependencies"], **MANIFESTS[project]["devDependencies"]}
        for folder, name in SHARED.items():
            value = every.get(name, "")
            if not value.startswith(("link:", "workspace:")):
                errors.append(f"{project}/package.json: {name} has to be a link to {folder}/ and not {value or 'missing'}, because a copy gets out of date")


def check_bun_version(errors):
    """`packageManager` of the backend decides. Who changes it finds here what else names the version."""
    version = MANIFESTS["backend"]["packageManager"].split("@")[1]
    places = {
        "Dockerfile": r"oven/bun:([\d.]+)",
        "tests/acceptance/compose.yaml": r"oven/bun:([\d.]+)",
        "backend/mise.toml": r'bun = "([\d.]+)"',
        "docs/development.md": r"(?:pinned Bun\*\*, |bun-v)(\d+\.\d+\.\d+)",
        "backend/package.json": r'"@types/bun": "([\d.]+)"',
    }
    for file, pattern in places.items():
        found = set(re.findall(pattern, (ROOT / file).read_text(encoding="utf-8")))
        if found != {version}:
            errors.append(f"{file}: names Bun {sorted(found) or 'nowhere'} and backend/package.json names {version}")


def check_paths(errors):
    """`bun test --changed` finds the shared packages by these paths. One that is missing would skip tests without a word."""
    text = (ROOT / "backend" / "tsconfig.json").read_text(encoding="utf-8")
    paths = dict(re.findall(r'"(@beliefloop/[^"]+)": \["([^"]+)"\]', text))
    expected = {
        SHARED[folder] + entry[1:]: f"../{folder}/{file[2:]}"
        for folder in SHARED
        for entry, file in MANIFESTS[folder]["exports"].items()
    }
    if paths != expected:
        errors.append(f"backend/tsconfig.json: `paths` has to name what the shared packages export: {expected}")


CHECKS = (check_itself, check_imports, check_manifests, check_shared_versions, check_bun_version, check_paths)


def main():
    errors = []
    for check in CHECKS:
        check(errors)
    for error in errors:
        print(f"FAIL {error}")
    print(f"{len(CHECKS)} checks, {len(errors)} problems")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

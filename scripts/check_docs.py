#!/usr/bin/env python3
"""Deterministic checks for the repository's agent-facing context.

Checks relative Markdown and HTML links and image sources, CLAUDE.md imports, skill frontmatter,
the .claude/skills link, the AGENTS.md size budget, and that .env.example names what compose.yaml reads.
Standard library only, so it runs before any product stack exists.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILLS_DIR = ROOT / ".agents" / "skills"
CLAUDE_SKILLS_LINK = ROOT / ".claude" / "skills"
AGENTS_FILE = ROOT / "AGENTS.md"
CLAUDE_FILE = ROOT / "CLAUDE.md"

COMPOSE_FILE = ROOT / "compose.yaml"
ENV_EXAMPLE_FILE = ROOT / ".env.example"

AGENTS_MAX_LINES = 120
SKILL_NAME_MAX = 64
SKILL_DESCRIPTION_MAX = 1024
SKILL_NAME_PATTERN = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

SKIPPED_DIRS = {".git", ".claude", "node_modules", ".venv"}
EXTERNAL_PREFIXES = ("http://", "https://", "mailto:", "#")
LINK_PATTERN = re.compile(r"\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
HTML_REF_PATTERN = re.compile(r"<(?:a|img|source)\b[^>]*?\b(?:href|src|srcset)=\"([^\"]+)\"")
# A locked input of an evaluation. A change of it, even of a link in its README, would make another evaluation.
FROZEN_DIR = ROOT / "backend" / "evals" / "publishing-defaults"
FENCE_PATTERN = re.compile(r"^(```|~~~).*?^\1", re.MULTILINE | re.DOTALL)
INLINE_CODE_PATTERN = re.compile(r"`[^`\n]*`")
COMPOSE_VARIABLE_PATTERN = re.compile(r"\$\{([A-Z][A-Z0-9_]*)")
ENV_VARIABLE_PATTERN = re.compile(r"^(?:# )?([A-Z][A-Z0-9_]*)=", re.MULTILINE)
FRONTMATTER_PATTERN = re.compile(r"\A---\n(.*?)\n---\n", re.DOTALL)


def markdown_files():
    for path in ROOT.rglob("*.md"):
        if not SKIPPED_DIRS.intersection(path.relative_to(ROOT).parts) and FROZEN_DIR not in path.parents:
            yield path


def check_links(errors):
    for path in markdown_files():
        text = FENCE_PATTERN.sub("", path.read_text(encoding="utf-8"))
        text = INLINE_CODE_PATTERN.sub("", text)
        for target in LINK_PATTERN.findall(text) + HTML_REF_PATTERN.findall(text):
            if target.startswith(EXTERNAL_PREFIXES):
                continue
            resolved = (path.parent / target.split("#", 1)[0]).resolve()
            if not resolved.exists():
                errors.append(f"{path.relative_to(ROOT)}: broken link -> {target}")


def check_claude_imports(errors):
    if not CLAUDE_FILE.exists():
        errors.append("CLAUDE.md is missing")
        return
    for line in CLAUDE_FILE.read_text(encoding="utf-8").splitlines():
        if line.startswith("@") and not (ROOT / line[1:].strip()).exists():
            errors.append(f"CLAUDE.md: import target missing -> {line}")


def parse_frontmatter(text):
    match = FRONTMATTER_PATTERN.match(text)
    if not match:
        return None
    fields = {}
    for line in match.group(1).splitlines():
        key, sep, value = line.partition(":")
        if sep:
            fields[key.strip()] = value.strip()
    return fields


def check_skills(errors):
    skill_dirs = [d for d in sorted(SKILLS_DIR.iterdir()) if d.is_dir()] if SKILLS_DIR.exists() else []
    if not skill_dirs:
        errors.append(".agents/skills has no skills")
    for skill_dir in skill_dirs:
        label = skill_dir.relative_to(ROOT)
        skill_file = skill_dir / "SKILL.md"
        if not skill_file.exists():
            errors.append(f"{label}: SKILL.md missing")
            continue
        fields = parse_frontmatter(skill_file.read_text(encoding="utf-8"))
        if fields is None:
            errors.append(f"{label}/SKILL.md: no YAML frontmatter")
            continue
        name = fields.get("name", "")
        description = fields.get("description", "")
        if name != skill_dir.name:
            errors.append(f"{label}/SKILL.md: name '{name}' must equal directory name")
        if not SKILL_NAME_PATTERN.match(name) or len(name) > SKILL_NAME_MAX:
            errors.append(f"{label}/SKILL.md: invalid name '{name}'")
        if not description or len(description) > SKILL_DESCRIPTION_MAX:
            errors.append(f"{label}/SKILL.md: description must be 1-{SKILL_DESCRIPTION_MAX} chars")


def check_claude_skills_link(errors):
    if not CLAUDE_SKILLS_LINK.is_symlink() or CLAUDE_SKILLS_LINK.resolve() != SKILLS_DIR.resolve():
        errors.append(".claude/skills must be a symlink to ../.agents/skills")


def check_agents_size(errors):
    line_count = len(AGENTS_FILE.read_text(encoding="utf-8").splitlines())
    if line_count > AGENTS_MAX_LINES:
        errors.append(f"AGENTS.md has {line_count} lines; budget is {AGENTS_MAX_LINES}")


def check_env_example(errors):
    read = set(COMPOSE_VARIABLE_PATTERN.findall(COMPOSE_FILE.read_text(encoding="utf-8")))
    named = set(ENV_VARIABLE_PATTERN.findall(ENV_EXAMPLE_FILE.read_text(encoding="utf-8")))
    for variable in sorted(read - named):
        errors.append(f".env.example: does not name {variable}, which compose.yaml reads")


CHECKS = (check_links, check_claude_imports, check_skills, check_claude_skills_link, check_agents_size, check_env_example)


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

#!/usr/bin/env python3
"""Sync the embedded app-source constants in install.py from the live app/.

Regenerates the "Application source files" section (constants + files dict) in
install.py so the installer and the repo stay identical. Run from the repo root:

    python3 scripts/sync-installer.py

This rewrites install.py in place. It preserves the existing constant names,
ordering and dict layout, and adds any app files that are missing. UI components
are intentionally excluded (they are handled by write_ui_fallbacks).
"""

import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INSTALL = os.path.join(ROOT, "install.py")
APP_SRC = os.path.join(ROOT, "src")
# The installer scaffolds create-next-app with --src-dir, so the live repo's
# src/ tree is written into app/src/ inside the generated project.
WRITE_PREFIX = os.path.join("app", "src")

HEADER = """# --------------------------------------------------------------------------
# Application source files
# --------------------------------------------------------------------------

# NOTE: generated from the live app by scripts/sync-installer.py. Do not hand-edit."""


def escape_single(s):
    """Single-quoted Python literal matching install.py's existing style."""
    out = ["'"]
    for ch in s:
        if ch == "'":
            out.append("\\'")
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        else:
            out.append(ch)
    out.append("'")
    return "".join(out)


def disk_path(write_rel):
    """Map an app/src/... write path back to its live src/... location."""
    rel = write_rel[len("app/src/"):] if write_rel.startswith("app/src/") else write_rel
    return os.path.join(ROOT, "src", rel.replace("/", os.sep))


def _sanitize(seg):
    """Make a path segment a valid Python identifier chunk."""
    seg = seg.replace("[", "").replace("]", "")
    seg = seg.replace("(", "").replace(")", "")
    seg = seg.replace("-", "_").replace(".", "_")
    return seg


def _suffix(filename):
    return "TSX" if filename.endswith(".tsx") else "TS"


def const_name_for(path):
    """Map an app/src relative path to its embedded constant name."""
    rel = path[len("app/src/"):]
    parts = rel.split("/")
    if parts[0] == "proxy.ts":
        return "PROXY_TS"
    if parts[0] == "instrumentation.ts":
        return "INSTRUMENTATION_TS"
    if parts[0] == "instrumentation.node.ts":
        return "INSTRUMENTATION_NODE_TS"
    if parts[0] == "app":
        sub = parts[1:]
        if sub[0] == "api":
            stem = "_".join(_sanitize(s) for s in sub[1:])
            return ("APP_API_" + stem).upper()
        if sub[0] == "dashboard":
            rest = sub[1:]
            if len(rest) == 1:
                stem = _sanitize(rest[0].rsplit(".", 1)[0])
                return ("APP_DASHBOARD_" + stem + "_TSX").upper()
            # nested like billing/settings/page.tsx -> APP_DASHBOARD_BILLING_SETTINGS_PAGE_TSX
            dirs = rest[:-1]
            page = rest[-1].rsplit(".", 1)[0]
            stem = "_".join(_sanitize(s) for s in dirs + [_sanitize(page)])
            return ("APP_DASHBOARD_" + stem + "_TSX").upper()
        if sub[0] == "layout.tsx":
            return "APP_LAYOUT_TSX"
        if sub[0] == "page.tsx":
            return "APP_PAGE_TSX"
        if sub[0] == "globals.css":
            return "APP_GLOBALS_CSS"
        if sub[0] == "login":
            return "APP_LOGIN_PAGE_TSX"
        # catch-all: strip extension, sanitize every segment (handles
        # (group)/[param] route folders), append extension-derived suffix.
        stem_parts = [s if i == len(sub) - 1 else s for i, s in enumerate(sub)]
        last = stem_parts[-1].rsplit(".", 1)[0]
        stem = "_".join(_sanitize(s) for s in stem_parts[:-1] + [last])
        return ("APP_" + stem + "_" + _suffix(sub[-1])).upper()
    if parts[0] == "components":
        stem_parts = parts[1:]
        last = stem_parts[-1].rsplit(".", 1)[0]
        stem = "_".join(_sanitize(s) for s in stem_parts[:-1] + [_sanitize(last)])
        return ("COMPONENTS_" + stem + "_" + _suffix(parts[-1])).upper()
    if parts[0] == "lib":
        stem_parts = parts[1:]
        last = stem_parts[-1].rsplit(".", 1)[0]
        stem = "_".join(_sanitize(s) for s in stem_parts[:-1] + [_sanitize(last)])
        return ("LIB_" + stem + "_" + _suffix(parts[-1])).upper()
    raise ValueError("unmapped path: " + path)


def collect_app_files():
    """Return a sorted list of src/ relative paths to embed, mapped to their
    app/src/ write paths."""
    out = []
    for root, _dirs, files in os.walk(APP_SRC):
        for f in files:
            if not f.endswith((".ts", ".tsx", ".css")):
                continue
            rel = os.path.relpath(os.path.join(root, f), APP_SRC)
            if rel.startswith("components/ui/"):
                continue
            write_rel = os.path.join(WRITE_PREFIX, rel).replace(os.sep, "/")
            out.append(write_rel)
    return sorted(out)


def parse_files_dict(body):
    """Extract ordered (path, const) pairs from the files dict literal."""
    for path, const in re.findall(r'"([^"]+)":\s*([A-Z0-9_]+)', body):
        yield path, const


def main():
    src = open(INSTALL, encoding="utf-8").read()

    start_marker = "# Application source files"
    start = src.find(start_marker)
    if start < 0:
        raise SystemExit("start marker not found")
    next_func_marker = "def ensure_project_dir():"
    next_func = src.find(next_func_marker)
    if next_func < 0:
        raise SystemExit("next function marker not found")
    span = src[start:next_func]

    # dict entries from current file (preserve order)
    dict_m = re.search(r"files\s*=\s*\{", span)
    if not dict_m:
        raise SystemExit("files dict not found in span")
    # find closing brace of dict
    depth = 1
    k = dict_m.end()
    while k < len(span):
        if span[k] == "{":
            depth += 1
        elif span[k] == "}":
            depth -= 1
            if depth == 0:
                dict_body = span[dict_m.end():k]
                break
        k += 1
    dict_entries = list(parse_files_dict(dict_body))

    path_to_const = {path: const for path, const in dict_entries}

    # Prefer generated names so identifiers stay unique (empty/colliding
    # names from older syncs would overwrite each other in Python).
    for rel in collect_app_files():
        path_to_const[rel] = const_name_for(rel)

    seen_const = {}
    order = []
    known = set()
    for p, _old in dict_entries:
        if not os.path.exists(disk_path(p)):
            continue
        const = path_to_const[p]
        if const in seen_const:
            const = const + "_" + _sanitize(p.replace("/", "_"))[:24].upper()
        seen_const[const] = p
        path_to_const[p] = const
        order.append((p, const))
        known.add(p)
    for rel in sorted(collect_app_files()):
        if rel in known:
            continue
        const = path_to_const[rel]
        if const in seen_const:
            const = const + "_" + _sanitize(rel.replace("/", "_"))[:24].upper()
        seen_const[const] = rel
        path_to_const[rel] = const
        order.append((rel, const))
        known.add(rel)

    constants_block = [HEADER]
    for rel, const in order:
        disk = open(disk_path(rel), encoding="utf-8").read()
        constants_block.append(const + " = " + escape_single(disk))

    dict_lines = [
        "",
        "def write_source_files():",
        '    log("Writing application source files")',
        "    files = {",
    ]
    for rel, const in order:
        dict_lines.append('        "%s": %s,' % (rel, const))
    dict_lines += [
        "    }",
        "    for rel, content in files.items():",
        "        write_file(rel, content)",
        "",
    ]

    new_span = "\n\n".join(constants_block) + "\n" + "\n".join(dict_lines) + "\n\n"
    new_src = src[:start] + new_span + src[next_func:]

    open(INSTALL, "w", encoding="utf-8").write(new_src)
    print("Resynced %d files into install.py (%d new)." % (len(order), len(order) - len(dict_entries)))


if __name__ == "__main__":
    sys.exit(main())

"""Synthesise a VHDL project with GHDL and write a SiliconBench project package."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STANDARDS = {"VHDL_1987": "87", "VHDL_1993": "93c", "VHDL_2008": "08"}
STANDARD_NAMES = {"87": "VHDL-1987", "93c": "VHDL-1993", "08": "VHDL-2008"}


def read_qsf(path):
    text = open(path, encoding="utf-8", errors="replace").read()
    folder = os.path.dirname(os.path.abspath(path))
    sources, top, version = [], None, None
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        m = re.match(r'\s*set_global_assignment\s+-name\s+(\w+)\s+(?:"([^"]*)"|\{([^}]*)\}|(\S+))', line)
        if not m:
            continue
        name, value = m.group(1).upper(), (m.group(2) or m.group(3) or m.group(4) or "").strip()
        if name == "VHDL_FILE":
            sources.append(os.path.normpath(os.path.join(folder, value)))
        elif name in ("VERILOG_FILE", "SYSTEMVERILOG_FILE"):
            sys.exit(f"Verilog source in the project ({value}): only VHDL sources are supported")
        elif name == "TOP_LEVEL_ENTITY":
            top = value
        elif name == "VHDL_INPUT_VERSION":
            version = value
    if not sources:
        sys.exit(f"No VHDL_FILE in {path}")
    if not top:
        sys.exit(f"TOP_LEVEL_ENTITY missing in {path}")
    return text, sources, top, STANDARDS.get(version or "VHDL_1993", "93c")


def find_ghdl(given):
    for c in [given, os.environ.get("GHDL"), shutil.which("ghdl")]:
        if c and os.path.isfile(c):
            return c
    sys.exit("GHDL not found: pass --ghdl or set the GHDL environment variable")


def synthesise(ghdl, sources, top, std, generics):
    with tempfile.TemporaryDirectory(prefix="siliconbench_") as work:
        base = [ghdl, "-a", f"--std={std}", f"--workdir={work}"]
        for s in sources:
            r = subprocess.run(base + [s], capture_output=True, text=True)
            if r.returncode:
                sys.exit(f"GHDL failed to analyse {s}:\n{r.stderr}")
        cmd = [ghdl, "--synth", f"--std={std}", f"--workdir={work}", "--out=verilog"] + [f"-g{g}" for g in generics] + [top]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode:
            sys.exit(f"GHDL synthesis failed:\n{r.stderr}")
        return "\n".join(l for l in r.stdout.splitlines() if not l.lstrip().startswith("/*#")) + "\n"


def main():
    p = argparse.ArgumentParser(description="Package a Quartus project for SiliconBench")
    p.add_argument("qsf", help="Quartus .qsf project file")
    p.add_argument("-g", "--generic", action="append", default=[], help="top-level generic, NAME=VALUE")
    p.add_argument("--clock-hz", type=float, default=50_000_000, help="clock rate the synthesised design assumes")
    p.add_argument("--ghdl", help="path to the GHDL executable")
    p.add_argument("--board", default="c5g", help="board id from public/boards (default: c5g)")
    p.add_argument("--name", help="project name shown in the app")
    p.add_argument("--out", help="output .json package")
    p.add_argument("--roles", help="JSON file with the role of each board component in the project")
    p.add_argument("--docs", help="JSON file with documentation pages shown in the Docs view")
    p.add_argument("--tests", help="JSON file with test suites shown in the Tests view")
    p.add_argument("--html", help="also write a single-file page with the project preloaded (needs Node and npm run build:single)")
    p.add_argument("--extension", help="HTML snippet run after the app starts (single-file page only)")
    p.add_argument("--legacy-api", action="store_true", help="expose the window.simulador API for older extensions")
    p.add_argument("--title")
    p.add_argument("--subtitle")
    a = p.parse_args()
    if not os.path.isfile(os.path.join(ROOT, "public", "boards", a.board, "board.json")):
        boards = sorted(d for d in os.listdir(os.path.join(ROOT, "public", "boards")) if os.path.isdir(os.path.join(ROOT, "public", "boards", d)))
        sys.exit(f"Unknown board {a.board}. Boards: {', '.join(boards)}")
    qsf, sources, top, std = read_qsf(a.qsf)
    netlist = synthesise(find_ghdl(a.ghdl), sources, top, std, a.generic)
    project = {
        "format": "siliconbench-project",
        "formatVersion": 1,
        "name": a.name or os.path.splitext(os.path.basename(a.qsf))[0],
        "board": a.board,
        "top": top,
        "clockHz": a.clock_hz,
        "netlist": netlist,
        "constraints": {"name": os.path.basename(a.qsf), "text": qsf},
        "details": [["VHDL sources", str(len(sources))], ["Standard", STANDARD_NAMES[std]]] + ([["Generics", ", ".join(a.generic)]] if a.generic else []),
    }
    if a.roles:
        r = json.load(open(a.roles, encoding="utf-8"))
        project["roles"] = r.get("roles", r.get("papeis", r))
        if "label" in r or "rotulo" in r:
            project["roleLabel"] = r.get("label", r.get("rotulo"))
    if a.tests:
        project["tests"] = json.load(open(a.tests, encoding="utf-8"))
    if a.docs:
        project["docs"] = json.load(open(a.docs, encoding="utf-8"))
    out = a.out or os.path.join(os.path.dirname(os.path.abspath(a.qsf)), "siliconbench_project.json")
    json.dump(project, open(out, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"Package written to {out}")
    if a.html:
        cmd = ["node", os.path.join(ROOT, "tools", "build-single.mjs"), "--project", out, "--out", a.html]
        for flag, value in (("--title", a.title), ("--subtitle", a.subtitle), ("--extension", a.extension)):
            if value:
                cmd += [flag, value]
        if a.legacy_api:
            cmd.append("--legacy-api")
        sys.exit(subprocess.run(cmd).returncode)


if __name__ == "__main__":
    main()

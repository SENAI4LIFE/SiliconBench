import argparse
import math
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

if sys.version_info < (3, 8):
    sys.exit("Python 3.8 or newer is required")

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
STANDARDS = {"VHDL_1987": "87", "VHDL_1993": "93c", "VHDL_2008": "08"}
STANDARD_NAMES = {"87": "VHDL-1987", "93c": "VHDL-1993", "08": "VHDL-2008"}
STANDARD_FLAGS = {"87": "87", "93": "93c", "08": "08"}


def read_qsf(path, given_sources=None, given_top=None):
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
            sources.append(os.path.normpath(os.path.join(folder, value.replace("\\", "/"))))
        elif name in ("VERILOG_FILE", "SYSTEMVERILOG_FILE"):
            sys.exit(f"Verilog source in the project ({value}): only VHDL sources are supported")
        elif name == "TOP_LEVEL_ENTITY":
            top = value
        elif name == "VHDL_INPUT_VERSION":
            version = value
    if given_sources is not None:
        sources = [os.path.abspath(s) for s in given_sources]
    top = given_top or top
    if not sources:
        sys.exit(f"No VHDL_FILE in {path}: add the sources or pass --source")
    if not top:
        sys.exit(f"TOP_LEVEL_ENTITY missing in {path}: add it or pass --top")
    return text, sources, top, STANDARDS.get(version or "VHDL_1993", "93c")


def read_plain(path, sources, top, std):
    if not sources:
        sys.exit(f"{os.path.basename(path)} does not list sources: pass --source for each VHDL file")
    if not top:
        sys.exit(f"{os.path.basename(path)} does not name the top entity: pass --top")
    missing = [s for s in sources if not os.path.isfile(s)]
    if missing:
        sys.exit(f"Source not found: {missing[0]}")
    text = open(path, encoding="utf-8", errors="replace").read()
    return text, [os.path.abspath(s) for s in sources], top, STANDARD_FLAGS[std or "08"]


def find_ghdl(given):
    for c in [given, os.environ.get("GHDL"), shutil.which("ghdl")]:
        if c and os.path.isfile(c):
            return c
    sys.exit("GHDL not found: pass --ghdl or set the GHDL environment variable")


def run_tool(cmd, limit=120):
    if os.name == "nt":
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
    else:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        out, err = p.communicate(timeout=limit)
        return subprocess.CompletedProcess(cmd, p.returncode, out, err)
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            subprocess.run(["taskkill", "/pid", str(p.pid), "/t", "/f"], capture_output=True)
        else:
            try:
                os.killpg(p.pid, 9)
            except ProcessLookupError:
                pass
        for s in (p.stdout, p.stderr):
            s.close()
        p.wait(timeout=5)
        sys.exit(f"{os.path.basename(cmd[0])} did not finish within {limit} s")


def synthesise(ghdl, sources, top, std, generics):
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,127}", top):
        sys.exit(f"Top entity {top!r} is not a VHDL identifier")
    with tempfile.TemporaryDirectory(prefix="siliconbench_") as work:
        base = [ghdl, "-a", f"--std={std}", f"--workdir={work}"]
        for s in sources:
            r = run_tool(base + [s])
            if r.returncode:
                sys.exit(f"GHDL failed to analyse {s}:\n{r.stderr}")
        cmd = [ghdl, "--synth", f"--std={std}", f"--workdir={work}", "--out=verilog"] + [f"-g{g}" for g in generics] + [top]
        r = run_tool(cmd)
        if r.returncode:
            sys.exit(f"GHDL synthesis failed:\n{r.stderr}")
        return "\n".join(l for l in r.stdout.splitlines() if not l.lstrip().startswith("/*#")) + "\n"


def main():
    p = argparse.ArgumentParser(description="Package a VHDL project for SiliconBench")
    p.add_argument("qsf", metavar="constraints", help="Quartus .qsf project file, or a .xdc or .pcf pin file used with --top and --source")
    p.add_argument("--top", help="top entity (read from the .qsf when omitted)")
    p.add_argument("--source", action="append", default=[], help="VHDL source in analysis order; repeat for each file (read from the .qsf when omitted)")
    p.add_argument("--source-manifest", help="Explicit JSON source array; never fall back to QSF sources")
    p.add_argument("--std", choices=sorted(STANDARD_FLAGS), help="VHDL standard (read from the .qsf, else 08)")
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
    p.add_argument("--extension", help="trusted executable HTML only; runs with full page privileges, including project data and browser storage (single-file page only); never pass untrusted snippets")
    p.add_argument("--legacy-api", action="store_true", help="expose the window.simulador API for older extensions")
    p.add_argument("--sof", help="Quartus .sof built from this project; the page can then program the real board through tools/bridges/hw-bridge.mjs")
    p.add_argument("--include-quartus-reports", action="store_true", help="embed adjacent Quartus reports, which may contain local paths or account names")
    p.add_argument("--title")
    p.add_argument("--subtitle")
    a = p.parse_args()
    if not math.isfinite(a.clock_hz) or a.clock_hz <= 0:
        p.error("--clock-hz must be a positive number")
    sources = a.source or None
    if a.source_manifest is not None:
        sources = json.loads(a.source_manifest)
        if not isinstance(sources, list) or not all(isinstance(s, str) for s in sources):
            p.error("source manifest must be an array of paths")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", a.board) or not os.path.isfile(os.path.join(ROOT, "public", "boards", a.board, "board.json")):
        boards = sorted(d for d in os.listdir(os.path.join(ROOT, "public", "boards")) if os.path.isdir(os.path.join(ROOT, "public", "boards", d)))
        sys.exit(f"Unknown board {a.board}. Boards: {', '.join(boards)}")
    if not os.path.isfile(a.qsf):
        sys.exit(f"Constraints file not found: {a.qsf}")
    if a.qsf.lower().endswith((".xdc", ".pcf")):
        qsf, sources, top, std = read_plain(a.qsf, sources, a.top, a.std)
    else:
        qsf, sources, top, std = read_qsf(a.qsf, sources, a.top)
        std = STANDARD_FLAGS[a.std] if a.std else std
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
    if a.include_quartus_reports and not a.sof:
        p.error("--include-quartus-reports requires --sof")
    if a.sof:
        project["bitstream"] = read_bitstream(a.sof, a.include_quartus_reports)
    out = a.out or os.path.join(os.path.dirname(os.path.abspath(a.qsf)), "siliconbench_project.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(project, f, ensure_ascii=False, allow_nan=False)
    print(f"Package written to {out}")
    if a.html:
        cmd = ["node", os.path.join(ROOT, "tools", "build", "build-single.mjs"), "--project", out, "--out", a.html]
        for flag, value in (("--title", a.title), ("--subtitle", a.subtitle), ("--extension", a.extension)):
            if value:
                cmd += [flag, value]
        if a.legacy_api:
            cmd.append("--legacy-api")
        sys.exit(subprocess.run(cmd).returncode)


REPORTS = (("Flow", ".flow.rpt"), ("Analysis & Synthesis", ".map.summary"), ("Fitter", ".fit.summary"), ("Timing Analyzer", ".sta.summary"))


def read_bitstream(path, include_reports=False):
    if not path.lower().endswith(".sof") or not os.path.isfile(path):
        sys.exit("--sof requires a regular .sof file")
    maximum = 24 * 1024 * 1024
    with open(path, "rb") as source:
        data = source.read(maximum + 1)
    if not data or len(data) > maximum:
        sys.exit("The .sof must be between 1 byte and 24 MiB")
    name = re.sub(r"[^\w .-]", "_", os.path.basename(path)[:-4], flags=re.ASCII)[-80:] or "design"
    bitstream = {"name": name + ".sof", "sha256": hashlib.sha256(data).hexdigest(), "base64": base64.b64encode(data).decode("ascii")}
    if include_reports:
        reports = []
        stem = os.path.splitext(path)[0]
        for label, extension in REPORTS:
            if os.path.isfile(stem + extension):
                with open(stem + extension, encoding="utf-8", errors="replace") as source:
                    reports.append({"name": label, "text": source.read(256 * 1024)})
        bitstream["reports"] = reports
    return bitstream


if __name__ == "__main__":
    main()

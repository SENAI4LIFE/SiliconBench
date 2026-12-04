import { readFile, mkdir, writeFile, realpath, stat, readlink } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { scenarioComplete } from "../../src/core/tests.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { validateBoard } from "../../src/core/board.ts";
import { runTests } from "../../src/engine/headless.ts";
import { runCircuitTests, validateCircuitTests } from "../../src/circuit/scenario.ts";
import { readCircuit } from "../../src/circuit/model.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";

const usage = "Usage: npm run test:project -- project.json [--board-dir public/boards] [--circuit-tests tests.json] [--junit out.xml] [--json out.json]";
const xml = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const save = async (path, text) => { await mkdir(dirname(resolve(path)), { recursive: true }); await writeFile(path, text, "utf8"); };
const load = async (path, message) => { try { return JSON.parse(await readFile(path, "utf8")); } catch { throw new Error(t(message)); } };
const pathKey = path => process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path;
export const CYCLE_BUDGET = 5_000_000_000;
async function canonical(path) {
  try { return await realpath(path); }
  catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    try { return await canonical(resolve(dirname(path), await readlink(path))); }
    catch (linkError) { if (!["ENOENT", "EINVAL", "ENOTDIR"].includes(linkError.code)) throw linkError; }
    const parent = dirname(path);
    if (parent === path) return path;
    return resolve(await canonical(parent), basename(path));
  }
}
async function identity(path) {
  const name = pathKey(await canonical(resolve(path)));
  try { const info = await stat(path, { bigint: true }); return { name, file: info.ino ? `${info.dev}:${info.ino}` : null }; }
  catch (error) { if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; return { name, file: null }; }
}
async function distinctReports(outputs, inputs) {
  const reports = await Promise.all(outputs.map(identity)), protectedFiles = await Promise.all([...inputs].map(identity));
  const same = (a, b) => a.name === b.name || (a.file !== null && a.file === b.file);
  return reports.every((report, i) => ![...reports.slice(0, i), ...protectedFiles].some(input => same(report, input)));
}
function boardFile(root, id) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error(t("Board must be inside the board directory."));
  const path = resolve(root, id, "board.json");
  if (!path.startsWith(resolve(root) + sep)) throw new Error(t("Board must be inside the board directory."));
  return path;
}
const elapsed = start => ((performance.now() - start) / 1000).toFixed(6);

export async function main(args, { cwd = process.cwd(), log = console.log, error = console.error, lang = process.env.LANG } = {}) {
  const previous = getLang(); setLang(/^pt(?:[_-]|$)/i.test(lang ?? "") ? "pt" : "en");
  try { return await execute(args, cwd, log, error); } finally { setLang(previous); }
}

async function execute(args, cwd, log, logError) {
  const started = performance.now(), timestamp = new Date().toISOString();
  const options = { boardDir: resolve(cwd, "public/boards"), junit: resolve(cwd, "junit.xml") };
  const report = { status: "error", scenarios: [], errors: [] };
  const inputs = new Set();
  let reportsAllowed = true;

  try {
    const seen = new Set();
    const flags = new Map([["--board-dir", "boardDir"], ["--junit", "junit"], ["--json", "json"], ["--circuit-tests", "circuitTests"]]);
    if (args.length === 1 && args[0] === "--help") { log(t(usage)); return 0; }
    args.forEach((arg, i) => { if (!arg.startsWith("--") && !flags.has(args[i - 1])) inputs.add(resolve(cwd, arg)); });
    for (let i = 0; i < args.length; i++) {
      const arg = args[i], key = flags.get(arg);
      if (key) {
        if (seen.has(key) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(t(usage));
        seen.add(key); options[key] = resolve(cwd, args[++i]);
      } else if (arg.startsWith("--") || options.project) throw new Error(t(usage));
      else { options.project = resolve(cwd, arg); inputs.add(options.project); }
    }
    if (!options.project || !/\.(json|sbproj)$/i.test(options.project)) throw new Error(t(usage));
    const outputPaths = [options.junit, options.json].filter(Boolean).map(p => resolve(p));
    if (!await distinctReports(outputPaths, inputs)) { reportsAllowed = false; throw new Error(t("Report paths must be distinct from each other and the input files.")); }
    const project = normalizeProject(await load(options.project, "Cannot read project JSON."));
    let board;
    if (project.board) {
      const boardPath = boardFile(options.boardDir, project.board);
      inputs.add(boardPath);
      if (!await distinctReports(outputPaths, inputs)) { reportsAllowed = false; throw new Error(t("Report paths must be distinct from each other and the input files.")); }
      board = await load(boardPath, "Cannot read board JSON.");
      if (board.id !== project.board || validateBoard(board).length) throw new Error(t("Invalid board definition."));
    }
    if (options.circuitTests) inputs.add(options.circuitTests);
    if (!await distinctReports(outputPaths, inputs)) { reportsAllowed = false; throw new Error(t("Report paths must be distinct from each other and the input files.")); }
    if (!project.tests?.length && !options.circuitTests) throw new Error(t("Project has no test scenarios."));
    let budget = CYCLE_BUDGET;
    if (options.circuitTests) {
      const suite = validateCircuitTests(await load(options.circuitTests, "Cannot read circuit tests JSON."));
      if (!project.circuit) throw new Error(t("Project has no circuit."));
      for (const r of runCircuitTests(readCircuit(project.circuit), suite)) report.scenarios.push({ ...r, time: (r.wallMs / 1000).toFixed(6) });
    }
    for (const suite of project.tests ?? []) for (const scenario of suite.scenarios) {
      const scenarioStart = performance.now();
      try {
        const [result] = runTests(board, project, [{ ...suite, scenarios: [scenario] }], budget);
        budget -= result.cycles;
        const complete = scenarioComplete(scenario, result.checks.map(c => c.results));
        const status = result.status ?? (!complete ? "incomplete" : result.passed === result.total ? "passed" : "failed");
        report.scenarios.push({ ...result, status, time: elapsed(scenarioStart) });
      } catch (error) {
        report.scenarios.push({ suite: suite.name, scenario: scenario.name, status: "error", time: elapsed(scenarioStart), error: `${t("Scenario could not be completed.")} ${error instanceof Error ? error.message : ""}`.trim() });
      }
    }
    report.status = report.scenarios.length && report.scenarios.every(s => s.status === "not-applicable") ? "not-applicable"
      : report.scenarios.length && report.scenarios.every(s => s.status === "passed") ? "passed" : "failed";
  } catch (error) { report.errors.push(error instanceof Error ? error.message : t("Project tests could not be completed.")); }

  const cases = [...report.scenarios, ...report.errors.map(error => ({ suite: "SiliconBench", scenario: t("Project tests"), status: "error", time: "0.000000", error }))];
  const failures = cases.filter(s => s.status === "failed" || s.status === "incomplete").length, errors = cases.filter(s => s.status === "error").length;
  const skipped = cases.filter(s => s.status === "not-applicable").length;
  const metadata = `tests="${cases.length}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${elapsed(started)}" timestamp="${timestamp}" hostname="localhost"`;
  const junit = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites ${metadata}><testsuite name="SiliconBench" ${metadata}>\n${cases.map(s => {
    const detail = s.error ?? s.detail ?? (s.status === "incomplete" ? t("Scenario has no complete checks.") : s.checks?.filter(c => !c.pass).flatMap(c => c.results.filter(r => !r.pass).map(r => `${c.label}: ${r.text}`)).join("\n")) ?? "";
    const tag = s.status === "error" ? "error" : "failure";
    const result = s.status === "not-applicable" ? `<skipped>${xml(t("Not applicable without an FPGA board."))}</skipped>`
      : s.status === "passed" ? "" : `<${tag} type="${s.status}" message="${xml(detail)}">${xml(detail)}</${tag}>`;
    return `<testcase classname="${xml(s.suite)}" name="${xml(s.scenario)}" time="${s.time}">${result}</testcase>`;
  }).join("\n")}\n</testsuite></testsuites>\n`;
  try {
    const outputs = [options.junit, options.json].filter(Boolean);
    // Even argument/normalization errors must not turn a board alias into an output.
    if (options.project) {
      try {
        const project = JSON.parse(await readFile(options.project, "utf8"));
        if (typeof project.board === "string") inputs.add(boardFile(options.boardDir, project.board));
      } catch { /* Malformed input still has its own protected identity. */ }
    }
    reportsAllowed &&= await distinctReports(outputs, inputs);
    if (reportsAllowed) {
      await save(options.junit, junit);
      if (options.json) await save(options.json, JSON.stringify(report, null, 2) + "\n");
    } else if (!report.errors.length) { report.errors.push(t("Report paths must be distinct from each other and the input files.")); report.status = "error"; }
  } catch { report.errors.push(t("Cannot write test reports.")); report.status = "error"; }
  log(t("Project tests: {passed} passed, {failed} failed or incomplete, {errors} errors.", { passed: cases.filter(s => s.status === "passed").length, failed: failures, errors: errors + (report.status === "error" && !errors ? 1 : 0) }));
  if (skipped) log(t("{count} scenarios not applicable without an FPGA board.", { count: skipped }));
  for (const error of report.errors) logError(error);
  return report.status === "passed" || report.status === "not-applicable" ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));

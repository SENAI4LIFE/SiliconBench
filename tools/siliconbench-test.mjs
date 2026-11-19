import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeProject } from "../src/core/project.ts";
import { validateBoard } from "../src/core/board.ts";
import { runTests } from "../src/engine/headless.ts";
import { getLang, setLang, t } from "../src/ui/i18n.ts";

const usage = "Usage: npm run test:project -- project.json [--board-dir public/boards] [--junit out.xml] [--json out.json]";
const xml = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const save = async (path, text) => { await mkdir(dirname(resolve(path)), { recursive: true }); await writeFile(path, text, "utf8"); };
const load = async (path, message) => { try { return JSON.parse(await readFile(path, "utf8")); } catch { throw new Error(t(message)); } };

export async function main(args, { cwd = process.cwd(), log = console.log, error = console.error, lang = process.env.LANG } = {}) {
  const previous = getLang(); setLang(/^pt(?:[_-]|$)/i.test(lang ?? "") ? "pt" : "en");
  try { return await execute(args, cwd, log, error); } finally { setLang(previous); }
}

async function execute(args, cwd, log, logError) {
  const options = { boardDir: resolve(cwd, "public/boards"), junit: resolve(cwd, "junit.xml") };
  const report = { status: "error", scenarios: [], errors: [] };
  const inputs = new Set();
  let reportsAllowed = true;

  try {
    const seen = new Set();
    const flags = new Map([["--board-dir", "boardDir"], ["--junit", "junit"], ["--json", "json"]]);
    if (args.length === 1 && args[0] === "--help") { log(t(usage)); return 0; }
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
    if (new Set(outputPaths).size !== outputPaths.length || outputPaths.includes(resolve(options.project))) { reportsAllowed = false; throw new Error(t("Report paths must be distinct from each other and the input files.")); }
    const project = normalizeProject(await load(options.project, "Cannot read project JSON."));
    const root = resolve(options.boardDir), boardPath = resolve(root, project.board, "board.json");
    inputs.add(boardPath);
    if (!boardPath.startsWith(root + sep)) throw new Error(t("Board must be inside the board directory."));
    if (outputPaths.includes(boardPath)) { reportsAllowed = false; throw new Error(t("Report paths must be distinct from each other and the input files.")); }
    const board = await load(boardPath, "Cannot read board JSON.");
    if (board.id !== project.board || validateBoard(board).length) throw new Error(t("Invalid board definition."));
    if (!project.tests?.length) throw new Error(t("Project has no test scenarios."));
    for (const suite of project.tests) for (const scenario of suite.scenarios) {
      try {
        const [result] = runTests(board, project, [{ ...suite, scenarios: [scenario] }]);
        const expected = scenario.checks ? scenario.checks.length : scenario.steps.filter(s => s.expect?.length).length;
        const complete = expected > 0 && result.total === expected && result.checks.every(c => c.results.length > 0) &&
          !(scenario.checks ?? scenario.steps).some(c => c.expect?.some(x => "leds" in x && !x.indices.length));
        const status = !complete ? "incomplete" : result.passed === result.total ? "passed" : "failed";
        report.scenarios.push({ ...result, status });
      } catch (error) {
        report.scenarios.push({ suite: suite.name, scenario: scenario.name, status: "error", error: `${t("Scenario could not be completed.")} ${error instanceof Error ? error.message : ""}`.trim() });
      }
    }
    report.status = report.scenarios.length && report.scenarios.every(s => s.status === "passed") ? "passed" : "failed";
  } catch (error) { report.errors.push(error instanceof Error ? error.message : t("Project tests could not be completed.")); }

  const cases = [...report.scenarios, ...report.errors.map(error => ({ suite: "SiliconBench", scenario: t("Project tests"), status: "error", error }))];
  const failures = cases.filter(s => s.status === "failed" || s.status === "incomplete").length, errors = cases.filter(s => s.status === "error").length;
  const junit = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites tests="${cases.length}" failures="${failures}" errors="${errors}"><testsuite name="SiliconBench" tests="${cases.length}" failures="${failures}" errors="${errors}">\n${cases.map(s => {
    const detail = s.error ?? (s.status === "incomplete" ? t("Scenario has no complete checks.") : s.checks?.filter(c => !c.pass).flatMap(c => c.results.filter(r => !r.pass).map(r => `${c.label}: ${r.text}`)).join("\n")) ?? "";
    const tag = s.status === "error" ? "error" : "failure";
    return `<testcase classname="${xml(s.suite)}" name="${xml(s.scenario)}">${s.status === "passed" ? "" : `<${tag} type="${s.status}" message="${xml(detail)}">${xml(detail)}</${tag}>`}</testcase>`;
  }).join("\n")}\n</testsuite></testsuites>\n`;
  try {
    const outputs = [options.junit, options.json].filter(Boolean);
    reportsAllowed &&= new Set(outputs).size === outputs.length && outputs.every(path => !inputs.has(path));
    if (reportsAllowed) {
      await save(options.junit, junit);
      if (options.json) await save(options.json, JSON.stringify(report, null, 2) + "\n");
    }
  } catch { report.errors.push(t("Cannot write test reports.")); report.status = "error"; }
  log(t("Project tests: {passed} passed, {failed} failed or incomplete, {errors} errors.", { passed: cases.filter(s => s.status === "passed").length, failed: failures, errors: errors + (report.status === "error" && !errors ? 1 : 0) }));
  for (const error of report.errors) logError(error);
  return report.status === "passed" ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const MODULE_ORDER = [
  "domain/utils.js",
  "domain/league.js",
  "domain/knockout.js",
  "domain/simulation.js",
  "domain/scoring.js",
  "domain/storage.js",
  "services/firebase-config.js",
  "services/cloud-sync.js",
  "services/stats-adapter.js",
  "services/groups-service.js",
  "animations/broadcast-motion.js",
  "components/team-logo.js",
  "components/group-modal.js",
  "components/group-leaderboard-view.js",
  "components/standings-view.js",
  "components/matches-view.js",
  "components/draft-panel.js",
  "components/ranking-view.js",
  "components/evolution-chart.js",
  "charts/chart-data.js",
  "charts/chart-adapter.js",
  "charts/bump-chart.js",
  "charts/radar-chart.js",
  "charts/probs-bar-chart.js",
  "components/head-to-head-view.js",
  "app.js",
];

function stripEsmSyntax(source) {
  return source
    .replace(/^import\s+\{[\s\S]*?\}\s+from\s+["'][^"']+["'];\s*/gm, "")
    .replace(/^import\s+[^\n;]+;\s*/gm, "")
    .replace(/^export (?=(?:async )?function\b|const\b|let\b)/gm, "")
    .trimEnd();
}

function indent(text, spaces = 4) {
  const pad = " ".repeat(spaces);
  return text.replace(/\r\n/g, "\n").split("\n").map((l) => (l.length ? pad + l : "")).join("\n");
}

function loadEmbeddedData(rootDir) {
  const teams = JSON.parse(fs.readFileSync(path.join(rootDir, "data", "teams.json"), "utf8"));
  const index = JSON.parse(fs.readFileSync(path.join(rootDir, "data", "competitions", "index.json"), "utf8"));
  const competitions = index.competitions.map((entry) => {
    const comp = JSON.parse(fs.readFileSync(path.join(rootDir, entry.file), "utf8"));
    return { ...comp, source: "base-local-embutida" };
  });
  return { teams, competitions };
}

function formatFallbackBlock({ teams, competitions }) {
  return [
    "const FALLBACK_TEAMS = [",
    ...teams.map((t) => `  ${JSON.stringify(t)},`),
    "];",
    "",
    "const FALLBACK_COMPETITIONS = [",
    ...competitions.map((c) => {
      const { matches, ...meta } = c;
      return [
        "  {",
        `    ...${JSON.stringify(meta)},`,
        "    matches: [",
        ...matches.map((m) => `      ${JSON.stringify(m)},`),
        "    ],",
        "  },",
      ].join("\n");
    }),
    "];",
  ].join("\n");
}

export function buildHtml({ rootDir = ROOT_DIR } = {}) {
  const srcDir = path.join(rootDir, "src");
  const template = fs.readFileSync(path.join(srcDir, "template.html"), "utf8").replace(/\r\n/g, "\n");
  const css = fs.readFileSync(path.join(srcDir, "styles.css"), "utf8").replace(/\r\n/g, "\n").trimEnd();
  const embedded = loadEmbeddedData(rootDir);

  const modulesBundle = MODULE_ORDER
    .map((rel) => stripEsmSyntax(fs.readFileSync(path.join(srcDir, rel), "utf8").replace(/\r\n/g, "\n")))
    .join("\n\n");

  const jsBundle = `${formatFallbackBlock(embedded)}\n\n${modulesBundle}`;

  // Falha rápido se houver erro de sintaxe ou import/export residual
  new vm.Script(jsBundle, { filename: "index.html<script>" });
  if (/^\s*(?:import|export)\s/m.test(jsBundle)) {
    throw new Error("Sintaxe ESM residual detectada no bundle inline.");
  }
  if (!template.includes("/*__CSS__*/") || !/\/\*__DATA__\*\/\r?\n\r?\n\/\*__JS__\*\//.test(template)) {
    throw new Error("Marcadores /*__CSS__*/ ou /*__DATA__*/ / /*__JS__*/ ausentes em src/template.html.");
  }

  const html = template
    .replace("/*__CSS__*/", () => indent(css, 4))
    .replace(/\/\*__DATA__\*\/\r?\n\r?\n\/\*__JS__\*\//, () => indent(jsBundle, 4));

  const outPath = path.join(rootDir, "index.html");
  const prev = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : null;
  if (prev === html) return { updated: false, outPath };
  fs.writeFileSync(outPath, html, "utf8");
  return { updated: true, outPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = buildHtml();
  console.log(res.updated ? `Gerado ${res.outPath}` : `${res.outPath} já está atualizado.`);
}

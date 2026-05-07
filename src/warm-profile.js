import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { chromium } from "playwright";

const CHATGPT_URL = "https://chatgpt.com";
const DEFAULT_CONFIG = existsSync("configs/test-cases.local.json")
  ? "configs/test-cases.local.json"
  : "configs/test-cases.example.json";

function parseArgs(argv) {
  const args = {
    config: DEFAULT_CONFIG,
    outDir: "output",
    caseId: undefined,
    url: CHATGPT_URL
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--config") args.config = argv[++i];
    else if (arg === "--out-dir") args.outDir = argv[++i];
    else if (arg === "--case-id") args.caseId = argv[++i];
    else if (arg === "--url") args.url = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node src/warm-profile.js [options]

Options:
  --config <path>   Config JSON path. Default: ${DEFAULT_CONFIG}
  --out-dir <path>  Output directory/profile base. Default: output
  --case-id <id>    Test case id to warm. Defaults to first enabled case.
  --url <url>       URL to open. Default: ${CHATGPT_URL}
`);
      process.exit(0);
    }
  }

  return args;
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

function resolveProxy(proxy) {
  if (!proxy?.server) return undefined;

  const resolved = { server: proxy.server };
  if (proxy.username) resolved.username = proxy.username;
  if (proxy.password) resolved.password = proxy.password;
  if (proxy.username_env) resolved.username = process.env[proxy.username_env];
  if (proxy.password_env) resolved.password = process.env[proxy.password_env];

  if (proxy.username_env && !resolved.username) {
    throw new Error(`Missing proxy username env var: ${proxy.username_env}`);
  }
  if (proxy.password_env && !resolved.password) {
    throw new Error(`Missing proxy password env var: ${proxy.password_env}`);
  }

  return resolved;
}

function mergeDefaults(defaults, testCase) {
  return {
    ...defaults,
    ...testCase,
    headless: false,
    browser_executable_path:
      testCase.browser_executable_path ??
      defaults.browser_executable_path ??
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = await readJson(args.config);
  const defaults = config.defaults ?? {};
  const enabledCases = (config.test_cases ?? []).filter((testCase) => testCase.enabled !== false);
  const selected = args.caseId
    ? enabledCases.find((testCase) => testCase.id === args.caseId)
    : enabledCases[0];

  if (!selected) {
    throw new Error(args.caseId ? `No enabled test case found for ${args.caseId}` : "No enabled test case found");
  }

  const testCase = mergeDefaults(defaults, selected);
  const profileDir = path.join(args.outDir, "profiles", testCase.id);
  await mkdir(profileDir, { recursive: true });

  console.log(`Config: ${args.config}`);
  console.log(`Case: ${testCase.id}`);
  console.log(`Profile: ${path.resolve(profileDir)}`);
  console.log(`Opening: ${args.url}`);
  console.log("");
  console.log("Complete any browser checks manually in the Chrome window.");
  console.log("When the page is loaded and stable, return here and press Enter.");

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    executablePath: testCase.browser_executable_path,
    proxy: resolveProxy(testCase.proxy),
    viewport: { width: 1365, height: 900 }
  });

  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(args.url, { waitUntil: "domcontentloaded", timeout: 45000 }).catch((error) => {
    console.log(`Initial navigation failed: ${error.message}`);
  });

  const rl = readline.createInterface({ input, output });
  await rl.question("Press Enter after the profile is warmed...");
  rl.close();

  await context.close();
  console.log("Profile saved.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

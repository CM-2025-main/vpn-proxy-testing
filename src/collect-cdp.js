import { mkdir, readFile, stat, appendFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { COLUMNS, toCsvRow } from "./schema.js";

const CHATGPT_URL = "https://chatgpt.com";
const SENTINEL_PATH = "/backend-anon/sentinel/";
const DEFAULT_CONFIG = existsSync("configs/direct-baseline.local.json")
  ? "configs/direct-baseline.local.json"
  : "configs/test-cases.example.json";

function parseArgs(argv) {
  const args = {
    config: DEFAULT_CONFIG,
    outDir: "output/cdp-manual",
    samples: undefined,
    startIndex: 1,
    endpoint: "http://127.0.0.1:9222",
    contextMode: "persistent",
    postLoadWaitMs: undefined
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--config") args.config = argv[++i];
    else if (arg === "--out-dir") args.outDir = argv[++i];
    else if (arg === "--samples") args.samples = Number(argv[++i]);
    else if (arg === "--start-index") args.startIndex = Number(argv[++i]);
    else if (arg === "--endpoint") args.endpoint = argv[++i];
    else if (arg === "--context-mode") args.contextMode = argv[++i];
    else if (arg === "--post-load-wait-ms") args.postLoadWaitMs = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node src/collect-cdp.js [options]

Options:
  --endpoint <url>          CDP endpoint. Default: http://127.0.0.1:9222
  --config <path>           Config JSON path. Default: ${DEFAULT_CONFIG}
  --out-dir <path>          Output directory. Default: output/cdp-manual
  --samples <n>             Override sample count.
  --start-index <n>         First sample index to write. Default: 1.
  --context-mode <mode>     persistent, incognito, or mixed. Default: persistent.
  --post-load-wait-ms <n>   Wait after page load. Default from config, else 15000.
`);
      process.exit(0);
    }
  }

  return args;
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

function mergeDefaults(defaults, testCase, cliArgs) {
  return {
    ...defaults,
    ...testCase,
    samples: cliArgs.samples ?? testCase.samples ?? defaults.samples ?? 5,
    context_mode: cliArgs.contextMode ?? testCase.context_mode ?? defaults.context_mode ?? "persistent",
    timeout_ms: testCase.timeout_ms ?? defaults.timeout_ms ?? 45000,
    post_load_wait_ms:
      cliArgs.postLoadWaitMs ?? testCase.post_load_wait_ms ?? defaults.post_load_wait_ms ?? 15000
  };
}

function isSentinelUrl(url) {
  return url.includes(SENTINEL_PATH);
}

function isCloudflareChallengeUrl(url) {
  return url.includes("/cdn-cgi/challenge-platform/");
}

function deepFind(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const value of Object.values(obj)) {
    const found = deepFind(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function parseMaybeJson(text) {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseServerTiming(header) {
  if (!header) return {};
  const values = {};
  for (const entry of header.split(",")) {
    const [name, ...parts] = entry.trim().split(";");
    const durPart = parts.find((part) => part.trim().startsWith("dur="));
    if (name && durPart) values[name.trim()] = Number(durPart.split("=")[1]);
  }
  return values;
}

function numberHeader(headers, name) {
  const value = headers[name];
  if (value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function hasCloudflareTimingHeaders(responseRecord) {
  const headers = responseRecord?.headers ?? {};
  return (
    headers["s-cf-edge-msec"] !== undefined ||
    headers["s-cf-origin-ttfb-msec"] !== undefined ||
    headers["s-cf-quic-rtt-msec"] !== undefined ||
    headers["s-cf-tcp-rtt-msec"] !== undefined
  );
}

function extractCloudflareMetrics(responseRecord) {
  const json = parseMaybeJson(responseRecord?.bodyText);
  const headers = responseRecord?.headers ?? {};
  const serverTiming = parseServerTiming(headers["server-timing"]);

  return {
    cf_edge_ms:
      deepFind(json, "cf_edge_ms") ??
      deepFind(json, "cfEdgeMs") ??
      numberHeader(headers, "s-cf-edge-msec") ??
      serverTiming.cf_edge_ms ??
      serverTiming.cfEdgeMs,
    cf_origin_ttfb_ms:
      deepFind(json, "cf_origin_ttfb_ms") ??
      deepFind(json, "cfOriginTtfbMs") ??
      numberHeader(headers, "s-cf-origin-ttfb-msec") ??
      serverTiming.cf_origin_ttfb_ms ??
      serverTiming.cfOriginTtfbMs,
    client_cf_rtt_ms:
      deepFind(json, "client_cf_rtt_ms") ??
      deepFind(json, "clientCfRttMs") ??
      numberHeader(headers, "s-cf-quic-rtt-msec") ??
      numberHeader(headers, "s-cf-tcp-rtt-msec") ??
      serverTiming.client_cf_rtt_ms ??
      serverTiming.clientCfRttMs
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureCsvHeader(csvPath) {
  try {
    const info = await stat(csvPath);
    if (info.size > 0) return;
  } catch {
    // File does not exist yet.
  }
  await writeFile(csvPath, `${COLUMNS.join(",")}\n`, "utf8");
}

async function appendResult(outDir, row) {
  const csvPath = path.join(outDir, "results.csv");
  const jsonlPath = path.join(outDir, "results.jsonl");
  await ensureCsvHeader(csvPath);
  await appendFile(csvPath, `${toCsvRow(row)}\n`, "utf8");
  await appendFile(jsonlPath, `${JSON.stringify(row)}\n`, "utf8");
}

async function fetchJsonInPage(context, url) {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    const text = await page.locator("body").innerText({ timeout: 5000 });
    return JSON.parse(text);
  } finally {
    await page.close().catch(() => {});
  }
}

async function getIpInfo(context, ipinfoTokenEnv) {
  const token = ipinfoTokenEnv ? process.env[ipinfoTokenEnv] : undefined;
  const url = token ? `https://ipinfo.io/json?token=${token}` : "https://ipinfo.io/json";
  try {
    return await fetchJsonInPage(context, url);
  } catch (error) {
    return { error: error.message };
  }
}

function contextModeForSample(mode, sampleIndex) {
  if (mode === "persistent" || mode === "incognito") return mode;
  if (mode === "mixed") return sampleIndex % 2 === 1 ? "incognito" : "persistent";
  throw new Error(`Unsupported context mode: ${mode}`);
}

async function collectSample(browser, persistentContext, testCase, sampleIndex, hostInfo) {
  const contextMode = contextModeForSample(testCase.context_mode, sampleIndex);
  const context =
    contextMode === "incognito"
      ? await browser.newContext({ viewport: { width: 1365, height: 900 } })
      : persistentContext;
  const timestamp = new Date().toISOString();
  const testId = `${testCase.id}-${String(sampleIndex).padStart(4, "0")}`;
  const notes = [];
  let pageLoaded = false;
  let responseRecord;
  let browserReqMs;
  let sentinelUrl = "";
  let httpStatus = "";

  let egressInfo = {};
  const page = await context.newPage();
  try {
    page.on("response", async (response) => {
      if (isCloudflareChallengeUrl(response.url())) {
        notes.push(`cloudflare challenge observed: HTTP ${response.status()}`);
      }

      if (!isSentinelUrl(response.url())) return;
      sentinelUrl = response.url();
      httpStatus = response.status();
      const headers = await response.allHeaders().catch(() => ({}));
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch (error) {
        notes.push(`sentinel body unavailable: ${error.message}`);
      }
      const candidate = { url: response.url(), status: response.status(), headers, bodyText };
      if (!responseRecord || hasCloudflareTimingHeaders(candidate)) {
        responseRecord = candidate;
      }
    });

    page.on("requestfailed", (request) => {
      if (isSentinelUrl(request.url())) {
        notes.push(`sentinel request failed: ${request.failure()?.errorText ?? "unknown"}`);
      }
    });

    egressInfo = await getIpInfo(context, testCase.ipinfo_token_env);

    const mainResponse = await page.goto(CHATGPT_URL, {
      waitUntil: "domcontentloaded",
      timeout: testCase.timeout_ms
    }).catch((error) => {
      notes.push(`page goto failed: ${error.message}`);
      return undefined;
    });

    pageLoaded = Boolean(mainResponse && mainResponse.status() < 500);
    await sleep(testCase.post_load_wait_ms);

    const resourceEntries = await page.evaluate((sentinelPath) => {
      return performance
        .getEntriesByType("resource")
        .filter((entry) => entry.name.includes(sentinelPath))
        .map((entry) => ({
          name: entry.name,
          duration: entry.duration
        }));
    }, SENTINEL_PATH).catch((error) => {
      notes.push(`performance entries unavailable: ${error.message}`);
      return [];
    });

    const entry = resourceEntries.at(-1);
    if (entry) {
      sentinelUrl ||= entry.name;
      browserReqMs = Number(entry.duration.toFixed(3));
    } else {
      notes.push("sentinel performance entry not found");
    }
  } finally {
    await page.close().catch(() => {});
    if (contextMode === "incognito") await context.close().catch(() => {});
  }

  if (!responseRecord) notes.push("sentinel response not observed");

  const cfMetrics = extractCloudflareMetrics(responseRecord);
  const org = egressInfo.org ?? "";
  const [observedAsn, ...orgParts] = org ? org.split(" ") : ["", ""];

  return {
    test_id: testId,
    timestamp_utc: timestamp,
    test_category: testCase.test_category,
    host_ip: hostInfo.ip ?? "",
    host_location: [hostInfo.city, hostInfo.region, hostInfo.country].filter(Boolean).join(", "),
    provider: testCase.provider ?? "",
    product_or_plan: testCase.product_or_plan ?? "",
    protocol: testCase.protocol ?? "",
    claimed_country: testCase.claimed_country ?? "",
    claimed_region: testCase.claimed_region ?? "",
    claimed_city: testCase.claimed_city ?? "",
    observed_egress_ip: egressInfo.ip ?? "",
    observed_asn: observedAsn ?? "",
    observed_isp_org: orgParts.join(" "),
    route_type: testCase.route_type ?? "",
    browser: "Chrome CDP",
    browser_version: browser.version?.() ?? "",
    operating_system: `${os.platform()} ${os.release()}`,
    browser_req_ms: browserReqMs,
    cf_edge_ms: cfMetrics.cf_edge_ms,
    cf_origin_ttfb_ms: cfMetrics.cf_origin_ttfb_ms,
    client_cf_rtt_ms: cfMetrics.client_cf_rtt_ms,
    http_status: httpStatus,
    page_loaded: pageLoaded,
    errors_or_notes: notes.join(" | "),
    ip_reputation: testCase.ip_reputation ?? "",
    session_mode: `manual_cdp_${contextMode}`,
    sample_index: sampleIndex,
    config_id: testCase.id,
    sentinel_url: sentinelUrl
  };
}

async function main() {
  const cliArgs = parseArgs(process.argv.slice(2));
  const config = await readJson(cliArgs.config);
  const outDir = cliArgs.outDir;
  await mkdir(outDir, { recursive: true });

  const defaults = config.defaults ?? {};
  const testCase = (config.test_cases ?? [])
    .filter((candidate) => candidate.enabled !== false)
    .map((candidate) => mergeDefaults(defaults, candidate, cliArgs))[0];

  if (!testCase) throw new Error(`No enabled test cases in ${cliArgs.config}`);

  console.log(`Connecting to ${cliArgs.endpoint}`);
  const browser = await chromium.connectOverCDP(cliArgs.endpoint);
  const context = browser.contexts()[0] ?? await browser.newContext();

  console.log(`Config: ${cliArgs.config}`);
  console.log(`Output: ${path.resolve(outDir)}`);
  console.log("Collecting host/browser egress metadata...");
  const hostInfo = await getIpInfo(context, defaults.ipinfo_token_env);

  console.log(`\nCase ${testCase.id}: ${testCase.samples} samples (${testCase.test_category})`);
  const endIndex = cliArgs.startIndex + testCase.samples - 1;
  for (let sampleIndex = cliArgs.startIndex; sampleIndex <= endIndex; sampleIndex += 1) {
    const row = await collectSample(browser, context, testCase, sampleIndex, hostInfo);
    await appendResult(outDir, row);
    const status = row.http_status || "no-sentinel";
    const egress = row.observed_egress_ip || "unknown-egress";
    console.log(`${row.test_id} status=${status} browser_req_ms=${row.browser_req_ms ?? ""} egress=${egress}`);
    if (row.errors_or_notes) console.log(`  notes: ${row.errors_or_notes}`);
  }

  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

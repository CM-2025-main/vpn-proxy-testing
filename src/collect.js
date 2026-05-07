import { mkdir, readFile, stat, appendFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { COLUMNS, toCsvRow } from "./schema.js";

const CHATGPT_URL = "https://chatgpt.com";
const SENTINEL_PATH = "/backend-anon/sentinel/";
const DEFAULT_CONFIG = existsSync("configs/test-cases.local.json")
  ? "configs/test-cases.local.json"
  : "configs/test-cases.example.json";

function parseArgs(argv) {
  const args = {
    config: DEFAULT_CONFIG,
    outDir: "output",
    headless: undefined,
    samples: undefined
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--config") args.config = argv[++i];
    else if (arg === "--out-dir") args.outDir = argv[++i];
    else if (arg === "--headless") args.headless = true;
    else if (arg === "--headed") args.headless = false;
    else if (arg === "--samples") args.samples = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node src/collect.js [options]

Options:
  --config <path>    Config JSON path. Default: ${DEFAULT_CONFIG}
  --out-dir <path>   Output directory. Default: output
  --samples <n>      Override sample count for every enabled test case.
  --headless         Force headless browser mode.
  --headed           Force headed browser mode.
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
    samples: cliArgs.samples ?? testCase.samples ?? defaults.samples ?? 100,
    headless: cliArgs.headless ?? testCase.headless ?? defaults.headless ?? false,
    timeout_ms: testCase.timeout_ms ?? defaults.timeout_ms ?? 45000,
    post_load_wait_ms: testCase.post_load_wait_ms ?? defaults.post_load_wait_ms ?? 15000,
    session_mode: testCase.session_mode ?? defaults.session_mode ?? "mixed",
    browser_executable_path:
      testCase.browser_executable_path ??
      defaults.browser_executable_path ??
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  };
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

function sessionModeForSample(mode, sampleIndex) {
  if (mode === "clean" || mode === "reused") return mode;
  return sampleIndex % 2 === 1 ? "clean" : "reused";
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

async function getDirectIpInfo(ipinfoTokenEnv) {
  const token = ipinfoTokenEnv ? process.env[ipinfoTokenEnv] : undefined;
  const url = token ? `https://ipinfo.io/json?token=${token}` : "https://ipinfo.io/json";
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`ipinfo HTTP ${res.status}`);
    return await res.json();
  } catch (error) {
    return { error: error.message };
  }
}

async function getContextIpInfo(context, ipinfoTokenEnv) {
  const token = ipinfoTokenEnv ? process.env[ipinfoTokenEnv] : undefined;
  const ipinfoUrl = token ? `https://ipinfo.io/json?token=${token}` : "https://ipinfo.io/json";

  try {
    const res = await context.request.get(ipinfoUrl, { timeout: 20000 });
    if (!res.ok()) throw new Error(`ipinfo HTTP ${res.status()}`);
    return await res.json();
  } catch (requestError) {
    const page = await context.newPage();
    try {
      const response = await page.goto(ipinfoUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
      const text = await page.locator("body").innerText({ timeout: 5000 });
      if (!response?.ok()) throw new Error(`ipinfo page HTTP ${response?.status()}`);
      return JSON.parse(text);
    } catch (pageError) {
      return { error: `${requestError.message}; browser fallback: ${pageError.message}` };
    } finally {
      await page.close().catch(() => {});
    }
  }
}

async function createContext(testCase, mode, outDir) {
  const proxy = resolveProxy(testCase.proxy);
  const launchOptions = {
    headless: testCase.headless,
    executablePath: testCase.browser_executable_path,
    proxy
  };

  if (mode === "reused") {
    const profileDir = path.join(outDir, "profiles", testCase.id);
    await mkdir(profileDir, { recursive: true });
    const context = await chromium.launchPersistentContext(profileDir, {
      ...launchOptions,
      viewport: { width: 1365, height: 900 }
    });
    return { context, browser: context.browser(), close: () => context.close() };
  }

  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
  return { context, browser, close: () => browser.close() };
}

async function collectSample(testCase, sampleIndex, hostInfo, outDir) {
  const mode = sessionModeForSample(testCase.session_mode, sampleIndex);
  const timestamp = new Date().toISOString();
  const testId = `${testCase.id}-${String(sampleIndex).padStart(4, "0")}`;
  const notes = [];
  let pageLoaded = false;
  let responseRecord;
  let browserReqMs;
  let browserVersion = "";
  let sentinelUrl = "";
  let httpStatus = "";
  let egressInfo = {};
  let runner;

  try {
    runner = await createContext(testCase, mode, outDir);
    const { context, browser } = runner;
    const page = await context.newPage();

    browserVersion = browser?.version?.() ?? "";
    egressInfo = await getContextIpInfo(context, testCase.ipinfo_token_env);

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
          duration: entry.duration,
          startTime: entry.startTime,
          responseStart: entry.responseStart,
          responseEnd: entry.responseEnd,
          transferSize: entry.transferSize,
          nextHopProtocol: entry.nextHopProtocol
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

    if (!responseRecord) notes.push("sentinel response not observed");

    const ua = await page.evaluate(() => navigator.userAgent).catch(() => "");
    if (!browserVersion && ua) browserVersion = ua;
    await page.close().catch(() => {});
  } catch (error) {
    notes.push(`sample failed: ${error.message}`);
  } finally {
    if (runner) await runner.close().catch((error) => notes.push(`browser close failed: ${error.message}`));
  }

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
    browser: "Chrome",
    browser_version: browserVersion,
    operating_system: `${os.platform()} ${os.release()}`,
    browser_req_ms: browserReqMs,
    cf_edge_ms: cfMetrics.cf_edge_ms,
    cf_origin_ttfb_ms: cfMetrics.cf_origin_ttfb_ms,
    client_cf_rtt_ms: cfMetrics.client_cf_rtt_ms,
    http_status: httpStatus,
    page_loaded: pageLoaded,
    errors_or_notes: notes.join(" | "),
    ip_reputation: testCase.ip_reputation ?? "",
    session_mode: mode,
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
  const cases = (config.test_cases ?? [])
    .filter((testCase) => testCase.enabled !== false)
    .map((testCase) => mergeDefaults(defaults, testCase, cliArgs));

  if (cases.length === 0) {
    throw new Error(`No enabled test cases in ${cliArgs.config}`);
  }

  console.log(`Config: ${cliArgs.config}`);
  console.log(`Output: ${path.resolve(outDir)}`);
  console.log("Collecting host egress metadata...");
  const hostInfo = await getDirectIpInfo(defaults.ipinfo_token_env);

  for (const testCase of cases) {
    console.log(`\nCase ${testCase.id}: ${testCase.samples} samples (${testCase.test_category})`);
    for (let sampleIndex = 1; sampleIndex <= testCase.samples; sampleIndex += 1) {
      const row = await collectSample(testCase, sampleIndex, hostInfo, outDir);
      await appendResult(outDir, row);
      const status = row.http_status || "no-sentinel";
      const egress = row.observed_egress_ip || "unknown-egress";
      console.log(
        `${row.test_id} status=${status} browser_req_ms=${row.browser_req_ms ?? ""} egress=${egress}`
      );
      if (row.errors_or_notes) console.log(`  notes: ${row.errors_or_notes}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

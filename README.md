# VPN and Proxy Testing Harness

This workspace contains a browser-driven collector for the testing request in
`VPN and Proxy Testing [INTERNAL].pdf`.

The collector opens `https://chatgpt.com` in Chrome, waits for the browser to
trigger `https://chatgpt.com/backend-anon/sentinel/ping`, records browser timing
and Cloudflare timing fields when available, and writes one row per sample.

## Setup

Install dependencies without downloading Playwright's bundled browser:

```sh
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

The default config uses the system Chrome install at:

```text
/Applications/Google Chrome.app/Contents/MacOS/Google Chrome
```

If Chrome is somewhere else, update `browser_executable_path` in your local
config.

## Quick Baseline Run

Run the included 3-sample baseline smoke config:

```sh
npm run collect:baseline
```

Results are written to:

```text
output/results.csv
output/results.jsonl
```

The smoke config is intentionally small and runs headless so it is stable from
the command line. For real testing, set `samples` to `100` for each
provider/protocol/geography configuration and prefer `--headed` if you need the
closest match to normal Chrome behavior.

## Real Test Config

Copy the example config:

```sh
cp configs/test-cases.example.json configs/test-cases.local.json
```

Edit `configs/test-cases.local.json` and enable the cases you want to run.
Files matching `configs/*.local.json` are ignored by Git so credentials and
private provider details stay local.

Run:

```sh
npm run collect -- --config configs/test-cases.local.json
```

Useful overrides:

```sh
npm run collect -- --config configs/test-cases.local.json --samples 10
npm run collect -- --config configs/test-cases.local.json --headless
npm run collect -- --config configs/test-cases.local.json --headed
```

## Proxy Cases

HTTP proxy example:

```json
{
  "id": "brightdata-us-ny-http",
  "enabled": true,
  "test_category": "http_proxy",
  "provider": "Bright Data",
  "product_or_plan": "residential rotating",
  "protocol": "HTTP proxy",
  "claimed_country": "US",
  "claimed_region": "New York",
  "claimed_city": "New York",
  "route_type": "residential, rotating",
  "proxy": {
    "server": "http://host:port",
    "username_env": "BRIGHTDATA_USERNAME",
    "password_env": "BRIGHTDATA_PASSWORD"
  }
}
```

SOCKS5 proxy example:

```json
{
  "id": "provider-gb-london-socks5",
  "enabled": true,
  "test_category": "socks_proxy",
  "provider": "Provider Name",
  "product_or_plan": "datacenter static",
  "protocol": "SOCKS5",
  "claimed_country": "GB",
  "claimed_region": "England",
  "claimed_city": "London",
  "route_type": "datacenter",
  "proxy": {
    "server": "socks5://host:port",
    "username_env": "PROXY_USERNAME",
    "password_env": "PROXY_PASSWORD"
  }
}
```

Set credentials in your shell before running:

```sh
export BRIGHTDATA_USERNAME="..."
export BRIGHTDATA_PASSWORD="..."
```

## VPN Cases

For VPNs, connect the VPN at the OS or provider-app level first. Then run a
config case with no `proxy` object:

```json
{
  "id": "nordvpn-us-ny-wireguard",
  "enabled": true,
  "test_category": "vpn",
  "provider": "NordVPN",
  "product_or_plan": "standard",
  "protocol": "WireGuard",
  "claimed_country": "US",
  "claimed_region": "New York",
  "claimed_city": "New York",
  "route_type": "commercial VPN",
  "samples": 100
}
```

The collector records the observed egress IP/ASN/org for each sample, so verify
that those values match the expected VPN exit before relying on a run.

## Cloudflare Challenges

Do not automate Cloudflare challenge solving. Treat challenges as a real outcome
and record them in `errors_or_notes`.

If normal Chrome can load `https://chatgpt.com` on the same VPN/proxy egress,
warm a persistent testing profile manually, then collect with reused sessions:

```sh
npm run warm-profile -- --config configs/norton-vpn.local.json --out-dir output/norton-vpn-warmed
```

In the Chrome window that opens, complete any browser checks and wait until the
page is stable. Then return to the terminal and press Enter so the profile is
saved.

For the follow-up run, use the same `--config` and `--out-dir`, and make sure
the test case uses `"session_mode": "reused"`:

```sh
npm run collect -- --config configs/norton-vpn.local.json --out-dir output/norton-vpn-warmed --samples 5 --headed
```

If the warmed profile still only records `cloudflare challenge observed` and no
sentinel response, that egress path should be reported as challenged rather than
used for the timing-metrics bucket.

## Manual Chrome CDP Mode

If regular Chrome loads ChatGPT normally but Playwright-launched Chrome gets
challenged, use manual CDP mode. This opens a Chrome profile that you operate
manually while the collector attaches only to capture network/timing data.

Launch Chrome with a debugging port:

```sh
npm run launch-debug-chrome -- --profile-dir output/direct-cdp-profile --url https://chatgpt.com
```

Use the opened Chrome window normally. Confirm `https://chatgpt.com` loads
without a challenge.

Then run the collector against that already-open Chrome:

```sh
npm run collect:cdp -- --config configs/direct-baseline.local.json --out-dir output/direct-cdp-pilot --samples 5
```

For VPN testing, connect the VPN first, launch a separate profile/output path,
confirm ChatGPT loads manually in that window, then run `collect:cdp` with the
matching VPN config.

## Session Modes

`session_mode` controls browser profile reuse:

- `clean`: every sample starts from a fresh browser context.
- `reused`: samples reuse a persistent Chrome profile per test case.
- `mixed`: odd samples are clean, even samples reuse the persistent profile.

The PDF asks for both old-session and clean-browser behavior, so `mixed` is the
default.

## Output Notes

`browser_req_ms` is recorded from `PerformanceResourceTiming.duration` for the
sentinel request.

The live ChatGPT browser flow currently uses the sentinel endpoint family:

```text
/backend-anon/sentinel/chat-requirements/prepare
/backend-anon/sentinel/chat-requirements/finalize
```

The collector matches `/backend-anon/sentinel/` so it continues to work if the
specific path varies within that sentinel family. Cloudflare timing fields are
read from the `s-cf-*` response headers.

If the sentinel request is missing, blocked, challenged, or fails, the row is
still written. Check `errors_or_notes`, `http_status`, and `page_loaded` to
separate successful measurements from challenge/failure outcomes.

If you have an IPInfo token, set it for more reliable ASN/org enrichment:

```sh
export IPINFO_TOKEN="..."
```

## Included Results

Curated completed runs are tracked under `results/`:

- `results/norton-vpn-us-161-178-140-51-100-samples/`
- `results/direct-baseline-vpn-off-mixed-70-19-71-154-100-samples/`

Each contains `results.csv` and `results.jsonl`. See `results/README.md` and
`results/summary.json` for aggregate statistics.

The VPN-off baseline run used `--context-mode mixed`, which alternates between
fresh incognito CDP contexts and the persistent manual Chrome profile. The
Norton run used the persistent manual Chrome profile only because clean
automation contexts were challenged before CDP mode was introduced.

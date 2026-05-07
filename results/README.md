# Test Results Summary

## Norton VPN, United States, observed IP 161.178.140.51

- Folder: `results/norton-vpn-us-161-178-140-51-100-samples/`
- Rows: 100
- Sentinel responses: 100/100
- HTTP statuses: 200
- Egress IPs: 161.178.140.51
- Observed orgs: AS16509 Amazon.com, Inc.
- Session modes: manual_cdp
- Rows with Cloudflare challenge notes: 2

| Metric | avg | p50 | p90 | p95 | min | max | count |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| browser_req_ms | 351.438 | 267.9 | 470.5 | 914.7 | 218.2 | 1799.3 | 100 |
| cf_edge_ms | 46.04 | 47 | 52 | 53 | 7 | 69 | 100 |
| cf_origin_ttfb_ms | 88.83 | 56 | 151 | 354 | 37 | 658 | 100 |
| client_cf_rtt_ms | 0 | 0 | 0 | 0 | 0 | 0 | 100 |

## Direct baseline, VPN off, mixed incognito/persistent, observed IP 70.19.71.154

- Folder: `results/direct-baseline-vpn-off-mixed-70-19-71-154-100-samples/`
- Rows: 100
- Sentinel responses: 100/100
- HTTP statuses: 200
- Egress IPs: 70.19.71.154
- Observed orgs: AS701 Verizon Business
- Session modes: manual_cdp_incognito, manual_cdp_persistent
- Rows with Cloudflare challenge notes: 52

| Metric | avg | p50 | p90 | p95 | min | max | count |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| browser_req_ms | 383.803 | 333 | 523.2 | 620.9 | 234 | 2295.4 | 100 |
| cf_edge_ms | 71.67 | 74 | 81 | 82 | 9 | 180 | 100 |
| cf_origin_ttfb_ms | 131.57 | 53 | 386 | 409 | 36 | 1440 | 100 |
| client_cf_rtt_ms | 0 | 0 | 0 | 0 | 0 | 0 | 100 |


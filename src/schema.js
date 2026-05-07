export const COLUMNS = [
  "test_id",
  "timestamp_utc",
  "test_category",
  "host_ip",
  "host_location",
  "provider",
  "product_or_plan",
  "protocol",
  "claimed_country",
  "claimed_region",
  "claimed_city",
  "observed_egress_ip",
  "observed_asn",
  "observed_isp_org",
  "route_type",
  "browser",
  "browser_version",
  "operating_system",
  "browser_req_ms",
  "cf_edge_ms",
  "cf_origin_ttfb_ms",
  "client_cf_rtt_ms",
  "http_status",
  "page_loaded",
  "errors_or_notes",
  "ip_reputation",
  "session_mode",
  "sample_index",
  "config_id",
  "sentinel_url"
];

export function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsvRow(row) {
  return COLUMNS.map((column) => csvEscape(row[column])).join(",");
}

// Authoritative ASG / asset-group -> customer mapping, supplied by the FinOps
// team. This overrides the fuzzy name-token matching in customer-assets.ts:
// names like "prod_ums_ltb" carry no customer token a matcher could find, and
// several groups are shared infrastructure serving many customers at once.
//
// Keys are matched case-insensitively against an asset's name and resource_id.
// An ASG listed with N customers has its cost split N ways (share = 1/N) so
// per-customer spend still sums back to the real bill.

export const ASG_CUSTOMER_MAP: Record<string, string[]> = {
  prod_ums_cy_t2: ["SONY"],
  prod_nv_ums_cy_r_common: ["BRITBOX", "FOX", "GOTHAM", "MARQUEE", "SINCLAIR"],
  prod_ums: ["ABSCBN", "BRITBOX", "FOX", "MARQUEE", "VIKI", "YESNETWORK"],
  prod_sy_sg_ums_ro: ["TVNZ"],
  prod_nv_ums_shahid_cayenne_reader: ["SHAHID"],
  prod_ums_reader: ["ABSCBN", "BRITBOX", "FOX", "VIKI"],
  prod_ums_nba_reader: ["NBA", "WNBA"],
  prod_sg_ums_astro_ca: ["ASTRO_CA"],
  prod_ff_ums_dazn_reader: ["DAZN"],
  prod_ums_att: ["DTV"],
  prod_nv_ums_att_reader: ["DTV"],
  prod_ums_ltb: ["ASTRO", "LTB"],
  prod_ums_shahid_writer: ["SHAHID"],
  prod_ums_nba: ["NBA", "WNBA"],
  prod_sg_ums_reader_cayenne: ["ASTRO", "CIGNAL", "LTB"],
  prod_ums_ccb3_astro_ca: ["ASTRO_CA"],
  prod_sy_sg_ums: ["TVNZ"],
  prod_iframes_v3_node22: ["EKKL", "EVPAYMENTS", "FANDUELSPORTSNETWORK", "FTTH", "GOTHAM", "MINNO", "NBA", "SCALE", "SHAHID", "VIKI", "WNBA"],
  prod_nv_ums_att_ccb3: ["DTV"],
  prod_nv_ums_ftth: ["GOTHAM", "SINCLAIR"],
  prod_ff_ums_dazn_writer: ["DAZN"],
  prod_ums_writer_scale: ["FTTH", "SCALE"],
  prod_nv_ums_cy_w_scale: ["SIMPLETV"],
  prod_ums_aha_cy_t2: ["AHA"],
  prod_ty_ums_dazn_reader: ["DAZN"],
  prod_nv_ums_cy_w_common: ["BRITBOX", "GOTHAM", "MARQUEE"],
  prod_ums_wo_t2: ["SONY"],
  prod_nv_ums_nba_cayenne_reader: ["NBA"],
  prod_sg_ums_ccb3_astro_ca_reader: ["ASTRO_CA"],
  prod_nv_ums_reader_scale: ["SCALE"],
  prod_nv_ums_cy_r_scale: ["SIMPLETV"],
  "prod_sg_ums_astro_ca-replacepaytv": ["ASTRO_CA"],
  prod_ums_writer_dtvcomm: ["DTVCOMM"],
  prod_ums_ccb3: ["COMMON"],
  prod_ums_ekkl_cayenne_writer: ["EKKL", "MINNO"],
  prod_ums_abscbn: ["VIKI"],
  prod_nv_ums_dazn_reader: ["DAZN"],
  prod_sg_ums_writer_cayenne: ["ASTRO"],
  prod_ums_ccb3_astro_ca_getinvoice: ["ASTRO_CA"],
  prod_nv_ums_shahid_cayenne_updateprofile: ["SHAHID"],
  prod_iframes_v3_node16: ["BRITBOX", "DTV", "GOTHAM", "MARQUEE", "MSGN", "SIMPLETV", "SINCLAIR", "YESNETWORK"],
  prod_ums_ccb3_ftth: ["FTTH"],
  prod_ie_writer_tabii_cayenne: ["GO3"],
  prod_ums_shahid_reader: ["SHAHID"],
  prod_sg_ums_bau: ["BBCASIA", "CIGNAL", "ONE31", "PLIVE"],
  prod_ums_aha_wo_t2: ["AHA"],
  prod_iframes_v3: ["ABSCBN", "BALLYSPORTS", "BRITBOX", "FOXUS", "MARQUEE", "MSGN", "STRUUM", "TVPASS", "VIKI", "WOM", "YESNETWORK"],
  prod_sy_sg_ums_ccb3_tvnz: ["TVNZ"],
  prod_ums_ltb_reader: ["ASTRO", "HBO", "LTB"],
  prod_ie_ums_epl_cy_ro: ["EPL"],
  prod_ie_ums_motogp_cy_ro: ["MOTOGP"],
  prod_ie_ums_motogp_cy_wr: ["MOTOGP"],
  prod_ums_att_reader_getservicepromo: ["DTV"],
  direct_iframes: ["DTV"],
  prod_ty_ums_cy_writer: ["TV_ASAHI"],
  "prod_ums_ccb3_astroca-generateinvoicepdf": ["ASTRO_CA"],
  prod_ie_ums_epl_cy_wr: ["EPL"],
  prod_astro_ca_cay_ums_wr: ["ASTRO_CA"],
  prod_astro_ca_cay_ums_ro: ["ASTRO_CA"],
  prod_ff_iframes_dazn_node22: ["DAZN"],
  prod_ie_ums_reader_tabii_cayenne: ["GO3"],
  prod_nv_ums_reader_cayenne_bau: ["ANTEL"],
  prod_nv_ums_bau: ["ANTEL"],
  prod_ums_cy_beacon: ["MONGOLTV"],
  prod_nv_ums_ekkl_ccb3: ["EKKL", "MINNO"],
  prod_ie_ums_epl_wo_wr: ["EPL"],
  prod_ie_ums_thefa_cy_wr: ["THEFA"],
  prod_ums_nba_ccb3: ["NBA"],
  prod_ff_ums_dazn_b2b_writer: ["DAZN"],
  prod_ie_ums_bau: ["ANTENNA", "EVOD"],
  prod_ie_ums_reader_cayenne_bau: ["ETV"],
  prod_ie_ums_writer_cayenne_bau: ["ETV"],
  prod_nv_ums_everpass_ccb3: ["EPASS"],
  prod_ff_iframes_dazn: ["DAZN"],
  prod_nv_ums_epass_wo_wr_v5: ["EPASS"],
  prod_app_iframe_20170501_040000: ["SONY"],
  prod_sg_ums_reader_bau: ["BAU"],
  prod_ie_ums_ccb3_epl: ["EPL"],
  prod_sg_ums_cignal_super: ["CIGNAL"],
  prod_ie_ums_lg_ccb3: ["LG"],
  prod_ie_ums_lg_wo: ["LG"],
  prod_ff_ums_dazn_b2b_reader: ["DAZN"],
  prod_ff_ums_ccb3_dazn: ["DAZN"],
  prod_ie_iframe_v3_nodev22: ["ANTENNA", "EVCMS", "EVPAYMENTS", "GO3"],
  prod_ty_ums_cy_reader: ["TV_ASAHI"],
  prod_nv_ums_shahid_ccb3: ["SHAHID"],
  prod_nv_ums_ekkl: ["EKKL", "MINNO"],
  prod_ums_ccb3_t2: ["SONY", "AHA"],
  prod_sg_iframes_v3_invoice: ["ASTRO_CA"],
  prod_sy_sg_iframes_node22_tvnz: ["TVNZ"],
  prod_nv_iframes_v3_dtvcomm: ["DTVCOMM"],
  prod_sg_iframes_v3: ["ONE31", "ASTRO_PAYTV"],
  prod_ie_iframes_v5_nodev22: ["ANTENNA", "EPL", "EVOD", "GO3", "LG", "MOTOGP", "THEFA", "WORLDSBK"],
  prod_ff_dazn_cmsdashboard: ["DAZN"],
  prod_in_iframes_v3_aha: ["AHA"],
  prod_ums_interim_asg: ["EXXEN"],
  prod_ie_ums_ccb3_exxen: ["EXXEN"],
  prod_ums_beacon: ["SAAS"],
  "prod-sg-ui": ["ASTRO", "ASTRO_NJOI", "BBCASIA", "CIGNAL", "HBO", "FOXASIA", "LTB", "ONE31", "PLIVE"],
  prod_ty_ums_ccb3: ["TV_ASAHI"],
  prod_ty_ui: ["TV_ASAHI"],
  prod_ie_iframe_go3_agent_nodev22: ["GO3"],
  prod_ie_iframe_v3_go3: ["TTN"],
  prod_iframes_v3_node22_v5: ["ASTRO", "ASTRO_SOOKA"],
  prod_ie_ums_ccb3: ["GO3"],
  prod_iframes_ltb: ["BBCASIA", "LTB"],
  prod_ui: ["ABSCBN", "ANTEL", "BRITBOX", "DTV", "FOX", "MARQUEE", "SCALE", "SINCLAIR", "VIKI", "WONDER"],
  prod_iframes_v5_node22: ["EPASS"],
  prod_in_iframes_v3: ["SONY"],
  prod_iframes_v2: ["ANTEL", "CRU", "ECOMM", "FOXCORP"],
  prod_ui_t2: ["AHA", "SONY"],
  prod_iframes: ["OSN", "EVISION"],
  prod_nba_ui: ["NBA"],
  prod_in_iframes_v3_node22: ["AHA"],
  prod_ie_evpayments: ["EVPAYMENTS"],
  "prod-ie-dashboard": ["ETL"],
  "prod-nv-dashboard": ["ETL"],
  prod_ui_beacon: ["BEACON"],
  prod_ie_cmsdashbord: ["ETL"],
  prod_iframes_v3_beacon: ["SAAS", "WATCHNOW"],
  prod_in_cmsdashboard_test: ["ETL"],
  prod_ff_ums_dazn_reader_cay_b2c: ["DAZN"],
  prod_nv_ums_wo_w_nba: ["NBA"],
  prod_ty_v2_prod_ff_ums_dazn_b2b_w: ["DAZN"],
  prod_ty_v2_prod_ff_ums_dazn_w: ["DAZN"],
  prod_nv_v2_prod_ff_ums_dazn_w: ["DAZN"],
  prod_nv_v2_prod_ff_ums_dazn_b2b_w: ["DAZN"],
  prod_nv_v2_prod_ff_ums_dazn_r: ["DAZN"],
  prod_ty_v2_prod_ff_ums_dazn_b2b_r: ["DAZN"],
  prod_nv_ums_cy_w_shahid: ["SHAHID"],
  nc_prod_ums_nba_r: ["NBA"],
  nc_prod_ums_shahid_w: ["SHAHID"],
};

// ASGs left blank in the source sheet, or named for a customer no longer
// served. Listed so they read as "known, deliberately unmapped" rather than as
// gaps the matcher should guess at.
export const ASG_UNASSIGNED = [
  "prod_ie_ums_cy_wr_exxen",
  "prod_ie_ums_exxen_mysoft",
  "prod_ie_ums_exxen_reader",
  "prod_ie_ums_cy_ro_exxen",
  "prod_nv_ums_wonder",
  "prod_nv_evpayments",
  "prod_nv_ui_att",
  "prod_nv_ums_ccb3_wonder",
  "prod_ie_ums_writer_tabii",
  "prod_ie_ums_writer_antenna",
];

// Infra names carry ASG-derived suffixes for the sidecar resources an ASG
// owns (its log-backup lambda, its scale-in guard). Strip them so the sidecar
// maps to the same customers as the group it belongs to.
const NOISE = /(?:[_-](?:asglogbackup|asglog|logs?|scale[_-]?in[_-]?guard|lambdafunction|metav\d+|backup))+$/g;

// Region codes appear before or after "prod" depending on the account
// ("prod_ff_iframes_dazn" vs "FF_PROD_iframes_DAZN"), so compare names as
// sorted token sets rather than as strings.
function tokenKey(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/\.[a-z0-9-]+$/, "")
    .replace(NOISE, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .sort()
    .join("_");
}

const BY_NAME = new Map<string, string>();
const BY_TOKENS = new Map<string, string | null>();
for (const key of Object.keys(ASG_CUSTOMER_MAP)) {
  BY_NAME.set(key.toLowerCase(), key);
  const tk = tokenKey(key);
  // A token set two different ASGs share cannot identify either one.
  BY_TOKENS.set(tk, BY_TOKENS.has(tk) ? null : key);
}
const UNASSIGNED = new Set(ASG_UNASSIGNED.map((k) => k.toLowerCase()));
// Longest first: "prod_ums_nba_reader" must beat "prod_ums_nba" as a prefix.
const KEYS = Object.keys(ASG_CUSTOMER_MAP).sort((a, b) => b.length - a.length);

// Resolve an asset to its authoritative customers, in descending confidence:
//   1. the name (or resource id) is exactly an ASG in the sheet
//   2. it has the same token set as one ASG, ignoring ordering and sidecar
//      suffixes — catches "FF_PROD_iframes_DAZN" -> "prod_ff_iframes_dazn"
//   3. it starts with an ASG name followed by a separator, e.g.
//      "prod_ums_cy_t2-scale-in-guard" -> "prod_ums_cy_t2"
// Interior substring matching is deliberately not attempted: it maps
// "NV_PROD_UMS_RO_scale" onto the unrelated shared group "prod_ums". Assets
// that reach the end unmatched are reported rather than guessed at.
export function asgCustomersFor(name: string, resourceId = ""): { key: string; customers: string[]; confidence: "exact" | "tokens" | "prefix" } | null {
  const hays = [name, resourceId].map((s) => String(s || "").toLowerCase().trim()).filter(Boolean);
  if (!hays.length) return null;

  // Known-unassigned groups stop here rather than falling through to a looser
  // tier that would attach them to some other ASG's customers.
  if (hays.some((h) => UNASSIGNED.has(h) || UNASSIGNED.has(h.replace(NOISE, "")))) return null;

  for (const h of hays) {
    const exact = BY_NAME.get(h) ?? BY_NAME.get(h.replace(NOISE, ""));
    if (exact) return { key: exact, customers: ASG_CUSTOMER_MAP[exact], confidence: "exact" };
  }
  for (const h of hays) {
    const key = BY_TOKENS.get(tokenKey(h));
    if (key) return { key, customers: ASG_CUSTOMER_MAP[key], confidence: "tokens" };
  }
  // Prefix matching is restricted to single-customer ASGs. On a shared group a
  // decorated name is as likely to belong to a sibling group as to this one
  // ("prod_iframes_directtv_v3" is not "prod_iframes"), and guessing there
  // spreads cost across customers that never used the resource.
  for (const key of KEYS) {
    if (ASG_CUSTOMER_MAP[key].length > 1) continue;
    if (hays.some((h) => h.startsWith(key) && /[^a-z0-9]/.test(h.charAt(key.length)))) {
      return { key, customers: ASG_CUSTOMER_MAP[key], confidence: "prefix" };
    }
  }
  return null;
}

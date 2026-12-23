// Entfernt aus Links, was nur der Verfolgung dient: wer ihn geteilt hat, über welche App,
// aus welcher Werbung. Läuft auf dem Gerät. Im Zweifel bleibt ein Link, wie er ist –
// auch Empfehlungslinks (Partnerprogramme) bleiben unangetastet.

/** Auf allen Seiten üblich: Werbung, Newsletter, „Teilen“-Knöpfe. */
const EVERYWHERE = /^(utm_\w+|(fb|g|d|y|ys|tt|tw)clid|msclkid|gclsrc|[gw]braid|igsh(id)?|li_fat_id|mc_[ce]id|mkt_tok|_hsenc|_hsmi|__hs\w+|vero_id|oly_(anon|enc)_id|srsltid|wickedid|_openstat|_branch_(match_id|referrer)|ml_subscriber(_hash)?|sc_cid|epik|wprov)$/i;

/** [Server, Angaben, nur auf diesen Pfaden] */
const SITES = [
  [/(^|\.)(youtube(-nocookie)?\.com|youtu\.be)$/, /^(si|pp|feature|ab_channel|embeds_\w+|source_ve_path)$/],
  [/(^|\.)spotify\.com$/, /^(si|nd|dlsi|pi|sp_cid)$/],
  [/(^|\.)(x|twitter|[fv]xtwitter|fixupx|fixvx)\.com$/, /^(s|t|cxt|cn|ref_src|ref_url)$/],
  [/(^|\.)instagram\.com$/, /^ig_\w+$/],
  [/(^|\.)threads\.(net|com)$/, /^(xmt|slof)$/],
  [/(^|\.)tiktok\.com$/, /^(_[rdt]|is_(from_webapp|copy_url)|sender_(device|web_id)|web_id|refer|share_\w+|u_code|user_id|sec_(user_)?u?id|tt_from|timestamp|checksum|preview_pb|enter_method|ug_btm|ugbiz_name|social_share_type|source|region|mid)$/],
  [/(^|\.)reddit\.com$/, /^(share_id|ref|ref_source|rdt|correlation_id|post_fullname|post_index|\$\w+)$/],
  [/(^|\.)facebook\.com$/, /^(mibextid|sfnsn|extid|eid|paipv|rdid|share_url|fref|hc_\w+|__cft__(\[\d+\])?|__tn__|__xts__(\[\d+\])?|ref|refid|refsrc|_rd[rc]|comment_tracking)$/],
  [/(^|\.)amazon\.[a-z.]{2,6}$/, /^(p[fd]_rd_\w+|ref_?|qid|sr|spla|sprefix|crid|dib(_tag)?|keywords|dchild|_encoding|content-id|cv_ct_\w+|social_share|starsleft|aref|sp_csd)$/i, /\/(dp|gp)\//],
  [/(^|\.)ebay\.[a-z.]{2,6}$/, /^(_trk\w+|itmmeta|itmprp|amdata|ssspo|sssrc|ssuid|widget_ver|media)$/],
  [/(^|\.)google\.[a-z.]{2,6}$|^maps\.app\.goo\.gl$/, /^(ved|s?ei|oq|gs_\w+|sclient|sca_\w+|sxsrf|uact|aqs|rct|sa|source(id)?|rlz|biw|bih|dpr|iflsig|usg|cd|cad|cshid|fbs|prmd|vet|ictx|csf|client|usp|ouid|g_st|g_ep|entry|skid)$/],
  [/(^|\.)bing\.com$/, /^(form|cvid|pq|qs|s[ckp]|lq|gh\w+)$/i],
  [/(^|\.)(bilibili\.com|b23\.tv)$/, /^(spm_id_from|from_(source|spmid)|vd_source|share_\w+|timestamp|unique_k|bbid|ts|buvid|mid|is_story_h5|plat_id|up_id|msource|seid)$/],
  [/(^|\.)aliexpress\.(com|us|ru)$/, /^(spm|scm(_id|-url)?|algo_\w+|pdp_(npi|ext_f)|btsid|ws_ab_test|curpageloguid|utparam-url|pvid|gps-id|_t|srcsns|spreadtype|biztype|social_params)$/i],
  [/(^|\.)etsy\.com$/, /^(click_(key|sum)|ref|sts|frs|ga_\w+|organic_search_click|content_source|logging_key)$/],
  [/(^|\.)linkedin\.com$/, /^(trk|trackingid|lipi|mid(token|sig)|trkemail|refid|rcm|eid|otptoken|lic[iu])$/i],
  [/(^|\.)(steampowered|steamcommunity)\.com$/, /^snr$/],
  [/(^|\.)soundcloud\.com$/, /^(si|ref|p|c)$/],
  [/(^|\.)(music|podcasts|apps|books|tv)\.apple\.com$/, /^(itsc[tg]|uo|ct|pt)$/],
  [/(^|\.)substack\.com$/, /^(r|s|isfreemail|triedredirect)$/i],
  [/(^|\.)twitch\.tv$/, /^tt_\w+$/],
  [/(^|\.)github\.com$/, /^(notification_referrer_id|email_(token|source))$/],
  [/(^|\.)pinterest\.[a-z.]{2,6}$/, /^(sender|invite_code|sfo)$/],
  [/(^|\.)medium\.com$/, /^source$/],
  [/(^|\.)imdb\.com$/, /^ref_$/],
];

/** Umwege, die den Klick erst einem Dritten melden: [Server, Pfad, Angabe mit dem Ziel] */
const DETOURS = [
  [/(^|\.)google\.[a-z.]{2,6}$/, /^\/url$/, /^(q|url)$/],
  [/^lm?\.(facebook|instagram|threads)\.(com|net)$/, /^\//, /^u$/],
  [/^out\.reddit\.com$/, /^\//, /^url$/],
  [/(^|\.)youtube\.com$/, /^\/redirect$/, /^q$/],
  [/^steamcommunity\.com$/, /^\/linkfilter\/?$/, /^(u|url)$/],
  [/^duckduckgo\.com$/, /^\/l\/?$/, /^uddg$/],
  [/^vk\.com$/, /^\/away\.php$/, /^to$/],
];

/** Discords eigene Adressen: Dort gehört jede Angabe zum Link, etwa die Unterschrift einer Datei. */
const UNTOUCHED = /(^|\.)(discord(app)?\.(com|net)|discord\.(gg|new|gift))$/;

/** Nur solche Werte werden entfernt; alles andere könnte schon zum Text dahinter gehören. */
const PLAIN = /^[\w\-.~%+!:@,;/=$']*$/;

const parse = (url) => {
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
};

const decode = (s) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

/** Säubert eine Adresse; unverändert zurück, wenn es nichts zu entfernen gibt. */
export function cleanUrl(url, depth = 0) {
  const m = /^(https?:\/\/([^/?#@\s]+))((?:\/[^?#]*)?)(?:\?([^#]*))?(#.*)?$/i.exec(url);
  if (!m) return url;
  const [, origin, server, path, query = '', hash = ''] = m;
  const host = server.replace(/:\d*$/, '').toLowerCase();
  if (UNTOUCHED.test(host)) return url;
  const parts = query ? query.split('&') : [];
  const split = (part) => { const at = `${part}=`.indexOf('='); return [decode(part.slice(0, at)), part.slice(at + 1)]; };
  const detour = depth < 3 && DETOURS.find(([h, p]) => h.test(host) && p.test(path));
  if (detour) {
    const [, value] = parts.map(split).find(([name]) => detour[2].test(name)) || ['', ''];
    const target = /^https?:\/\//i.test(decode(value)) && parse(decode(value));
    if (target) return cleanUrl(target, depth + 1);
  }
  const rules = SITES.filter(([h, , p]) => h.test(host) && (!p || p.test(path))).map((r) => r[1]);
  const kept = parts.filter((part) => {
    const [name, value] = split(part);
    return !((EVERYWHERE.test(name) || rules.some((r) => r.test(name))) && PLAIN.test(value));
  });
  // Amazon hängt die Herkunft auch an den Pfad
  const way = /(^|\.)amazon\./.test(host) ? path.replace(/\/ref=[^/]*$/, '') : path;
  if (kept.length === parts.length && way === path) return url;
  return origin + way + (kept.length ? `?${kept.join('&')}` : '') + hash;
}

/** Säubert die Links in einem Text; was in Code steht, bleibt. */
export function cleanText(text) {
  return text.replace(/(`+)[\s\S]*?[^`]\1(?!`)|https?:\/\/[^\s<>]+/gi, (found, code, at) => {
    if (code) return found;
    const before = text.slice(0, at);
    let end = found.length;
    // [Text](Link): endet an der Klammer. Sonst gehören Satzzeichen und Formatierung nicht dazu.
    if (/\]\(\s*<?$/.test(before) && found.includes(')')) end = found.indexOf(')');
    while (end && /[.,:;!?"'*~|)\]}]/.test(found[end - 1])) end -= 1;
    const url = found.slice(0, end);
    // Gehört der Unterstrich am Ende zum Link oder zur Kursivschrift?
    if (url.endsWith('_') && /(^|[\s*~|>(])_+(\S|$)/.test(before)) return found;
    const clean = cleanUrl(url);
    if (clean === url) return found;
    // Womit kein Link enden kann, wird umschrieben: …/Rust_(Sprache)?wprov=x
    const last = /[.,:;"'\])]$/.test(clean) ? `%${clean.charCodeAt(clean.length - 1).toString(16).toUpperCase()}` : null;
    return (last ? clean.slice(0, -1) + last : clean) + found.slice(end);
  });
}

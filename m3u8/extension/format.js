// File naming and display formatting, shared by popup and options (and tests/test_format.mjs).
export const DEFAULTS = { template: "{title}", stripSite: true };

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function siteName(pageUrl) {
  try {
    return new URL(pageUrl).hostname.replace(/^www\./, "").split(".")[0];
  } catch {
    return "";
  }
}

// "Video – SiteName" -> "Video", but only when the tail matches the page's domain.
export function cleanTitle(title, site) {
  const m = title.match(/^(.*\S)\s+[-–—|:]\s+([^-–—|:]+)$/);
  const s = norm(site);
  return m && s && norm(m[2]).includes(s) ? m[1] : title;
}

export function fileName(settings, { title = "", pageUrl = "", height = null, date = new Date() }) {
  const site = siteName(pageUrl);
  const pad = (n) => String(n).padStart(2, "0");
  const vars = {
    title: settings.stripSite ? cleanTitle(title, site) : title,
    quality: height ? height + "p" : "",
    site,
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
  };
  return settings.template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/\s+/g, " ").trim();
}

// Decimal units, like Finder.
export const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : (n / 1e6).toFixed(1) + " MB");

export function fmtTime(sec) {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

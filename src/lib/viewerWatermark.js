// Viewer-name watermark rules. Primary functional roles that get it (a screenshot then names who took it).
export const WATERMARK_ROLES = ["home_overseer"];

export const shouldWatermark = (role) => WATERMARK_ROLES.includes(role);

export function viewerLabel(user) {
  const name = user?.full_name || [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "";
  return name.trim() || "Signed-in user";
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

export function watermarkSvgUrl(label) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="170">` +
    `<text x="130" y="85" text-anchor="middle" transform="rotate(-25 130 85)" font-family="Arial" font-size="15" fill="#000" fill-opacity="0.07">${esc(label)}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

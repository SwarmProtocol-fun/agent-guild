/**
 * GET /api/mods/frame/<modId>/<panelId>?orgId= — same-origin page that holds a
 * remote mod's sandboxed iframe.
 *
 * The wrapper exists for its CSP: it allows framing exactly this mod's origin,
 * while the app's own policy stays closed (and wouldn't be re-sent on a
 * client-side navigation anyway). Middleware leaves this route's CSP alone.
 */
import crypto from "node:crypto";
import { authorizePanel } from "@/lib/mods/remote/panel";

type Ctx = { params: Promise<{ modId: string; panelId: string }> };

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON that can't close the script tag it sits in. */
const inlineJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

function page(nonce: string, frameSrc: string, body: string, status = 200) {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>Mod</title><style nonce="${nonce}">html,body{margin:0;height:100%;background:transparent;font:14px system-ui,sans-serif}iframe{display:block;width:100%;height:100%;border:0}p{padding:24px;color:#888}</style></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-src ${frameSrc}; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`,
      },
    },
  );
}

export async function GET(req: Request, { params }: Ctx) {
  const { modId, panelId } = await params;
  const url = new URL(req.url);
  const nonce = crypto.randomBytes(16).toString("base64");
  const access = await authorizePanel(modId, panelId, url.searchParams.get("orgId"));
  if (!access.ok) return page(nonce, "'none'", `<p>${escapeHtml(access.error)}</p>`, access.status);

  const base = new URL(access.mod.manifest.baseUrl);
  // allow-same-origin below is only safe because the mod is on another origin.
  if (base.host === (req.headers.get("host") ?? url.host)) return page(nonce, "'none'", "<p>This mod can't be shown.</p>", 409);
  const src = `${access.mod.manifest.baseUrl}${access.panel.path}`;
  const config = inlineJson({
    modId, panelId, orgId: access.caller.orgId, origin: base.origin,
    theme: url.searchParams.get("theme") === "light" ? "light" : "dark",
  });

  return page(nonce, base.origin, `<iframe id="mod" src="${escapeHtml(src)}" title="${escapeHtml(access.panel.title)}" sandbox="allow-scripts allow-forms allow-same-origin" referrerpolicy="no-referrer"></iframe>
<script nonce="${nonce}">
const c = ${config}, frame = document.getElementById("mod");
async function sendToken() {
  const res = await fetch("/api/mods/panel-token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modId: c.modId, panelId: c.panelId, orgId: c.orgId }) });
  if (!res.ok) return;
  const { token } = await res.json();
  frame.contentWindow.postMessage({ type: "agent-guild:token", token, theme: c.theme }, c.origin);
}
addEventListener("message", (e) => {
  if (e.source === frame.contentWindow && e.origin === c.origin && e.data && e.data.type === "agent-guild:ready") sendToken();
});
</script>`);
}

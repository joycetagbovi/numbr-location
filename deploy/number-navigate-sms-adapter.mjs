// Number navigate SMS adapter (Panacea) 127.0.0.1:3091: backend POST {to,text} -> Panacea Mobile message_send (GET query string).
import http from "node:http";
import fs from "node:fs";
const LOG = process.env.NAVIGATE_SMS_LOG || "/var/log/number-navigate/sms-dispatch-events.log";
const PANACEA_URL = "https://eu-api.panaceamobile.com/json";
const KEY = process.env.AML_SMS_API_KEY || "";
const mask = (t) => { const s = String(t ?? ""); return s.length <= 9 ? "****" : s.slice(0, 5) + "***" + s.slice(-4); };
const log = (line) => fs.appendFileSync(LOG, new Date().toISOString() + " sms " + line + "\n");
function normalize(to) {
  const d = String(to ?? "").replace(/\D/g, "");
  if (d === "0834337276") return "27834337276";
  return d;
}
const server = http.createServer(async (req, res) => {
  const reply = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method !== "POST" || (req.url ?? "").split("?")[0] !== "/send") return reply(404, { error: "Not found" });
  if (KEY && req.headers.authorization !== "Bearer " + KEY) { log("rejected unauthorized"); return reply(401, { error: "Unauthorized" }); }
  let raw = "";
  for await (const c of req) raw += c;
  let body;
  try { body = JSON.parse(raw || "{}"); } catch { return reply(400, { error: "Bad JSON" }); }
  const to = normalize(body.to);
  const text = typeof body.text === "string" ? body.text : "";
  if (!/^\d{8,15}$/.test(to) || !text) { log("rejected invalid to=" + mask(to)); return reply(400, { error: "to and text required" }); }
  const user = process.env.PANACEA_USERNAME, pass = process.env.PANACEA_PASSWORD;
  if (!user || !pass) { log("panacea credentials missing to=" + mask(to)); return reply(503, { error: "SMS provider not configured" }); }
  const q = new URLSearchParams({ action: "message_send", username: user, password: pass, to, from: process.env.PANACEA_FROM || "Number", text, client_reference: "NAVIGATEAML" });
  try {
    const r = await fetch(PANACEA_URL + "?" + q.toString(), { method: "GET", signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => null);
    const ps = j && j.status !== undefined ? Number(j.status) : null;
    const ok = r.ok && ps === 1;
    log("to=" + mask("+" + to) + " http=" + r.status + " panacea_status=" + ps + " accepted=" + ok + " text_len=" + text.length);
    return reply(ok ? 200 : 502, { ok, panaceaStatus: ps });
  } catch (e) {
    log("to=" + mask("+" + to) + " error=" + (e && e.name ? e.name : "fetch-failed"));
    return reply(502, { ok: false });
  }
});
server.listen(Number(process.env.NAVIGATE_SMS_PORT || 3091), "127.0.0.1", () => process.stdout.write("sms adapter listening on 127.0.0.1:" + (process.env.NAVIGATE_SMS_PORT || 3091) + "\n"));

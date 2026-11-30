// AuraTuned: save / turn off / test a phone's reality-check notifications.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
// Only real browser push services (prevents the server from being pointed at arbitrary URLs).
const OK_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.api\.chrome\.google\.com$/];
const TIPS = ["Look at your hands. Count your fingers.", "Read something, look away, read it again. Did it change?", "Pinch your nose and try to breathe through it.", "Push a finger against your palm. Does it go through?", "Look at a clock, look away, look back. Same time?", "How did you get here? Can you remember the last few minutes?"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let b: any; try { b = await req.json() } catch { return json({ error: "bad json" }, 400) }
  const sub = b?.sub, ep = String(sub?.endpoint || "");
  let host = ""; try { const u = new URL(ep); if (u.protocol !== "https:") throw 0; host = u.hostname } catch { return json({ error: "bad endpoint" }, 400) }
  if (!OK_HOSTS.some(r => r.test(host))) return json({ error: "unsupported push service" }, 400);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  if (b.action === "off") { await sb.from("push_subs").update({ active: false, updated_at: new Date().toISOString() }).eq("endpoint", ep); return json({ ok: true }) }
  const p256dh = String(sub?.keys?.p256dh || ""), auth = String(sub?.keys?.auth || "");
  if (!p256dh || !auth || p256dh.length > 200 || auth.length > 100) return json({ error: "bad keys" }, 400);
  const every = Math.min(480, Math.max(15, Math.round(+b.every || 60)));
  const num = (v: unknown, d: number) => Number.isFinite(+(v as number)) && v !== "" && v !== null ? Math.round(+(v as number)) : d;
  const start = Math.min(23, Math.max(0, num(b.start, 9))), end = Math.min(24, Math.max(1, num(b.end, 21)));
  let tz = String(b.tz || "America/Los_Angeles"); try { new Intl.DateTimeFormat("en-US", { timeZone: tz }) } catch { tz = "America/Los_Angeles" }
  const next = new Date(Date.now() + every * 60000).toISOString();
  const { error } = await sb.from("push_subs").upsert({ endpoint: ep, p256dh, auth, every_min: every, start_hr: start, end_hr: end, tz, active: true, next_at: next, fails: 0, updated_at: new Date().toISOString() }, { onConflict: "endpoint" });
  if (error) return json({ error: "save failed" }, 500);
  if (b.action === "test") {
    const { data: cfg } = await sb.rpc("push_config");
    webpush.setVapidDetails("mailto:hello@auratuned.com", cfg.pub, cfg.priv);
    try { await webpush.sendNotification({ endpoint: ep, keys: { p256dh, auth } }, JSON.stringify({ title: "Reality check", body: TIPS[Math.floor(Math.random() * TIPS.length)], url: "https://auratuned.com/#rc", tag: "rc" }), { TTL: 600 }) }
    catch (e) { return json({ ok: true, test: "failed", status: (e as any)?.statusCode || 0 }) }
    return json({ ok: true, test: "sent" });
  }
  return json({ ok: true });
});

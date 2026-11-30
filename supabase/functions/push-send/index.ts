// AuraTuned: sends due reality-check notifications. Called every 5 minutes by pg_cron with the cron key.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const TIPS = ["Look at your hands. Count your fingers.", "Read something, look away, read it again. Did it change?", "Pinch your nose and try to breathe through it.", "Push a finger against your palm. Does it go through?", "Look at a clock, look away, look back. Same time?", "How did you get here? Can you remember the last few minutes?", "Flip a light switch. Did it work like it should?", "Jump a little. Did you float back down slowly?"];
const hourIn = (d: Date, tz: string) => { const h = +new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(d); return h % 24 };
const inWin = (h: number, s: number, e: number) => s < e ? h >= s && h < e : (h >= s || h < e);

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await sb.rpc("push_config");
  if (!cfg || req.headers.get("x-cron-key") !== cfg.cron) return new Response("forbidden", { status: 403 });
  webpush.setVapidDetails("mailto:hello@auratuned.com", cfg.pub, cfg.priv);
  const now = new Date();
  const { data: due } = await sb.from("push_subs").select("*").eq("active", true).lte("next_at", now.toISOString()).limit(500);
  let sent = 0, gone = 0, later = 0;
  for (const s of due || []) {
    if (!inWin(hourIn(now, s.tz), s.start_hr, s.end_hr)) {
      // Outside their hours: move to the start of their next window (checked in 15-minute steps).
      let t = new Date(now); for (let i = 0; i < 200 && !inWin(hourIn(t, s.tz), s.start_hr, s.end_hr); i++) t = new Date(t.getTime() + 15 * 60000);
      await sb.from("push_subs").update({ next_at: new Date(t.getTime() + Math.random() * 20 * 60000).toISOString() }).eq("id", s.id); later++; continue;
    }
    const jitter = 0.8 + Math.random() * 0.4, next = new Date(now.getTime() + s.every_min * 60000 * jitter).toISOString();
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: "Reality check", body: TIPS[Math.floor(Math.random() * TIPS.length)], url: "https://auratuned.com/#rc", tag: "rc" }), { TTL: 900 });
      await sb.from("push_subs").update({ next_at: next, sent: s.sent + 1, fails: 0 }).eq("id", s.id); sent++;
    } catch (e) {
      const code = (e as any)?.statusCode || 0;
      if (code === 404 || code === 410) { await sb.from("push_subs").delete().eq("id", s.id); gone++ }
      else await sb.from("push_subs").update({ next_at: next, fails: s.fails + 1, active: s.fails + 1 < 10 }).eq("id", s.id);
    }
  }
  return new Response(JSON.stringify({ due: (due || []).length, sent, gone, later }), { headers: { "Content-Type": "application/json" } });
});

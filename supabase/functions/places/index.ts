// AuraTuned Nearby places: cached OpenStreetMap lookups. Results are cached per ~11 km grid cell for 7 days,
// and the 3 public Overpass mirrors are raced so the fastest answer wins.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
// Each query: [overpass selector, radius km]. Radius grows with "Search wider" (mult).
const CATS: Record<string, [string, number][]> = {
  ground: [['nwr["leisure"="park"]', 8], ['nwr["natural"="beach"]', 8], ['nwr["leisure"="nature_reserve"]', 8], ['nwr["leisure"="garden"]["name"]["access"!="private"]', 8]],
  spring: [['nwr["natural"="spring"]', 40]],
  soak: [['nwr["natural"="hot_spring"]', 250], ['nwr["amenity"="public_bath"]', 80], ['nwr["bath:type"]', 80], ['nwr["leisure"="sauna"]', 20]],
  market: [['nwr["amenity"="marketplace"]', 40], ['nwr["shop"="farm"]', 40], ['nwr["name"~"[Ff]armers.? [Mm]arket"]', 40]],
  food: [['nwr["shop"="health_food"]', 20], ['nwr["shop"="organic"]', 20], ['nwr["shop"="nutrition_supplements"]', 20]],
  move: [['nwr["sport"="yoga"]', 20], ['nwr["leisure"="fitness_centre"]["name"~"[Yy]oga"]', 20], ['node["tourism"="viewpoint"]', 20], ['nwr["highway"="trailhead"]', 20]],
};
const KEEP = ["name", "leisure", "natural", "amenity", "shop", "sport", "tourism", "highway", "opening_hours", "website", "contact:website", "fee", "drinking_water", "access", "bath:type"];
const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

async function overpass(q: string) {
  const ctrls = MIRRORS.map(() => new AbortController());
  const tries = MIRRORS.map(async (u, i) => {
    const t = setTimeout(() => ctrls[i].abort(), 40000);
    try {
      const r = await fetch(u, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json, */*", "Accept-Language": "en", "Referer": "https://auratuned.com/" }, body: "data=" + encodeURIComponent(q), signal: ctrls[i].signal });
      if (!r.ok) throw new Error(u.split('/')[2] + ' ' + r.status);
      const j = await r.json(); if (!Array.isArray(j.elements)) throw new Error("bad");
      return { j, i };
    } finally { clearTimeout(t) }
  });
  const { j, i } = await Promise.any(tries);
  ctrls.forEach((c, k) => { if (k !== i) c.abort() });
  return j;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any; try { b = await req.json() } catch { return json({ error: "bad json" }, 400) }
  const cat = String(b?.cat || ""), lat = +b?.lat, lon = +b?.lon, mult = [1, 2, 4, 8].includes(+b?.mult) ? +b.mult : 1;
  if (!CATS[cat] || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return json({ error: "bad request" }, 400);
  // Snap to a ~11 km grid so nearby people share the cache; pad the radius so the whole cell is covered.
  const clat = Math.round(lat * 10) / 10, clon = Math.round(lon * 10) / 10, pad = 8;
  const key = `${cat}|${clat}|${clon}|${mult}`;
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: hit } = await sb.from("places_cache").select("data,created_at").eq("key", key).maybeSingle();
  if (hit && Date.now() - new Date(hit.created_at).getTime() < 7 * 864e5) return json({ cached: true, places: hit.data });
  const q = "[out:json][timeout:25];(" + CATS[cat].map(([s, km]) => `${s}(around:${Math.round((km * mult + pad) * 1000)},${clat},${clon});`).join("") + ");out center tags;";
  let j: any;
  try { j = await overpass(q) } catch (e) { if (hit) return json({ cached: true, stale: true, places: hit.data }); const why = (e as any)?.errors ? (e as any).errors.map((x: any) => String(x?.message || x).slice(0, 80)) : [String(e)]; return json({ error: "busy", why }, 503) }
  const seen = new Set<string>(), places: any[] = [];
  for (const el of j.elements) {
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon; if (la == null) continue;
    const t: Record<string, string> = {}; for (const k of KEEP) if (el.tags?.[k] != null) t[k] = String(el.tags[k]).slice(0, 200);
    if (["private", "no", "customers"].includes(t.access)) continue;
    const id = (t.name || "") + "|" + la.toFixed(4) + "|" + lo.toFixed(4); if (seen.has(id)) continue; seen.add(id);
    places.push({ la: +la.toFixed(6), lo: +lo.toFixed(6), t });
  }
  await sb.from("places_cache").upsert({ key, data: places, created_at: new Date().toISOString() });
  return json({ cached: false, places });
});

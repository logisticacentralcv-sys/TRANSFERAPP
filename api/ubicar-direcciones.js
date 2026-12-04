// ══════════════════════════════════════════════════════════
//  /api/ubicar-direcciones — completa la ubicación (lat/lon) de los
//  puntos de flota_direcciones que tienen dirección pero todavía no
//  tienen coordenadas (las 20 originales se cargaron solo con la
//  dirección). Las usa el mapa del armado de recorridos.
//
//  Busca cada dirección en Google (solo Argentina, priorizando Mar del
//  Plata), guarda lat/lon en flota_direcciones y devuelve lo que ubicó.
//  No toca la tabla sucursales (esas coordenadas las usa el control de
//  GPS del QR).
//
//  Usa la misma variable de entorno que agregar-punto-matriz:
//    GOOGLE_MAPS_API_KEY
// ══════════════════════════════════════════════════════════
const { createClient } = require("@supabase/supabase-js");
const ws = require("ws");

const SUPABASE_URL = "https://lrwwpulunfcavmvmwotd.supabase.co";
const SUPABASE_KEY = "sb_publishable_SrUcYrDVBIOvZgF-DSPcyg_qV0LXEDQ";

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  const GOOGLE_KEY = process.env.GOOGLE_MAPS_API_KEY;
  if (!GOOGLE_KEY) {
    res.status(500).json({ error: "Falta GOOGLE_MAPS_API_KEY en las variables de entorno de Vercel." });
    return;
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { transport: ws } });
    const { data, error } = await supabase.from("flota_direcciones").select("nombre,direccion,lat,lon");
    if (error) throw error;

    const faltan = (data || []).filter((d) => d.nombre && d.direccion && (d.lat == null || d.lon == null)).slice(0, 60);
    const zona = "&region=ar&components=country:AR&bounds=-38.20,-57.80|-37.80,-57.40&language=es";
    const ubicadas = [], fallidas = [];

    // De a 10 a la vez (son pocas y así no se pasa del tiempo de la función)
    for (let k = 0; k < faltan.length; k += 10) {
      await Promise.all(faltan.slice(k, k + 10).map(async (d) => {
        try {
          const r = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(d.direccion)}${zona}&key=${GOOGLE_KEY}`);
          const j = await r.json();
          if (j.status !== "OK" || !j.results || !j.results.length) {
            fallidas.push({ nombre: d.nombre, direccion: d.direccion, motivo: j.status || "sin resultado" });
            return;
          }
          const loc = j.results[0].geometry.location;
          const { error: eu } = await supabase.from("flota_direcciones").update({ lat: loc.lat, lon: loc.lng }).eq("nombre", d.nombre);
          ubicadas.push({ nombre: d.nombre, lat: loc.lat, lon: loc.lng, guardada: !eu });
        } catch (e) {
          fallidas.push({ nombre: d.nombre, direccion: d.direccion, motivo: e.message || String(e) });
        }
      }));
    }

    res.status(200).json({ ok: true, ubicadas, fallidas });
  } catch (e) {
    console.error("ubicar-direcciones error:", e);
    res.status(500).json({ error: e.message || String(e) });
  }
};

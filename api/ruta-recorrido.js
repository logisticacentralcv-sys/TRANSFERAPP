// ══════════════════════════════════════════════════════════
//  /api/ruta-recorrido — camino por las calles entre las paradas de un
//  recorrido (para el mapa del armado), en el orden en que están.
//
//  POST { puntos: [[lat, lon], [lat, lon], ...] }   (salida, paradas, vuelta)
//  →    { ok, fuente, puntos: [[lat, lon], ...], metros }
//
//  Prueba en este orden y usa la primera que responda:
//    1. Google Directions   (misma clave que el resto: GOOGLE_MAPS_API_KEY)
//    2. Google Routes API   (por si el proyecto tiene habilitada la nueva y no la vieja)
//    3. OpenStreetMap (OSRM público, sin clave)
// ══════════════════════════════════════════════════════════

// Decodifica una "encoded polyline" de Google
function decodificar(str) {
  const pts = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const eje of [0, 1]) {
      let res = 0, sh = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
      const d = (res & 1) ? ~(res >> 1) : (res >> 1);
      if (eje === 0) lat += d; else lng += d;
    }
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}
const r5 = (n) => Math.round(n * 1e5) / 1e5;
const ll = (p) => `${p[0]},${p[1]}`;

async function conDirections(puntos, key) {
  const o = puntos[0], d = puntos[puntos.length - 1], medio = puntos.slice(1, -1);
  const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${ll(o)}&destination=${ll(d)}`
    + (medio.length ? `&waypoints=${encodeURIComponent(medio.map(ll).join("|"))}` : "")
    + `&mode=driving&language=es&region=ar&key=${key}`;
  const j = await (await fetch(url)).json();
  if (j.status !== "OK" || !j.routes || !j.routes.length) throw new Error("Directions: " + (j.status || "sin ruta") + (j.error_message ? " — " + j.error_message : ""));
  const ruta = j.routes[0], camino = [];
  let metros = 0;
  for (const leg of ruta.legs || []) {
    metros += (leg.distance && leg.distance.value) || 0;
    for (const st of leg.steps || []) {
      const p = decodificar(st.polyline.points);
      if (camino.length && p.length) p.shift();
      camino.push(...p);
    }
  }
  return { puntos: camino.length ? camino : decodificar(ruta.overview_polyline.points), metros };
}

async function conRoutes(puntos, key) {
  const w = (p) => ({ location: { latLng: { latitude: p[0], longitude: p[1] } } });
  const r = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.polyline.encodedPolyline,routes.distanceMeters" },
    body: JSON.stringify({ origin: w(puntos[0]), destination: w(puntos[puntos.length - 1]), intermediates: puntos.slice(1, -1).map(w),
      travelMode: "DRIVE", polylineQuality: "HIGH_QUALITY", languageCode: "es-AR" }),
  });
  const j = await r.json();
  const ruta = j.routes && j.routes[0];
  if (!r.ok || !ruta || !ruta.polyline) throw new Error("Routes: " + ((j.error && j.error.message) || r.status));
  return { puntos: decodificar(ruta.polyline.encodedPolyline), metros: ruta.distanceMeters || 0 };
}

async function conOSRM(puntos) {
  const url = `https://router.project-osrm.org/route/v1/driving/${puntos.map((p) => `${p[1]},${p[0]}`).join(";")}?overview=full&geometries=geojson`;
  const r = await fetch(url, { headers: { "User-Agent": "TransferLog/1.0 (mapa de recorridos)" } });
  const j = await r.json();
  if (j.code !== "Ok" || !j.routes || !j.routes.length) throw new Error("OSRM: " + (j.code || r.status));
  return { puntos: j.routes[0].geometry.coordinates.map((c) => [c[1], c[0]]), metros: Math.round(j.routes[0].distance || 0) };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed" }); return; }
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    // Puntos válidos, sin repetir el mismo lugar dos veces seguidas
    const puntos = [];
    for (const p of Array.isArray(body.puntos) ? body.puntos : []) {
      const la = Number(p && p[0]), lo = Number(p && p[1]);
      if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) continue;
      const q = [r5(la), r5(lo)], u = puntos[puntos.length - 1];
      if (!u || u[0] !== q[0] || u[1] !== q[1]) puntos.push(q);
    }
    if (puntos.length < 2) { res.status(400).json({ error: "Hacen falta al menos dos lugares." }); return; }
    if (puntos.length > 27) { res.status(400).json({ error: "Demasiadas paradas para trazar el camino (máximo 25)." }); return; }

    const key = process.env.GOOGLE_MAPS_API_KEY, errores = [];
    const intentos = key ? [["google", () => conDirections(puntos, key)], ["google", () => conRoutes(puntos, key)]] : [];
    intentos.push(["osm", () => conOSRM(puntos)]);
    for (const [fuente, fn] of intentos) {
      try {
        const r = await fn();
        if (r.puntos && r.puntos.length > 1) {
          res.status(200).json({ ok: true, fuente, puntos: r.puntos.map((p) => [r5(p[0]), r5(p[1])]), metros: r.metros || 0 });
          return;
        }
      } catch (e) { errores.push(e.message || String(e)); }
    }
    console.error("ruta-recorrido sin ruta:", errores);
    res.status(502).json({ error: "No se pudo trazar el camino por las calles.", detalle: errores });
  } catch (e) {
    console.error("ruta-recorrido error:", e);
    res.status(500).json({ error: e.message || String(e) });
  }
};

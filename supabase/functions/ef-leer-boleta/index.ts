// Lee la foto de la boleta del Instituto de la Propiedad (comprobante de pago de
// la tasa única anual vehicular) y devuelve los datos del vehículo para llenar
// el estado físico en CONTAMAX.
//
// Desplegada en Supabase → Edge Functions como "hyper-responder"
// (Verify JWT encendido). Necesita el secreto ANTHROPIC_API_KEY.
// Solo la pueden usar los usuarios con permiso de estados físicos (ef_puede).
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const CAMPOS = [
  "placa", "marca", "modelo", "anio", "tipo", "color", "motor", "chasis", "vin",
  "cilindraje", "propietario_nombre", "propietario_identificacion",
] as const;

const ESQUEMA = {
  type: "object",
  properties: {
    es_boleta: { type: "boolean" },
    ...Object.fromEntries(CAMPOS.map((c) => [c, { type: "string" }])),
  },
  required: ["es_boleta", ...CAMPOS],
  additionalProperties: false,
};

const INSTRUCCIONES = `Esta foto debería ser la boleta del Instituto de la Propiedad de Honduras
("Comprobante de pago tasa única anual vehicular"), impresa con impresora de puntos
y a veces arrugada. Copiá los datos tal como están impresos, en MAYÚSCULAS:

- placa: casilla "PLACA No." (formato de 3 letras y 4 números, ej. HDV1988; sin espacios ni guiones).
- propietario_identificacion: casilla "IDENTIFICACIÓN" (solo números; normalmente son 14 dígitos, ej. 08011941028745: copialos TODOS, uno por uno).
- propietario_nombre: casilla "PROPIETARIO" (ej. "POSADAS MATUTE, IVAN ARIEL").
- marca, modelo, tipo, color, motor, chasis, vin: casillas MARCA, MODELO, TIPO, COLOR, MOTOR, CHASIS, VIN.
- anio: casilla "AÑO" (4 dígitos).
- cilindraje: casilla "CIL." (solo números).

Reglas:
- Si una casilla está vacía o no se lee con seguridad, devolvé "" en ese campo. No adivines ni completes.
- El chasis y el VIN no llevan las letras I, O ni Q: si parece una O, es un 0.
- En el motor y el chasis, cuidado con 0/O, 1/I, 8/B, 5/S, 2/Z.
- es_boleta = false si la foto no es esa boleta (en ese caso, todo lo demás "").`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  // Solo usuarios de CONTAMAX con permiso de estados físicos.
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const permiso = await sb.rpc("ef_puede");
  if (permiso.error || permiso.data !== true) return json({ error: "Sin permiso para estados físicos" }, 403);

  let imagen = "", tipo = "image/jpeg";
  try {
    const body = await req.json();
    imagen = String(body.imagen || "").replace(/^data:[^,]*,/, "");
    if (/^image\/(jpeg|png|webp)$/.test(body.tipo || "")) tipo = body.tipo;
  } catch {
    return json({ error: "Solicitud inválida" }, 400);
  }
  if (!imagen) return json({ error: "Falta la foto" }, 400);
  if (imagen.length > 7_000_000) return json({ error: "La foto es muy grande" }, 413);

  const client = new Anthropic(); // lee ANTHROPIC_API_KEY de los secretos
  try {
    const resp = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: ESQUEMA } },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: tipo, data: imagen } },
          { type: "text", text: INSTRUCCIONES },
        ],
      }],
    } as any);
    if (resp.stop_reason === "refusal") return json({ error: "No se pudo leer esta foto" }, 422);
    if (resp.stop_reason === "max_tokens") return json({ error: "La lectura quedó incompleta, probá otra vez" }, 502);
    const texto = resp.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    const datos = JSON.parse(texto);
    return json({ datos });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Muchas lecturas seguidas, esperá un momento" }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "Falta o está mal la llave de Anthropic en Supabase" }, 500);
    if (e instanceof Anthropic.APIError) return json({ error: `Error del lector (${e.status ?? "?"})` }, 502);
    if (e instanceof SyntaxError) return json({ error: "La lectura vino incompleta, probá otra vez" }, 502);
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

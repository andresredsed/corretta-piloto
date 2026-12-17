import { json, SHIPPING, DISTRICTS, missingConfig } from './_lib.js';

// Configuración pública para la tienda. Nunca expone la llave secreta.
export default function handler(req, res) {
  const pk = (process.env.CULQI_PUBLIC_KEY || '').trim();
  const missing = missingConfig(['DATABASE_URL', 'CULQI_PUBLIC_KEY', 'CULQI_SECRET_KEY']);
  json(res, 200, {
    live: missing.length === 0,
    culqiPublicKey: pk || null,
    culqiMode: pk.startsWith('pk_live_') ? 'Producción' : 'Prueba',
    shipping: SHIPPING,
    districts: DISTRICTS,
  });
}

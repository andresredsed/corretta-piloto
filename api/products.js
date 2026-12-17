import { json, loadProducts, missingConfig } from './_lib.js';

export default async function handler(req, res) {
  if (missingConfig(['DATABASE_URL']).length) return json(res, 503, { error: 'Base de datos no configurada' });
  try {
    const products = await loadProducts();
    res.setHeader('Cache-Control', 'no-store');
    json(res, 200, { products });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'No se pudo cargar el catálogo' });
  }
}

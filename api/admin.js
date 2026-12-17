import { timingSafeEqual, createHash } from 'node:crypto';
import { json, readBody, q, sql, loadProducts, SIZES, STATUSES, missingConfig } from './_lib.js';
import { SCHEMA } from './_schema.js';

const same = (a, b) => {
  const h = (s) => createHash('sha256').update(String(s)).digest();
  return timingSafeEqual(h(a), h(b));
};

// Backstore. Todas las acciones piden la clave ADMIN_PASSWORD en el encabezado x-admin-key.
export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Método no permitido' });
  const missing = missingConfig(['DATABASE_URL', 'ADMIN_PASSWORD']);
  if (missing.length) return json(res, 503, { error: 'Falta configurar: ' + missing.join(', ') });
  if (!same(req.headers['x-admin-key'] || '', process.env.ADMIN_PASSWORD.trim())) {
    await new Promise((r) => setTimeout(r, 600));
    return json(res, 401, { error: 'Clave incorrecta' });
  }

  let b;
  try { b = await readBody(req); } catch { return json(res, 400, { error: 'Solicitud inválida' }); }

  try {
    switch (b.action) {
      case 'setup': {
        for (const stmt of SCHEMA) await sql().query(stmt);
        return json(res, 200, { ok: true });
      }
      case 'data': {
        const [products, orders] = await Promise.all([
          loadProducts({ onlyActive: false }),
          q(`select * from corretta_orders where status <> 'Pendiente de pago' or created_at > now() - interval '2 days'
             order by created_at desc limit 500`),
        ]);
        return json(res, 200, { products, orders: orders.map((o) => ({ ...o, id: Number(o.id), total: Number(o.total), subtotal: Number(o.subtotal), delivery: Number(o.delivery) })) });
      }
      case 'setStatus': {
        const id = Number(b.id);
        if (!STATUSES.includes(b.status)) return json(res, 400, { error: 'Estado inválido' });
        if (b.status === 'Cancelado') await q('select corretta_cancel($1)', [id]);
        else await q(`update corretta_orders set status = $2 where id = $1 and status not in ('Cancelado','Pendiente de pago','Pago fallido')`, [id, b.status]);
        return json(res, 200, { ok: true });
      }
      case 'saveProduct': {
        const p = b.product || {};
        const price = p.price === null || p.price === '' ? null : Number(p.price);
        if (price !== null && !(price >= 0)) return json(res, 400, { error: 'Precio inválido' });
        await q('update corretta_products set price = $2, active = $3 where id = $1', [String(p.id), price, !!p.active]);
        for (const s of SIZES) {
          if (p.stock && p.stock[s] !== undefined) {
            await q(`insert into corretta_stock (product_id,size,qty) values ($1,$2,$3)
                     on conflict (product_id,size) do update set qty = excluded.qty`, [String(p.id), s, Math.max(0, parseInt(p.stock[s], 10) || 0)]);
          }
        }
        return json(res, 200, { ok: true });
      }
      case 'createProduct': {
        const p = b.product || {};
        const name = String(p.name || '').trim().slice(0, 120);
        const img = String(p.img || '').trim();
        if (!name || !img) return json(res, 400, { error: 'Nombre y foto son obligatorios' });
        if (!/^(img\/[\w.-]+|https:\/\/[^\s"'<>]+)$/.test(img)) return json(res, 400, { error: 'La foto debe ser img/archivo.jpg o una URL https' });
        const id = name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36);
        const price = p.price === '' || p.price == null ? null : Number(p.price);
        await q(`insert into corretta_products (id,name,cat,price,img,color,descr,sort)
                 values ($1,$2,$3,$4,$5,$6,$7,(select coalesce(max(sort),0)+1 from corretta_products))`,
          [id, name, String(p.cat || 'Tops').slice(0, 40), price, img, String(p.color || '').slice(0, 80), String(p.desc || '').slice(0, 500)]);
        for (const s of SIZES) await q('insert into corretta_stock (product_id,size,qty) values ($1,$2,0) on conflict do nothing', [id, s]);
        return json(res, 200, { ok: true, id });
      }
      default:
        return json(res, 400, { error: 'Acción desconocida' });
    }
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: 'Error del servidor: ' + e.message });
  }
}

// Utilidades compartidas por las funciones de /api (no es una ruta: empieza con "_").

import { neon } from '@neondatabase/serverless';

export const SIZES = ['XS', 'S', 'M', 'L', 'XL'];

// Reglas de delivery: Lima Metropolitana S/ 10, gratis desde S/ 100 de subtotal.
export const SHIPPING = { lima: 10, freeFrom: 100 };

export const DISTRICTS = [
  'Ancón', 'Ate', 'Barranco', 'Breña', 'Carabayllo', 'Chaclacayo', 'Chorrillos', 'Cieneguilla',
  'Comas', 'El Agustino', 'Independencia', 'Jesús María', 'La Molina', 'La Victoria', 'Lima (Cercado)',
  'Lince', 'Los Olivos', 'Lurigancho', 'Lurín', 'Magdalena del Mar', 'Miraflores', 'Pachacámac',
  'Pucusana', 'Pueblo Libre', 'Puente Piedra', 'Punta Hermosa', 'Punta Negra', 'Rímac', 'San Bartolo',
  'San Borja', 'San Isidro', 'San Juan de Lurigancho', 'San Juan de Miraflores', 'San Luis',
  'San Martín de Porres', 'San Miguel', 'Santa Anita', 'Santa María del Mar', 'Santa Rosa',
  'Santiago de Surco', 'Surquillo', 'Villa El Salvador', 'Villa María del Triunfo',
];

export const shippingFor = (subtotal) => (subtotal >= SHIPPING.freeFrom ? 0 : SHIPPING.lima);

export const STATUSES = ['Pendiente de pago', 'Pagado', 'Preparando', 'Enviado', 'Entregado', 'Cancelado', 'Pago fallido'];

const env = (k) => (process.env[k] || '').trim();

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

export function missingConfig(keys) {
  return keys.filter((k) => !env(k));
}

/* ---------- Base de datos (Postgres en Neon, solo en servidor) ---------- */

let _sql;
export const sql = () => (_sql ||= neon(env('DATABASE_URL')));
export const q = (text, params = []) => sql().query(text, params);

export async function loadProducts({ onlyActive = true } = {}) {
  const [products, stock] = await Promise.all([
    q(`select * from corretta_products ${onlyActive ? 'where active' : ''} order by sort, created_at`),
    q('select product_id, size, qty from corretta_stock'),
  ]);
  return products.map((p) => {
    const s = Object.fromEntries(SIZES.map((z) => [z, 0]));
    for (const row of stock) if (row.product_id === p.id) s[row.size] = row.qty;
    return {
      id: p.id, name: p.name, cat: p.cat, price: p.price == null ? null : Number(p.price),
      img: p.img, color: p.color || '', desc: p.descr || '', active: p.active, sort: p.sort, stock: s,
    };
  });
}

/* ---------- Culqi ---------- */

export async function culqiCharge(body) {
  const r = await fetch('https://api.culqi.com/v2/charges', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('CULQI_SECRET_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

/* ---------- Correos (Resend) ---------- */

const money = (n) => 'S/ ' + Number(n).toFixed(2);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function orderHtml(o, intro) {
  const rows = o.items.map((i) => `<tr><td style="padding:6px 0">${esc(i.name)} · Talla ${esc(i.size)} × ${i.q}</td><td style="padding:6px 0;text-align:right">${money(i.price * i.q)}</td></tr>`).join('');
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:auto;color:#141414">
  <p style="font-size:22px;font-style:italic;margin:0 0 16px">Corretta</p>
  <p>${intro}</p>
  <table style="width:100%;border-collapse:collapse;border-top:1px solid #d9d6cf;border-bottom:1px solid #d9d6cf">${rows}
  <tr><td style="padding:6px 0">Delivery</td><td style="padding:6px 0;text-align:right">${Number(o.delivery) ? money(o.delivery) : 'Gratis'}</td></tr>
  <tr><td style="padding:6px 0"><b>Total</b></td><td style="padding:6px 0;text-align:right"><b>${money(o.total)}</b></td></tr></table>
  <p><b>Entrega:</b> ${esc(o.address)}, ${esc(o.district)}${o.reference ? '<br>Ref.: ' + esc(o.reference) : ''}</p>
  <p><b>Contacto:</b> ${esc(o.name)} · ${esc(o.phone)} · ${esc(o.email)}<br><b>Comprobante:</b> ${esc(o.doc_type)} ${esc(o.doc_number)}<br><b>Pago:</b> ${esc(o.pay_method || '')} · ${esc(o.culqi_charge_id || '')}</p>
  </div>`;
}

export async function sendMail({ to, subject, html, replyTo }) {
  if (!env('RESEND_API_KEY')) return { skipped: true };
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('RESEND_API_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env('MAIL_FROM') || 'Corretta <pedidos@corretta.store>', to: [to], subject, html, reply_to: replyTo }),
  });
  if (!r.ok) console.error('Resend', r.status, await r.text());
  return { ok: r.ok };
}

export async function notifyPaid(o) {
  const owner = env('NOTIFY_EMAIL') || 'andres@altonegocios.com';
  const results = await Promise.allSettled([
    sendMail({
      to: o.email, replyTo: owner,
      subject: `Corretta · Pedido #${o.id} confirmado`,
      html: orderHtml(o, `Hola ${esc(o.name.split(' ')[0])}, gracias por tu compra. Confirmamos tu pedido <b>#${o.id}</b>. Te escribiremos al ${esc(o.phone)} para coordinar la entrega.`),
    }),
    sendMail({
      to: owner, replyTo: o.email,
      subject: `Nuevo pedido #${o.id} · ${money(o.total)}${o.stock_issue ? ' · REVISAR STOCK' : ''}`,
      html: orderHtml(o, `Entró un pedido pagado${o.stock_issue ? '. <b>Ojo: una o más tallas no tenían stock suficiente al confirmar el pago.</b>' : '.'}`),
    }),
  ]);
  return results;
}

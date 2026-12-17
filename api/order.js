import { json, readBody, q, loadProducts, shippingFor, DISTRICTS, SIZES, missingConfig } from './_lib.js';

// Crea un pedido "Pendiente de pago". Precio, stock y delivery se calculan aquí,
// nunca se confía en lo que manda el navegador.
export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Método no permitido' });
  if (missingConfig(['DATABASE_URL', 'CULQI_SECRET_KEY']).length) return json(res, 503, { error: 'Pagos no configurados todavía' });

  let b;
  try { b = await readBody(req); } catch { return json(res, 400, { error: 'Solicitud inválida' }); }
  const c = b.customer || {};
  const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
  const customer = {
    name: str(c.name, 120), email: str(c.email, 160).toLowerCase(), phone: str(c.phone, 20),
    doc_type: c.docType === 'Factura' ? 'Factura' : 'Boleta', doc_number: str(c.docNumber, 11).replace(/\D/g, ''),
    district: str(c.district, 60), address: str(c.address, 200), reference: str(c.reference, 200),
  };
  const errors = [];
  if (customer.name.length < 3) errors.push('nombre');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customer.email)) errors.push('correo');
  if (customer.phone.replace(/\D/g, '').length < 9) errors.push('celular');
  if (customer.doc_type === 'Factura' ? customer.doc_number.length !== 11 : !/^\d{8,11}$/.test(customer.doc_number)) errors.push(customer.doc_type === 'Factura' ? 'RUC (11 dígitos)' : 'DNI');
  if (!DISTRICTS.includes(customer.district)) errors.push('distrito');
  if (customer.address.length < 5) errors.push('dirección');
  if (errors.length) return json(res, 400, { error: 'Revisa: ' + errors.join(', ') });

  const raw = Array.isArray(b.items) ? b.items.slice(0, 30) : [];
  if (!raw.length) return json(res, 400, { error: 'Tu carrito está vacío' });

  try {
    const products = await loadProducts();
    const merged = new Map();
    for (const it of raw) {
      const qn = Math.floor(Number(it.q));
      if (!SIZES.includes(it.size) || !(qn >= 1 && qn <= 10)) return json(res, 400, { error: 'Cantidad o talla inválida' });
      const k = it.id + '|' + it.size;
      merged.set(k, { id: String(it.id), size: it.size, q: (merged.get(k)?.q || 0) + qn });
    }
    const items = [];
    for (const it of merged.values()) {
      const p = products.find((x) => x.id === it.id);
      if (!p || p.price == null) return json(res, 409, { error: 'Una prenda de tu carrito ya no está disponible' });
      if ((p.stock[it.size] || 0) < it.q) return json(res, 409, { error: `No hay stock suficiente de ${p.name} en talla ${it.size}`, productId: p.id });
      items.push({ id: p.id, name: p.name, size: it.size, q: it.q, price: p.price });
    }
    const subtotal = Math.round(items.reduce((a, i) => a + i.price * i.q, 0) * 100) / 100;
    const delivery = shippingFor(subtotal);
    const total = subtotal + delivery;

    const [row] = await q(
      `insert into corretta_orders (name,email,phone,doc_type,doc_number,district,address,reference,items,subtotal,delivery,total)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12) returning id`,
      [customer.name, customer.email, customer.phone, customer.doc_type, customer.doc_number, customer.district,
        customer.address, customer.reference, JSON.stringify(items), subtotal, delivery, total],
    );
    json(res, 201, { id: Number(row.id), items, subtotal, delivery, total, amount: Math.round(total * 100) });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'No pudimos crear tu pedido. Intenta de nuevo.' });
  }
}

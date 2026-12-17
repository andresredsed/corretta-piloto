import { json, readBody, q, culqiCharge, notifyPaid, missingConfig } from './_lib.js';

// Cobra un pedido con el token de Culqi (tarjeta o Yape). El monto sale de la base, no del navegador.
// Respuestas: { ok, order } · { review: true } si la tarjeta pide 3DS · { error } si el cobro falla.
export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Método no permitido' });
  if (missingConfig(['DATABASE_URL', 'CULQI_SECRET_KEY']).length) return json(res, 503, { error: 'Pagos no configurados todavía' });

  let b;
  try { b = await readBody(req); } catch { return json(res, 400, { error: 'Solicitud inválida' }); }
  const orderId = Number(b.orderId);
  const token = String(b.token || '');
  if (!Number.isInteger(orderId) || !/^(tkn|ype)_(test|live)_[A-Za-z0-9]+$/.test(token)) return json(res, 400, { error: 'Datos de pago inválidos' });

  try {
    const [o] = await q('select * from corretta_orders where id = $1', [orderId]);
    if (!o) return json(res, 404, { error: 'Pedido no encontrado' });
    if (!['Pendiente de pago', 'Pago fallido'].includes(o.status)) return json(res, 200, { ok: true, order: publicOrder(o) });

    const [first, ...rest] = o.name.split(' ');
    const body = {
      amount: Math.round(Number(o.total) * 100),
      currency_code: 'PEN',
      email: o.email,
      source_id: token,
      description: `Corretta pedido ${o.id}`.slice(0, 80),
      metadata: { order_id: String(o.id) },
      antifraud_details: {
        first_name: first, last_name: rest.join(' ') || first, phone_number: o.phone.replace(/\D/g, '').slice(-9),
        address: o.address.slice(0, 100), address_city: 'Lima', country_code: 'PE',
        ...(b.deviceId ? { device_finger_print_id: String(b.deviceId) } : {}),
      },
    };
    if (b.auth3DS && typeof b.auth3DS === 'object') body.authentication_3DS = b.auth3DS;

    const { status, data } = await culqiCharge(body);

    if (status === 200 && data.action_code === 'REVIEW') return json(res, 200, { review: true });
    if (status !== 201 || data.object !== 'charge') {
      const msg = data.user_message || 'El pago no fue aprobado. Intenta con otro medio de pago.';
      await q(`update corretta_orders set status = 'Pago fallido', culqi_error = $2 where id = $1 and status = 'Pendiente de pago'`,
        [orderId, String(data.merchant_message || data.user_message || status).slice(0, 300)]);
      return json(res, 402, { error: msg });
    }

    const method = token.startsWith('ype_') ? 'Yape' : 'Tarjeta';
    await q('select corretta_mark_paid($1, $2, $3)', [orderId, data.id, method]);
    const [paid] = await q('select * from corretta_orders where id = $1', [orderId]);
    try { await notifyPaid({ ...paid, id: Number(paid.id) }); } catch (e) { console.error('notify', e); }
    json(res, 200, { ok: true, order: publicOrder(paid) });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'Tuvimos un problema al procesar el pago. Si se te cobró, escríbenos y lo resolvemos.' });
  }
}

const publicOrder = (o) => ({
  id: Number(o.id), status: o.status, total: Number(o.total), delivery: Number(o.delivery), subtotal: Number(o.subtotal),
  items: o.items, district: o.district, phone: o.phone, email: o.email, name: o.name, date: o.created_at, pay: o.pay_method,
});

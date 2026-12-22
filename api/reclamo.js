import { json, readBody, q, sendMail, missingConfig } from './_lib.js';

// Libro de Reclamaciones virtual: guarda la hoja con número correlativo y envía
// copia al consumidor y aviso a Corretta.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DOCS = ['DNI', 'Carné de extranjería', 'Pasaporte', 'RUC'];

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Método no permitido' });
  if (missingConfig(['DATABASE_URL']).length) {
    return json(res, 503, { error: 'El Libro de Reclamaciones virtual no está disponible en este momento.' });
  }

  let b;
  try { b = await readBody(req); } catch { return json(res, 400, { error: 'Solicitud inválida' }); }
  if (b.web) return json(res, 400, { error: 'Solicitud inválida' }); // campo trampa para bots
  if (!b.conforme) return json(res, 400, { error: 'Marca la declaración de conformidad, que reemplaza tu firma.' });

  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  const c = {
    nombre: str(b.nombre, 120), doc_tipo: DOCS.includes(b.docTipo) ? b.docTipo : 'DNI', doc_num: str(b.docNum, 15),
    domicilio: str(b.domicilio, 200), telefono: str(b.telefono, 20), correo: str(b.correo, 160).toLowerCase(),
    menor: !!b.menor, apoderado: str(b.apoderado, 120),
    bien_tipo: b.bienTipo === 'Servicio' ? 'Servicio' : 'Producto', pedido: str(b.pedido, 20).replace(/\D/g, ''),
    monto: b.monto === '' || b.monto == null ? null : Number(String(b.monto).replace(',', '.')),
    bien_desc: str(b.bienDesc, 300), tipo: b.tipo === 'Queja' ? 'Queja' : 'Reclamo',
    detalle: str(b.detalle, 3000), solicitud: str(b.solicitud, 1500),
  };
  const errors = [];
  if (c.nombre.length < 3) errors.push('nombre');
  if (c.doc_num.length < 6) errors.push('documento');
  if (c.domicilio.length < 5) errors.push('domicilio');
  if (c.telefono.replace(/\D/g, '').length < 7) errors.push('teléfono');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.correo)) errors.push('correo');
  if (c.menor && c.apoderado.length < 3) errors.push('padre, madre o representante');
  if (c.monto !== null && !(c.monto >= 0)) errors.push('monto');
  if (c.bien_desc.length < 3) errors.push('descripción del producto');
  if (c.detalle.length < 10) errors.push('detalle');
  if (c.solicitud.length < 3) errors.push('pedido del consumidor');
  if (errors.length) return json(res, 400, { error: 'Revisa: ' + errors.join(', ') + '.' });

  try {
    const [row] = await q(
      `insert into corretta_claims (nombre,doc_tipo,doc_num,domicilio,telefono,correo,menor,apoderado,bien_tipo,pedido,monto,bien_desc,tipo,detalle,solicitud)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id, created_at`,
      [c.nombre, c.doc_tipo, c.doc_num, c.domicilio, c.telefono, c.correo, c.menor, c.apoderado || null, c.bien_tipo,
        c.pedido || null, c.monto, c.bien_desc, c.tipo, c.detalle, c.solicitud],
    );
    const codigo = String(row.id).padStart(6, '0') + '-' + new Date(row.created_at).toLocaleString('en-US', { timeZone: 'America/Lima', year: 'numeric' });
    const fecha = new Date(row.created_at).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'long', timeStyle: 'short' });
    const owner = (process.env.NOTIFY_EMAIL || 'andres@altonegocios.com').trim();
    const html = sheetHtml({ ...c, codigo, fecha });
    const sent = await Promise.allSettled([
      sendMail({ to: c.correo, replyTo: owner, subject: `Corretta · Hoja de reclamación N.° ${codigo}`, html }),
      sendMail({ to: owner, replyTo: c.correo, subject: `${c.tipo} N.° ${codigo} · responder en 15 días hábiles`, html }),
    ]);
    const copia = sent[0].status === 'fulfilled' && sent[0].value && sent[0].value.ok;
    await q('update corretta_claims set copia_enviada = $2 where id = $1', [row.id, !!copia]);
    return json(res, 201, { codigo, fecha, tipo: c.tipo, copiaEnviada: !!copia });
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: 'No pudimos registrar tu hoja.' });
  }
}

function sheetHtml(c) {
  const row = (k, v) => `<tr><td style="padding:6px 8px;border:1px solid #d9d6cf;width:38%"><b>${k}</b></td><td style="padding:6px 8px;border:1px solid #d9d6cf">${esc(v) || '—'}</td></tr>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:auto;color:#141414">
  <p style="font-size:22px;font-style:italic;margin:0 0 8px">Corretta</p>
  <h2 style="font-size:18px;margin:0 0 4px">Hoja de reclamación N.° ${esc(c.codigo)}</h2>
  <p style="margin:0 0 16px;color:#77736c">Fecha: ${esc(c.fecha)} · Proveedor: Alto Capitals S.A.C. · RUC 20614411873 · Calle Tarata 278 Int. 71, Miraflores, Lima · Tienda virtual corretta.store</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px">
  ${row('1. Consumidor', c.nombre)}${row('Documento', c.doc_tipo + ' ' + c.doc_num)}${row('Domicilio', c.domicilio)}
  ${row('Teléfono', c.telefono)}${row('Correo', c.correo)}${c.menor ? row('Padre, madre o representante', c.apoderado) : ''}
  ${row('2. Bien contratado', c.bien_tipo)}${row('N.° de pedido', c.pedido)}${row('Monto reclamado', c.monto == null ? '' : 'S/ ' + Number(c.monto).toFixed(2))}
  ${row('Descripción', c.bien_desc)}${row('3. Tipo', c.tipo)}${row('Detalle', c.detalle)}${row('Pedido del consumidor', c.solicitud)}
  ${row('Conformidad del consumidor', 'Declarada en el formulario (reemplaza la firma)')}${row('4. Observaciones y acciones adoptadas por el proveedor', '')}
  </table>
  <p style="font-size:13px;color:#77736c">El proveedor debe dar respuesta al reclamo o queja en un plazo no mayor a quince (15) días hábiles improrrogables. La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para interponer una denuncia ante el Indecopi.</p>
  </div>`;
}

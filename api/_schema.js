// Esquema de la base de Corretta (Postgres en Neon). Cada sentencia es idempotente:
// se puede correr varias veces sin perder datos (POST /api/admin con action "setup").

export const SCHEMA = [
  `create table if not exists corretta_products (
    id          text primary key,
    name        text not null,
    cat         text not null,
    price       numeric(10,2),
    img         text not null,
    color       text default '',
    descr       text default '',
    active      boolean not null default true,
    sort        int not null default 0,
    created_at  timestamptz not null default now()
  )`,
  `create table if not exists corretta_stock (
    product_id  text not null references corretta_products(id) on delete cascade,
    size        text not null check (size in ('XS','S','M','L','XL')),
    qty         int  not null default 0 check (qty >= 0),
    primary key (product_id, size)
  )`,
  `create sequence if not exists corretta_orders_id_seq start 1001`,
  `create table if not exists corretta_orders (
    id              bigint primary key default nextval('corretta_orders_id_seq'),
    created_at      timestamptz not null default now(),
    status          text not null default 'Pendiente de pago'
                    check (status in ('Pendiente de pago','Pagado','Preparando','Enviado','Entregado','Cancelado','Pago fallido')),
    name            text not null,
    email           text not null,
    phone           text not null,
    doc_type        text not null default 'Boleta',
    doc_number      text not null,
    district        text not null,
    address         text not null,
    reference       text default '',
    items           jsonb not null,
    subtotal        numeric(10,2) not null,
    delivery        numeric(10,2) not null,
    total           numeric(10,2) not null,
    pay_method      text,
    culqi_charge_id text,
    culqi_error     text,
    stock_issue     boolean not null default false,
    paid_at         timestamptz
  )`,
  `alter sequence corretta_orders_id_seq owned by corretta_orders.id`,
  `create index if not exists corretta_orders_created_idx on corretta_orders (created_at desc)`,
  `create index if not exists corretta_orders_email_idx on corretta_orders (email)`,

  // Libro de Reclamaciones virtual: una fila por hoja, numeración correlativa.
  `create table if not exists corretta_claims (
    id            bigserial primary key,
    created_at    timestamptz not null default now(),
    nombre        text not null,
    doc_tipo      text not null,
    doc_num       text not null,
    domicilio     text not null,
    telefono      text not null,
    correo        text not null,
    menor         boolean not null default false,
    apoderado     text,
    bien_tipo     text not null check (bien_tipo in ('Producto','Servicio')),
    pedido        text,
    monto         numeric(10,2),
    bien_desc     text not null,
    tipo          text not null check (tipo in ('Reclamo','Queja')),
    detalle       text not null,
    solicitud     text not null,
    copia_enviada boolean not null default false,
    respuesta     text,
    respondido_at timestamptz
  )`,
  `create index if not exists corretta_claims_created_idx on corretta_claims (created_at desc)`,

  // Marca un pedido como pagado y descuenta stock en una sola transacción.
  // Si el pedido ya no está pendiente, no hace nada (evita doble descuento).
  `create or replace function corretta_mark_paid(p_order bigint, p_charge text, p_method text)
   returns text language plpgsql as $$
   declare o corretta_orders%rowtype; it jsonb; short boolean := false; n int;
   begin
     select * into o from corretta_orders where id = p_order for update;
     if not found then return 'not_found'; end if;
     if o.status not in ('Pendiente de pago','Pago fallido') then return 'already'; end if;
     for it in select * from jsonb_array_elements(o.items) loop
       update corretta_stock set qty = qty - (it->>'q')::int
        where product_id = it->>'id' and size = it->>'size' and qty >= (it->>'q')::int;
       get diagnostics n = row_count;
       if n = 0 then short := true; end if;
     end loop;
     update corretta_orders set status = 'Pagado', paid_at = now(), culqi_charge_id = p_charge,
            pay_method = p_method, stock_issue = short, culqi_error = null
      where id = p_order;
     return case when short then 'paid_stock_issue' else 'paid' end;
   end $$`,

  // Cancela un pedido y, si ya estaba pagado, devuelve las unidades al stock.
  `create or replace function corretta_cancel(p_order bigint)
   returns text language plpgsql as $$
   declare o corretta_orders%rowtype; it jsonb;
   begin
     select * into o from corretta_orders where id = p_order for update;
     if not found then return 'not_found'; end if;
     if o.status = 'Cancelado' then return 'already'; end if;
     if o.status in ('Pagado','Preparando','Enviado') then
       for it in select * from jsonb_array_elements(o.items) loop
         update corretta_stock set qty = qty + (it->>'q')::int
          where product_id = it->>'id' and size = it->>'size';
       end loop;
     end if;
     update corretta_orders set status = 'Cancelado' where id = p_order;
     return 'cancelled';
   end $$`,

  // Catálogo inicial: 5 unidades por talla. No pisa cambios hechos después.
  `insert into corretta_products (id,name,cat,price,img,color,descr,sort) values
    ('vestido-lunares','Vestido Strapless Lunares','Vestidos',85,'img/vestido-lunares.jpg','Blanco / lunares negros','Vestido strapless largo con cuerpo fruncido elástico y falda con volante. Liviano, ideal para playa y ciudad.',1),
    ('top-paisley','Top Peplum Paisley','Tops',35,'img/top-paisley.jpg','Celeste paisley','Top strapless con cuerpo fruncido y peplum fruncido. Combina con pantalón de lino o falda.',2),
    ('top-floral','Top Peplum Floral','Tops',35,'img/top-floral.jpg','Durazno floral','Top strapless con cuerpo fruncido y peplum en estampado floral suave. En la foto, con falda tiered terracota (no incluida).',3),
    ('top-lunares-navy','Top Peplum Lunares','Tops',35,'img/top-lunares-navy.jpg','Azul marino / lunares blancos','Top strapless con cuerpo fruncido y peplum en lunares clásicos. Va con short de lino o jeans.',4)
   on conflict (id) do nothing`,
  `insert into corretta_stock (product_id,size,qty)
   select p.id, s.size, 5 from corretta_products p
   cross join (values ('XS'),('S'),('M'),('L'),('XL')) s(size)
   on conflict do nothing`,
];

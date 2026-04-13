// controllers/productoController.js
'use strict';

const pool = require('../config/db');

/**
 * Controlador de productos con registro de movimientos en movimiento_inventario.
 * - Crear: si cantidad_inicial > 0 -> movimiento ENTRADA "Producto creado"
 * - Editar: si cambia cantidad_disponible -> ENTRADA / SALIDA "Ajuste por edición"
 * - Eliminar: opción destructiva (borra movimientos hijos y luego el producto físicamente)
 *
 * Se usa la misma conexión (transacción) para mantener atomicidad.
 */

/**
 * Inserta movimiento en movimiento_inventario. Si se pasa una conexión (transaccional) usa esa conexión,
 * si no se pasa conexión usa pool.query.
 *
 * Espera columnas: id_producto, id_proveedor, id_usuario, motivo, movimiento_tipo, fecha_hora, cantidad
 *
 * @param {object|null} connection - conexión MySQL (opcional)
 * @param {number} id_producto
 * @param {number|null} id_proveedor
 * @param {number|null} id_usuario
 * @param {string} movimientoTipo
 * @param {string} motivo
 * @param {number} cantidad
 * @returns {Promise<boolean>}
 */
async function insertMovimientoInventario(connection, id_producto, id_proveedor = null, id_usuario = null, movimientoTipo = 'ENTRADA', motivo = '', cantidad = 0) {
  if (!id_producto) {
    console.warn('insertMovimientoInventario: id_producto inválido, omitiendo movimiento.');
    return false;
  }
  const tipo = String(movimientoTipo || 'ENTRADA').toUpperCase();
  const cantidadNum = Number(cantidad) || 0;
  const motivoStr = motivo ? String(motivo).substring(0, 255) : '';

  const sql = `INSERT INTO movimiento_inventario
    (id_producto, id_proveedor, id_usuario, motivo, movimiento_tipo, fecha_hora, cantidad)
    VALUES (?, ?, ?, ?, ?, NOW(), ?)`;
  const params = [id_producto, id_proveedor || null, id_usuario || null, motivoStr, tipo, cantidadNum];

  try {
    if (connection) {
      await connection.query(sql, params);
    } else {
      await pool.query(sql, params);
    }
    return true;
  } catch (err) {
    // cuando se llama sin conexión no queremos romper el flujo; loguear y devolver false
    console.warn('insertMovimientoInventario -> error al insertar movimiento:', err && err.message ? err.message : err);
    if (connection) throw err; // si estamos en transacción, propagar para rollback
    return false;
  }
}

/* Obtener todos los productos (incluye imagen_url y id_proveedor, y nombre del proveedor si existe) */
const obtenerProductos = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT 
         p.id_producto,
         p.id_categoria,
         p.nombre_producto,
         p.descripcion,
         p.precio,
         p.cantidad_disponible,
         p.codigo_barras,
         p.imagen_url,
         p.id_proveedor,
         pr.contribuyente AS proveedor_nombre
       FROM producto p
       LEFT JOIN proveedor pr ON p.id_proveedor = pr.id_proveedor
       ORDER BY p.id_producto ASC`
    );
    res.json({
      exito: true,
      datos: rows,
      msg: "Petición exitosa"
    });
  } catch (error) {
    console.error('obtenerProductos error:', error);
    res.status(500).json({
      exito: false,
      msg: "Error al obtener productos",
      error: error.message
    });
  }
};

/* Crear producto (transaccional). Si cantidad_inicial > 0 registra ENTRADA en movimiento_inventario */
const crearProducto = async (req, res) => {
  let connection;
  try {
    const body = req.body || {};

    // Validación mínima
    const nombre_producto = (body.nombre_producto ?? '').toString().trim();
    if (!nombre_producto) {
      return res.status(400).json({ exito: false, msg: 'El nombre del producto es requerido' });
    }

    // Campos permitidos
    const allowed = [
      'id_categoria',
      'nombre_producto',
      'descripcion',
      'precio',
      'cantidad_disponible',
      'codigo_barras',
      'imagen_url',
      'id_proveedor'
    ];

    const cols = [];
    const placeholders = [];
    const params = [];

    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined && body[key] !== null && body[key] !== '') {
        cols.push(key);
        placeholders.push('?');

        if (key === 'precio') {
          params.push(Number(body.precio) || 0);
        } else if (key === 'cantidad_disponible' || key === 'id_categoria') {
          params.push(Number(body[key]) || 0);
        } else if (key === 'id_proveedor') {
          const ip = Number(body.id_proveedor);
          params.push(Number.isFinite(ip) ? ip : null);
        } else {
          params.push(body[key]);
        }
      }
    }

    // Garantizar nombre_producto
    if (!cols.includes('nombre_producto')) {
      cols.unshift('nombre_producto');
      placeholders.unshift('?');
      params.unshift(nombre_producto);
    }

    // iniciar transacción
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const insertSql = `INSERT INTO producto (${cols.join(',')}) VALUES (${placeholders.join(',')})`;
    const [result] = await connection.query(insertSql, params);

    if (!result || result.affectedRows === 0) {
      await connection.rollback();
      connection.release();
      return res.status(500).json({ exito: false, msg: 'No se pudo insertar el producto' });
    }

    const insertId = result.insertId;
    const [rows] = await connection.query(
      `SELECT 
         p.id_producto,
         p.id_categoria,
         p.nombre_producto,
         p.descripcion,
         p.precio,
         p.cantidad_disponible,
         p.codigo_barras,
         p.imagen_url,
         p.id_proveedor,
         pr.contribuyente AS proveedor_nombre
       FROM producto p
       LEFT JOIN proveedor pr ON p.id_proveedor = pr.id_proveedor
       WHERE p.id_producto = ? LIMIT 1`, [insertId]
    );
    const created = rows && rows.length ? rows[0] : { id_producto: insertId };

    // registrar movimiento si cantidad > 0
    try {
      const cantidadInicial = Number(created.cantidad_disponible || 0);
      if (cantidadInicial > 0) {
        const id_usuario = req.usuario && (req.usuario.id_usuario || req.usuario.id || req.usuario.sub) ? Number(req.usuario.id_usuario || req.usuario.id || req.usuario.sub) : null;
        await insertMovimientoInventario(connection, insertId, created.id_proveedor || null, id_usuario, 'ENTRADA', 'Producto creado', cantidadInicial);
      }
    } catch (mvErr) {
      // si falla el movimiento propagar para hacer rollback y mantener atomicidad
      await connection.rollback();
      connection.release();
      console.error('crearProducto -> fallo insert movimiento (transaccional):', mvErr);
      return res.status(500).json({ exito: false, msg: 'Error creando movimiento de inventario', error: mvErr.message || mvErr.toString() });
    }

    await connection.commit();
    connection.release();

    return res.status(201).json({
      exito: true,
      msg: 'Producto creado correctamente',
      datos: created
    });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (e) { console.error('rollback error', e); }
      connection.release();
    }
    console.error('crearProducto error:', error);
    if (error && error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ exito: false, msg: 'Entrada duplicada', error: error.message });
    }
    return res.status(500).json({
      exito: false,
      msg: "Error al añadir producto",
      error: error.message
    });
  }
};

/* Editar producto (transaccional): si cambia cantidad_disponible crea movimiento ENTRADA/SALIDA */
const editarProducto = async (req, res) => {
  let connection;
  try {
    const id_producto = parseInt(req.params.id_producto, 10);
    if (Number.isNaN(id_producto)) {
      return res.status(400).json({ exito: false, msg: 'id_producto inválido' });
    }

    const body = req.body || {};
    const allowedUpdate = [
      'id_categoria',
      'nombre_producto',
      'descripcion',
      'precio',
      'cantidad_disponible',
      'codigo_barras',
      'imagen_url',
      'id_proveedor'
    ];

    // iniciar transacción
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // obtener previo con lock
    const [prevRows] = await connection.query('SELECT cantidad_disponible, id_proveedor FROM producto WHERE id_producto = ? FOR UPDATE', [id_producto]);
    if (!prevRows || prevRows.length === 0) {
      await connection.rollback();
      connection.release();
      return res.status(404).json({ exito:false, msg:'Producto no encontrado' });
    }
    const prev = prevRows[0];
    const prevCantidad = Number(prev.cantidad_disponible || 0);
    const prevProveedor = prev.id_proveedor || null;

    const sets = [];
    const params = [];

    for (const key of allowedUpdate) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        if (body[key] === undefined) continue;
        if (key === 'precio') {
          sets.push('precio = ?');
          params.push(body.precio === '' ? null : Number(body.precio));
        } else if (key === 'cantidad_disponible' || key === 'id_categoria') {
          sets.push(`${key} = ?`);
          params.push(body[key] === '' ? null : Number(body[key]));
        } else if (key === 'id_proveedor') {
          sets.push('id_proveedor = ?');
          const ip = Number(body.id_proveedor);
          params.push(Number.isFinite(ip) ? ip : null);
        } else {
          sets.push(`${key} = ?`);
          params.push(body[key]);
        }
      }
    }

    if (sets.length === 0) {
      await connection.rollback();
      connection.release();
      return res.status(400).json({ exito: false, msg: 'No hay campos válidos para actualizar' });
    }

    const sql = `UPDATE producto SET ${sets.join(', ')} WHERE id_producto = ?`;
    params.push(id_producto);

    const [result] = await connection.query(sql, params);
    if (result.affectedRows === 0) {
      await connection.rollback();
      connection.release();
      return res.status(404).json({ exito: false, msg: 'Producto no encontrado o sin cambios' });
    }

    // obtener actualizado
    const [rows] = await connection.query(
      `SELECT p.*, pr.contribuyente AS proveedor_nombre FROM producto p LEFT JOIN proveedor pr ON p.id_proveedor = pr.id_proveedor WHERE p.id_producto = ? LIMIT 1`,
      [id_producto]
    );
    const updated = rows && rows.length ? rows[0] : null;

    // si cambió cantidad registrar movimiento (transaccional)
    const newCantidad = updated ? Number(updated.cantidad_disponible || 0) : null;
    const newProveedor = updated ? (updated.id_proveedor || null) : null;
    if (Number.isFinite(prevCantidad) && Number.isFinite(newCantidad) && newCantidad !== prevCantidad) {
      const diff = newCantidad - prevCantidad;
      const movimientoTipo = diff > 0 ? 'ENTRADA' : 'SALIDA';
      const cantidadMovimiento = Math.abs(diff);
      const motivo = `Ajuste de stock por edición (prev: ${prevCantidad}, nuevo: ${newCantidad})`;
      const id_usuario = req.usuario && (req.usuario.id_usuario || req.usuario.id || req.usuario.sub) ? Number(req.usuario.id_usuario || req.usuario.id || req.usuario.sub) : null;
      const proveedorParaMovimiento = newProveedor || prevProveedor || null;

      await insertMovimientoInventario(connection, id_producto, proveedorParaMovimiento, id_usuario, movimientoTipo, motivo, cantidadMovimiento);
    }

    await connection.commit();
    connection.release();

    res.status(200).json({
      exito: true,
      datos: updated,
      msg: "Producto editado correctamente"
    });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (e) { console.error('rollback error', e); }
      connection.release();
    }
    console.error('editarProducto error:', error);
    res.status(500).json({
      exito: false,
      msg: "Error al editar producto",
      error: error.message
    });
  }
};

/* Borrar producto por id (destructivo).
   - Elimina filas en movimiento_inventario que referencian al producto (si existen).
   - Luego elimina la fila en producto.
   - Todo en la misma transacción.
   ADVERTENCIA: esto borra historial. Haz backup antes de usar en producción.
*/
const borrarProducto = async (req, res) => {
  let connection;
  try {
    const id_producto = parseInt(req.params.id_producto, 10);
    if (Number.isNaN(id_producto)) {
      return res.status(400).json({ exito: false, msg: 'id_producto inválido' });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Lock the product row to avoid races
    const [prevRows] = await connection.query('SELECT cantidad_disponible, id_proveedor, nombre_producto FROM producto WHERE id_producto = ? FOR UPDATE', [id_producto]);
    if (!prevRows || prevRows.length === 0) {
      await connection.rollback(); connection.release();
      return res.status(404).json({ exito:false, msg:'Producto no encontrado' });
    }
    const prev = prevRows[0];
    const cantidadActual = Number(prev.cantidad_disponible || 0);

    // 1) Delete child movimientos (if any)
    const [delMovRes] = await connection.query('DELETE FROM movimiento_inventario WHERE id_producto = ?', [id_producto]);
    const movimientosEliminados = delMovRes.affectedRows || 0;

    // 2) Now delete the product
    const [delProdRes] = await connection.query('DELETE FROM producto WHERE id_producto = ?', [id_producto]);
    if (delProdRes.affectedRows === 0) {
      // Unexpected: could not delete product after deleting children
      await connection.rollback(); connection.release();
      return res.status(500).json({ exito:false, msg:'No se pudo eliminar producto después de limpiar movimientos' });
    }

    await connection.commit(); connection.release();
    return res.status(200).json({
      exito: true,
      msg: 'Producto eliminado físicamente (movimientos asociados eliminados)',
      id_producto,
      movimientos_eliminados: movimientosEliminados
    });
  } catch (error) {
    if (connection) { try { await connection.rollback(); } catch (e){ console.error('rollback error', e); } connection.release(); }
    console.error('borrarProducto error:', error);
    return res.status(500).json({ exito: false, msg: 'Error al eliminar producto', error: error.message });
  }
};

/* Alerta: productos con stock bajo — umbral configurable (query ?threshold=5) - incluye imagen_url e id_proveedor */
const alertaStockBajo = async (req, res) => {
  try {
    const threshold = Number(req.query.threshold) || 5; // por defecto 5 unidades
    const [resultado] = await pool.query(
      `SELECT 
         p.id_producto,
         p.nombre_producto,
         p.cantidad_disponible,
         p.imagen_url,
         p.id_proveedor,
         pr.contribuyente AS proveedor_nombre
       FROM producto p
       LEFT JOIN proveedor pr ON p.id_proveedor = pr.id_proveedor
       WHERE p.cantidad_disponible <= ?`, [threshold]
    );

    res.json({
      exito: true,
      threshold,
      productos: resultado
    });
  } catch (error) {
    console.error('alertaStockBajo error:', error);
    res.status(500).json({
      exito: false,
      msg: "Error en el servidor en alerta de stock bajo",
      error: error.message
    });
  }
};

/* Buscar producto por nombre, código de barras, categoría o QR (incluye imagen_url e id_proveedor)
   - acepta:
     ?busqueda=texto
     ?qr=<datos_qr>  (ej: '1234567890123' o 'https://site/product/123' o 'https://mi.tienda/?id=123')
*/
const buscarProducto = async (req, res) => {
  try {
    const busqueda = (req.query.busqueda ?? '').toString().trim();
    const qrRaw = (req.query.qr ?? '').toString().trim();

    // helper: intentar extraer id o codigo desde QR
    function parseQr(value) {
      if (!value) return { id: null, code: null, raw: '' };
      let raw = value;
      try {
        // decode URI components if needed
        raw = decodeURIComponent(raw);
      } catch (e) {
        // ignore decode errors
      }

      // if it's a URL, try to parse
      try {
        const url = new URL(raw);
        // buscar parámetro id
        if (url.searchParams.has('id')) {
          const idVal = url.searchParams.get('id');
          if (/^\d+$/.test(idVal)) return { id: Number(idVal), code: null, raw };
        }
        // buscar ruta con /product/123 o /producto/123
        const segs = url.pathname.split('/').filter(Boolean);
        for (let i = segs.length - 1; i >= 0; i--) {
          const s = segs[i];
          if (/^\d+$/.test(s)) {
            return { id: Number(s), code: null, raw };
          }
        }
        // si no encuentra id, tal vez la url termina en un código de barras
        const last = segs[segs.length - 1] || '';
        if (/^\d{8,}$/.test(last)) {
          // probable código de barras (8+ dígitos)
          return { id: null, code: last, raw };
        }
      } catch (e) {
        // no es URL válida, seguir
      }

      // si es solo dígitos
      if (/^\d+$/.test(raw)) {
        // heurística: si es corto (<=6) lo tratamos como id, si es 7+ como codigo de barras
        if (raw.length <= 6) return { id: Number(raw), code: null, raw };
        return { id: null, code: raw, raw };
      }

      // si contiene 'id=' en texto plano
      const idMatch = raw.match(/id=([0-9]+)/i);
      if (idMatch) return { id: Number(idMatch[1]), code: null, raw };

      // si contiene un token alfanumérico largo, considerarlo código
      const codeMatch = raw.match(/[A-Z0-9\-]{6,}/i);
      if (codeMatch) return { id: null, code: codeMatch[0], raw };

      return { id: null, code: raw, raw };
    }

    const qrParsed = parseQr(qrRaw);

    // construir WHERE dinámico y parámetros
    const whereClauses = [];
    const params = [];

    if (busqueda) {
      whereClauses.push(`(p.nombre_producto LIKE ? OR p.codigo_barras LIKE ? OR c.nombre_categoria LIKE ?)`);
      params.push(`%${busqueda}%`, `%${busqueda}%`, `%${busqueda}%`);
    }

    if (qrRaw) {
      if (qrParsed.id !== null) {
        whereClauses.push(`p.id_producto = ?`);
        params.push(qrParsed.id);
      }
      if (qrParsed.code !== null && qrParsed.code !== '') {
        // buscar coincidencia exacta de código de barras, y también como LIKE para mayor flexibilidad
        whereClauses.push(`(p.codigo_barras = ? OR p.codigo_barras LIKE ?)`);
        params.push(qrParsed.code, `%${qrParsed.code}%`);
      }
    }

    // si no hay criterios devolvemos vacío (evitar devolver todo)
    if (whereClauses.length === 0) {
      return res.json({ exito: true, productos: [] });
    }

    const whereSql = whereClauses.join(' OR ');
    const sql = `
      SELECT 
        p.id_producto,
        p.id_categoria,
        p.nombre_producto,
        p.descripcion,
        p.precio,
        p.cantidad_disponible,
        p.codigo_barras,
        p.imagen_url,
        p.id_proveedor,
        c.nombre_categoria,
        pr.contribuyente AS proveedor_nombre
      FROM producto p
      LEFT JOIN categoria c ON p.id_categoria = c.id_categoria
      LEFT JOIN proveedor pr ON p.id_proveedor = pr.id_proveedor
      WHERE ${whereSql}
      LIMIT 100
    `;

    const [resultado] = await pool.query(sql, params);

    res.json({
      exito: true,
      productos: resultado
    });
  } catch (error) {
    console.error('buscarProducto error:', error);
    res.status(500).json({
      exito: false,
      msg: "Error en el servidor en buscar productos",
      error: error.message
    });
  }
};

module.exports = {
  obtenerProductos,
  crearProducto,
  editarProducto,
  borrarProducto,
  alertaStockBajo,
  buscarProducto
};
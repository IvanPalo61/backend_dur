'use strict';

const pool = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

/* -------------------------
   HELPER: JWT desde header
   ------------------------- */
function getUserFromAuthHeader(req) {
  try {
    const auth = req.headers.authorization || req.headers.Authorization;
    if (!auth || !auth.startsWith('Bearer ')) return null;

    const token = auth.split(' ')[1];
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    return payload;
  } catch (e) {
    return null;
  }
}

function requireAdmin(req, res) {
  const user = getUserFromAuthHeader(req);
  if (!user) {
    res.status(401).json({ exito: false, msg: 'No autenticado' });
    return null;
  }
  if (Number(user.id_rol) !== 2) {
    res.status(403).json({ exito: false, msg: 'Acceso denegado' });
    return null;
  }
  return user;
}

/* -------------------------
   GET /api/pi/usuarios (ADMIN)
   ------------------------- */
const verUsuarios = async (req, res) => {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const sql = `
      SELECT u.id_usuario, u.id_rol, u.nombre_usuario, u.correo_electronico_usuario,
             c.id_cliente, c.nombre AS cliente_nombre, c.correo_electronico AS cliente_correo, c.rfc AS cliente_rfc
      FROM usuario u
      LEFT JOIN cliente c ON c.id_usuario = u.id_usuario
      ORDER BY u.id_usuario ASC
    `;
    const [rows] = await pool.query(sql);
    return res.json({ exito: true, usuarios: rows });
  } catch (err) {
    console.error('verUsuarios error', err);
    return res.status(500).json({ exito: false, msg: 'Error en el servidor', error: err.message });
  }
};

/* -------------------------
   GET /api/pi/usuarios/:id (ADMIN)
   ------------------------- */
const verUsuarioPorId = async (req, res) => {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const idParam = Number(req.params.id);
    if (!Number.isInteger(idParam) || idParam <= 0) {
      return res.status(400).json({ exito: false, msg: 'id inválido' });
    }

    const sql = `
      SELECT u.id_usuario, u.id_rol, u.nombre_usuario, u.correo_electronico_usuario,
             c.id_cliente, c.nombre AS cliente_nombre, c.correo_electronico AS cliente_correo, c.rfc AS cliente_rfc,
             c.calle_numero, c.ciudad, c.codigo_postal, c.pais, c.no_telefono
      FROM usuario u
      LEFT JOIN cliente c ON c.id_usuario = u.id_usuario
      WHERE u.id_usuario = ?
      LIMIT 1
    `;
    const [rows] = await pool.query(sql, [idParam]);
    if (!rows || rows.length === 0) return res.status(404).json({ exito: false, msg: 'Usuario no encontrado' });

    return res.json({ exito: true, usuario: rows[0] });
  } catch (err) {
    console.error('verUsuarioPorId error', err);
    return res.status(500).json({ exito: false, msg: 'Error en el servidor', error: err.message });
  }
};

/* -------------------------
   PATCH /api/pi/usuarios/:id (ADMIN)
   ------------------------- */
const actualizarUsuario = async (req, res) => {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const idParam = Number(req.params.id);
    if (!Number.isInteger(idParam) || idParam <= 0) {
      return res.status(400).json({ exito: false, msg: 'id inválido' });
    }

    const [uRows] = await pool.query(
      'SELECT id_usuario FROM usuario WHERE id_usuario = ? LIMIT 1',
      [idParam]
    );
    if (!uRows || uRows.length === 0) {
      return res.status(404).json({ exito: false, msg: 'Usuario no encontrado' });
    }

    const { id_rol, nombre_usuario, correo_electronico_usuario, user_password } = req.body;

    // correo único
    if (typeof correo_electronico_usuario === 'string' && correo_electronico_usuario.trim() !== '') {
      const email = correo_electronico_usuario.trim();
      const [ex] = await pool.query(
        'SELECT id_usuario FROM usuario WHERE correo_electronico_usuario = ? AND id_usuario != ? LIMIT 1',
        [email, idParam]
      );
      if (ex && ex.length > 0) {
        return res.status(400).json({ exito: false, msg: 'El correo ya está en uso por otro usuario' });
      }
    }

    // validar rol si lo mandan
    if (id_rol !== undefined && id_rol !== null && String(id_rol).trim() !== '') {
      const idRolNum = Number(id_rol);
      if (!Number.isInteger(idRolNum) || idRolNum <= 0) {
        return res.status(400).json({ exito: false, msg: 'id_rol inválido' });
      }
      const [rolExiste] = await pool.query(
        'SELECT id_rol FROM rol_usuario WHERE id_rol = ? LIMIT 1',
        [idRolNum]
      );
      if (!rolExiste || rolExiste.length === 0) {
        return res.status(400).json({ exito: false, msg: `El id_rol ${idRolNum} no existe en rol_usuario` });
      }
    }

    const updates = [];
    const params = [];

    if (id_rol !== undefined && id_rol !== null && String(id_rol).trim() !== '') {
      updates.push('id_rol = ?');
      params.push(Number(id_rol));
    }
    if (typeof nombre_usuario === 'string' && nombre_usuario.trim() !== '') {
      updates.push('nombre_usuario = ?');
      params.push(nombre_usuario.trim());
    }
    if (typeof correo_electronico_usuario === 'string' && correo_electronico_usuario.trim() !== '') {
      updates.push('correo_electronico_usuario = ?');
      params.push(correo_electronico_usuario.trim());
    }
    if (typeof user_password === 'string' && user_password.trim() !== '') {
      const salt = await bcrypt.genSalt(10);
      const hash = await bcrypt.hash(user_password, salt);
      // Nota: si tu columna realmente se llama "contraseña" con ñ, esto funciona con backticks
      updates.push('`contraseña` = ?');
      params.push(hash);
    }

    if (updates.length === 0) {
      return res.status(400).json({ exito: false, msg: 'No se enviaron campos para actualizar' });
    }

    params.push(idParam);
    await pool.query(`UPDATE usuario SET ${updates.join(', ')} WHERE id_usuario = ?`, params);

    const [rows] = await pool.query(
      `SELECT id_usuario, id_rol, nombre_usuario, correo_electronico_usuario
       FROM usuario
       WHERE id_usuario = ?
       LIMIT 1`,
      [idParam]
    );

    return res.json({ exito: true, msg: 'Usuario actualizado', usuario: rows[0] });
  } catch (err) {
    console.error('actualizarUsuario error', err);
    return res.status(500).json({ exito: false, msg: 'Error en el servidor', error: err.message });
  }
};

/* -------------------------
   DELETE /api/pi/usuarios/:id (ADMIN)
   ------------------------- */
const eliminarUsuario = async (req, res) => {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const idParam = Number(req.params.id);
    if (!Number.isInteger(idParam) || idParam <= 0) {
      return res.status(400).json({ exito: false, msg: 'id inválido' });
    }

    if (Number(admin.id_usuario) === idParam) {
      return res.status(400).json({ exito: false, msg: 'No puedes eliminar tu propio usuario' });
    }

    // 1) Verificar si el usuario existe
    const [uRows] = await pool.query(
      'SELECT id_usuario FROM usuario WHERE id_usuario = ? LIMIT 1',
      [idParam]
    );
    if (!uRows || uRows.length === 0) {
      return res.status(404).json({ exito: false, msg: 'Usuario no encontrado' });
    }

    // 2) Buscar si ese usuario tiene cliente asociado
    const [cRows] = await pool.query(
      'SELECT id_cliente FROM cliente WHERE id_usuario = ? LIMIT 1',
      [idParam]
    );
    const idCliente = cRows && cRows.length > 0 ? Number(cRows[0].id_cliente) : null;

    // 3) Bloquear eliminación si hay compras asociadas al cliente
    if (idCliente) {
      const [compras] = await pool.query(
        'SELECT COUNT(*) AS total FROM compra WHERE id_cliente = ?',
        [idCliente]
      );
      const totalCompras = Number(compras?.[0]?.total ?? 0);
      if (totalCompras > 0) {
        return res.status(409).json({
          exito: false,
          msg: `No se puede eliminar: el cliente (id_cliente=${idCliente}) tiene compras registradas (${totalCompras}).`
        });
      }
    }

    // 4) Bloquear eliminación si hay tarjetas asociadas al usuario
    // (Tu error real fue por tarjeta_pago)
    const [tarjetas] = await pool.query(
      'SELECT COUNT(*) AS total FROM tarjeta_pago WHERE id_usuario = ?',
      [idParam]
    );
    const totalTarjetas = Number(tarjetas?.[0]?.total ?? 0);
    if (totalTarjetas > 0) {
      return res.status(409).json({
        exito: false,
        msg: `No se puede eliminar: el usuario (id_usuario=${idParam}) tiene tarjetas registradas (${totalTarjetas}).`
      });
    }

    // 5) Si todo OK, borrar en orden seguro:
    // - primero cliente (si existe)
    // - luego usuario
    if (idCliente) {
      await pool.query('DELETE FROM cliente WHERE id_cliente = ?', [idCliente]);
    }

    const [result] = await pool.query('DELETE FROM usuario WHERE id_usuario = ?', [idParam]);

    if (!result || result.affectedRows === 0) {
      return res.status(400).json({ exito: false, msg: 'No se pudo eliminar el usuario' });
    }

    return res.json({ exito: true, msg: 'Usuario eliminado', id_usuario: idParam });
  } catch (err) {
    console.error('eliminarUsuario error', err);

    // Mensaje más claro si vuelve a ser FK
    if (err && (err.code === 'ER_ROW_IS_REFERENCED_2' || err.errno === 1451)) {
      return res.status(409).json({
        exito: false,
        msg: 'No se puede eliminar el usuario porque tiene registros relacionados en otras tablas (restricción de clave foránea).',
        error: err.message
      });
    }

    return res.status(500).json({ exito: false, msg: 'Error en el servidor', error: err.message });
  }
};

module.exports = {
  verUsuarios,
  verUsuarioPorId,
  actualizarUsuario,
  eliminarUsuario,
};
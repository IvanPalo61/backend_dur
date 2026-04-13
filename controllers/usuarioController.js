// controllers/usuariosAuthController.js
'use strict';

const pool = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

/* -------------------------
   REGISTRAR
   ------------------------- */
const registrar = async (req, res) => {
  try {
    let { id_rol, nombre_usuario, user_password, correo_electronico_usuario } = req.body;

    if (!req.user || req.user.id_rol !== 2) {
      id_rol = 1;
    }

    const [resultado] = await pool.query(
      'SELECT * FROM usuario WHERE correo_electronico_usuario = ?',
      [correo_electronico_usuario]
    );

    if (resultado.length > 0) {
      return res.status(400).json({ exito: false, msg: `El usuario ${nombre_usuario} ya existe` });
    }

    const [rolExiste] = await pool.query(
      'SELECT * FROM rol_usuario WHERE id_rol = ?',
      [id_rol]
    );

    if (rolExiste.length === 0) {
      return res.status(400).json({ exito: false, msg: `El id_rol ${id_rol} no existe en rol_usuario` });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(user_password, salt);

    const [result] = await pool.query(
      'INSERT INTO usuario (id_rol, nombre_usuario, `contraseña`, correo_electronico_usuario) VALUES (?, ?, ?, ?)',
      [id_rol, nombre_usuario, passwordHash, correo_electronico_usuario]
    );

    if (result.affectedRows === 0) {
      return res.status(400).json({ exito: false, error: 'Error al insertar usuario' });
    }

    const id_usuario = result.insertId;

    try {
      await pool.query(
        `INSERT INTO cliente (nombre, correo_electronico, rfc, id_usuario)
         VALUES (?, ?, NULL, ?)`,
        [nombre_usuario, correo_electronico_usuario, id_usuario]
      );
    } catch (e) {
      console.warn('No se pudo insertar cliente básico tras crear usuario:', e && e.message ? e.message : e);
    }

    res.status(201).json({ exito: true, msg: "Usuario registrado correctamente", id_usuario });
  } catch (error) {
    console.error('registrar error', error);
    res.status(500).json({ exito: false, msg: "Error en el servidor", error: error.message });
  }
};

/* -------------------------
   LOGIN
   ------------------------- */
const login = async (req, res) => {
  try {
    const { correo_electronico_usuario, user_password } = req.body;

    const [resultado] = await pool.query(
      'SELECT * FROM usuario WHERE correo_electronico_usuario = ?',
      [correo_electronico_usuario]
    );

    if (resultado.length === 0) {
      return res.status(400).json({ exito: false, msg: "Credenciales inválidas (email)" });
    }

    const usuario = resultado[0];
    const isMatch = await bcrypt.compare(user_password, usuario['contraseña']);

    if (!isMatch) {
      return res.status(400).json({ exito: false, msg: "Credenciales inválidas (contraseña)" });
    }

    const payload = { id_usuario: usuario.id_usuario, id_rol: usuario.id_rol, nombre_usuario: usuario.nombre_usuario };
    const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '1h' });

    res.json({ exito: true, msg: "Bienvenido", token });
  } catch (error) {
    console.error('login error', error);
    res.status(500).json({ exito: false, msg: "Error en el servidor", error: error.message });
  }
};

/* -------------------------
   HELPERS: JWT desde header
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

/* -------------------------
   ENDPOINTS DE LECTURA
   ------------------------- */
const verUsuarios = async (req, res) => {
  try {
    const user = getUserFromAuthHeader(req);
    if (!user || Number(user.id_rol) !== 2) {
      return res.status(403).json({ exito: false, msg: 'Acceso denegado' });
    }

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

const verUsuarioPorId = async (req, res) => {
  try {
    const idParam = Number(req.params.id);
    if (!Number.isInteger(idParam) || idParam <= 0) {
      return res.status(400).json({ exito: false, msg: 'id inválido' });
    }

    const user = getUserFromAuthHeader(req);
    if (!user) return res.status(401).json({ exito: false, msg: 'No autenticado' });

    if (!(Number(user.id_rol) === 2 || Number(user.id_usuario) === idParam)) {
      return res.status(403).json({ exito: false, msg: 'Acceso denegado' });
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

const miPerfil = async (req, res) => {
  try {
    const user = getUserFromAuthHeader(req);
    if (!user || !user.id_usuario) return res.status(401).json({ exito: false, msg: 'No autenticado' });

    const id = Number(user.id_usuario);
    const sql = `
      SELECT u.id_usuario, u.id_rol, u.nombre_usuario, u.correo_electronico_usuario,
             c.id_cliente, c.nombre AS cliente_nombre, c.correo_electronico AS cliente_correo, c.rfc AS cliente_rfc,
             c.calle_numero, c.ciudad, c.codigo_postal, c.pais, c.no_telefono
      FROM usuario u
      LEFT JOIN cliente c ON c.id_usuario = u.id_usuario
      WHERE u.id_usuario = ?
      LIMIT 1
    `;
    const [rows] = await pool.query(sql, [id]);
    if (!rows || rows.length === 0) return res.status(404).json({ exito: false, msg: 'Usuario no encontrado' });
    return res.json({ exito: true, perfil: rows[0] });
  } catch (err) {
    console.error('miPerfil error', err);
    return res.status(500).json({ exito: false, msg: 'Error en el servidor', error: err.message });
  }
};

/* -------------------------
   ACTUALIZAR PERFIL (solo tabla usuario)
   PUT /api/pi/usuarios/mio
   ------------------------- */
const actualizarMiPerfil = async (req, res) => {
  try {
    const tokenPayload = getUserFromAuthHeader(req);
    if (!tokenPayload || !tokenPayload.id_usuario) {
      return res.status(401).json({ exito: false, msg: 'No autenticado' });
    }
    const id_usuario = Number(tokenPayload.id_usuario);

    // Campos permitidos en body para tabla usuario
    const { nombre_usuario, correo_electronico_usuario, user_password } = req.body;

    // Si se envía correo, verificar unicidad (otro usuario)
    if (typeof correo_electronico_usuario === 'string' && correo_electronico_usuario.trim() !== '') {
      const [ex] = await pool.query(
        'SELECT id_usuario FROM usuario WHERE correo_electronico_usuario = ? AND id_usuario != ? LIMIT 1',
        [correo_electronico_usuario.trim(), id_usuario]
      );
      if (ex && ex.length > 0) {
        return res.status(400).json({ exito: false, msg: 'El correo ya está en uso por otro usuario' });
      }
    }

    // Construir update dinámico
    const updates = [];
    const params = [];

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
      updates.push('`contraseña` = ?');
      params.push(hash);
    }

    if (updates.length === 0) {
      return res.status(400).json({ exito: false, msg: 'No se enviaron campos para actualizar' });
    }

    params.push(id_usuario);
    const sql = `UPDATE usuario SET ${updates.join(', ')} WHERE id_usuario = ?`;
    const [result] = await pool.query(sql, params);

    // Devolver perfil actualizado
    const [rows] = await pool.query(
      `SELECT u.id_usuario, u.id_rol, u.nombre_usuario, u.correo_electronico_usuario
       FROM usuario u
       WHERE u.id_usuario = ?
       LIMIT 1`, [id_usuario]
    );
    return res.json({ exito: true, msg: 'Perfil actualizado', perfil: rows[0] });
  } catch (err) {
    console.error('actualizarMiPerfil error', err);
    return res.status(500).json({ exito: false, msg: 'Error actualizando perfil', error: err.message });
  }
};

/* -------------------------
   EXPORTS
   ------------------------- */
module.exports = {
  registrar,
  login,
  verUsuarios,
  verUsuarioPorId,
  miPerfil,
  actualizarMiPerfil
};
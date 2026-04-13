const pool = require('../config/db');

/* ✅ Guardar tarjeta por usuario logueado */
const guardarTarjeta = async (req, res) => {
  try {
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const { nombre_tarjeta, numero_tarjeta, fecha_expiracion } = req.body;

    const [resultado] = await pool.query(
      `INSERT INTO tarjeta_pago (id_usuario, nombre_tarjeta, numero_tarjeta, fecha_expiracion)
       VALUES (?, ?, ?, ?)`,
      [id_usuario, nombre_tarjeta, numero_tarjeta, fecha_expiracion]
    );

    res.status(201).json({
      exito: true,
      msg: "Tarjeta guardada",
      id_tarjeta: resultado.insertId
    });
  } catch (error) {
    res.status(500).json({
      exito: false,
      msg: "Error en el servidor",
      error: error.message
    });
  }
};

/* ✅ Obtener tarjeta(s) del usuario logueado */
const obtenerTarjetas = async (req, res) => {
  try {
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const [resultado] = await pool.query(
      `SELECT id_tarjeta, nombre_tarjeta, numero_tarjeta, fecha_expiracion
       FROM tarjeta_pago
       WHERE id_usuario = ?
       ORDER BY id_tarjeta DESC`,
      [id_usuario]
    );

    res.json({ exito: true, datos: resultado });
  } catch (error) {
    res.status(500).json({
      exito: false,
      msg: "Error en el servidor",
      error: error.message
    });
  }
};

/* ✅ Editar tarjeta del usuario logueado */
const editarTarjeta = async (req, res) => {
  try {
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const id_tarjeta = parseInt(req.params.id_tarjeta);
    const { nombre_tarjeta, numero_tarjeta, fecha_expiracion } = req.body;

    const [resultado] = await pool.query(
      `UPDATE tarjeta_pago
       SET nombre_tarjeta = ?, numero_tarjeta = ?, fecha_expiracion = ?
       WHERE id_tarjeta = ? AND id_usuario = ?`,
      [nombre_tarjeta, numero_tarjeta, fecha_expiracion, id_tarjeta, id_usuario]
    );

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ exito: false, msg: "Tarjeta no encontrada" });
    }

    res.json({ exito: true, msg: "Tarjeta actualizada" });
  } catch (error) {
    res.status(500).json({
      exito: false,
      msg: "Error en el servidor",
      error: error.message
    });
  }
};

/* ✅ Eliminar tarjeta del usuario logueado */
const eliminarTarjeta = async (req, res) => {
  try {
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const id_tarjeta = parseInt(req.params.id_tarjeta);

    const [resultado] = await pool.query(
      `DELETE FROM tarjeta_pago
       WHERE id_tarjeta = ? AND id_usuario = ?`,
      [id_tarjeta, id_usuario]
    );

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ exito: false, msg: "Tarjeta no encontrada" });
    }

    res.json({ exito: true, msg: "Tarjeta eliminada" });
  } catch (error) {
    res.status(500).json({
      exito: false,
      msg: "Error en el servidor",
      error: error.message
    });
  }
};

module.exports = {
  guardarTarjeta,
  obtenerTarjetas,
  editarTarjeta,
  eliminarTarjeta
};
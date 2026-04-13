const pool = require('../config/db');

/* Obtener todos los clientes */
const obtenerClientes = async (req, res) => {
  try {
    const [resultado] = await pool.query('SELECT * FROM cliente');
    return res.json({ exito: true, datos: resultado });
  } catch (error) {
    console.error('obtenerClientes -> error:', error);
    return res.status(500).json({
      exito: false,
      msg: "Error en el servidor Obtener Clientes"
    });
  }
};

/* Buscar cliente por id_cliente (parámetro URL) */
const buscarCliente = async (req, res) => {
  try {
    const id_cliente = Number(req.params.id_cliente);
    if (!Number.isInteger(id_cliente) || id_cliente <= 0) {
      return res.status(400).json({ exito: false, msg: "id_cliente inválido" });
    }

    const [resultado] = await pool.query('SELECT * FROM cliente WHERE id_cliente = ?', [id_cliente]);

    if (resultado.length === 0) {
      return res.status(404).json({ exito: false, msg: "Cliente no encontrado" });
    }

    return res.json({ exito: true, datos: resultado[0] });
  } catch (error) {
    console.error('buscarCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error del servidor" });
  }
};

/* Crear cliente */
const crearCliente = async (req, res) => {
  try {
    const {
      nombre,
      apellido_p,
      apellido_m,
      no_telefono,
      pais,
      calle_numero,
      ciudad,
      codigo_postal,
      regimen_fiscal,
      rfc,
      correo_electronico,
      cfdi,
      id_usuario
    } = req.body;

    // Validación mínima
    if (!nombre || !id_usuario) {
      return res.status(400).json({ exito: false, msg: "Faltan datos requeridos (nombre o id_usuario)" });
    }

    const [resultado] = await pool.query(
      `INSERT INTO cliente 
      (nombre, apellido_p, apellido_m, no_telefono, pais, calle_numero, ciudad, codigo_postal, regimen_fiscal, rfc, correo_electronico, cfdi, id_usuario)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nombre, apellido_p, apellido_m, no_telefono, pais, calle_numero, ciudad, codigo_postal, regimen_fiscal, rfc, correo_electronico, cfdi, id_usuario]
    );

    return res.status(201).json({
      exito: true,
      msg: "Cliente creado correctamente",
      id_cliente: resultado.insertId
    });
  } catch (error) {
    console.error('crearCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en servidor" });
  }
};

/* Editar cliente por id_cliente */
const editarCliente = async (req, res) => {
  try {
    const id_cliente = Number(req.params.id_cliente);
    if (!Number.isInteger(id_cliente) || id_cliente <= 0) {
      return res.status(400).json({ exito: false, msg: "id_cliente inválido" });
    }

    const {
      nombre,
      apellido_p,
      apellido_m,
      no_telefono,
      pais,
      calle_numero,
      ciudad,
      codigo_postal
    } = req.body;

    const [resultado] = await pool.query(
      `UPDATE cliente 
       SET nombre = ?, apellido_p = ?, apellido_m = ?, no_telefono = ?, pais = ?, calle_numero = ?, ciudad = ?, codigo_postal = ?
       WHERE id_cliente = ?`,
      [nombre, apellido_p, apellido_m, no_telefono, pais, calle_numero, ciudad, codigo_postal, id_cliente]
    );

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ exito: false, msg: "Cliente no encontrado" });
    }

    return res.json({ exito: true, msg: "Cliente actualizado", id_cliente });
  } catch (error) {
    console.error('editarCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en el servidor" });
  }
};

/* Borrar cliente por id_cliente */
const borrarCliente = async (req, res) => {
  try {
    const id_cliente = Number(req.params.id_cliente);
    if (!Number.isInteger(id_cliente) || id_cliente <= 0) {
      return res.status(400).json({ exito: false, msg: "id_cliente inválido" });
    }

    const [resultado] = await pool.query('DELETE FROM cliente WHERE id_cliente = ?', [id_cliente]);

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ exito: false, msg: "Cliente no encontrado" });
    }

    return res.json({ exito: true, msg: "Cliente eliminado", id_cliente });
  } catch (error) {
    console.error('borrarCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en el servidor" });
  }
};

/* Perfil del cliente por usuario logueado */
const perfilCliente = async (req, res) => {
  try {
    console.log('perfilCliente -> req.usuario:', req.usuario);
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const [resultado] = await pool.query(
      `SELECT 
        c.id_cliente,
        c.nombre,
        c.apellido_p,
        c.apellido_m,
        c.no_telefono,
        c.pais,
        c.calle_numero,
        c.ciudad,
        c.codigo_postal,
        c.regimen_fiscal,
        c.rfc,
        c.correo_electronico,
        c.cfdi,
        c.id_usuario
      FROM cliente c
      WHERE c.id_usuario = ?`,
      [id_usuario]
    );

    if (resultado.length === 0) {
      return res.status(404).json({ exito: false, msg: "No hay cliente ligado a este usuario" });
    }

    return res.json({ exito: true, datos: resultado[0] });
  } catch (error) {
    console.error('perfilCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en el servidor" });
  }
};

/* Actualizar datos personales */
const actualizarPerfilCliente = async (req, res) => {
  try {
    console.log('actualizarPerfilCliente -> req.usuario:', req.usuario);
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const {
      nombre,
      apellido_p,
      apellido_m,
      correo_electronico,
      no_telefono,
      rfc,
      regimen_fiscal,
      cfdi
    } = req.body;

    const [resultado] = await pool.query(
      `UPDATE cliente 
       SET nombre = ?, apellido_p = ?, apellido_m = ?, correo_electronico = ?, 
           no_telefono = ?, rfc = ?, regimen_fiscal = ?, cfdi = ?
       WHERE id_usuario = ?`,
      [nombre, apellido_p, apellido_m, correo_electronico, no_telefono, rfc, regimen_fiscal, cfdi, id_usuario]
    );

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ exito: false, msg: "Cliente no encontrado" });
    }

    return res.json({ exito: true, msg: "Datos personales actualizados" });
  } catch (error) {
    console.error('actualizarPerfilCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en el servidor" });
  }
};

/* Actualizar dirección de envío */
const actualizarDireccionCliente = async (req, res) => {
  try {
    console.log('actualizarDireccionCliente -> req.usuario:', req.usuario);
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const { pais, calle_numero, ciudad, codigo_postal } = req.body;

    const [resultado] = await pool.query(
      `UPDATE cliente 
       SET pais = ?, calle_numero = ?, ciudad = ?, codigo_postal = ?
       WHERE id_usuario = ?`,
      [pais, calle_numero, ciudad, codigo_postal, id_usuario]
    );

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ exito: false, msg: "Cliente no encontrado" });
    }

    return res.json({ exito: true, msg: "Dirección actualizada" });
  } catch (error) {
    console.error('actualizarDireccionCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en el servidor" });
  }
};

/* Obtener id_cliente usando el id_usuario del token */
const obtenerMiIdCliente = async (req, res) => {
  try {
    console.log('obtenerMiIdCliente -> req.usuario:', req.usuario);
    const id_usuario = req.usuario?.id_usuario;
    if (!id_usuario) {
      return res.status(401).json({ exito: false, msg: "No autorizado" });
    }

    const [resultado] = await pool.query(
      `SELECT id_cliente FROM cliente WHERE id_usuario = ?`,
      [id_usuario]
    );

    if (resultado.length === 0) {
      return res.status(404).json({ exito: false, msg: "Cliente no encontrado" });
    }

    return res.json({ exito: true, id_cliente: resultado[0].id_cliente });
  } catch (error) {
    console.error('obtenerMiIdCliente -> error:', error);
    return res.status(500).json({ exito: false, msg: "Error en el servidor" });
  }
};

module.exports = {
  obtenerClientes,
  buscarCliente,
  crearCliente,
  editarCliente,
  borrarCliente,
  perfilCliente,
  actualizarPerfilCliente,
  actualizarDireccionCliente,
  obtenerMiIdCliente
};
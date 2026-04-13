const express = require('express');
const router = express.Router();

const clienteController = require('../controllers/clienteController'); // asegúrate del nombre del archivo
const auth = require('../middlewares/authMiddleware'); // tu middleware de autenticación (ver nota)

/*
  IMPORTANTE:
  - Las rutas estáticas deben ir antes de la ruta dinámica '/:id_cliente'
  - Añadimos un alias '/perfil' para compatibilidad con el frontend que usa '/perfil'
*/

// Rutas públicas / list
router.get('/', clienteController.obtenerClientes);

// Rutas protegidas y con nombre (antes de las dinámicas)
router.get('/perfil', auth, clienteController.perfilCliente);         // alias para compatibilidad
router.get('/perfil/mio', auth, clienteController.perfilCliente);     // ruta existente
router.put('/perfil/mio', auth, clienteController.actualizarPerfilCliente);
router.put('/perfil/direccion', auth, clienteController.actualizarDireccionCliente);

router.get('/mi-id', auth, clienteController.obtenerMiIdCliente);

// Debug / utilidades (opcionales)
router.get('/debug/whoami', auth, (req, res) => {
  console.log('DEBUG /clientes/whoami -> req.usuario =', req.usuario);
  res.json({ exito: true, usuario: req.usuario || null });
});

router.get('/ping-db', async (req, res) => {
  try {
    const pool = require('../config/db');
    const [r] = await pool.query('SELECT 1 AS ok');
    res.json({ exito: true, ok: r[0].ok });
  } catch (err) {
    console.error('ping-db error:', err);
    res.status(500).json({ exito: false, error: err.message });
  }
});

// Rutas dinámicas (al final)
router.get('/:id_cliente', clienteController.buscarCliente);
router.post('/', clienteController.crearCliente);
router.put('/:id_cliente', clienteController.editarCliente);
router.delete('/:id_cliente', clienteController.borrarCliente);

module.exports = router;
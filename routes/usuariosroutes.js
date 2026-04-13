
'use strict';

const express = require('express');
const router = express.Router();

const {
  verUsuarios,
  verUsuarioPorId,
  actualizarUsuario,
  eliminarUsuario
} = require('../controllers/usuariosController');

// Como el router ya está montado en /api/pi/usuarios
router.get('/', verUsuarios);
router.get('/:id', verUsuarioPorId);
router.patch('/:id', actualizarUsuario);
router.delete('/:id', eliminarUsuario);

module.exports = router;
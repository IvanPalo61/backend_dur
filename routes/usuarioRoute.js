// routes/usuarios.js
'use strict';

const express = require('express');
const router = express.Router();
const usuarioController = require('../controllers/usuarioController'); // ajusta el path si tu archivo se llama usuariosAuthController

// Rutas públicas
router.post('/registrar', usuarioController.registrar);
router.post('/login', usuarioController.login);

// Rutas protegidas / de lectura
// IMPORTANTE: la ruta literal '/mio' debe ir ANTES de '/:id' para evitar que ':id' capture 'mio'
router.get('/mio', usuarioController.miPerfil);

// Actualizar perfil del usuario autenticado (solo tabla usuario)
router.put('/mio', usuarioController.actualizarMiPerfil);

// Listar todos los usuarios (requiere admin según la lógica del controlador)
router.get('/', usuarioController.verUsuarios);

// Obtener usuario por id (admin o el propio usuario)
router.get('/:id', usuarioController.verUsuarioPorId);

module.exports = router;
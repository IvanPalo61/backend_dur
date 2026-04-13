const express = require('express');
const router = express.Router();
const tarjetaController = require('../controllers/tarjetaController');
const auth = require('../middlewares/authMiddleware');

router.post('/mio', auth, tarjetaController.guardarTarjeta);   // crear
router.get('/mio', auth, tarjetaController.obtenerTarjetas);   // listar
router.put('/:id_tarjeta', auth, tarjetaController.editarTarjeta); // editar
router.delete('/:id_tarjeta', auth, tarjetaController.eliminarTarjeta); // eliminar

module.exports = router;
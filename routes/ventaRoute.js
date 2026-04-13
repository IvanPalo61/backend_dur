'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const ventaController = require('../controllers/ventaController');
const verificarToken = require('../middlewares/authMiddleware'); // asegúrate que authMiddleware exporta la función

// Crear venta y listado (protegidos)
router.post('/', verificarToken, ventaController.registrarVenta);
router.get('/', verificarToken, ventaController.obtenerVentas);

// Ruta para generar compra por cajero (nuevo endpoint)
router.post('/compra/cajero', verificarToken, ventaController.generarCompraCajero);

// Rutas de reportes (ESTÁTICAS — deben ir antes de la ruta dinámica)
router.get('/reportes/mas-vendidos', verificarToken, ventaController.productosMasVendidos);
router.get('/reportes/cierre-caja', verificarToken, ventaController.cierreDeCaja);
router.get('/reportes/ventas-mensuales', verificarToken, ventaController.ventasMensuales);

// PDF del cierre: usa la nueva función que genera el PDF (o devuelve datos JSON si pdfkit no está instalado)
router.get('/reportes/cierre-caja/pdf', verificarToken, ventaController.generarReporteCierrePdf);

// Rutas para facturas (lista, detalle y descarga)
// Listar facturas
router.get('/facturas', verificarToken, ventaController.obtenerFacturas);
// Obtener metadata de una factura por id
router.get('/facturas/:id', verificarToken, ventaController.buscarFactura);

// Descargar PDF de factura (archivo en public/facturas)
// Protegido por token; quita verificarToken si lo quieres público
router.get('/facturas/descargar/:filename', verificarToken, (req, res) => {
  const filename = req.params.filename;
  if (!filename) return res.status(400).json({ exito: false, msg: 'filename requerido' });

  // Seguridad: evita path traversal y normaliza nombre
  const safeName = path.basename(filename);
  const filePath = path.join(__dirname, '..', 'public', 'facturas', safeName);

  // Comprobar existencia antes de enviar
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      console.warn('descargar factura error - archivo no encontrado:', filePath, err && err.message);
      return res.status(404).json({ exito: false, msg: 'Archivo no encontrado' });
    }

    // Forzar descarga y establecer tipo si quieres:
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    // Opcional: establecer content-type para pdf/xml según extensión
    const ext = path.extname(safeName).toLowerCase();
    if (ext === '.pdf') res.type('application/pdf');
    else if (ext === '.xml') res.type('application/xml');
    else res.type('application/octet-stream');

    res.sendFile(filePath, (sendErr) => {
      if (sendErr) {
        console.warn('descargar factura sendFile error:', sendErr);
        if (!res.headersSent) {
          return res.status(500).json({ exito: false, msg: 'Error enviando archivo', error: sendErr.message });
        }
      }
    });
  });
});

// Ruta dinámica para obtener una venta por id (debe ir al final para no colisionar con otras rutas)
router.get('/:id_venta', verificarToken, ventaController.buscarVentas);

module.exports = router;
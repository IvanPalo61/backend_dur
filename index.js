'use strict';

const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const productoRoute = require('./routes/productoRoute');
const usuarioRoute = require('./routes/usuarioRoute');
const usuariosroutes = require('./routes/usuariosroutes');
const clienteRoute = require('./routes/clienteRoute');
const categoriaRoute = require('./routes/categoriaRoute');
const proveedorRoute = require('./routes/proveedorRoute');
const tarjetaRoute = require('./routes/tarjetaRoute');

const movimientoRoute = require('./routes/movimientoRoute');
const ventaRoute = require('./routes/ventaRoute');

const app = express();

// CORS - en desarrollo puede ser '*' pero en producción restringe
app.use(cors({ origin: '*' }));

// Parseo de body
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// --- Static files ---
// Servir la carpeta public como raíz estática (ej: /Factura.html)
app.use(express.static(path.join(__dirname, 'public')));

// Servir imágenes y facturas (rutas explícitas útiles)
app.use('/Imagenes', express.static(path.join(__dirname, 'public', 'Imagenes')));
app.use('/facturas', express.static(path.join(__dirname, 'public', 'facturas')));

// --- Logging de peticiones (antes de las rutas para registrar todo) ---
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} -> ${req.method} ${req.originalUrl}`);
  next();
});

// --- Rutas API ---
app.use('/api/pi/productos', productoRoute);
app.use('/api/pi/usuarios', usuarioRoute);
app.use('/api/pi/usuarios2', usuariosroutes);
app.use('/api/pi/clientes', clienteRoute);
app.use('/api/pi/categoria', categoriaRoute);
app.use('/api/pi/proveedor', proveedorRoute);
app.use('/api/pi/tarjetas', tarjetaRoute);

app.use('/api/pi/movimiento', movimientoRoute);
app.use('/api/pi/ventas', ventaRoute);

// --- Mostrar rutas montadas (útil en dev) ---
// Protegemos el recorrido para no fallar si app._router no existe
function listarRutas() {
  try {
    const router = app._router;
    if (!router || !router.stack) {
      console.log('listarRutas: no hay rutas registradas (app._router indefinido).');
      return;
    }

    const routes = [];
    router.stack.forEach(layer => {
      // layer.route => ruta directa registrada por app.VERB(path,...)
      if (layer.route && layer.route.path) {
        const methods = Object.keys(layer.route.methods || {}).map(m => m.toUpperCase()).join(',');
        routes.push({ methods, path: layer.route.path });
        return;
      }

      // layer.name === 'router' => router montado con app.use('/prefix', router)
      if (layer.name === 'router' && layer.handle && layer.handle.stack) {
        // intentar extraer el prefijo (ruta donde se montó)
        let mountPath = '';
        if (layer.regexp && layer.regexp.source) {
          // este regex contiene la ruta montada en forma de ^\\/<prefix>\\/?(?=\\/?|$)
          try {
            const match = layer.regexp.source
              .replace('\\/?', '')
              .replace('(?=\\/?|$)', '')
              .replace('^', '')
              .replace('$', '');
            mountPath = match;
          } catch (e) { mountPath = ''; }
        }
        layer.handle.stack.forEach(function (handler) {
          if (handler.route && handler.route.path) {
            const methods = Object.keys(handler.route.methods || {}).map(m => m.toUpperCase()).join(',');
            const fullPath = (mountPath ? mountPath + handler.route.path : handler.route.path);
            routes.push({ methods, path: fullPath });
          }
        });
      }
    });

    if (routes.length === 0) {
      console.log('listarRutas: no se detectaron rutas en app._router.stack.');
      return;
    }

    console.log('RUTAS MONTADAS:');
    routes.forEach(r => console.log(`${r.methods.padEnd(8)}  ${r.path}`));
  } catch (err) {
    console.warn('listarRutas -> error al listar rutas:', err.message);
  }
}

listarRutas();

// --- Middleware 404 general (debe ir después de las rutas) ---
app.use((req, res) => {
  res.status(404).json({
    exito: false,
    msg: "Ruta no encontrada"
  });
});

// --- Manejador de errores (último middleware) ---
app.use((err, req, res, next) => {
  console.error('ERROR GLOBAL:', err);
  res.status(500).json({
    exito: false,
    msg: 'Error interno del servidor',
    error: err.message
  });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Servidor Conectado en el puerto ${PORT}`);
  console.log('JWT_SECRET presente:', !!process.env.JWT_SECRET);
});
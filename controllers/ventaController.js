'use strict';

const pool = require('../config/db'); // Importa el pool/conector de base de datos (se usa para ejecutar queries)
const fs = require('fs'); // Módulo nativo para operaciones de archivos (leer, escribir, crear directorios)
const path = require('path'); // Módulo nativo para construir rutas de forma segura entre sistemas

let PDFDocument = null; // Referencia a la librería PDF (se deja en null si no está disponible)
try {
  PDFDocument = require('pdfkit'); // Carga opcional de pdfkit para generar PDFs
} catch (e) {
  console.warn('pdfkit no está disponible. La generación de PDFs en servidor será omitida. Para habilitarla: npm install pdfkit'); // Mensaje si falta pdfkit
}

const RFC_EMISOR_DEFAULT = process.env.RFC_EMISOR || 'AAA010101AAA'; // Configuración por defecto (env -> fallback)
const FACTURAS_DIR = path.join(__dirname, '..', 'public', 'facturas'); // Ruta donde se guardan archivos (PDF/XML) generados
const BASE_URL = process.env.BASE_URL || 'http://localhost:4000';  // Configuración base para construir URLs (si se necesita)


async function ensureFacturasDir() {
  // Verifica/crea el directorio de salida para evitar fallos al escribir archivos
  try {
    await fs.promises.mkdir(FACTURAS_DIR, { recursive: true }); // Crea carpeta y subcarpetas si no existen
  } catch (err) {
    console.warn('No se pudo crear directorio de facturas:', err.message); // Registro del error sin detener la app
  }
}

async function getTableColumns(connection, table) {
  // Intenta obtener la estructura (columnas) de una tabla, útil para validaciones dinámicas
  try {
    const [rows] = await connection.query(`SHOW COLUMNS FROM \`${table}\``); // Consulta directa a MySQL
    return rows.map(r => ({ Field: r.Field, Extra: r.Extra || '' })); // Retorna solo lo necesario (nombre y metadata)
  } catch (err) {
    return []; // Si hay error, se devuelve vacío para que el flujo pueda continuar
  }
}

function findField(fields, predicate) {
  // Busca el primer campo que cumpla una condición, para no repetir lógica en varios lugares
  for (const f of fields) if (predicate(f)) return f; // Devuelve el primer match
  return null; // Si no se encontró ninguno
}

function escapeXml(unsafe) {
  // Normaliza y escapa texto para insertarlo de manera segura en XML (evita romper etiquetas en el)
  return String(unsafe)
    .replace(/&/g, '&amp;')  // Escapa &
    .replace(/</g, '&lt;')   // Escapa <
    .replace(/>/g, '&gt;')   // Escapa >
    .replace(/"/g, '&quot;') // Escapa "
    .replace(/'/g, '&apos;'); // Escapa '
}

async function fileToDataUriBase64(filePath, mime = 'application/pdf') {
  // Convierte un archivo a Data URI en base64 (útil para enviar por API o incrustar en frontend)
  try {
    const data = await fs.promises.readFile(filePath); // Lee el archivo como Buffer
    return `data:${mime};base64,${data.toString('base64')}`; // Convierte a base64 y arma el Data URI
  } catch (err) {
    return null; // Si el archivo no existe o no se puede leer, retorna null
  }
}

/* -------------------- PDF / XML helpers -------------------- */ // Separador: funciones de generación de documentos

async function generateFacturaPdf(insertId, facturaDataForPdf) {
  // Genera un archivo PDF en servidor con datos básicos y lo guarda en la carpeta configurada
  if (!PDFDocument) throw new Error('pdfkit no instalado en el servidor'); // Protección: si no hay pdfkit, no se puede generar PDF
  await ensureFacturasDir(); // Garantiza que exista el directorio antes de escribir
  const filename = `factura_${insertId}.pdf`; // Nombre del PDF (dependiente del ID)
  const filePath = path.join(FACTURAS_DIR, filename); // Ruta absoluta/normalizada del PDF

  return new Promise((resolve, reject) => {
    // Se usa Promise porque la escritura del stream termina de forma asíncrona (evento finish/error)
    try {
      const doc = new PDFDocument({ autoFirstPage: true }); // Crea el documento PDF
      const stream = fs.createWriteStream(filePath); // Crea stream hacia el archivo destino
      doc.pipe(stream); // Conecta el documento con el stream para escribir en disco

      // Contenido mínimo: encabezado
      doc.fontSize(18).text('Factura', { align: 'center' }); // Título
      doc.moveDown(); // Salto de línea/espacio

      // Identificador básico
      doc.fontSize(12).text(`ID Factura: ${insertId}`); // Muestra el ID generado/guardado
      doc.moveDown(0.5); // Espacio pequeño

      // Campos opcionales (solo se imprimen si existen)
      if (facturaDataForPdf.rfc_emisor) doc.text(`RFC Emisor: ${facturaDataForPdf.rfc_emisor}`); // Campo opcional
      if (facturaDataForPdf.rfc_destinatario) doc.text(`RFC Destinatario: ${facturaDataForPdf.rfc_destinatario}`); // Campo opcional
      if (facturaDataForPdf.razon_social) doc.text(`Razón social: ${facturaDataForPdf.razon_social}`); // Campo opcional

      doc.moveDown();
      doc.text(`Total: ${facturaDataForPdf.total != null ? facturaDataForPdf.total : '—'}`); // Total o placeholder

      doc.moveDown();
      doc.text(`Fecha: ${new Date().toLocaleString()}`); // Fecha/hora del servidor

      // Sección opcional: lista de productos
      if (Array.isArray(facturaDataForPdf.productos) && facturaDataForPdf.productos.length) {
        doc.moveDown();
        doc.text('Productos:'); // Encabezado de sección
        facturaDataForPdf.productos.forEach((p, i) => {
          // Construye un texto genérico por elemento (sin asumir demasiados campos)
          const line = `${i + 1}. ${p.nombre_producto || p.id_producto || ''} — Cantidad: ${p.cantidad} — Precio unitario: ${p.precio_unitario}`;
          doc.text(line); // Imprime línea
        });
      }

      doc.end(); // Finaliza el documento (cierra el stream del PDF)
      stream.on('finish', () => resolve(filename)); // Éxito: retorna el nombre del archivo generado
      stream.on('error', (err) => reject(err)); // Error de escritura: rechaza la promesa
    } catch (err) {
      reject(err); // Error general (creación de doc, stream, etc.)
    }
  });
}

async function generateFacturaXml(insertId, facturaDataForXml) {
  // Genera un XML sencillo y lo guarda en disco
  await ensureFacturasDir(); // Asegura carpeta de salida
  const filename = `factura_${insertId}.xml`; // Nombre del archivo XML
  const filePath = path.join(FACTURAS_DIR, filename); // Ruta completa del XML

  const parts = []; // Se arma el XML por partes para mantenerlo simple y legible
  parts.push('<?xml version="1.0" encoding="UTF-8"?>'); // Encabezado XML
  parts.push('<Factura>'); // Nodo raíz
  parts.push(`  <Id>${insertId}</Id>`); // Campo ID

  // Campos opcionales con escape para evitar XML inválido
  if (facturaDataForXml.rfc_emisor) parts.push(`  <RfcEmisor>${escapeXml(facturaDataForXml.rfc_emisor)}</RfcEmisor>`);
  if (facturaDataForXml.rfc_destinatario) parts.push(`  <RfcDestinatario>${escapeXml(facturaDataForXml.rfc_destinatario)}</RfcDestinatario>`);
  if (facturaDataForXml.razon_social) parts.push(`  <RazonSocial>${escapeXml(facturaDataForXml.razon_social)}</RazonSocial>`);
  if (facturaDataForXml.total != null) parts.push(`  <Total>${Number(facturaDataForXml.total).toFixed(2)}</Total>`); // Total con 2 decimales
  parts.push(`  <Fecha>${new Date().toISOString()}</Fecha>`); // Fecha estándar ISO

  // Sección opcional: lista de productos/elementos
  if (Array.isArray(facturaDataForXml.productos) && facturaDataForXml.productos.length) {
    parts.push('  <Productos>'); // Contenedor
    facturaDataForXml.productos.forEach(p => {
      parts.push('    <Producto>'); // Item
      // Campos opcionales por producto (con escape)
      if (p.id_producto) parts.push(`      <IdProducto>${escapeXml(String(p.id_producto))}</IdProducto>`);
      if (p.nombre_producto) parts.push(`      <Nombre>${escapeXml(String(p.nombre_producto))}</Nombre>`);
      if (p.cantidad != null) parts.push(`      <Cantidad>${escapeXml(String(p.cantidad))}</Cantidad>`);
      if (p.precio_unitario != null) parts.push(`      <PrecioUnitario>${escapeXml(String(p.precio_unitario))}</PrecioUnitario>`);
      parts.push('    </Producto>'); // Cierre item
    });
    parts.push('  </Productos>'); // Cierre contenedor
  }

  parts.push('</Factura>'); // Cierre raíz
  const xmlContent = parts.join('\n'); // Une todas las líneas

  await fs.promises.writeFile(filePath, xmlContent, 'utf8'); // Escribe el archivo a disco
  return filename; // Retorna el nombre del archivo generado
}

async function generateTicketPdfServer(insertId, ticketData) {
  // Genera un PDF compacto tipo ticket con items y total, y lo guarda en disco
  if (!PDFDocument) throw new Error('pdfkit no instalado en el servidor'); // Requiere pdfkit
  await ensureFacturasDir(); // Asegura carpeta de salida
  const filename = `ticket_${insertId}.pdf`; // Nombre del ticket
  const filePath = path.join(FACTURAS_DIR, filename); // Ruta completa

  return new Promise((resolve, reject) => {
    // Se usa Promise por el manejo del stream (finish/error)
    try {
      const doc = new PDFDocument({ autoFirstPage: true, size: 'A6', margin: 10 }); // Formato pequeño para ticket
      const stream = fs.createWriteStream(filePath); // Stream al archivo
      doc.pipe(stream); // Enlaza PDF con archivo

      // Encabezado del ticket
      doc.fontSize(14).text('TICKET DE COMPRA', { align: 'center' }); // Título
      doc.moveDown(0.3);
      doc.fontSize(10).text(`ID Compra: ${insertId}`, { align: 'left' }); // Identificador
      doc.text(`Fecha: ${new Date().toLocaleString()}`, { align: 'left' }); // Fecha/hora
      doc.moveDown(0.5);

      // Encabezado de columnas
      doc.fontSize(9).text('Producto', { continued: true }); // Columna producto
      doc.text('Cant', { align: 'right' }); // Columna cantidad/resumen
      doc.moveDown(0.2);

      let total = 0; // Total calculado si no viene definido desde afuera
      const productos = Array.isArray(ticketData.productos) ? ticketData.productos : []; // Normaliza lista

      productos.forEach(p => {
        // Normaliza nombre/cantidad/precio para evitar errores por tipos inesperados
        const nombre = String(p.nombre || p.nombre_producto || `prod_${p.id_producto || ''}`).slice(0, 30); // Recorta el nombre
        const cantidad = Number(p.cantidad || 0); // Cantidad numérica
        const precio = Number(p.precio_unitario || p.precio || 0); // Precio numérico
        const subtotal = Math.round(precio * cantidad * 100) / 100; // Subtotal con redondeo a 2 decimales
        total += subtotal; // Acumula

        // Imprime la línea del producto en el ticket
        doc.fontSize(9).text(nombre, { continued: true });
        doc.text(`${cantidad} x ${precio.toFixed(2)} = ${subtotal.toFixed(2)}`, { align: 'right' });
      });

      // Total final (preferencia: ticketData.total si viene)
      doc.moveDown(0.5);
      const totalToShow = (ticketData.total != null) ? Number(ticketData.total) : total; // Usa total externo o el calculado
      doc.fontSize(11).text(`TOTAL: $ ${totalToShow.toFixed(2)}`, { align: 'right' }); // Imprime total

      // Mensaje final genérico
      doc.moveDown(0.5);
      doc.fontSize(9).text('Gracias por su compra.', { align: 'center' });

      doc.end(); // Finaliza documento
      stream.on('finish', () => resolve(filename)); // Termina OK
      stream.on('error', (err) => reject(err)); // Error de stream
    } catch (err) {
      reject(err); // Error general
    }
  });
}
async function generateCierrePdfFile(fecha, resumen, productos) {
  // Genera un PDF de “cierre” usando una fecha, un resumen y una lista de elementos
  if (!PDFDocument) throw new Error('pdfkit no instalado en el servidor'); // Validación de dependencia requerida
  await ensureFacturasDir(); // Asegura que exista la carpeta donde se guardará el archivo

  const fnameSafe = fecha.replace(/[^0-9]/g, ''); // Sanitiza la fecha para usarla en el nombre del archivo (solo dígitos)
  const filename = `cierre_${fnameSafe}.pdf`; // Nombre final del archivo
  const filePath = path.join(FACTURAS_DIR, filename); // Ruta completa donde se escribirá el PDF

  return new Promise((resolve, reject) => {
    // Se usa Promise porque la escritura del stream finaliza con eventos (finish/error)
    try {
      const doc = new PDFDocument({ margin: 40, size: 'A4' }); // Crea documento PDF (tamaño A4, margen configurable)
      const stream = fs.createWriteStream(filePath); // Crea stream hacia el archivo
      doc.pipe(stream); // Enlaza el documento al stream para escribir en disco

      // Encabezado del documento
      doc.fontSize(18).text('Cierre de caja', { align: 'center' }); // Título principal
      doc.moveDown(0.5);
      doc.fontSize(12).text(`Fecha: ${fecha}`, { align: 'center' }); // Fecha del reporte
      doc.moveDown(1);

      // Resumen (valores generales)
      doc.fontSize(11).text(`Número de ventas: ${resumen.numero_ventas}`, { continued: true }); // Métrica/contador
      doc.text(`   `); // Separador visual
      doc.fontSize(11).text(`Total vendido: $ ${Number(resumen.total_vendido || 0).toFixed(2)}`, { align: 'right' }); // Total formateado
      doc.moveDown(0.6);

      // Sección de detalle / listado
      doc.fontSize(12).text('Productos vendidos', { underline: true }); // Encabezado de sección
      doc.moveDown(0.3);

      // Configuración simple de columnas (posiciones X fijas)
      const startX = doc.x; // Punto de inicio según margen actual
      const colNombre = startX; // Columna 1: nombre/descripcion
      const colCantidad = 360; // Columna 2: cantidad
      const colSubtotal = 450; // Columna 3: subtotal/importe

      // Encabezados de tabla
      doc.fontSize(10).text('Producto', colNombre, doc.y);
      doc.fontSize(10).text('Cantidad', colCantidad, doc.y, { width: 80, align: 'center' });
      doc.fontSize(10).text('Subtotal', colSubtotal, doc.y, { width: 100, align: 'right' });
      doc.moveDown(0.6);

      // Filas de tabla (por cada elemento en la lista)
      productos.forEach(p => {
        doc.fontSize(10).text(String(p.nombre).slice(0, 60), colNombre, doc.y); // Nombre/descripcion recortada
        doc.fontSize(10).text(String(p.cantidad), colCantidad, doc.y, { width: 80, align: 'center' }); // Cantidad
        doc.fontSize(10).text(`$ ${Number(p.subtotal || 0).toFixed(2)}`, colSubtotal, doc.y, { width: 100, align: 'right' }); // Subtotal
        doc.moveDown(0.6); // Espacio entre filas
      });

      // Pie del documento
      doc.moveDown(1);
      doc.fontSize(10).text('Generado: ' + new Date().toLocaleString(), { align: 'left' }); // Marca de tiempo de generación

      doc.end(); // Finaliza el PDF
      stream.on('finish', () => resolve(filename)); // Resuelve con el nombre cuando termina de escribir
      stream.on('error', (err) => reject(err)); // Error de escritura
    } catch (err) {
      reject(err); // Error general (PDF/stream/formato)
    }
  });
}



async function insertMovimientoInventarioHelper(connection, id_producto, id_proveedor = null, id_usuario = null, movimientoTipo = 'SALIDA', motivo = '', cantidad = 0) {
  // Inserta un registro de movimiento (entrada/salida) en inventario
  const sql = `INSERT INTO movimiento_inventario
    (id_producto, id_proveedor, id_usuario, motivo, movimiento_tipo, fecha_hora, cantidad)
    VALUES (?, ?, ?, ?, ?, NOW(), ?)`; // Query parametrizada para insertar movimiento con fecha del servidor (NOW())

  const params = [
    id_producto || null, // Normaliza id_producto (si viene falsy -> null)
    id_proveedor || null, // Normaliza id_proveedor
    id_usuario || null, // Normaliza id_usuario
    motivo ? String(motivo).substring(0,255) : '', // Motivo limitado a 255 chars (evita overflow de columna)
    movimientoTipo, // Tipo de movimiento (por ejemplo: ENTRADA/SALIDA)
    Number(cantidad) || 0 // Cantidad numérica (fallback a 0)
  ];

  try {
    // Permite usar una conexión existente (transacción) o el pool global
    if (connection) {
      await connection.query(sql, params); // Inserta usando la conexión proporcionada
    } else {
      await pool.query(sql, params); // Inserta usando el pool (sin transacción explícita aquí)
    }
    return true; // Indica éxito
  } catch (err) {
    // Log y manejo: si hay connection, se re-lanza para que la transacción pueda hacer rollback
    console.warn('insertMovimientoInventarioHelper -> error insertando movimiento:', err && err.message ? err.message : err);
    if (connection) throw err; // Propaga error cuando se trabaja en contexto transaccional
    return false; // Si no hay connection, se devuelve false para no detener el flujo
  }
}


async function insertFacturaIfExists(connection, fkIdValue, id_cliente, id_usuario, total, facturaData = null, detalleId = null) {
  // Inserta una factura sólo si la tabla existe y si hay datos mínimos para “solicitar” factura
  try {
    // Verifica si existe la tabla 'factura' leyendo sus columnas
    const facturaColsRows = await getTableColumns(connection, 'factura').catch(() => []);
    if (!facturaColsRows || facturaColsRows.length === 0) {
      console.log('insertFacturaIfExists: tabla factura no existe.'); // Si no hay columnas, asume que no existe o no accesible
      return null; // No crea factura
    }

    const facturaFields = facturaColsRows.map(c => c.Field); // Lista de nombres de columnas existentes

    let clienteRow = null; // Se usa para complementar datos si no vienen en facturaData

    // Si no se mandó facturaData pero sí hay cliente, intenta obtener datos del cliente
    if (!facturaData && id_cliente) {
      try {
        const [clienteRows] = await connection.query('SELECT * FROM cliente WHERE id_cliente = ? LIMIT 1', [id_cliente]); // Lee cliente
        if (clienteRows && clienteRows.length) clienteRow = clienteRows[0]; // Toma el primer resultado
      } catch (e) {
        console.warn('insertFacturaIfExists: no se pudo leer cliente para tomar RFC/razon:', e.message); // Si falla, continúa sin esos datos
      }
    }

    // Determina RFC del cliente a partir de distintas posibles llaves (request o DB) para soportar esquemas variables
    const rfcCliente = (facturaData && (facturaData.rfc || facturaData.RFC)) ||
                       (clienteRow && (clienteRow.rfc || clienteRow.rfc_cliente || clienteRow.rfc_emisor || clienteRow.nif || clienteRow.nit)) ||
                       null;

    // Determina razón social / nombre fiscal de forma tolerante a distintos nombres de campo
    const razonVal = (facturaData && (facturaData.razon_social || facturaData.razonSocial || facturaData.nombre_fiscal)) ||
                     (clienteRow && (clienteRow.razon_social || clienteRow.nombre_fiscal || clienteRow.empresa || clienteRow.razonSocial || clienteRow.nombre_completo || clienteRow.nombre)) ||
                     null;

    const rfc_emisor_val = RFC_EMISOR_DEFAULT; // RFC emisor (config)
    const rfc_dest_val = rfcCliente; // RFC destinatario/receptor (cliente)

    // Decide si “hay intención” de crear factura (por datos presentes)
    const facturaSolicitada = Boolean(facturaData) || Boolean(rfc_dest_val) || Boolean(razonVal);
    if (!facturaSolicitada) {
      console.log('insertFacturaIfExists: no hay datos de factura ni en request ni en cliente -> no crear factura.');
      return null; // No inserta si no hay datos mínimos
    }

    // Busca si la tabla factura requiere id_detalle_venta (u otra variante) y valida que exista detalleId
    const detalleField = facturaFields.find(f => /id_detalle_venta/i.test(f));
    if (detalleField && !detalleId) {
      console.warn(`insertFacturaIfExists: la tabla factura requiere '${detalleField}' pero no existe detalleId -> omitiendo inserción de factura.`);
      return null;
    }

    // Construye dinámicamente INSERT (columnas, placeholders y parámetros) según lo que exista en la tabla
    const cols = [];
    const placeholders = [];
    const params = [];

    // Detecta campo FK asociado (id_venta o id_compra) para enlazar la factura con su operación
    const fkField = facturaFields.find(f => /id_(venta|compra)/i.test(f));
    if (fkField && fkIdValue) { cols.push(fkField); placeholders.push('?'); params.push(fkIdValue); }

    // Inserta id_cliente si existe la columna
    if (facturaFields.includes('id_cliente')) { cols.push('id_cliente'); placeholders.push('?'); params.push(id_cliente); }

    // Inserta id_usuario si existe la columna y viene valor
    if (facturaFields.includes('id_usuario') && id_usuario) { cols.push('id_usuario'); placeholders.push('?'); params.push(id_usuario); }

    // Inserta total en la primera columna que “parezca” total
    const totalField = facturaFields.find(f => /total/i.test(f));
    if (totalField) { cols.push(totalField); placeholders.push('?'); params.push(total); }

    // Detecta columnas de RFC (nombres variables según schema)
    const rfcEmField = facturaFields.find(f => /rfc_emisor/i.test(f));
    const rfcDestField = facturaFields.find(f => /rfc_destinatario/i.test(f) || /rfc_receptor/i.test(f) || /rfc_dest/i.test(f) || /rfc_cliente/i.test(f) || /rfc_recept/i.test(f));

    // Inserta RFCs si existen columnas y valores
    if (rfcEmField && rfc_emisor_val) { cols.push(rfcEmField); placeholders.push('?'); params.push(rfc_emisor_val); }
    if (rfcDestField && rfc_dest_val) { cols.push(rfcDestField); placeholders.push('?'); params.push(rfc_dest_val); }

    // Detecta campo de razón social / nombre fiscal de manera flexible
    const razonField = facturaFields.find(f => /razon|nombre_fiscal|razon_social|razonSocial|empresa/i.test(f));
    if (razonField && razonVal) { cols.push(razonField); placeholders.push('?'); params.push(razonVal); }

    // Inserta referencia a detalle si aplica
    if (detalleField && detalleId) {
      cols.push(detalleField); placeholders.push('?'); params.push(detalleId);
    }

    // Detecta columnas adicionales potenciales: fecha, número, serie
    const fechaField = facturaFields.find(f => /fecha/i.test(f));
    const numeroField = facturaFields.find(f => /^numero$/i.test(f) || /numero/i.test(f));
    const serieField = facturaFields.find(f => /serie/i.test(f));

    // Si existe un campo "numero", calcula siguiente consecutivo (bloquea con FOR UPDATE)
    if (numeroField) {
      const [maxRows] = await connection.query(`SELECT COALESCE(MAX(\`${numeroField}\`), 0) + 1 AS next_num FROM factura FOR UPDATE`);
      const nextNum = maxRows && maxRows[0] ? maxRows[0].next_num : 1; // Consecutivo siguiente
      cols.push(numeroField); placeholders.push('?'); params.push(nextNum);

      // Si existe serie, asigna una por defecto
      if (serieField) { cols.push(serieField); placeholders.push('?'); params.push('A'); }
    } else if (serieField && !cols.includes(serieField)) {
      // Si no hay numero pero sí serie, rellena serie
      cols.push(serieField); placeholders.push('?'); params.push('A');
    }

    // Si no hay nada que insertar, evita ejecutar query vacía
    if (cols.length === 0) {
      console.log('insertFacturaIfExists: no se detectaron columnas para insertar factura (cols vacías). Omitiendo.');
      return null;
    }

    // Arma la sentencia INSERT final, agregando fecha NOW() si existe columna de fecha
    let insertSql;
    if (fechaField) {
      insertSql = `INSERT INTO \`factura\` (${cols.join(', ')}, ${fechaField}) VALUES (${placeholders.join(', ')}, NOW())`;
    } else {
      insertSql = `INSERT INTO \`factura\` (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`;
    }

    const [insRes] = await connection.query(insertSql, params); // Ejecuta INSERT
    let insertId = insRes && insRes.insertId ? insRes.insertId : null; // Toma insertId si el driver lo devuelve

    // Fallback: si no hubo insertId, intenta recuperar la factura insertada por FK o por cliente/numero
    if (!insertId) {
      if (fkField && fkIdValue) {
        const [rows] = await connection.query(`SELECT * FROM factura WHERE \`${fkField}\` = ? LIMIT 1`, [fkIdValue]);
        if (rows && rows.length) insertId = rows[0].id_factura || rows[0].id || rows[0].factura_id || null;
      }
      if (!insertId && numeroField && facturaFields.includes('id_cliente')) {
        const [rows2] = await connection.query(`SELECT * FROM factura WHERE id_cliente = ? ORDER BY \`${numeroField}\` DESC LIMIT 1`, [id_cliente]);
        if (rows2 && rows2.length) insertId = rows2[0].id_factura || rows2[0].id || rows2[0].factura_id || null;
      }
    }

    // Detecta si existen columnas donde guardar el nombre del PDF/XML
    const pdfField = facturaFields.find(f => /pdf/i.test(f) || /pdf_factura/i.test(f));
    const xmlField = facturaFields.find(f => /xml/i.test(f) || /xml_factura/i.test(f) || /factura_xml/i.test(f) || /xml_factura_nombre/i.test(f));

    // Si se insertó y se obtuvo un ID, se procede a generar archivos y actualizar la DB con el nombre
    if (insertId) {
      // Generación de PDF (si existe columna y pdfkit está disponible)
      if (pdfField) {
        if (!PDFDocument) {
          console.warn('No se generó PDF porque pdfkit no está instalado en el servidor.');
        } else {
          try {
            // Datos mínimos para la impresión del PDF
            const facturaDataForPdf = {
              rfc_emisor: rfc_emisor_val,
              rfc_destinatario: rfc_dest_val,
              razon_social: razonVal,
              total,
              productos: facturaData?.productos || []
            };

            const filename = await generateFacturaPdf(insertId, facturaDataForPdf); // Genera el PDF y obtiene nombre de archivo
            const idFactCol = facturaColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || facturaFields.find(f => /^id_/i.test(f)) || 'id_factura'; // Detecta PK para el WHERE
            await connection.query(`UPDATE factura SET \`${pdfField}\` = ? WHERE \`${idFactCol}\` = ?`, [filename, insertId]); // Guarda nombre del PDF en DB
          } catch (pdfErr) {
            console.warn('insertFacturaIfExists -> fallo generando o guardando PDF:', pdfErr.message); // No interrumpe el flujo por fallas de PDF
          }
        }
      }

      // Generación de XML (siempre que no falle) y actualización opcional si existe columna
      try {
        const facturaDataForXml = {
          rfc_emisor: rfc_emisor_val,
          rfc_destinatario: rfc_dest_val,
          razon_social: razonVal,
          total,
          productos: facturaData?.productos || []
        };

        const xmlFilename = await generateFacturaXml(insertId, facturaDataForXml); // Genera XML y obtiene nombre
        if (xmlField) {
          const idFactCol = facturaColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || facturaFields.find(f => /^id_/i.test(f)) || 'id_factura'; // Detecta PK
          try {
            await connection.query(`UPDATE factura SET \`${xmlField}\` = ? WHERE \`${idFactCol}\` = ?`, [xmlFilename, insertId]); // Guarda nombre del XML en DB
          } catch (upErr) {
            console.warn('insertFacturaIfExists -> xml generado pero fallo actualizando DB con el nombre:', upErr.message); // XML creado pero DB no actualizada
          }
        }
      } catch (xmlErr) {
        console.warn('insertFacturaIfExists -> fallo generando XML:', xmlErr.message); // Falla en generación de XML
      }
    }

    return insertId; // Retorna el ID de factura insertada (o null si no se insertó)
  } catch (err) {
    console.error('insertFacturaIfExists error:', err); // Log del error global
    throw new Error('factura insert error: ' + err.message); // Propaga error con mensaje controlado
  }
}
/* -------------------- Controladores -------------------- */

/**
 * registrarVenta
 */
const registrarVenta = async (req, res) => {
  // Controlador principal para registrar una operación (venta o compra) con soporte a distintos esquemas de BD
  let connection; // Conexión a BD (se libera al final)
  try {
    connection = await pool.getConnection(); // Obtiene conexión del pool (permite transacciones)

    // Detectar tabla cabecera disponible (venta o compra)
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('venta','compra')`
    ); // Revisa si existe tabla 'venta' o 'compra' para decidir la tabla cabecera a usar
    const tableNames = tables.map(r => Object.values(r)[0]); // Normaliza los nombres de tabla devueltos por el query
    const headerTable = tableNames.includes('venta') ? 'venta' : (tableNames.includes('compra') ? 'compra' : null); // Selecciona prioridad: venta, si no compra

    if (!headerTable) {
      connection.release(); // Libera conexión antes de responder
      return res.status(500).json({ exito: false, msg: "No existe tabla 'venta' ni 'compra' en la BD." }); // Respuesta de error si no hay tabla base
    }

    // Obtiene el usuario autenticado desde req (tolerante a distintos formatos de token)
    const rawUser = req.usuario || {}; // Usuario en request (si existe)
    const rawId = rawUser.id_usuario ?? rawUser.id ?? rawUser.sub ?? rawUser.userId ?? null; // Toma el id desde varias posibles llaves
    const id_usuario = rawId ? Number(rawId) : null; // Convierte a número si existe
    if (id_usuario && (!Number.isInteger(id_usuario) || id_usuario <= 0)) {
      connection.release(); // Libera conexión si el token trae id inválido
      return res.status(401).json({ exito: false, msg: "id_usuario inválido en token" }); // Respuesta 401 por token inválido
    }

    // Lee parámetros básicos del body
    const id_cliente = Number(req.body?.id_cliente); // Cliente obligatorio en este flujo
    const productos = Array.isArray(req.body?.productos) ? req.body.productos : []; // Lista de productos (arreglo)
    const facturaData = req.body?.factura ?? null; // Datos opcionales para facturación
    if (!id_cliente || !Number.isInteger(id_cliente) || id_cliente <= 0) {
      connection.release(); // Validación de cliente
      return res.status(400).json({ exito: false, msg: "id_cliente inválido" });
    }
    if (!productos.length) {
      connection.release(); // Validación de lista de productos
      return res.status(400).json({ exito: false, msg: "productos vacíos" });
    }

    // Detecta columnas reales en tablas para soportar distintos esquemas
    const headerColsRows = await getTableColumns(connection, headerTable); // Columnas de tabla cabecera
    const headerFields = headerColsRows.map(c => c.Field); // Nombres de columnas de cabecera
    const detalleColsRows = await getTableColumns(connection, 'detalle_venta').catch(() => []); // Columnas de tabla detalle (si existe)
    const detalleFields = detalleColsRows.map(c => c.Field); // Nombres de columnas de detalle

    if (headerTable === 'venta') {
      // Rama: se trabaja con tabla 'venta' + 'detalle_venta'

      // Detecta columnas mínimas en detalle_venta (por nombre aproximado)
      const colProducto = findField(detalleFields, f => /id_producto/i.test(f)); // Columna id_producto
      const colCantidad = findField(detalleFields, f => /cantidad/i.test(f)); // Columna cantidad
      const colPrecio = findField(detalleFields, f => /precio/i.test(f)); // Columna precio
      const colSubtotal = findField(detalleFields, f => /subtotal/i.test(f)) || null; // Columna subtotal (opcional)

      if (!colProducto || !colCantidad || !colPrecio) {
        connection.release(); // Si faltan columnas mínimas, no se puede registrar detalle
        return res.status(500).json({ exito: false, msg: "detalle_venta no tiene columnas mínimas (id_producto,cantidad,precio)." });
      }

      // Detecta columnas en cabecera venta
      const dateCol = findField(headerFields, f => /fecha/i.test(f)); // Columna fecha (si existe)
      const totalCol = findField(headerFields, f => /total/i.test(f)); // Columna total (si existe)
      const userIdHeaderCol = findField(headerFields, f => /usuario/i.test(f) && /^id_/i.test(f)); // Columna id_usuario (si existe)

      // Prepara columnas/valores a insertar en cabecera
      const headerInsertCols = []; // Columnas para INSERT
      const headerInsertVals = []; // Valores para INSERT

      // Requiere que exista id_cliente en cabecera
      if (!headerFields.includes('id_cliente')) {
        connection.release();
        return res.status(500).json({ exito: false, msg: `La tabla ${headerTable} no tiene columna id_cliente.` });
      }
      headerInsertCols.push('id_cliente'); headerInsertVals.push(id_cliente); // Inserta id_cliente

      // Inserta id_usuario si la columna existe y el usuario está autenticado
      if (userIdHeaderCol && id_usuario) { headerInsertCols.push(userIdHeaderCol); headerInsertVals.push(id_usuario); }

      // Calcula total en servidor a partir de productos recibidos
      const totalVentaCalc = productos.reduce((s, p) => s + (Number(p.cantidad || 0) * Number(p.precio_unitario || 0)), 0); // Total = suma(cantidad * precio)
      if (totalCol) { headerInsertCols.push(totalCol); headerInsertVals.push(totalVentaCalc); } // Inserta total si existe campo

      await connection.beginTransaction(); // Inicia transacción (consistencia entre cabecera, detalle y stock)

      // Construye INSERT de cabecera considerando si existe columna de fecha
      let insertHeaderSql;
      let insertHeaderParams;
      if (dateCol) {
        insertHeaderSql = `INSERT INTO \`${headerTable}\` (${headerInsertCols.join(', ')}, ${dateCol}) VALUES (${headerInsertCols.map(_=>'?').join(', ')}, NOW())`; // Inserta fecha con NOW()
        insertHeaderParams = headerInsertVals.slice(); // Params
      } else {
        insertHeaderSql = `INSERT INTO \`${headerTable}\` (${headerInsertCols.join(', ')}) VALUES (${headerInsertCols.map(_=>'?').join(', ')})`; // Sin fecha
        insertHeaderParams = headerInsertVals.slice();
      }

      const [insertHeaderResult] = await connection.query(insertHeaderSql, insertHeaderParams); // Inserta cabecera
      const id_header = insertHeaderResult.insertId; // ID de cabecera (id_venta)

      let firstDetalleId = null; // Guarda el primer ID de detalle para vínculos opcionales (factura)
      for (const p of productos) {
        // Valida/normaliza datos por producto
        const id_producto = Number(p.id_producto);
        const cantidad = Number(p.cantidad);
        const precio_unitario = Number(p.precio_unitario);

        // Validaciones básicas de integridad
        if (!Number.isInteger(id_producto) || id_producto <= 0) throw new Error(`id_producto inválido: ${p.id_producto}`);
        if (!Number.isFinite(cantidad) || cantidad <= 0) throw new Error(`cantidad inválida para id_producto ${id_producto}`);
        if (!Number.isFinite(precio_unitario) || precio_unitario < 0) throw new Error(`precio_unitario inválido para id_producto ${id_producto}`);

        // Bloquea el producto (FOR UPDATE) para evitar condiciones de carrera en stock
        const [prodRows] = await connection.query('SELECT id_producto, cantidad_disponible, id_proveedor FROM producto WHERE id_producto = ? FOR UPDATE', [id_producto]);
        if (!prodRows || prodRows.length === 0) throw new Error(`Producto no encontrado (id_producto=${id_producto})`);

        const stockActual = Number(prodRows[0].cantidad_disponible || 0); // Stock disponible
        const proveedor_producto = prodRows[0].id_proveedor || null; // Proveedor asociado (si existe)
        if (stockActual < cantidad) throw new Error(`Stock insuficiente para producto ${id_producto} (disponible=${stockActual})`); // Verifica stock

        // Actualiza stock (resta cantidad vendida)
        const nuevoStock = stockActual - cantidad;
        await connection.query('UPDATE producto SET cantidad_disponible = ? WHERE id_producto = ?', [nuevoStock, id_producto]);

        // Inserta en detalle_venta
        const detalleColsToInsert = ['id_venta', colProducto, colCantidad, colPrecio]; // Columnas mínimas (usa id_venta fijo)
        const detalleSql = `INSERT INTO detalle_venta (${detalleColsToInsert.join(', ')}${colSubtotal ? ', ' + colSubtotal : ''}) VALUES (${detalleColsToInsert.map(_=>'?').join(', ')})${colSubtotal ? ', ?' : ''}`; // Construye SQL con subtotal si existe
        const subtotal = cantidad * precio_unitario; // Subtotal calculado
        const detalleParams = [id_header, id_producto, cantidad, precio_unitario]; // Parámetros del detalle
        if (colSubtotal) detalleParams.push(subtotal); // Agrega subtotal si existe columna

        const [detalleRes] = await connection.query(detalleSql, detalleParams); // Ejecuta INSERT detalle
        const detalleInsertId = detalleRes && detalleRes.insertId ? detalleRes.insertId : null; // ID del detalle insertado
        if (!firstDetalleId && detalleInsertId) firstDetalleId = detalleInsertId; // Guarda el primer detalle

        // Inserta movimiento de inventario si la tabla y columnas necesarias existen
        try {
          const [mvColsRows] = await connection.query("SHOW COLUMNS FROM `movimiento_inventario`"); // Revisa estructura
          const mvFields = mvColsRows.map(r => r.Field); // Campos existentes
          const mvNeeded = ['id_producto','movimiento_tipo','cantidad','fecha_hora','motivo'].every(c => mvFields.includes(c)); // Columnas requeridas
          if (mvNeeded) {
            const motivo = `Venta id ${id_header}`; // Motivo genérico
            await insertMovimientoInventarioHelper(connection, id_producto, proveedor_producto, id_usuario || null, 'SALIDA', motivo, cantidad); // Registra salida
          }
        } catch (mvErr) {
          console.warn('movimiento_inventario omitido:', mvErr.message); // Si falla, no rompe la venta
        }
      }

      // Inserta factura si aplica (según existencia de tabla y datos)
      let id_factura_insertada = null;
      try {
        id_factura_insertada = await insertFacturaIfExists(
          connection, // Conexión transaccional
          id_header,  // FK hacia venta
          id_cliente, // Cliente
          id_usuario, // Usuario
          totalVentaCalc, // Total
          { ...facturaData, productos }, // Datos de factura + productos para PDF/XML
          firstDetalleId // Referencia opcional a primer detalle
        );
      } catch (factErr) {
        throw factErr; // Si falla la lógica de factura (en DB), aborta la transacción
      }

      await connection.commit(); // Confirma cabecera/detalles/stock/factura

      // Construye metadata opcional de factura (PDF/XML)
      let facturaMeta = {};
      if (id_factura_insertada) {
        try {
          const facturaColsRows = await getTableColumns(connection, 'factura').catch(()=>[]); // Lee columnas de factura
          const facturaFields = facturaColsRows.map(c => c.Field); // Campos disponibles
          const idFactCol = facturaColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(facturaFields, f => /^id_/i.test(f)) || 'id_factura'; // Columna PK
          const pdfField = facturaFields.find(f => /pdf/i.test(f) || /pdf_factura/i.test(f)); // Campo nombre PDF
          const xmlField = facturaFields.find(f => /xml/i.test(f) || /xml_factura/i.test(f) || /factura_xml/i.test(f) || /xml_factura_nombre/i.test(f)); // Campo nombre XML

          // Recupera la factura insertada para obtener nombres de archivos
          const [rowsFact] = await connection.query(`SELECT * FROM factura WHERE \`${idFactCol}\` = ? LIMIT 1`, [id_factura_insertada]);
          if (rowsFact && rowsFact.length) {
            const facturaRow = rowsFact[0];
            if (pdfField && facturaRow[pdfField]) facturaMeta.pdf_factura = facturaRow[pdfField]; // Adjunta nombre PDF
            if (xmlField && facturaRow[xmlField]) {
              facturaMeta.xml_factura = facturaRow[xmlField]; // Adjunta nombre XML
              const xmlPath = path.join(FACTURAS_DIR, facturaRow[xmlField]); // Ruta del XML en disco
              const xmlDataUri = await fileToDataUriBase64(xmlPath).catch(()=>null); // Convierte a base64 (opcional)
              if (xmlDataUri) facturaMeta.xml_base64 = xmlDataUri; // Adjunta base64 si se pudo leer
            }
          }
        } catch (metaErr) {
          console.warn('registrarVenta -> no se pudo recuperar metadata de factura:', metaErr && metaErr.message ? metaErr.message : metaErr); // No rompe respuesta
        }
      }

      // Respuesta final de la venta registrada
      const responseBody = { exito: true, msg: 'Venta registrada', id_venta: id_header, id_factura: id_factura_insertada, total: totalVentaCalc, ...facturaMeta };
      return res.status(201).json(responseBody); // 201 Created
    } // end venta branch

    // Branch compra (falls back to handling if headerTable === 'compra')
    // Rama alternativa: si no existe venta, usa tabla 'compra' como cabecera
    const compraColsRows = await getTableColumns(connection, 'compra'); // Lee columnas de compra
    const compraFields = compraColsRows.map(c => c.Field); // Campos compra
    const hasIdCliente = compraFields.includes('id_cliente'); // Verifica id_cliente requerido
    const compraProductoField = findField(compraFields, f => /id_producto/i.test(f)); // Campo id_producto
    const compraCantidadField = findField(compraFields, f => /cantidad/i.test(f)); // Campo cantidad (opcional)
    const compraDateField = findField(compraFields, f => /fecha/i.test(f)); // Campo fecha (opcional)

    if (!hasIdCliente || !compraProductoField) {
      connection.release();
      return res.status(500).json({ exito: false, msg: "La tabla 'compra' no tiene columnas requeridas (id_cliente,id_producto)." });
    }

    await connection.beginTransaction(); // Inicia transacción para compras
    const inserted = []; // Acumulador de referencias insertadas/actualizadas
    const totalVentaCalc = productos.reduce((s, p) => s + (Number(p.cantidad || 0) * Number(p.precio_unitario || 0)), 0); // Total calculado

    let firstDetalleId = null; // Primer detalle insertado (si aplica)

    for (const p of productos) {
      // Normaliza/valida datos
      const id_producto = Number(p.id_producto);
      const cantidad = Number(p.cantidad || 1);
      const precio_unitario = Number(p.precio_unitario || 0);
      if (!Number.isInteger(id_producto) || id_producto <= 0) throw new Error(`id_producto inválido: ${p.id_producto}`);
      if (!Number.isFinite(cantidad) || cantidad <= 0) throw new Error(`cantidad inválida para id_producto ${id_producto}`);

      // Bloquea producto y valida stock (en esta rama se resta stock igual que en venta, según lógica actual)
      const [prodRows] = await connection.query('SELECT id_producto, cantidad_disponible, id_proveedor FROM producto WHERE id_producto = ? FOR UPDATE', [id_producto]);
      if (!prodRows || prodRows.length === 0) throw new Error(`Producto no encontrado (id_producto=${id_producto})`);
      const stockActual = Number(prodRows[0].cantidad_disponible || 0);
      const proveedor_producto = prodRows[0].id_proveedor || null;
      if (stockActual < cantidad) throw new Error(`Stock insuficiente para producto ${id_producto} (disponible=${stockActual})`);
      const nuevoStock = stockActual - cantidad; // Actualiza stock (según implementación actual)
      await connection.query('UPDATE producto SET cantidad_disponible = ? WHERE id_producto = ?', [nuevoStock, id_producto]);

      // Construye INSERT dinámico a compra
      const cols = []; const placeholders = []; const params = [];
      cols.push('id_cliente'); placeholders.push('?'); params.push(id_cliente); // id_cliente siempre
      cols.push(compraProductoField); placeholders.push('?'); params.push(id_producto); // id_producto
      if (compraCantidadField) { cols.push(compraCantidadField); placeholders.push('?'); params.push(cantidad); } // cantidad si existe

      let insertSql;
      if (compraDateField) {
        insertSql = `INSERT INTO \`compra\` (${cols.join(', ')}, ${compraDateField}) VALUES (${placeholders.join(', ')}, NOW())`; // Inserta fecha NOW
      } else {
        insertSql = `INSERT INTO \`compra\` (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`; // Sin fecha
      }

      // ON DUPLICATE KEY UPDATE: acumula cantidad o actualiza fecha si aplica
      const onDupParts = [];
      if (compraCantidadField) onDupParts.push(`${compraCantidadField} = ${compraCantidadField} + VALUES(${compraCantidadField})`);
      if (compraDateField) onDupParts.push(`${compraDateField} = NOW()`);

      if (onDupParts.length) insertSql += ' ON DUPLICATE KEY UPDATE ' + onDupParts.join(', '); // Aplica upsert

      const [insRes] = await connection.query(insertSql, params); // Ejecuta insert/upsert

      // Determina referencia de la fila afectada (insertId o consulta)
      let referencia = null;
      if (insRes.insertId && insRes.insertId !== 0) {
        referencia = { insertId: insRes.insertId }; // Insert real
      } else {
        const [row] = await connection.query(
          `SELECT * FROM compra WHERE id_cliente = ? AND ${compraProductoField} = ? LIMIT 1`,
          [id_cliente, id_producto]
        ); // Si fue duplicate, busca fila
        referencia = (row && row.length) ? row[0] : null;
      }
      inserted.push(referencia); // Agrega referencia al arreglo de resultado

      // Inserción opcional en detalle_venta (si existe y se detectan columnas)
      try {
        const detalleColsRes = await getTableColumns(connection, 'detalle_venta').catch(()=>[]);
        const detalleFields2 = detalleColsRes.map(r => r.Field);

        const colProductoDet = detalleFields2.find(f => /id_producto/i.test(f)) || null;
        const colCantidadDet = detalleFields2.find(f => /cantidad/i.test(f)) || null;
        const colPrecioDet = detalleFields2.find(f => /precio(_|_)?unidad|precio_unidad|precio/i.test(f)) || detalleFields2.find(f=>/precio/i.test(f)) || null;
        const colSubtotalDet = detalleFields2.find(f => /subtotal/i.test(f)) || null;
        const hasIdCompraInDetalle = detalleFields2.some(f => /id_compra/i.test(f));

        const colsDet = []; const paramsDet = [];
        if (hasIdCompraInDetalle) {
          if (referencia && (referencia.insertId || referencia.id_compra)) {
            const id_compra_val = referencia.insertId ?? referencia.id_compra; // Elige id_compra disponible
            colsDet.push('id_compra'); paramsDet.push(id_compra_val); // Inserta id_compra si existe campo
          }
        }
        if (colProductoDet) { colsDet.push(colProductoDet); paramsDet.push(id_producto); }
        if (colCantidadDet) { colsDet.push(colCantidadDet); paramsDet.push(cantidad); }
        if (colPrecioDet) { colsDet.push(colPrecioDet); paramsDet.push(precio_unitario); }
        if (colSubtotalDet) { colsDet.push(colSubtotalDet); paramsDet.push(Number(cantidad) * Number(precio_unitario)); }

        if (colsDet.length > 0) {
          const detSql = `INSERT INTO detalle_venta (${colsDet.join(', ')}) VALUES (${colsDet.map(_=>'?').join(', ')})`; // Inserta detalle genérico
          const [detInsRes] = await connection.query(detSql, paramsDet);
          const detInsertId = detInsRes && detInsRes.insertId ? detInsRes.insertId : null;
          if (!firstDetalleId && detInsertId) firstDetalleId = detInsertId; // Guarda el primero
        }
      } catch (detErr) {
        console.warn('No se pudo insertar en detalle_venta (omitido):', detErr.message); // Omitible
      }

      // Movimiento inventario opcional
      try {
        const [mvColsRows] = await connection.query("SHOW COLUMNS FROM `movimiento_inventario`");
        const mvFields = mvColsRows.map(r => r.Field);
        const mvNeeded = ['id_producto','movimiento_tipo','cantidad','fecha_hora','motivo'].every(c => mvFields.includes(c));
        if (mvNeeded) {
          const motivo = `Compra id (cliente ${id_cliente})`; // Motivo genérico
          await insertMovimientoInventarioHelper(connection, id_producto, proveedor_producto, id_usuario || null, 'SALIDA', motivo, cantidad); // Movimiento según lógica actual
        }
      } catch (mvErr) {
        console.warn('movimiento_inventario omitido:', mvErr.message);
      }
    } // end for productos

    // Factura opcional para compras (sin FK a venta)
    let id_factura_insertada = null;
    try {
      id_factura_insertada = await insertFacturaIfExists(connection, null, id_cliente, id_usuario, totalVentaCalc, { ...facturaData, productos }, firstDetalleId);
    } catch (factErr) {
      throw factErr; // Aborta la transacción si falla inserción DB de factura
    }

    await connection.commit(); // Confirma compra + opcionales

    // Metadata de factura para respuesta
    let facturaMeta = {};
    if (id_factura_insertada) {
      try {
        const facturaColsRows = await getTableColumns(connection, 'factura').catch(()=>[]);
        const facturaFields = facturaColsRows.map(c => c.Field);
        const idFactCol = facturaColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(facturaFields, f => /^id_/i.test(f)) || 'id_factura';
        const pdfField = facturaFields.find(f => /pdf/i.test(f) || /pdf_factura/i.test(f));
        const xmlField = facturaFields.find(f => /xml/i.test(f) || /xml_factura/i.test(f) || /factura_xml/i.test(f) || /xml_factura_nombre/i.test(f));
        const [rowsFact] = await connection.query(`SELECT * FROM factura WHERE \`${idFactCol}\` = ? LIMIT 1`, [id_factura_insertada]);
        if (rowsFact && rowsFact.length) {
          const facturaRow = rowsFact[0];
          if (pdfField && facturaRow[pdfField]) facturaMeta.pdf_factura = facturaRow[pdfField];
          if (xmlField && facturaRow[xmlField]) {
            facturaMeta.xml_factura = facturaRow[xmlField];
            const xmlPath = path.join(FACTURAS_DIR, facturaRow[xmlField]);
            const xmlDataUri = await fileToDataUriBase64(xmlPath).catch(()=>null);
            if (xmlDataUri) facturaMeta.xml_base64 = xmlDataUri;
          }
        }
      } catch (metaErr) {
        console.warn('registrarVenta(compra) -> no se pudo recuperar metadata de factura:', metaErr && metaErr.message ? metaErr.message : metaErr);
      }
    }

    return res.status(201).json({
      exito:true,
      msg:"Compra registrada en 'compra' (ON DUPLICATE handled)",
      inserted: inserted,
      total: totalVentaCalc,
      id_factura: id_factura_insertada,
      ...facturaMeta
    }); // Respuesta final compra
  } catch (err) {
    // Manejo de error global: rollback si hubo transacción y respuesta con error
    try { if (connection) await connection.rollback(); } catch(e) { console.error('rollback error', e); } // Rollback best-effort
    console.error('registrarVenta -> error:', err); // Log server-side
    if (err && (err.errno === 1452 || err.code === 'ER_NO_REFERENCED_ROW_2')) {
      return res.status(400).json({ exito:false, msg:'Error de integridad referencial (FK)', error: err.message }); // Error de FK
    }
    return res.status(500).json({ exito:false, msg:'Error al registrar venta', error: err.message }); // Error general
  } finally {
    if (connection) connection.release(); // Libera conexión siempre
  }
};

/**
 * generarCompraCajero
 */
const generarCompraCajero = async (req, res) => {
  // Controlador para registrar una “compra” hecha por un usuario (cajero) y opcionalmente generar ticket
  let connection;
  try {
    connection = await pool.getConnection(); // Conexión para transacción

    // Validación de usuario autenticado (cajero)
    const rawUser = req.usuario || {};
    const rawId = rawUser.id_usuario ?? rawUser.id ?? rawUser.sub ?? rawUser.userId ?? null;
    const id_usuario = rawId ? Number(rawId) : null;
    if (!id_usuario || !Number.isInteger(id_usuario) || id_usuario <= 0) {
      connection.release();
      return res.status(401).json({ exito:false, msg:'id_usuario inválido en token (se requiere cajero autenticado)' });
    }

    // Verifica existencia de la tabla compra
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'compra'`
    );
    if (!tables || tables.length === 0) {
      connection.release();
      return res.status(500).json({ exito:false, msg:"No existe tabla 'compra' en la BD." });
    }

    // Lee lista de productos del body
    const productos = Array.isArray(req.body?.productos) ? req.body.productos : [];
    if (!productos.length) {
      connection.release();
      return res.status(400).json({ exito:false, msg:'productos vacíos' });
    }

    const generarTicket = Boolean(req.body?.generar_ticket); // Flag para ticket PDF

    // Detecta columnas existentes en compra para construir INSERT de cabecera
    const compraColsRows = await getTableColumns(connection, 'compra');
    const compraFields = compraColsRows.map(c => c.Field);
    const dateCol = findField(compraFields, f => /fecha/i.test(f)); // Campo fecha
    const totalCol = findField(compraFields, f => /total/i.test(f)); // Campo total
    const proveedorCol = findField(compraFields, f => /id_proveedor/i.test(f)) || findField(compraFields, f => /proveedor/i.test(f)); // Campo proveedor (si existe)
    const clienteCol = findField(compraFields, f => /id_cliente/i.test(f)) || findField(compraFields, f => /cliente/i.test(f)); // Campo cliente (si existe)
    const userIdHeaderCol = findField(compraFields, f => /usuario/i.test(f) && /^id_/i.test(f)); // Campo usuario (si existe)

    // Lee ids opcionales de body
    const bodyProveedor = Number(req.body?.id_proveedor) || null;
    const bodyCliente = Number(req.body?.id_cliente) || null;

    // Calcula total de compra (server-side)
    const totalCompraCalc = productos.reduce((s, p) => s + (Number(p.cantidad || 0) * Number(p.precio_unitario || 0)), 0);

    // Construye columnas/valores de cabecera de compra (tolerante a esquema)
    const headerCols = [];
    const headerVals = [];

    // Selecciona si inserta proveedor o cliente según disponibilidad
    if (proveedorCol && bodyProveedor && Number.isInteger(bodyProveedor) && bodyProveedor > 0) {
      headerCols.push(proveedorCol); headerVals.push(bodyProveedor);
    } else if (clienteCol && bodyCliente && Number.isInteger(bodyCliente) && bodyCliente > 0) {
      headerCols.push(clienteCol); headerVals.push(bodyCliente);
    } else {
      // Fallback: intenta el otro campo si el primero no aplicó
      if (clienteCol && bodyCliente && Number.isInteger(bodyCliente) && bodyCliente > 0) {
        headerCols.push(clienteCol); headerVals.push(bodyCliente);
      } else if (proveedorCol && bodyProveedor && Number.isInteger(bodyProveedor) && bodyProveedor > 0) {
        headerCols.push(proveedorCol); headerVals.push(bodyProveedor);
      }
    }

    // Inserta usuario y total si existen columnas
    if (userIdHeaderCol && id_usuario) { headerCols.push(userIdHeaderCol); headerVals.push(id_usuario); }
    if (totalCol) { headerCols.push(totalCol); headerVals.push(totalCompraCalc); }

    await connection.beginTransaction(); // Transacción (cabecera + detalle + stock + movimientos)

    // Inserta cabecera compra si hay columnas disponibles
    let id_compra = null;
    if (headerCols.length > 0) {
      let insertHeaderSql;
      if (dateCol) {
        insertHeaderSql = `INSERT INTO \`compra\` (${headerCols.join(', ')}, ${dateCol}) VALUES (${headerCols.map(_=>'?').join(', ')}, NOW())`; // Inserta fecha
      } else {
        insertHeaderSql = `INSERT INTO \`compra\` (${headerCols.join(', ')}) VALUES (${headerCols.map(_=>'?').join(', ')})`; // Sin fecha
      }
      const [insHeaderRes] = await connection.query(insertHeaderSql, headerVals); // Ejecuta insert
      id_compra = insHeaderRes && insHeaderRes.insertId ? insHeaderRes.insertId : null; // Obtiene id si existe
    }

    // Detecta columnas de detalle_venta para insertar detalle genérico (si existe)
    const detalleColsRows = await getTableColumns(connection, 'detalle_venta').catch(()=>[]);
    const detalleFields = detalleColsRows.map(c => c.Field);
    const colProductoDet = detalleFields.find(f => /id_producto/i.test(f)) || null;
    const colCantidadDet = detalleFields.find(f => /cantidad/i.test(f)) || null;
    const colPrecioDet = detalleFields.find(f => /precio(_|_)?unidad|precio_unidad|precio/i.test(f)) || detalleFields.find(f=>/precio/i.test(f)) || null;
    const colSubtotalDet = detalleFields.find(f => /subtotal/i.test(f)) || null;
    const hasIdCompraInDetalle = detalleFields.some(f => /id_compra/i.test(f)); // Si detalle soporta relación a compra

    let firstDetalleId = null; // Primer id detalle (si se inserta)
    const insertedDetalles = []; // Resumen de detalles insertados
    const ticketItems = []; // Items para ticket PDF

    for (const p of productos) {
      // Normaliza por producto
      const id_producto = Number(p.id_producto);
      const cantidad = Number(p.cantidad || 1);
      const precio_unitario = Number(p.precio_unitario || 0);

      // Validaciones
      if (!Number.isInteger(id_producto) || id_producto <= 0) throw new Error(`id_producto inválido: ${p.id_producto}`);
      if (!Number.isFinite(cantidad) || cantidad <= 0) throw new Error(`cantidad inválida para id_producto ${id_producto}`);

      // Bloquea producto para modificar stock
      const [prodRows] = await connection.query('SELECT id_producto, cantidad_disponible, id_proveedor, nombre_producto FROM producto WHERE id_producto = ? FOR UPDATE', [id_producto]);
      if (!prodRows || prodRows.length === 0) throw new Error(`Producto no encontrado (id_producto=${id_producto})`);
      const prodRow = prodRows[0];
      const stockActual = Number(prodRow.cantidad_disponible || 0);
      const proveedor_producto = prodRow.id_proveedor || null;

      // Actualiza stock (en esta rama suma cantidad)
      const nuevoStock = stockActual + cantidad;
      await connection.query('UPDATE producto SET cantidad_disponible = ? WHERE id_producto = ?', [nuevoStock, id_producto]);

      // Inserta detalle si hay columnas suficientes
      try {
        if (colProductoDet && colCantidadDet) {
          const colsDet = []; const paramsDet = [];
          if (hasIdCompraInDetalle && id_compra) { colsDet.push('id_compra'); paramsDet.push(id_compra); } // Relación a compra
          if (colProductoDet) { colsDet.push(colProductoDet); paramsDet.push(id_producto); }
          if (colCantidadDet) { colsDet.push(colCantidadDet); paramsDet.push(cantidad); }
          if (colPrecioDet) { colsDet.push(colPrecioDet); paramsDet.push(precio_unitario); }
          if (colSubtotalDet) { colsDet.push(colSubtotalDet); paramsDet.push(Number(cantidad) * Number(precio_unitario)); }

          if (colsDet.length > 0) {
            const detSql = `INSERT INTO detalle_venta (${colsDet.join(', ')}) VALUES (${colsDet.map(_=>'?').join(', ')})`; // Inserta detalle
            const [detInsRes] = await connection.query(detSql, paramsDet);
            const detInsertId = detInsRes && detInsRes.insertId ? detInsRes.insertId : null;
            insertedDetalles.push({ id: detInsertId, producto: id_producto, cantidad }); // Guarda resumen para respuesta
            if (!firstDetalleId && detInsertId) firstDetalleId = detInsertId;
          }
        }
      } catch (detErr) {
        console.warn('generarCompraCajero: no se pudo insertar detalle (omitido):', detErr.message); // Omitible
      }

      // Movimiento inventario opcional
      try {
        const [mvColsRows] = await connection.query("SHOW COLUMNS FROM `movimiento_inventario`");
        const mvFields = mvColsRows.map(r => r.Field);
        const mvNeeded = ['id_producto','movimiento_tipo','cantidad','fecha_hora','motivo'].every(c => mvFields.includes(c));
        if (mvNeeded) {
          const motivo = `Compra por cajero id_usuario ${id_usuario}` + (id_compra ? ` (compra ${id_compra})` : '');
          await insertMovimientoInventarioHelper(connection, id_producto, proveedor_producto || bodyProveedor || null, id_usuario, 'ENTRADA', motivo, cantidad); // Registra entrada
        }
      } catch (mvErr) {
        console.warn('generarCompraCajero: movimiento_inventario omitido:', mvErr.message);
      }

      // Prepara datos para ticket (nombre + cantidad + precio)
      const nombreProd = prodRow.nombre_producto || `prod_${id_producto}`;
      ticketItems.push({ id_producto, nombre: nombreProd, cantidad, precio_unitario });
    }

    await connection.commit(); // Confirma cambios de compra

    // Generación opcional de ticket PDF
    let ticketFilename = null;
    let ticketCreated = false;
    let ticketError = null;
    if (generarTicket) {
      try {
        if (!PDFDocument) {
          ticketCreated = false;
          ticketError = 'pdfkit no instalado en servidor';
        } else {
          const ticketData = { productos: ticketItems, total: totalCompraCalc }; // Datos a imprimir
          ticketFilename = await generateTicketPdfServer(id_compra || 'sinid', ticketData); // Genera el PDF
          ticketCreated = true;
        }
      } catch (tErr) {
        ticketCreated = false;
        ticketError = tErr && tErr.message ? tErr.message : String(tErr);
      }
    }

    // Respuesta del endpoint
    const response = {
      exito: true,
      msg: 'Compra generada por cajero (sin factura)',
      id_compra,
      total: totalCompraCalc,
      detalles_insertados: insertedDetalles,
      generar_ticket: generarTicket,
      ticket_created: ticketCreated
    };

    // Si se creó ticket, agrega nombres/URL de descarga
    if (ticketCreated && ticketFilename) {
      response.ticket_filename = ticketFilename;
      response.ticket_download_url = `${BASE_URL}/api/pi/ventas/facturas/descargar/${encodeURIComponent(ticketFilename)}`;
    } else if (ticketError) {
      response.ticket_error = ticketError; // Incluye error de ticket si ocurrió
    }

    return res.status(201).json(response);
  } catch (err) {
    // Manejo de error + rollback
    try { if (connection) await connection.rollback(); } catch(e) { console.error('rollback error', e); }
    console.error('generarCompraCajero -> error:', err);
    return res.status(500).json({ exito:false, msg:'Error generando compra por cajero', error: err && err.message ? err.message : err });
  } finally {
    if (connection) connection.release(); // Siempre libera conexión
  }
};

/**
 * obtenerVentas
 */
const obtenerVentas = async (req, res) => {
  // Devuelve un listado simple de operaciones (desde venta o compra según disponibilidad)
  let connection;
  try {
    connection = await pool.getConnection(); // Conexión BD

    // Detecta tabla header (venta o compra)
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('venta','compra')`
    );
    const tableNames = tables.map(r => Object.values(r)[0]);
    const headerTable = tableNames.includes('venta') ? 'venta' : (tableNames.includes('compra') ? 'compra' : null);
    if (!headerTable) { connection.release(); return res.status(500).json({ exito:false, msg:"No existe tabla 'venta' ni 'compra'." }); }

    // Detecta columnas para seleccionar id/fecha/total
    const headerColsRows = await getTableColumns(connection, headerTable);
    const headerFields = headerColsRows.map(c => c.Field);
    const idHeaderCol = headerColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(headerFields, f => /^id_/i.test(f)) || 'id'; // ID principal
    const dateCol = findField(headerFields, f => /fecha/i.test(f)) || idHeaderCol; // Columna fecha o fallback
    const totalCol = findField(headerFields, f => /total/i.test(f)) || null; // Total si existe
    const userIdCol = findField(headerFields, f => /usuario/i.test(f) && /^id_/i.test(f)) || null; // Usuario si existe (no siempre se usa)

    // Construye SQL de listado
    const sql = [
      `SELECT h.\`${idHeaderCol}\` AS id, h.\`${dateCol}\` AS fecha`,
      totalCol ? `, h.\`${totalCol}\` AS total` : `, NULL AS total`,
      `FROM \`${headerTable}\` h`,
      `ORDER BY h.\`${dateCol}\` DESC`
    ].join(' ');

    const [rows] = await connection.query(sql); // Ejecuta query
    connection.release();
    return res.json({ exito:true, ventas: rows }); // Respuesta
  } catch (err) {
    if (connection) connection.release();
    console.error('obtenerVentas -> error:', err);
    return res.status(500).json({ exito:false, msg:'Error al obtener ventas', error: err && err.message ? err.message : String(err) });
  }
};

/**
 * buscarVentas
 */
const buscarVentas = async (req, res) => {
  // Busca una operación por id y devuelve cabecera + detalle (si se puede inferir FK)
  let connection;
  try {
    connection = await pool.getConnection();

    // Validación del id recibido por params
    const idParam = Number(req.params.id_venta);
    if (!Number.isInteger(idParam) || idParam <= 0) { connection.release(); return res.status(400).json({ exito:false, msg:'id_venta inválido' }); }

    // Detecta tabla header a consultar
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('venta','compra')`
    );
    const tableNames = tables.map(r => Object.values(r)[0]);
    const headerTable = tableNames.includes('venta') ? 'venta' : (tableNames.includes('compra') ? 'compra' : null);
    if (!headerTable) { connection.release(); return res.status(500).json({ exito:false, msg:'No existe tabla header' }); }

    // Detecta columnas de cabecera para seleccionar información
    const headerColsRows = await getTableColumns(connection, headerTable);
    const headerFields = headerColsRows.map(c => c.Field);
    const idHeaderCol = headerColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(headerFields, f => /^id_/i.test(f)) || 'id';
    const dateCol = findField(headerFields, f => /fecha/i.test(f)) || idHeaderCol;
    const totalCol = findField(headerFields, f => /total/i.test(f)) || null;
    const userIdCol = findField(headerFields, f => /usuario/i.test(f) && /^id_/i.test(f)) || null;

    // Recupera la cabecera por id
    const [ventaRows] = await connection.query(
      `SELECT h.\`${idHeaderCol}\` AS id, h.\`${dateCol}\` AS fecha, ${totalCol ? `h.\`${totalCol}\` AS total,` : 'NULL AS total,'}
              h.* 
       FROM \`${headerTable}\` h
       WHERE h.\`${idHeaderCol}\` = ? LIMIT 1`,
      [idParam]
    );
    if (!ventaRows || ventaRows.length === 0) { connection.release(); return res.status(404).json({ exito:false, msg:'Venta no encontrada' }); }

    // Detecta columnas de detalle para encontrar FK al header
    const detalleColsRows = await getTableColumns(connection, 'detalle_venta').catch(() => []);
    const detalleFields = detalleColsRows.map(c => c.Field);

    // Intenta encontrar campo FK (id_venta o id_compra) en detalle
    let fkHeaderField =
      detalleFields.find(f => /id_venta$/i.test(f)) ||
      detalleFields.find(f => /id_venta/i.test(f)) ||
      detalleFields.find(f => /id_compra$/i.test(f)) ||
      detalleFields.find(f => /id_compra/i.test(f));

    // Fallback si no encontró FK directa
    if (!fkHeaderField) {
      fkHeaderField =
        detalleFields.find(f => /(_venta|_compra)$/i.test(f)) ||
        detalleFields.find(f => /^id_/i.test(f) && !/id_detalle/i.test(f) && !/id_producto/i.test(f));
    }

    // Si no hay FK detectable, devuelve solo cabecera
    if (!fkHeaderField) {
      connection.release();
      return res.json({ exito:true, venta: ventaRows[0], detalle: [] });
    }

    // Detecta columnas de detalle para armar select con join a producto
    const colProducto = findField(detalleFields, f => /id_producto/i.test(f));
    const colCantidad = findField(detalleFields, f => /cantidad/i.test(f));
    const colPrecio = findField(detalleFields, f => /precio/i.test(f));
    const colSubtotal = findField(detalleFields, f => /subtotal/i.test(f)) || null;

    const detalleSelectCols = []; // Columnas a seleccionar
    if (colProducto) detalleSelectCols.push(`dv.\`${colProducto}\` AS id_producto`);
    detalleSelectCols.push(`COALESCE(p.nombre_producto, p.nombre, '') AS nombre_producto`);
    if (colCantidad) detalleSelectCols.push(`dv.\`${colCantidad}\` AS cantidad`);
    if (colPrecio) detalleSelectCols.push(`dv.\`${colPrecio}\` AS precio_unidad`);
    if (colSubtotal) detalleSelectCols.push(`dv.\`${colSubtotal}\` AS subtotal`);
    else if (colCantidad && colPrecio) detalleSelectCols.push(`(dv.\`${colCantidad}\` * dv.\`${colPrecio}\`) AS subtotal`);
    else detalleSelectCols.push(`NULL AS subtotal`);

    let detalleRows = []; // Resultado de detalle
    try {
      // Si hay id_producto, intenta join con producto para obtener nombre
      if (colProducto) {
        const joinSql = `SELECT ${detalleSelectCols.join(', ')} FROM detalle_venta dv LEFT JOIN producto p ON dv.\`${colProducto}\` = p.id_producto WHERE dv.\`${fkHeaderField}\` = ?`;
        const [rows] = await connection.query(joinSql, [idParam]);
        detalleRows = rows || [];
      } else {
        // Sin id_producto, trae detalle directo
        const [rows] = await connection.query(`SELECT * FROM detalle_venta WHERE \`${fkHeaderField}\` = ?`, [idParam]);
        detalleRows = rows || [];
      }
    } catch (detErr) {
      // Fallback: intenta query simple
      try {
        const [rows] = await connection.query(`SELECT * FROM detalle_venta WHERE \`${fkHeaderField}\` = ?`, [idParam]);
        detalleRows = rows || [];
      } catch (err2) {
        detalleRows = []; // Si también falla, devuelve vacío
      }
    }

    connection.release();
    return res.json({ exito:true, venta: ventaRows[0], detalle: detalleRows });
  } catch (err) {
    if (connection) connection.release();
    console.error('buscarVentas -> error:', err);
    return res.status(500).json({ exito:false, msg:'Error al buscar venta', error: err.message });
  }
};

/**
 * productosMasVendidos
 */
const productosMasVendidos = async (req, res) => {
  // Genera un reporte agregado de productos (por cantidad total vendida)
  try {
    const [rows] = await pool.query(
      `SELECT dv.id_producto, COALESCE(p.nombre_producto, p.nombre, CONCAT('prod_', dv.id_producto)) AS nombre_producto, SUM(dv.cantidad) AS total_vendido
       FROM detalle_venta dv
       LEFT JOIN producto p ON dv.id_producto = p.id_producto
       GROUP BY dv.id_producto ORDER BY total_vendido DESC`
    ); // Agrega por id_producto y suma cantidad
    return res.json({ exito:true, reporte: rows }); // Respuesta con reporte
  } catch (err) {
    console.error('productosMasVendidos ->', err);
    return res.status(500).json({ exito:false, msg:'Error en reporte', error: err && err.message ? err.message : String(err) });
  }
};

/**
 * cierreDeCaja
 */
const cierreDeCaja = async (req, res) => {
  // Devuelve un resumen de operaciones por día (cantidad y total) desde la tabla header disponible
  let connection;
  try {
    connection = await pool.getConnection();

    // Detecta tabla header (venta o compra)
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('venta','compra')`
    );
    const tableNames = tables.map(r => Object.values(r)[0]);
    const headerTable = tableNames.includes('venta') ? 'venta' : (tableNames.includes('compra') ? 'compra' : null);
    if (!headerTable) { connection.release(); return res.status(500).json({ exito:false, msg:'No existe tabla header' }); }

    // Detecta columnas de fecha y total
    const headerColsRows = await getTableColumns(connection, headerTable);
    const headerFields = headerColsRows.map(c => c.Field);
    const dateCol = findField(headerFields, f => /fecha/i.test(f)) || headerColsRows[0].Field; // Fecha o fallback a primera columna
    const totalCol = findField(headerFields, f => /total/i.test(f)) || null; // Total o null

    // Query de agrupación por día
    const sql = `SELECT DATE(\`${dateCol}\`) AS fecha, COUNT(*) AS numero_ventas, ${totalCol ? `SUM(\`${totalCol}\`) AS total_vendido` : 'SUM(0) AS total_vendido'} FROM \`${headerTable}\` GROUP BY DATE(\`${dateCol}\`) ORDER BY fecha DESC`;
    const [rows] = await connection.query(sql);
    connection.release();
    return res.json({ exito:true, cierre_caja: rows }); // Respuesta del reporte
  } catch (err) {
    if (connection) connection.release();
    console.error('cierreDeCaja ->', err);
    return res.status(500).json({ exito:false, msg:'Error cierre de caja', error: err.message });
  }
};

/**
 * ventasMensuales
 */
const ventasMensuales = async (req, res) => {
  // Devuelve un resumen mensual (año/mes) de operaciones desde la tabla header disponible
  let connection;
  try {
    connection = await pool.getConnection();

    // Detecta tabla header (venta o compra)
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('venta','compra')`
    );
    const tableNames = tables.map(r => Object.values(r)[0]);
    const headerTable = tableNames.includes('venta') ? 'venta' : (tableNames.includes('compra') ? 'compra' : null);
    if (!headerTable) { connection.release(); return res.status(500).json({ exito:false, msg:'No existe tabla header' }); }

    // Detecta columnas de fecha y total
    const headerColsRows = await getTableColumns(connection, headerTable);
    const headerFields = headerColsRows.map(c => c.Field);
    const dateCol = findField(headerFields, f => /fecha/i.test(f)) || headerColsRows[0].Field;
    const totalCol = findField(headerFields, f => /total/i.test(f)) || null;

    // Query de agrupación por año/mes
    const sql = `SELECT YEAR(\`${dateCol}\`) as anio, MONTH(\`${dateCol}\`) as mes, ${totalCol ? `SUM(\`${totalCol}\`) AS total_vendido` : 'SUM(0) AS total_vendido'} FROM \`${headerTable}\` GROUP BY YEAR(\`${dateCol}\`), MONTH(\`${dateCol}\`) ORDER BY anio, mes`;
    const [rows] = await connection.query(sql);
    connection.release();
    return res.json({ exito:true, ventas_mensuales: rows });
  } catch (err) {
    if (connection) connection.release();
    console.error('ventasMensuales ->', err);
    return res.status(500).json({ exito:false, msg:'Error ventas mensuales', error: err.message });
  }
};

/**
 * obtenerFacturas / buscarFactura
 */
const obtenerFacturas = async (req, res) => {
  // Lista facturas (si existe la tabla) con selección tolerante a distintos nombres de columnas
  let connection;
  try {
    connection = await pool.getConnection();

    // Verifica existencia de tabla factura
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'factura'`
    );
    if (!tables || tables.length === 0) { connection.release(); return res.status(404).json({ exito:false, msg:"No existe tabla 'factura'." }); }

    // Detecta columnas de factura para armar select consistente
    const facturaColsRows = await getTableColumns(connection, 'factura');
    const facturaFields = facturaColsRows.map(c => c.Field);
    const idFactCol = facturaColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(facturaFields, f => /^id_/i.test(f)) || 'id_factura';
    const dateCol = findField(facturaFields, f => /fecha/i.test(f)) || idFactCol;
    const totalCol = findField(facturaFields, f => /total/i.test(f)) || null;
    const clienteCol = findField(facturaFields, f => /id_cliente/i.test(f)) || null;
    const userCol = findField(facturaFields, f => /id_usuario/i.test(f)) || null;

    // Query de listado (incluye alias id/fecha/total y también f.*)
    const sql = `
      SELECT f.\`${idFactCol}\` AS id, f.\`${dateCol}\` AS fecha,
             ${totalCol ? `f.\`${totalCol}\` AS total,` : 'NULL AS total,'}
             ${clienteCol ? `f.\`${clienteCol}\` AS id_cliente,` : 'NULL AS id_cliente,'}
             ${userCol ? `f.\`${userCol}\` AS id_usuario,` : 'NULL AS id_usuario,'}
             f.* 
      FROM factura f
      ORDER BY f.\`${dateCol}\` DESC
    `;
    const [rows] = await connection.query(sql);
    connection.release();
    return res.json({ exito:true, facturas: rows });
  } catch (err) {
    if (connection) connection.release();
    console.error('obtenerFacturas ->', err);
    return res.status(500).json({ exito:false, msg:'Error al obtener facturas', error: err.message });
  }
};

const buscarFactura = async (req, res) => {
  // Busca una factura por id (si existe la tabla) y opcionalmente adjunta el XML en base64
  let connection;
  try {
    connection = await pool.getConnection();

    // Validación básica del parámetro id
    const idParam = req.params.id;
    if (!idParam) { connection.release(); return res.status(400).json({ exito:false, msg:'id inválido' }); }

    // Verifica existencia de tabla factura
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'factura'`
    );
    if (!tables || tables.length === 0) { connection.release(); return res.status(404).json({ exito:false, msg:"No existe tabla 'factura'." }); }

    // Detecta columna PK para buscar
    const facturaColsRows = await getTableColumns(connection, 'factura');
    const facturaFields = facturaColsRows.map(c => c.Field);
    const idFactCol = facturaColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(facturaFields, f => /^id_/i.test(f)) || 'id_factura';

    // Busca la factura
    const [rows] = await connection.query(`SELECT * FROM factura WHERE \`${idFactCol}\` = ? LIMIT 1`, [idParam]);
    connection.release();
    if (!rows || rows.length === 0) return res.status(404).json({ exito:false, msg:'Factura no encontrada' });

    const facturaRow = rows[0]; // Factura encontrada

    // Si existe un campo XML en la tabla, intenta leer el archivo y anexarlo como base64
    const xmlField = facturaFields.find(f => /xml/i.test(f) || /xml_factura/i.test(f) || /factura_xml/i.test(f) || /xml_factura_nombre/i.test(f));
    if (xmlField && facturaRow[xmlField]) {
      const xmlPath = path.join(FACTURAS_DIR, facturaRow[xmlField]); // Ruta al XML
      try {
        const dataUri = await fileToDataUriBase64(xmlPath, 'application/xml'); // Convierte a base64
        if (dataUri) facturaRow.xml_base64 = dataUri; // Adjunta base64 a la respuesta
      } catch (e) {
        console.warn('buscarFactura -> no se pudo leer xml file:', e && e.message ? e.message : e);
      }
    }

    return res.json({ exito:true, factura: facturaRow });
  } catch (err) {
    if (connection) connection.release();
    console.error('buscarFactura ->', err);
    return res.status(500).json({ exito:false, msg:'Error al buscar factura', error: err.message });
  }
};


const generarReporteCierrePdf = async (req, res) => {
  // Genera un reporte por fecha: calcula resumen + productos y opcionalmente crea un PDF
  const fecha = (req.query.fecha || '').toString().slice(0,10); // Fecha esperada YYYY-MM-DD
  if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return res.status(400).json({ exito:false, msg:'Parámetro fecha inválido. Usa YYYY-MM-DD' }); // Validación de formato
  }

  let connection;
  try {
    connection = await pool.getConnection(); // Conexión BD

    // Detectar columnas de detalle_venta
    const detalleColsRows = await getTableColumns(connection, 'detalle_venta').catch(()=>[]);
    if (!detalleColsRows || detalleColsRows.length === 0) {
      connection.release();
      return res.status(500).json({ exito:false, msg:'tabla detalle_venta no existe o no tiene columnas' }); // No se puede generar reporte
    }
    const detalleFields = detalleColsRows.map(c => c.Field); // Campos de detalle

    // Detecta campos relevantes del detalle
    const colIdProd = findField(detalleFields, f => /id_producto/i.test(f)) || null;
    const colCantidad = findField(detalleFields, f => /cantidad/i.test(f)) || null;
    const colSubtotal = findField(detalleFields, f => /subtotal/i.test(f)) || null;
    const colPrecio = findField(detalleFields, f => /precio(_|_)?unidad|precio_unidad/i.test(f))
                   || findField(detalleFields, f => /precio_unidad/i.test(f))
                   || findField(detalleFields, f => /precio/i.test(f))
                   || null;
    const colFechaDetalle = findField(detalleFields, f => /fecha/i.test(f)) || null; // Fecha en detalle si existe
    const fkField = findField(detalleFields, f => /id_venta/i.test(f)) || findField(detalleFields, f => /id_compra/i.test(f)) || null; // FK a cabecera

    // Detectar nombre real del campo en tabla producto para mostrar nombre en el reporte
    const productoColsRows = await getTableColumns(connection, 'producto').catch(()=>[]);
    const productoFields = productoColsRows.map(c => c.Field);
    const productNameField = findField(productoFields, f => /nombre_producto/i.test(f))
                           || findField(productoFields, f => /^nombre$/i.test(f))
                           || findField(productoFields, f => /descripcion/i.test(f))
                           || findField(productoFields, f => /producto_nombre/i.test(f))
                           || null;

    // Detectar headerTable si se necesita para filtrar por fecha cuando detalle no tiene fecha
    const [tables] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('venta','compra')`
    );
    const tableNames = (tables || []).map(r => Object.values(r)[0]);
    const headerTable = tableNames.includes('venta') ? 'venta' : (tableNames.includes('compra') ? 'compra' : null);

    let whereClause = ''; // Fragmento SQL para filtrar por fecha
    let queryParams = []; // Parámetros del filtro

    if (colFechaDetalle) {
      // Caso 1: detalle_venta tiene fecha -> filtra directo
      whereClause = `WHERE DATE(dv.\`${colFechaDetalle}\`) = ?`;
      queryParams = [fecha];
    } else if (fkField && headerTable) {
      // Caso 2: no hay fecha en detalle -> usa JOIN a tabla cabecera y filtra por fecha de cabecera
      const headerColsRows = await getTableColumns(connection, headerTable).catch(()=>[]);
      const headerFields = headerColsRows.map(c => c.Field);
      const idHeaderCol = headerColsRows.find(c => c.Extra && c.Extra.includes('auto_increment'))?.Field || findField(headerFields, f => /^id_/i.test(f)) || null;
      const dateHeaderCol = findField(headerFields, f => /fecha/i.test(f)) || null;
      if (!idHeaderCol || !dateHeaderCol) {
        connection.release();
        return res.status(500).json({ exito:false, msg:`No pude usar fecha de cabecera (${headerTable}) para filtrar: falta id o fecha.` });
      }
      whereClause = `LEFT JOIN \`${headerTable}\` h ON dv.\`${fkField}\` = h.\`${idHeaderCol}\` WHERE DATE(h.\`${dateHeaderCol}\`) = ?`;
      queryParams = [fecha];
    } else {
      // Caso 3: no se puede filtrar por fecha con la estructura disponible
      connection.release();
      return res.status(400).json({ exito:false, msg:'Imposible filtrar por fecha: ni detalle_venta tiene fecha ni existe FK a tabla cabecera.' });
    }

    // Construir select dinámico para nombre del producto
    const prodIdSel = colIdProd ? `dv.\`${colIdProd}\` AS id_producto` : `NULL AS id_producto`; // id_producto si existe

    let nombreSel; // Expresión SQL para nombre
    if (colIdProd && productNameField) {
      nombreSel = `COALESCE(p.\`${productNameField}\`, CONCAT('prod_', dv.\`${colIdProd}\`)) AS nombre`;
    } else if (productNameField) {
      nombreSel = `COALESCE(p.\`${productNameField}\`, 'producto') AS nombre`;
    } else if (colIdProd) {
      nombreSel = `CONCAT('prod_', dv.\`${colIdProd}\`) AS nombre`;
    } else {
      nombreSel = `'producto' AS nombre`;
    }

    // Expresiones de agregación
    const cantidadSel = colCantidad ? `SUM(dv.\`${colCantidad}\`) AS cantidad` : `SUM(0) AS cantidad`;

    let subtotalExpr; // Expresión para subtotal total agregado
    if (colSubtotal) subtotalExpr = `SUM(dv.\`${colSubtotal}\`)`;
    else if (colCantidad && colPrecio) subtotalExpr = `SUM(dv.\`${colCantidad}\` * dv.\`${colPrecio}\`)`;
    else subtotalExpr = `SUM(0)`;

    // Join con producto si hay id_producto para enlazar
    const joinProducto = colIdProd ? `LEFT JOIN producto p ON dv.\`${colIdProd}\` = p.id_producto` : `LEFT JOIN producto p ON 1=0`;
    const groupBy = colIdProd ? `dv.\`${colIdProd}\`` : `'unk'`;

    // Query de productos agregados
    const sqlProducts = `
      SELECT ${prodIdSel}, ${nombreSel}, ${cantidadSel}, ${subtotalExpr} AS subtotal
      FROM detalle_venta dv
      ${joinProducto}
      ${whereClause}
      GROUP BY ${groupBy}
      ORDER BY subtotal DESC
    `;

    const [productsRows] = await connection.query(sqlProducts, queryParams); // Ejecuta query de productos

    // Total vendido (agregado)
    const sqlTotal = `
      SELECT COALESCE(${subtotalExpr}, 0) AS total_vendido
      FROM detalle_venta dv
      ${whereClause}
    `;
    const [totalRows] = await connection.query(sqlTotal, queryParams);
    const total_vendido = (totalRows && totalRows[0]) ? Number(totalRows[0].total_vendido || 0) : 0;

    // Número de operaciones: usa COUNT DISTINCT de la FK (si existe)
    let numero_ventas = 0;
    if (fkField) {
      const sqlCount = `SELECT COUNT(DISTINCT dv.\`${fkField}\`) AS cnt FROM detalle_venta dv ${whereClause}`;
      const [cntRows] = await connection.query(sqlCount, queryParams);
      numero_ventas = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;
    } else if (colFechaDetalle) {
      // Fallback: cuenta filas si sólo hay fecha en detalle
      const [cntRows2] = await connection.query(`SELECT COUNT(*) AS cnt FROM detalle_venta dv WHERE DATE(dv.\`${colFechaDetalle}\`) = ?`, [fecha]);
      numero_ventas = cntRows2 && cntRows2[0] ? Number(cntRows2[0].cnt || 0) : 0;
    } else {
      numero_ventas = 0;
    }

    // Arma datos finales del reporte (resumen + lista)
    const resumen = { fecha, numero_ventas, total_vendido: Number(total_vendido) };
    const productos = (productsRows || []).map(r => ({
      id_producto: r.id_producto,
      nombre: r.nombre,
      cantidad: Number(r.cantidad || 0),
      subtotal: Number(r.subtotal || 0)
    }));

    // Si no hay pdfkit, devuelve JSON para generación en cliente
    if (!PDFDocument) {
      connection.release();
      return res.json({ exito:true, msg:'pdfkit no instalado en servidor. Devuelvo datos JSON para generar PDF en cliente.', resumen, productos });
    }

    // Genera el PDF en servidor
    let filename;
    try {
      filename = await generateCierrePdfFile(fecha, resumen, productos); // Llama helper de PDF
    } catch (pdfErr) {
      connection.release();
      return res.status(500).json({ exito:false, msg:'Error generando PDF', error: pdfErr && pdfErr.message ? pdfErr.message : String(pdfErr) });
    }

    const downloadUrl = `${BASE_URL}/api/pi/ventas/facturas/descargar/${encodeURIComponent(filename)}`; // URL para descargar el PDF
    connection.release();
    return res.json({ exito:true, filename, download_url: downloadUrl, resumen, productos }); // Respuesta final
  } catch (err) {
    if (connection) connection.release();
    console.error('generarReporteCierrePdf ->', err);
    return res.status(500).json({ exito:false, msg:'Error generando reporte cierre', error: err && err.message ? err.message : String(err) });
  }
};

module.exports = {
  registrarVenta,
  generarCompraCajero,
  obtenerVentas,
  buscarVentas,
  productosMasVendidos,
  cierreDeCaja,
  ventasMensuales,
  obtenerFacturas,
  buscarFactura,
  generarReporteCierrePdf
}; // Exporta controladores para usarlos en rutas
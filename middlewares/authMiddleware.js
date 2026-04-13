const jwt = require('jsonwebtoken');

const verificarToken = (req, res, next) => {
  try {
    const authHeader = req.header('Authorization') || req.header('authorization') || '';
    if (!authHeader) {
      console.warn('verificarToken: header Authorization ausente');
      return res.status(401).json({ exito: false, msg: 'Acceso denegado, token requerido' });
    }

    // Acepta "Bearer <token>" o solo el token
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
    if (!token) {
      console.warn('verificarToken: token vacío después de parsear header');
      return res.status(401).json({ exito: false, msg: 'Token inválido o faltante' });
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      console.error('verificarToken: JWT_SECRET no definido en env');
      return res.status(500).json({ exito: false, msg: 'Error de servidor: JWT_SECRET no configurado' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch (err) {
      console.warn('verificarToken: jwt.verify falló ->', err.message);
      return res.status(401).json({ exito: false, msg: 'Token inválido' });
    }
    req.usuario = decoded;
    next();
  } catch (error) {
    console.error('verificarToken: error inesperado ->', error);
    return res.status(500).json({ exito: false, msg: 'Error inesperado en verificación de token' });
  }
};

module.exports = verificarToken;
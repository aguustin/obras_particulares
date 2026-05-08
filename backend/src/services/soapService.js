'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');
const logger = require('../utils/logger');
const env = require('../config/env');

// ─── Formato ─────────────────────────────────────────────────────────────────

/**
 * Convierte el formato interno al que espera el webservice SOAP.
 *
 *   "2025-E1-6761"  →  "2025-006761/E1-GC"
 *   "2024-E-2913"   →  "2024-002913/E-GC"
 *   "2025-E2-150"   →  "2025-000150/E2-GC"
 *
 * @param {string} numero - Formato: AAAA-LETRA[N]-NUM
 * @returns {string} Formato SOAP: AAAA-NNNNNN/LETRA[N]-GC
 * @throws {{ status: 400 }} si el formato no es válido
 */
const parseExpedienteToSoap = (numero) => {
  const match = (numero || '').trim().match(/^(\d{4})-([A-Za-z]\d*)-(\d+)$/);
  if (!match) {
    throw { status: 400, message: `Formato de expediente invalido: "${numero}". Esperado: AAAA-E[N]-NUM` };
  }
  const [, anio, letra, num] = match;
  return `${anio}-${num.padStart(6, '0')}/${letra.toUpperCase()}-GC`;
};

// ─── XML helpers ─────────────────────────────────────────────────────────────

/**
 * Extrae el contenido de texto del primer elemento XML con ese nombre de tag.
 * Soporta atributos en el tag de apertura (ej. xmlns="K2BGesdoc").
 */
const extractXmlTag = (xml, tag) => {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = xml.match(re);
  return match ? match[1].trim() : null;
};

/**
 * Extrae el número de padrón del campo Asunto.
 * Ejemplo: "S/PERMISO OBRA NUEVA PM 804604.-"  →  "804604"
 * Retorna null si no encuentra el patrón "PM <dígitos>".
 */
const extractPadronFromAsunto = (asunto) => {
  if (!asunto) return null;
  const match = asunto.match(/\bPM\s+(\d+)/i);
  return match ? match[1] : null;
};

// ─── HTTP ────────────────────────────────────────────────────────────────────

/** POST HTTP/HTTPS sin dependencias externas. Retorna { statusCode, body }. */
const httpPost = (urlStr, headers, bodyStr) =>
  new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const bodyBuf = Buffer.from(bodyStr, 'utf8');
    const timeoutMs = env.SOAP_TIMEOUT_MS || 8000;

    const req = transport.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + (parsed.search || ''),
        method: 'POST',
        headers: { ...headers, 'Content-Length': bodyBuf.length },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString('utf8') })
        );
      }
    );

    req.on('timeout', () => req.destroy(new Error(`SOAP timeout despues de ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end(bodyBuf);
  });

// ─── SOAP envelope ────────────────────────────────────────────────────────────

const buildEnvelope = (expedCodigo) =>
  `<?xml version="1.0" encoding="utf-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:k2b="K2BGesdoc">
  <soapenv:Header/>
  <soapenv:Body>
    <k2b:WS_EXP_ExpedienteGetCaratula.Execute>
      <k2b:Usuariocodigo>${env.SOAP_USUARIO || 'GUILLEF'}</k2b:Usuariocodigo>
      <k2b:Token>${env.SOAP_TOKEN || ''}</k2b:Token>
      <k2b:Dirip></k2b:Dirip>
      <k2b:Aplicacion></k2b:Aplicacion>
      <k2b:Expedcodigo>${expedCodigo}</k2b:Expedcodigo>
      <k2b:Expedid>0</k2b:Expedid>
    </k2b:WS_EXP_ExpedienteGetCaratula.Execute>
  </soapenv:Body>
</soapenv:Envelope>`;

// ─── API pública ──────────────────────────────────────────────────────────────

/**
 * Consulta la carátula de un expediente en el webservice municipal.
 *
 * @param {string} numeroInput - Formato interno: "2025-E1-6761"
 * @returns {{ numero, asunto, estado, padron } | null}
 *   - null si el expediente no existe en el sistema municipal
 *   - padron es el número extraído del Asunto (puede ser null si no tiene patrón PM)
 * @throws {{ status: 400 }} formato inválido
 * @throws {{ status: 503 }} webservice inaccesible
 * @throws {{ status: 502 }} SOAP fault
 */
const getCaratula = async (numeroInput) => {
  // eslint-disable-next-line no-console
  console.log(`\n>>> [SOAP] getCaratula llamado con: "${numeroInput}"\n`);

  const endpoint = env.SOAP_ENDPOINT;
  if (!endpoint) {
    logger.warn('[SOAP] SOAP_ENDPOINT no configurado — omitiendo consulta al webservice');
    return null;
  }

  // Lanza { status: 400 } si el formato es inválido — el caller decide cómo manejarlo
  const expedCodigoSoap = parseExpedienteToSoap(numeroInput);
  const envelope = buildEnvelope(expedCodigoSoap);

  logger.info(`[SOAP] GET caratula: ${numeroInput} → ${expedCodigoSoap}`);

  let response;
  try {
    response = await httpPost(
      endpoint,
      {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: '"K2BGesdocaction/AWS_EXP_EXPEDIENTEGETCARATULA.Execute"',
      },
      envelope
    );
  } catch (err) {
    logger.warn(`[SOAP] Error de conexion: ${err.message}`);
    throw { status: 503, message: 'El servicio municipal no esta disponible en este momento' };
  }

  const xml = response.body;

  // SOAP Fault
  if (xml.includes('<faultcode>') || /<[^>]*:Fault\b/i.test(xml)) {
    logger.warn(`[SOAP] SOAP Fault para ${expedCodigoSoap}: ${xml.slice(0, 400)}`);
    throw { status: 502, message: 'Error en el servicio municipal' };
  }

  // Error code devuelto por el webservice (0 = ok, otro = no encontrado o error)
  const errorCode = extractXmlTag(xml, 'Error');
  if (errorCode !== '0') {
    logger.info(`[SOAP] Expediente no encontrado en sistema municipal (Error=${errorCode}): ${expedCodigoSoap}`);
    return null;
  }

  const numero  = extractXmlTag(xml, 'Numero');
  const asunto  = extractXmlTag(xml, 'Asunto');
  const estado  = extractXmlTag(xml, 'Estado');
  const padron  = extractPadronFromAsunto(asunto);

  logger.info(`[SOAP] Respuesta OK — numero=${numero} estado=${estado} padron=${padron} asunto="${asunto}"`);

  return { numero, asunto, estado, padron };
};

module.exports = { parseExpedienteToSoap, extractPadronFromAsunto, getCaratula };

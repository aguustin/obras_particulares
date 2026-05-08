'use strict';

/**
 * Script de diagnóstico para la integración SOAP.
 * Ejecutar desde la carpeta backend/:
 *   node src/scripts/testSoap.js
 */

const http = require('http');
const { URL } = require('url');

const NUMERO_TEST    = process.argv[2] || '2025-E1-6761';
const ENDPOINT       = 'http://farogesdoc.godoycruz.gob.ar/k2bgesdoc/servlet/com.k2bgesdoc.aws_exp_expedientegetcaratula';
const SOAP_ACTION    = '"K2BGesdocaction/AWS_EXP_EXPEDIENTEGETCARATULA.Execute"';
const USUARIO        = 'GUILLEF';
const TIMEOUT_MS     = 10000;

// ─── paso 1: parseo ───────────────────────────────────────────────────────────
const parseExpediente = (numero) => {
  const match = numero.trim().match(/^(\d{4})-([A-Za-z]\d*)-(\d+)$/);
  if (!match) throw new Error(`Formato invalido: "${numero}"`);
  const [, anio, letra, num] = match;
  return `${anio}-${num.padStart(6, '0')}/${letra.toUpperCase()}-GC`;
};

const extractTag = (xml, tag) => {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : null;
};

const extractPadron = (asunto) => {
  const m = (asunto || '').match(/\bPM\s+(\d+)/i);
  return m ? m[1] : null;
};

// ─── paso 2: HTTP POST raw ────────────────────────────────────────────────────
const httpPost = (urlStr, headers, bodyStr) =>
  new Promise((resolve, reject) => {
    const parsed  = new URL(urlStr);
    const bodyBuf = Buffer.from(bodyStr, 'utf8');

    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: parsed.pathname,
        method: 'POST',
        headers: { ...headers, 'Content-Length': bodyBuf.length },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );

    req.on('timeout', () => req.destroy(new Error(`Timeout de ${TIMEOUT_MS}ms`)));
    req.on('error', reject);
    req.end(bodyBuf);
  });

// ─── main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log('='.repeat(60));
  console.log('DIAGNÓSTICO SOAP — WEBSERVICE MUNICIPAL');
  console.log('='.repeat(60));

  // 1. Parse
  let soapCodigo;
  try {
    soapCodigo = parseExpediente(NUMERO_TEST);
    console.log(`\n[1/4] PARSEO`);
    console.log(`  Entrada : ${NUMERO_TEST}`);
    console.log(`  SOAP    : ${soapCodigo}`);
  } catch (e) {
    console.error(`\n[1/4] PARSEO FALLIDO: ${e.message}`);
    process.exit(1);
  }

  // 2. Envelope
  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:k2b="K2BGesdoc">
  <soapenv:Header/>
  <soapenv:Body>
    <k2b:WS_EXP_ExpedienteGetCaratula.Execute>
      <k2b:Usuariocodigo>${USUARIO}</k2b:Usuariocodigo>
      <k2b:Token></k2b:Token>
      <k2b:Dirip></k2b:Dirip>
      <k2b:Aplicacion></k2b:Aplicacion>
      <k2b:Expedcodigo>${soapCodigo}</k2b:Expedcodigo>
      <k2b:Expedid>0</k2b:Expedid>
    </k2b:WS_EXP_ExpedienteGetCaratula.Execute>
  </soapenv:Body>
</soapenv:Envelope>`;

  console.log(`\n[2/4] ENVELOPE`);
  console.log(envelope);

  // 3. HTTP call
  console.log(`\n[3/4] HTTP POST → ${ENDPOINT}`);
  let response;
  try {
    response = await httpPost(
      ENDPOINT,
      {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: SOAP_ACTION,
      },
      envelope
    );
    console.log(`  HTTP status : ${response.statusCode}`);
    console.log(`  Content-Type: ${response.headers['content-type'] || '(no header)'}`);
    console.log(`\n  BODY COMPLETO:`);
    console.log(response.body);
  } catch (e) {
    console.error(`\n[3/4] HTTP FALLIDO`);
    console.error(`  Código  : ${e.code || '(sin código)'}`);
    console.error(`  Mensaje : ${e.message}`);
    if (e.code === 'ENOTFOUND') {
      console.error(`\n  >> No se puede resolver el DNS: ${new URL(ENDPOINT).hostname}`);
      console.error(`  >> Verificá que este equipo tenga acceso a la red municipal.`);
    } else if (e.code === 'ECONNREFUSED') {
      console.error(`\n  >> Conexión rechazada. El servidor está caído o el puerto está cerrado.`);
    } else if (e.message.includes('Timeout')) {
      console.error(`\n  >> El servidor no respondió en ${TIMEOUT_MS}ms.`);
    }
    process.exit(1);
  }

  // 4. Parse response
  console.log(`\n[4/4] PARSING RESPUESTA`);
  const xml = response.body;

  const errorCode = extractTag(xml, 'Error');
  const numero    = extractTag(xml, 'Numero');
  const asunto    = extractTag(xml, 'Asunto');
  const estado    = extractTag(xml, 'Estado');
  const padron    = extractPadron(asunto);

  console.log(`  <Error>  : ${errorCode}`);
  console.log(`  <Numero> : ${numero}`);
  console.log(`  <Estado> : ${estado}`);
  console.log(`  <Asunto> : ${asunto}`);
  console.log(`  Padron   : ${padron}`);

  if (errorCode === '0' && padron) {
    console.log(`\n>> OK: Padron ${padron} obtenido correctamente.`);
  } else if (errorCode === '0' && !padron) {
    console.log(`\n>> ATENCION: El webservice respondio OK pero el Asunto no contiene "PM <numero>".`);
    console.log(`   Asunto recibido: "${asunto}"`);
    console.log(`   Revisá el patron extractPadronFromAsunto() en soapService.js.`);
  } else {
    console.log(`\n>> Expediente no encontrado en el sistema municipal (Error=${errorCode}).`);
  }

  console.log('\n' + '='.repeat(60));
})();

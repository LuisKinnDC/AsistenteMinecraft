'use strict';

/**
 * Luna AI - Cerebro central
 * -------------------------
 *  - Servidor WebSocket (ESP-32S, sentidos.py, voice_orb.py, tiktok_luna.py)
 *  - Enrutador híbrido Groq / Gemini / Gemma con fallback automático
 *  - Jugadora autónoma de Minecraft (Mineflayer)
 *  - Memoria persistente en memoria_luna.db (SQLite)
 *  - Carácter, ánimo y forma de hablar: alma.js
 *  - Órdenes que se entienden sin IA: entender.js
 *  - Portales, Nether, dragón, islas del End y élitros: aventura.js
 *
 * Uso:  pnpm start [puerto_lan]
 */

const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const collectBlock = require('mineflayer-collectblock').plugin;
const armorManager = require('mineflayer-armor-manager');
const { loader: autoEat } = require('mineflayer-auto-eat');
const { Vec3 } = require('vec3');
const WebSocket = require('ws');
const { DatabaseSync } = require('node:sqlite');
const dgram = require('node:dgram');
const os = require('node:os');
const { execFile } = require('node:child_process');
const crearAlma = require('./alma');
const lengua = require('./entender');
const crearAventura = require('./aventura');

// ============================================================================
// 1. CONFIGURACIÓN (se edita en el archivo .env de la raíz del proyecto)
// ============================================================================
const ARCHIVO_ENV = path.join(__dirname, '..', '.env');
if (fs.existsSync(ARCHIVO_ENV)) process.loadEnvFile(ARCHIVO_ENV);

// Cada persona elige en el panel cómo se llama su asistente y si es chica o chico.
// Cambia en vivo si se renombra desde el panel (Identidad y memoria).
let NOMBRE = (process.env.ASISTENTE_NOMBRE || 'Luna').trim().slice(0, 24) || 'Luna';
// Quién hizo el programa (fijo). El "creador" de cada asistente es quien lo usa y se edita en el panel.
const AUTOR_SISTEMA = 'LuisKinnDC';
const ES_CHICO = (process.env.ASISTENTE_GENERO || '').toLowerCase() === 'chico';
/** Elige la palabra según el género del asistente: g('cansada', 'cansado'). */
const g = (femenino, masculino) => (ES_CHICO ? masculino : femenino);
/** Nick válido de Minecraft a partir del nombre (3-16 letras, números o _). */
const nickDe = (texto) => {
  const base = texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  return base.length >= 3 ? base : (base + '_AI').slice(0, 16);
};

// MC_SERVIDOR: "play.ejemplo.com" o "1.2.3.4:25570". Vacío = el mundo LAN de este PC (puerto autodetectado).
const SERVIDOR = (() => {
  const texto = (process.env.MC_SERVIDOR || process.env.MC_HOST || '').trim();
  if (!texto || ['localhost', '127.0.0.1', '::1'].includes(texto)) return null;
  const m = /^(.+?)(?::(\d+))?$/.exec(texto);
  return { host: m[1], puerto: m[2] ? Number(m[2]) : null };
})();

const CONFIG = {
  mcHost: SERVIDOR?.host || 'localhost',
  // "microsoft" = cuenta de Minecraft comprada (servidores premium); "offline" = solo un nombre (LAN y no premium).
  mcCuenta: (process.env.MC_CUENTA || '').toLowerCase() === 'microsoft' ? 'microsoft' : 'offline',
  // publico = chat normal | susurro = solo por /msg a su dueño | silencio = solo voz y orbe
  modoChat: ['publico', 'susurro', 'silencio'].includes(process.env.MC_CHAT) ? process.env.MC_CHAT : 'publico',
  mcPuertoForzado: Number(process.argv[2]) || null, // pnpm start 12345
  mcPuerto: Number(process.env.MC_PUERTO) || 25565,
  mcVersion: process.env.MC_VERSION || false, // false = autodetectar
  jugador: process.env.MC_JUGADOR || '',
  nombreBot: process.env.MC_BOT || nickDe(NOMBRE),
  wsPuerto: Number(process.env.WS_PUERTO || 8080),
  geminiKey: process.env.GEMINI_API_KEY || '',
  geminiKey2: process.env.GEMINI_API_KEY_2 || '', // segunda cuenta de Google: su propia cuota, se usa al agotarse la primera
  groqKey: process.env.GROQ_API_KEY || '',
  groqKey2: process.env.GROQ_API_KEY_2 || '', // segunda cuenta: su propia cuota, se usa al agotarse la primera
  groqUrl: process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions',
  geminiUrl: process.env.GEMINI_URL || undefined,
  archivoMemoria: process.env.LUNA_MEMORIA || path.join(__dirname, 'memoria_luna.json')
};

// Medido el 9-dic-2026 (4 rondas): Groq responde en 0,4-0,7 s siempre; gemini-3.8-flash no respondió nunca en 30 s,
// gemini-3.5-flash-lite tarda ~7 s y a veces está saturado, y Gemma tarda 16-28 s. Por eso Groq va primero.
// En Groq cada modelo tiene su propia cuota (1000 peticiones/día y 8000 tokens/min en el plan gratuito):
// el de 120b se reserva para las acciones y el de 20b para la conversación.
const MODELO_GROQ = process.env.LUNA_MODELO_GROQ || 'openai/gpt-oss-20b';
const MODELO_GROQ_ACCIONES = process.env.LUNA_MODELO_GROQ_ACCIONES || 'openai/gpt-oss-120b';
// Re-medido el 9-dic-2026: 3.8/3.7-flash agotan la cuota gratis (429) y 3.5-flash(-lite) tarda 6-17 s;
// gemini-3.1-flash-lite respondió 3 de 3 en 0,7-9 s. Sin ajuste de razonamiento: con él se queda colgado.
const MODELO_GEMINI = process.env.LUNA_MODELO_GEMINI || 'gemini-3.1-flash-lite';
const MODELO_GEMMA = process.env.LUNA_MODELO_GEMMA || 'gemma-4-31b-it';
// Qwen: tercer modelo de Groq con cuota propia. Respondió en ~0,7 s con el razonamiento desactivado.
const MODELO_QWEN = process.env.LUNA_MODELO_QWEN || 'qwen/qwen3.8-27b';

const INICIATIVA_MS = 90_000; // silencio antes de comentar algo por su cuenta
const RADIO_COMBATE = 8;
const MAX_POR_ORDEN = 64;

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const elegir = (lista) => lista[Math.floor(Math.random() * lista.length)];
const normalizar = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

const alma = crearAlma({ g });
const { animo } = alma;

/** "LuisKinnDC" -> "Luis": así lo llama y lo lee la voz, no el nick entero. */
const nombreDeNick = (nick) => (/^[A-ZÁÉÍÓÚ][a-záéíóú]{2,}(?=[A-Z0-9_]|$)/.exec(nick)?.[0] || nick.replace(/_+/g, ' ').trim() || 'el jugador');
const JUGADOR = (process.env.MC_JUGADOR_NOMBRE || '').trim() || nombreDeNick(CONFIG.jugador);

// ============================================================================
// 2. MEMORIA PERSISTENTE
// ============================================================================
const memoria = {
  lugares: {},
  historial: [],
  bitacora: [],
  estaciones: { crafting_table: [], furnace: [] },
  hechos: [], // datos duraderos: cosas del jugador y del mundo
  resumenes: [], // resumen de cada sesión de juego
  avistamientos: {} // último sitio donde vio cada tipo de animal
};

// La memoria vive en SQLite (memoria_luna.db): guarda TODO sin límite y permite buscar recuerdos por palabras.
// En `memoria` solo se mantiene lo reciente, que es lo que se usa a cada momento.
const ARCHIVO_DB = `${CONFIG.archivoMemoria.replace(/\.json$/i, '')}.db`;
let db = null;

// Hora local (con toISOString las charlas de la noche quedaban apuntadas al día siguiente).
const ahoraTexto = () => new Date().toLocaleString('sv-SE').slice(0, 16);

function abrirBaseDatos() {
  db = new DatabaseSync(ARCHIVO_DB);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS charla (id INTEGER PRIMARY KEY, fecha TEXT, rol TEXT, texto TEXT);
    CREATE TABLE IF NOT EXISTS bitacora (id INTEGER PRIMARY KEY, fecha TEXT, texto TEXT);
    CREATE TABLE IF NOT EXISTS hechos (id INTEGER PRIMARY KEY, fecha TEXT, texto TEXT, clave TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS resumenes (id INTEGER PRIMARY KEY, fecha TEXT, texto TEXT);
    CREATE TABLE IF NOT EXISTS lugares (nombre TEXT PRIMARY KEY, x INTEGER, y INTEGER, z INTEGER);
    CREATE TABLE IF NOT EXISTS estaciones (tipo TEXT, x INTEGER, y INTEGER, z INTEGER, PRIMARY KEY (tipo, x, y, z));
    CREATE TABLE IF NOT EXISTS avistamientos (tipo TEXT PRIMARY KEY, x INTEGER, y INTEGER, z INTEGER, hora INTEGER);
    CREATE TABLE IF NOT EXISTS identidad (clave TEXT PRIMARY KEY, valor TEXT);
    CREATE TABLE IF NOT EXISTS estado (clave TEXT PRIMARY KEY, valor TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS recuerdos USING fts5(tipo UNINDEXED, fecha UNINDEXED, texto, tokenize = 'unicode61 remove_diacritics 2');
  `);
}

function indexarRecuerdo(tipo, fecha, texto) {
  db?.prepare('INSERT INTO recuerdos (tipo, fecha, texto) VALUES (?, ?, ?)').run(tipo, fecha, texto);
}

/** Pequeños datos que sobreviven entre sesiones: la confianza con el jugador y cuándo jugaron por última vez. */
const guardarEstado = (clave, valor) => db?.prepare('INSERT OR REPLACE INTO estado (clave, valor) VALUES (?, ?)').run(clave, String(valor));
const leerEstado = (clave) => db?.prepare('SELECT valor FROM estado WHERE clave = ?').get(clave)?.valor;
let ultimaVez = 0; // cuándo hablaron por última vez (antes de esta sesión)

function cargarMemoria() {
  try {
    abrirBaseDatos();
  } catch (err) {
    db = null;
    console.error(`[Memoria] No pude abrir ${ARCHIVO_DB} (${err.message}). Esta sesión no se guardará.`);
    return;
  }
  for (const l of db.prepare('SELECT * FROM lugares').all()) memoria.lugares[l.nombre] = { x: l.x, y: l.y, z: l.z };
  for (const [k, d] of Object.entries(leerJson(leerEstado('dimensiones') || '{}') || {})) if (memoria.lugares[k]) memoria.lugares[k].dim = d;
  for (const e of db.prepare('SELECT * FROM estaciones').all()) memoria.estaciones[e.tipo]?.push({ x: e.x, y: e.y, z: e.z });
  for (const a of db.prepare('SELECT * FROM avistamientos').all()) memoria.avistamientos[a.tipo] = { x: a.x, y: a.y, z: a.z, hora: a.hora };
  memoria.historial = db.prepare('SELECT rol, texto FROM charla ORDER BY id DESC LIMIT 20').all().reverse().map((c) => ({ rol: c.rol, texto: c.texto }));
  memoria.bitacora = db.prepare('SELECT texto FROM bitacora ORDER BY id DESC LIMIT 30').all().reverse().map((b) => b.texto);
  memoria.hechos = db.prepare('SELECT fecha, texto FROM hechos ORDER BY id DESC LIMIT 40').all().reverse().map((h) => ({ fecha: h.fecha, texto: h.texto }));
  memoria.resumenes = db.prepare('SELECT fecha, texto FROM resumenes ORDER BY id DESC LIMIT 10').all().reverse().map((r) => ({ fecha: r.fecha, texto: r.texto }));
  cargarIdentidad();
  animo.confianza = Number(leerEstado('confianza')) || 0;
  ultimaVez = Number(leerEstado('ultima_vez')) || 0;
  const total = db.prepare('SELECT (SELECT COUNT(*) FROM charla) AS c, (SELECT COUNT(*) FROM hechos) AS h, (SELECT COUNT(*) FROM resumenes) AS r').get();
  console.log(`[Memoria] ${Object.keys(memoria.lugares).length} lugares, ${total.c} mensajes, ${total.h} datos y ${total.r} resúmenes guardados.`);
}

/** Recorta lo reciente y guarda lugares, mesas, hornos y avistamientos (tablas pequeñas: se reescriben enteras). */
function guardarMemoria() {
  memoria.historial = memoria.historial.slice(-20);
  memoria.bitacora = memoria.bitacora.slice(-30);
  memoria.hechos = memoria.hechos.slice(-40);
  memoria.resumenes = memoria.resumenes.slice(-10);
  if (!db) return;
  try {
    db.exec('BEGIN');
    db.exec('DELETE FROM lugares; DELETE FROM estaciones; DELETE FROM avistamientos;');
    for (const [nombre, l] of Object.entries(memoria.lugares)) db.prepare('INSERT INTO lugares VALUES (?, ?, ?, ?)').run(nombre, l.x, l.y, l.z);
    for (const [tipo, lista] of Object.entries(memoria.estaciones)) {
      for (const e of lista.filter((x) => !x.dim)) db.prepare('INSERT OR IGNORE INTO estaciones VALUES (?, ?, ?, ?)').run(tipo, e.x, e.y, e.z);
    }
    for (const [tipo, a] of Object.entries(memoria.avistamientos)) db.prepare('INSERT INTO avistamientos VALUES (?, ?, ?, ?, ?)').run(tipo, a.x, a.y, a.z, a.hora || 0);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('[Memoria] No se pudo guardar:', err.message);
  }
}

let ultimaActividadCharla = 0;
let mensajesSesion = 0;
function recordarCharla(rol, texto) {
  ultimaActividadCharla = Date.now();
  mensajesSesion++;
  memoria.historial.push({ rol, texto });
  memoria.historial = memoria.historial.slice(-20);
  const fecha = ahoraTexto();
  db?.prepare('INSERT INTO charla (fecha, rol, texto) VALUES (?, ?, ?)').run(fecha, rol, texto);
  indexarRecuerdo('charla', fecha, `${rol}: ${texto}`);
}

function registrarAccion(texto) {
  const hora = new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hour12: false });
  const linea = `[${hora}] ${texto}`;
  memoria.bitacora.push(linea);
  memoria.bitacora = memoria.bitacora.slice(-30);
  const fecha = ahoraTexto();
  db?.prepare('INSERT INTO bitacora (fecha, texto) VALUES (?, ?)').run(fecha, linea);
  indexarRecuerdo('accion', fecha, texto);
}

function guardarResumen(texto) {
  const fecha = ahoraTexto();
  memoria.resumenes.push({ fecha, texto });
  memoria.resumenes = memoria.resumenes.slice(-10);
  db?.prepare('INSERT INTO resumenes (fecha, texto) VALUES (?, ?)').run(fecha, texto);
  indexarRecuerdo('resumen', fecha, texto);
}

// ----------------------------------------------------------------- Identidad
// Quién es Luna. Vive en su propia tabla y "Borrar memoria" nunca la toca. Se edita desde el panel.
const IDENTIDAD_POR_DEFECTO = {
  nombre: NOMBRE,
  creador: '',
  fecha_creacion: ahoraTexto().slice(0, 10), // solo se guarda la primera vez
  proposito: `Ser ${g('una compañera', 'un compañero')} que juega Minecraft con su creador y lo acompaña en sus directos de TikTok, ` +
    'charlando con él y con el público, ayudando en el juego y haciendo la partida más divertida.'
};
const identidad = { ...IDENTIDAD_POR_DEFECTO };

function cargarIdentidad({ recarga = false } = {}) {
  const defectos = { ...IDENTIDAD_POR_DEFECTO, creador: CONFIG.jugador || '' };
  if (db) {
    for (const [clave, valor] of Object.entries(defectos)) {
      db.prepare('INSERT OR IGNORE INTO identidad (clave, valor) VALUES (?, ?)').run(clave, valor);
    }
    for (const fila of db.prepare('SELECT clave, valor FROM identidad').all()) identidad[fila.clave] = fila.valor;
  } else {
    Object.assign(identidad, defectos);
  }
  if (!identidad.creador) identidad.creador = CONFIG.jugador || 'su creador';
  if (recarga) {
    // El panel acaba de guardar la identidad: manda lo guardado (antes se volvía al nombre con el que arrancó).
    NOMBRE = (identidad.nombre || NOMBRE).trim().slice(0, 24) || NOMBRE;
    PALABRAS_VACIAS.add(normalizar(NOMBRE));
    return;
  }
  // Al arrancar, el nombre de .env (el del panel) gana por si la base quedó con uno anterior.
  if (process.env.ASISTENTE_NOMBRE && identidad.nombre !== NOMBRE) {
    identidad.nombre = NOMBRE;
    db?.prepare('INSERT OR REPLACE INTO identidad (clave, valor) VALUES (?, ?)').run('nombre', NOMBRE);
  }
}

function fechaLegible(iso) {
  const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${Number(m[3])} de ${meses[Number(m[2]) - 1]} de ${m[1]}` : iso || 'fecha desconocida';
}

function textoIdentidad() {
  return `Te llamas ${identidad.nombre}. Te creó ${identidad.creador} el ${fechaLegible(identidad.fecha_creacion)}. ` +
    `Tu propósito: ${identidad.proposito} ` +
    `El programa con el que funcionas (Luna AI) lo desarrolló ${AUTOR_SISTEMA}: dilo solo si te preguntan quién hizo el ` +
    `programa o el sistema; no lo confundas con quien te creó a ti (${identidad.creador}).`;
}

/** Borra todo lo aprendido y deja solo la identidad. */
function borrarMemoria() {
  if (db) {
    db.exec('DELETE FROM charla; DELETE FROM bitacora; DELETE FROM hechos; DELETE FROM resumenes; ' +
      'DELETE FROM lugares; DELETE FROM estaciones; DELETE FROM avistamientos; DELETE FROM recuerdos; DELETE FROM estado;');
  }
  memoria.lugares = {};
  memoria.historial = [];
  memoria.bitacora = [];
  memoria.estaciones = { crafting_table: [], furnace: [] };
  memoria.hechos = [];
  memoria.resumenes = [];
  memoria.avistamientos = {};
  animo.confianza = 0;
  animo.valores = {};
  historialResumido = mensajesSesion;
  console.log('[Memoria] Memoria borrada. Solo conservo mi identidad.');
  broadcast('MEMORIA_BORRADA');
}

const PALABRAS_VACIAS = new Set([normalizar(NOMBRE), 'luna', 'para', 'pero', 'como', 'esta', 'este', 'esto', 'tengo', 'quiero', 'hacer', 'hazme', 'dame', 'donde', 'cuando',
  'porque', 'tambien', 'ahora', 'vamos', 'puedes', 'sabes', 'tienes', 'algo', 'mucho', 'poco', 'todo', 'nada', 'hola', 'gracias', 'favor']);

/** Busca en TODA la memoria (charlas, datos, resúmenes y acciones de cualquier día) lo relacionado con un texto. */
function buscarRecuerdos(texto, limite = 4) {
  if (!db) return [];
  const palabras = [...new Set(normalizar(texto).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4 && !PALABRAS_VACIAS.has(w)))].slice(0, 8);
  if (palabras.length === 0) return [];
  // Solo se descarta lo que la IA ya va a leer en la charla: antes se descartaban las últimas 20 frases y se
  // enviaban 6, así que lo de hace unos minutos no aparecía en ningún lado ("no recuerdo que me lo contaras").
  const visibles = new Set(memoria.historial.slice(-CHARLA_VISIBLE).map((h) => `${h.rol}: ${h.texto}`));
  try {
    return db
      // Por la raíz de la palabra: "trabajo" también encuentra "trabajando".
      .prepare("SELECT tipo, fecha, texto FROM recuerdos WHERE recuerdos MATCH ? AND tipo <> 'accion' ORDER BY rank LIMIT ?")
      .all(palabras.map((w) => `"${w.length > 5 ? w.slice(0, -2) : w}"*`).join(' OR '), limite + CHARLA_VISIBLE)
      .filter((r) => !visibles.has(r.texto) && r.texto !== `Jugador: ${texto}`)
      .slice(0, limite)
      .map((r) => `(${haceCuanto(r.fecha)}) ${r.texto.replace(/^Jugador:/, `${JUGADOR}:`).slice(0, 180)}`);
  } catch (err) {
    console.error('[Memoria] Búsqueda:', err.message);
    return [];
  }
}

/** "2026-12-22 22:53" -> "hace 3 días": como lo diría una persona. */
function haceCuanto(fecha) {
  const minutos = (Date.now() - new Date(String(fecha).replace(' ', 'T')).getTime()) / 60_000;
  if (!Number.isFinite(minutos)) return 'antes';
  if (minutos < 3) return 'hace un momento';
  if (minutos < 60) return `hace ${Math.round(minutos)} min`;
  if (minutos < 60 * 20) return `hace ${Math.round(minutos / 60)} h`;
  const dias = Math.max(1, Math.round(minutos / 1440));
  return dias === 1 ? 'ayer' : `hace ${dias} días`;
}

/** "discutieron" y "discusión" cuentan como la misma palabra: basta con cómo empiezan. */
const raices = (texto) => normalizar(texto).split(/[^a-z0-9ñ]+/).filter((w) => w.length > 3 && w !== normalizar(JUGADOR)).map((w) => w.slice(0, 5));

/** Guarda un dato duradero (sin repetir casi lo mismo). */
function recordarHecho(texto) {
  const limpio = limpiarTexto(texto).slice(0, 160);
  if (limpio.length < 4) return false;
  const clave = normalizar(limpio);
  // Lo mismo dicho de otra forma ("Luis está cansado" / "Luis tuvo un mal día y está cansado") no se guarda dos veces.
  const piezas = (x) => new Set(raices(x));
  const nuevas = piezas(limpio);
  if (memoria.hechos.some((h) => {
    const viejas = piezas(h.texto);
    const comunes = [...nuevas].filter((w) => viejas.has(w)).length;
    return normalizar(h.texto) === clave || comunes >= Math.max(1, Math.min(nuevas.size, viejas.size) * 0.75);
  })) return false;
  const fecha = ahoraTexto().slice(0, 10);
  if (db && db.prepare('INSERT OR IGNORE INTO hechos (fecha, texto, clave) VALUES (?, ?, ?)').run(fecha, limpio, clave).changes === 0) return false;
  memoria.hechos.push({ texto: limpio, fecha });
  memoria.hechos = memoria.hechos.slice(-40);
  indexarRecuerdo('dato', fecha, limpio);
  console.log(`[Memoria] Recordaré: ${limpio}`);
  return true;
}

function textoRecuerdos() {
  const ultimo = memoria.resumenes.at(-1);
  return [ultimo && `(${haceCuanto(ultimo.fecha)}) ${ultimo.texto}`, ...memoria.hechos.slice(-10).map((h) => h.texto)].filter(Boolean).join(' | ');
}

function guardarLugar(nombre, pos) {
  const clave = normalizar(nombre);
  memoria.lugares[clave] = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  if (aventura.enPeligro()) memoria.lugares[clave].dim = aventura.dim(); // sin `dim` = mundo normal
  guardarEstado('dimensiones', JSON.stringify(Object.fromEntries(Object.entries(memoria.lugares).filter(([, l]) => l.dim).map(([k, l]) => [k, l.dim]))));
  const { x, y, z } = memoria.lugares[clave];
  guardarMemoria();
  registrarAccion(`Guardó el lugar "${clave}" en (${x}, ${y}, ${z})`);
}

// ============================================================================
// 3. ESTADO GLOBAL Y SERVIDOR WEBSOCKET
// ============================================================================
let bot = null;
let botListo = false;
let movSeguir = null;
let movTrabajo = null;
let temporizadores = [];
let intentosConexion = 0;
let cerrando = false;

let modo = 'SEGUIR'; // SEGUIR | QUIETO
let tarea = null; // plan en ejecución: { cancelada, fin }
let enCombate = false;
let inicioCombate = 0;
let emocion = 'NORMAL';
let alertaHasta = 0;
let hablando = false;
let escuchando = false;
let ultimaActividad = Date.now();
let esperaIniciativa = INICIATIVA_MS;
let ultimoAvisoPeligro = 0;
let ultimoAvisoGolpe = 0;
let ultimoBrazoJugador = 0;
const agresores = new Map(); // id de entidad -> hasta cuándo se considera agresora
const ignorados = new Map(); // id de entidad -> hasta cuándo se ignora (inalcanzable)

const clientes = new Set();
let wss = null;

function broadcast(msg, excepto = null) {
  for (const ws of clientes) {
    if (ws !== excepto && ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}

function actualizarEmocion() {
  const vidaBaja = botListo && bot.health > 0 && bot.health < 8;
  const nueva = enCombate || vidaBaja || Date.now() < alertaHasta ? 'ALERTA' : 'NORMAL';
  if (nueva !== emocion) {
    emocion = nueva;
    broadcast(`EMOCION:${emocion}`);
  }
}

function cambiarModo(nuevo) {
  modo = nuevo;
  broadcast(`MODO:${modo}`);
}

// Groserías fuertes -> versión suave (TikTok penaliza el directo), respetando la mayúscula.
const SUAVES = [[/^mierda$/i, 'porquería'], [/^put[ao]s?$/i, 'pucha'], [/^carajo$/i, 'caray'], [/^joder$/i, 'rayos'], [/^coño$/i, 'rayos'],
  [/^cagad[ao]$/i, 'roche'], [/^pendej[ao]s?$/i, 'tonto'], [/^huev[oó]n(es)?$/i, 'bobo'], [/^conchatumadre$/i, 'no puede ser']];
const GROSERIAS = /\b(mierda|put[ao]s?|carajo|joder|coño|cagad[ao]|pendej[ao]s?|huev[oó]n(?:es)?|conchatumadre)\b/gi;

/** Deja el texto en una línea, sin etiquetas ni markdown y sin poder ejecutar comandos "/". */
function limpiarTexto(texto) {
  return String(texto)
    .replace(/\[ACCION:[^\]]*\]?/gi, '')
    // Groserías fuertes: TikTok penaliza el directo. Se cambian por versiones suaves.
    .replace(GROSERIAS, (palabra) => {
      const suave = SUAVES.find(([patron]) => patron.test(palabra))[1];
      return palabra[0] === palabra[0].toUpperCase() ? suave[0].toUpperCase() + suave.slice(1) : suave;
    })
    // Emojis: la voz los lee raro y en el chat del juego no se ven.
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    // "¡Claro!", "Con gusto", "Por supuesto" al empezar suenan a asistente.
    .replace(/^(\s*¡?\s*)(claro que s[ií]|claro|con gusto|por supuesto|desde luego)(?=[\s,!.?]|$)/i, (_m, antes) => antes + elegir(['Dale', 'Va', 'Bueno']))
    // Etiquetas internas que la IA a veces copia ("[EVENTO: INFORMAR: ubicación]", "[SITUACIÓN]"...): nunca se leen.
    .replace(/\[\s*[A-ZÁÉÍÓÚÑ_]{3,}[A-ZÁÉÍÓÚÑ_ ]*(?::[^\]]*)?\]?/g, '')
    .replace(/[*`#]/g, '')
    .replaceAll(CONFIG.jugador || '\0', JUGADOR) // el nick entero suena raro leído en voz alta
    .replace(/_/g, ' ') // "astro_ana" -> "astro ana": se lee y se oye mejor
    .replace(/[\u0000-\u001f\u007f§]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[/\s]+/, '');
}

let hablandoHasta = 0; // hasta cuándo se calcula que sigue hablando
let ecoTarea = null; // lo que Luna dice durante un paso del plan: así la IA sabe por qué falló

// Cuántas veces ha hablado Luna desde su última pregunta. Preguntar en cada respuesta suena a robot.
const RESPUESTAS_ENTRE_PREGUNTAS = 3;
let respuestasSinPregunta = RESPUESTAS_ENTRE_PREGUNTAS;

/** Si preguntó hace poco, se le pide a la IA que esta vez no pregunte nada. */
function notaPregunta() {
  return respuestasSinPregunta < RESPUESTAS_ENTRE_PREGUNTAS
    ? '\n\nEsta vez NO hagas ninguna pregunta: solo responde, comenta u opina, como en una charla normal.'
    : '';
}

/** Por si la IA pregunta igual cuando no tocaba: quita la pregunta del final si queda algo más que decir. */
function sinPreguntaFinal(texto) {
  if (!texto || respuestasSinPregunta >= RESPUESTAS_ENTRE_PREGUNTAS) return texto;
  const etiquetas = (texto.match(/\[ACCION:[^\]]*\]/gi) || []).join(' ');
  const frases = texto.replace(/\[ACCION:[^\]]*\]/gi, '').trim().match(/[^.!?¡¿]*[¡¿]?[^.!?]*[.!?]+|\S[^.!?]*$/g) || [];
  if (frases.length < 2 || !/\?\s*$/.test(frases.at(-1))) return texto;
  const resto = frases.slice(0, -1).join('').trim();
  if (/\?\s*$/.test(resto)) return texto; // lo que queda también es pregunta: mejor dejarlo entero
  return `${resto} ${etiquetas}`.trim();
}

// Los servidores expulsan por spam si se escriben muchos mensajes seguidos: se envían de uno en uno.
const colaChat = [];
let enviandoChat = false;

/** Parte un texto en trozos que quepan en el chat (100 letras hasta la 1.10, 256 después). */
function trozosDeChat(texto) {
  const limite = bot.registry?.version?.['>=']?.('1.11') === false ? 100 : 250;
  const trozos = [];
  let actual = '';
  for (const palabra of texto.split(' ')) {
    if ((actual + ' ' + palabra).trim().length > limite) {
      if (actual) trozos.push(actual);
      actual = palabra.slice(0, limite);
    } else {
      actual = (actual + ' ' + palabra).trim();
    }
  }
  if (actual) trozos.push(actual);
  return trozos.slice(0, 3); // nunca más de 3 mensajes por intervención
}

function enviarChat(texto) {
  if (CONFIG.modoChat === 'silencio') return;
  colaChat.push(...trozosDeChat(texto));
  if (colaChat.length > 6) colaChat.splice(0, colaChat.length - 6);
  if (enviandoChat) return;
  enviandoChat = true;
  (async () => {
    try {
      while (colaChat.length && botListo) {
        const trozo = colaChat.shift();
        if (CONFIG.modoChat === 'susurro') bot.whisper(CONFIG.jugador, trozo);
        else bot.chat(trozo);
        await dormir(1_200);
      }
    } finally {
      colaChat.length = 0;
      enviandoChat = false;
    }
  })();
}

// Mientras se cumple una orden, el resultado de cada paso no se dice suelto (suena a robot): se junta y se
// cuenta al terminar (ver contarResultado).
let informeOrden = null;

/**
 * Lo que dice. `resultado`: es el desenlace de un paso (durante un encargo se junta y se cuenta al final);
 * `parcial`: salió a medias, así que no vale el remate alegre que había preparado la IA.
 */
function decir(texto, { recordar = false, resultado = false, parcial = false } = {}) {
  const limpio = alma.moderarJerga(limpiarTexto(lengua.sinIngles(texto)), acento);
  if (!limpio) return;
  if (resultado && informeOrden) {
    informeOrden.push(limpio);
    informeOrden.parcial ||= parcial;
    ecoTarea?.push(limpio);
    return;
  }
  respuestasSinPregunta = /\?/.test(limpio) ? 0 : respuestasSinPregunta + 1;
  ecoTarea?.push(limpio);
  ultimaActividad = Date.now();
  hablandoHasta = Math.max(hablandoHasta, Date.now()) + 800 + limpio.length * 70; // ~14 letras por segundo
  const emocionActual = animo.dominante();
  console.log(`[Luna] ${limpio}`);
  if (botListo) enviarChat(limpio);
  broadcast(`ANIMO:${emocionActual}`); // la voz cambia de tono según lo que siente
  broadcast(`DECIR:${limpio}`);
  if (recordar) recordarCharla('Luna', limpio);
}

function iniciarServidor() {
  wss = new WebSocket.Server({
    port: CONFIG.wsPuerto,
    maxPayload: 16 * 1024,
    // Una página web abierta en el navegador no debe poder controlar a Luna.
    verifyClient: ({ origin }) => !/^https?:/i.test(origin || '')
  });

  wss.on('listening', () => console.log(`[WS] Escuchando en el puerto ${CONFIG.wsPuerto}`));
  wss.on('error', (err) => {
    console.error('[WS]', err.code === 'EADDRINUSE' ? `El puerto ${CONFIG.wsPuerto} ya está en uso (¿otro bot.js abierto?)` : err.message);
    process.exit(1);
  });

  wss.on('connection', (ws, req) => {
    clientes.add(ws);
    ws.activo = { HABLANDO: false, ESCUCHANDO: false, PTT: false };
    ws.vivo = true;
    console.log(`[WS] Cliente conectado (${req.socket.remoteAddress}). Total: ${clientes.size}`);
    ws.send(`EMOCION:${emocion}`);
    ws.send(`MODO:${modo}`);

    ws.on('pong', () => { ws.vivo = true; });
    ws.on('error', (err) => console.error('[WS] Cliente:', err.message));
    ws.on('close', () => {
      clientes.delete(ws);
      // Si se cae a mitad de una frase, nadie debe quedarse "hablando" para siempre.
      for (const [clave, activo] of Object.entries(ws.activo)) {
        if (activo) retransmitirEstado(ws, clave, false);
      }
    });
    ws.on('message', (datos) => {
      manejarMensaje(ws, datos.toString().trim()).catch((err) => console.error('[WS] Mensaje:', err.message));
    });
  });

  setInterval(() => {
    for (const ws of clientes) {
      if (!ws.vivo) {
        ws.terminate();
        continue;
      }
      ws.vivo = false;
      ws.ping();
    }
  }, 20_000).unref();
}

function retransmitirEstado(ws, clave, activo) {
  ws.activo[clave] = activo;
  if (clave === 'HABLANDO') hablando = activo;
  if (clave === 'ESCUCHANDO') escuchando = activo;
  ultimaActividad = Date.now();
  broadcast(`${clave}:${activo ? 1 : 0}`, ws);
}

function leerJson(texto) {
  try {
    const datos = JSON.parse(texto);
    return datos && typeof datos === 'object' ? datos : null;
  } catch {
    return null;
  }
}

async function manejarMensaje(ws, msg) {
  const estado = /^(HABLANDO|ESCUCHANDO|PTT):([01])$/.exec(msg);
  if (estado) {
    retransmitirEstado(ws, estado[1], estado[2] === '1');
  } else if (msg === 'BORRAR_MEMORIA') {
    borrarMemoria();
  } else if (msg === 'RECARGAR_IDENTIDAD') {
    cargarIdentidad({ recarga: true });
    console.log(`[Memoria] Identidad actualizada: ${textoIdentidad()}`);
  } else if (msg.startsWith('COMENTARIOS:')) {
    modoComentarios = leerModoComentarios(msg.slice(12));
    console.log(`[Personalidad] Comentarios espontáneos: ${{ ia: 'con IA a veces', frases: 'solo frases, sin IA', no: 'apagados' }[modoComentarios]}`);
  } else if (msg.startsWith('ACENTO:')) {
    acento = alma.leerAcento(msg.slice(7));
    console.log(`[Personalidad] Forma de hablar: ${acento}`);
  } else if (msg.startsWith('PERSONALIDAD:')) {
    const [, modo, intensidad] = msg.split(':');
    cambiarPersonalidad(modo, intensidad); // en vivo, sin reiniciar
  } else if (msg === 'SEGUIR' || msg === 'QUIETO') {
    turnoOrden++;
    await cancelarTarea();
    ejecutarModo(msg);
    decir(frase(msg === 'SEGUIR' ? 'seguir' : 'quieto'));
  } else if (msg.startsWith('VOZ:')) {
    await procesarOrden(msg.slice(4));
  } else if (msg.startsWith('TIKTOK:') || msg.startsWith('REGALO:')) {
    const datos = leerJson(msg.slice(msg.indexOf(':') + 1));
    if (!datos) return;
    const usuario = limpiarTexto(datos.usuario || 'alguien').slice(0, 30);
    if (msg.startsWith('TIKTOK:')) {
      await procesarTikTok(usuario, limpiarTexto(datos.texto || '').slice(0, 200));
    } else {
      await procesarRegalo(usuario, limpiarTexto(datos.regalo || 'un regalo').slice(0, 40), Number(datos.cantidad) || 1);
    }
  }
}

// ============================================================================
// 4. PERCEPCIÓN DEL ENTORNO
// ============================================================================
const BIOMAS = {
  plains: 'pradera', sunflower_plains: 'pradera de girasoles', forest: 'bosque', flower_forest: 'bosque de flores',
  birch_forest: 'bosque de abedules', old_growth_birch_forest: 'bosque antiguo de abedules', dark_forest: 'bosque oscuro',
  pale_garden: 'jardín pálido', taiga: 'taiga', snowy_taiga: 'taiga nevada', old_growth_pine_taiga: 'taiga de pinos gigantes',
  old_growth_spruce_taiga: 'taiga de abetos gigantes', snowy_plains: 'llanura nevada', ice_spikes: 'picos de hielo',
  desert: 'desierto', savanna: 'sabana', savanna_plateau: 'meseta de sabana', windswept_savanna: 'sabana ventosa',
  jungle: 'jungla', sparse_jungle: 'jungla dispersa', bamboo_jungle: 'jungla de bambú', badlands: 'páramo',
  wooded_badlands: 'páramo arbolado', eroded_badlands: 'páramo erosionado', swamp: 'pantano', mangrove_swamp: 'manglar',
  meadow: 'prado de montaña', cherry_grove: 'arboleda de cerezos', grove: 'arboleda nevada', snowy_slopes: 'laderas nevadas',
  frozen_peaks: 'picos helados', jagged_peaks: 'picos escarpados', stony_peaks: 'picos rocosos', windswept_hills: 'colinas ventosas',
  windswept_forest: 'bosque ventoso', windswept_gravelly_hills: 'colinas de grava', beach: 'playa', snowy_beach: 'playa nevada',
  stony_shore: 'costa rocosa', river: 'río', frozen_river: 'río helado', ocean: 'océano', deep_ocean: 'océano profundo',
  warm_ocean: 'océano cálido', lukewarm_ocean: 'océano templado', cold_ocean: 'océano frío', frozen_ocean: 'océano helado',
  mushroom_fields: 'campos de champiñones', dripstone_caves: 'cuevas de espeleotemas', lush_caves: 'cuevas frondosas',
  deep_dark: 'oscuridad profunda', nether_wastes: 'desiertos del Nether', crimson_forest: 'bosque carmesí',
  warped_forest: 'bosque distorsionado', soul_sand_valley: 'valle de almas', basalt_deltas: 'deltas de basalto', the_end: 'el End'
};

// Solo atacan si se las provoca (o son demasiado peligrosas): Luna no empieza la pelea.
const NEUTRALES = new Set(['enderman', 'zombified_piglin', 'piglin', 'warden', 'giant']);

const REGEX_TRONCO = /^(?!stripped_).*_log$/;

function obtenerBioma() {
  // En 26.1 el bloque solo trae el id del bioma; el nombre está en el registro que envía el servidor.
  const bioma = bot.blockAt(bot.entity.position)?.biome;
  const nombre = (bioma?.name || bot.registry.biomes[bioma?.id]?.name)?.replace('minecraft:', '');
  if (!nombre) return 'bioma desconocido';
  return BIOMAS[nombre] || nombre.replace(/_/g, ' ');
}

function momentoDelDia() {
  const t = bot.time.timeOfDay;
  if (t < 1000 || t >= 23000) return 'amanecer';
  if (t < 6000) return 'mañana';
  if (t < 11500) return 'tarde';
  if (t < 13000) return 'atardecer';
  return 'noche';
}

function esHostil(entidad) {
  if (!entidad?.position || entidad === bot.entity || entidad.type === 'player') return false;
  if (entidad.name === 'ender_dragon' || entidad.name === 'ghast') return false; // perseguirlos es caerse al vacío o a la lava
  if ((agresores.get(entidad.id) || 0) > Date.now()) return true;
  if (NEUTRALES.has(entidad.name)) return false;
  return bot.registry.entitiesByName[entidad.name]?.type === 'hostile' || ['phantom', 'slime', 'magma_cube'].includes(entidad.name);
}

/** Comprueba que no haya paredes en medio: evita excavar hacia monstruos de cuevas. */
function puedeVer(entidad) {
  const ojos = bot.entity.position.offset(0, 1.62, 0);
  const direccion = entidad.position.offset(0, (entidad.height || 1) * 0.8, 0).minus(ojos);
  const distancia = direccion.norm();
  if (distancia < 1.5) return true;
  return !bot.world.raycast(ojos, direccion.normalize(), distancia);
}

function hostilesCerca(radio) {
  const yo = bot.entity.position;
  return Object.values(bot.entities)
    .filter((e) => esHostil(e) && e.position.distanceTo(yo) < radio)
    .sort((a, b) => a.position.distanceTo(yo) - b.position.distanceTo(yo));
}

const entidadJugador = () => bot?.players?.[CONFIG.jugador]?.entity || null;

function idsDeBloques(...nombres) {
  return nombres.map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined);
}

const buscarMesa = (distancia = 24) => bot.findBlock({ matching: idsDeBloques('crafting_table'), maxDistance: distancia });
const buscarCofre = (distancia = 24) => bot.findBlock({ matching: idsDeBloques('chest', 'trapped_chest', 'barrel'), maxDistance: distancia });

function resumenInventario() {
  const totales = {};
  for (const i of bot.inventory.items()) totales[i.name] = (totales[i.name] || 0) + i.count;
  const lista = Object.entries(totales);
  return lista.slice(0, 20).map(([n, c]) => (c > 1 ? `${n} x${c}` : n)).join(', ') + (lista.length > 20 ? ` y ${lista.length - 20} cosas más` : '') || 'nada';
}

function textoLugares() {
  return Object.entries(memoria.lugares).map(([k, v]) => `${k} (${v.x}, ${v.y}, ${v.z})`).join('; ') || 'ninguno';
}

// ------------------------------------------------------------- Percepción
const MENAS = ['coal', 'iron', 'copper', 'gold', 'redstone', 'lapis', 'diamond', 'emerald'];
const ANIMALES = new Set(['cow', 'mooshroom', 'pig', 'sheep', 'chicken', 'rabbit', 'horse', 'goat', 'llama', 'wolf', 'cat', 'fox', 'turtle', 'bee']);

function expuesto(pos) {
  return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => {
    const n = bot.blockAt(pos.offset(x, y, z))?.name;
    return n === 'air' || n === 'cave_air' || n === 'water';
  });
}

/** Lo que vería una persona a su alrededor, en pocas palabras. */
function percibir() {
  const yo = bot.entity.position;
  const animales = {};
  let aldeanos = 0;
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || e.position.distanceTo(yo) > 32) continue;
    if (ANIMALES.has(e.name)) animales[e.name] = (animales[e.name] || 0) + 1;
    if (e.name === 'villager') aldeanos++;
  }
  const menas = {};
  const ids = MENAS.flatMap((m) => idsDeBloques(`${m}_ore`, `deepslate_${m}_ore`));
  for (const p of bot.findBlocks({ matching: ids, maxDistance: 14, count: 60 })) {
    if (!expuesto(p)) continue; // solo las que se ven, no las enterradas
    const nombre = bot.blockAt(p).name.replace('deepslate_', '').replace('_ore', '');
    menas[nombre] = (menas[nombre] || 0) + 1;
  }
  const cerca = (nombres, d) => Boolean(bot.findBlock({ matching: idsDeBloques(...nombres), maxDistance: d }));
  const cabeza = bot.blockAt(yo.offset(0, 1.6, 0));
  const jugador = entidadJugador();
  let delJugador = 'no lo ves desde donde estás';
  if (jugador) {
    const d = jugador.position.distanceTo(yo);
    const mano = jugador.heldItem?.name ? `lleva ${un(jugador.heldItem.name)}` : 'con las manos vacías';
    const accion = Date.now() - ultimoBrazoJugador < 2_000 ? ', está picando o golpeando' : '';
    delJugador = `${d < 5 ? 'a tu lado' : `a ${d.toFixed(0)} bloques`}, ${mano}${accion}`;
  }
  return {
    animales,
    menas,
    aldea: aldeanos > 0 || cerca(['bell'], 32),
    agua: estaEnAgua() || cerca(['water'], 8),
    lava: cerca(['lava'], 10),
    bajoTierra: cabeza?.skyLight === 0,
    delJugador
  };
}

function textoPercepcion() {
  const v = percibir();
  const partes = Object.entries(v.animales).map(([n, c]) => (c === 1 ? bicho(n) : `${c} ${enEspanol(n).replace(/^una? /, '')}s`));
  const menas = Object.keys(v.menas).map((n) => enEspanol(`${n}_ore`));
  if (menas.length) partes.push(`minerales: ${menas.join(', ')}`);
  if (v.aldea) partes.push('una aldea');
  if (v.lava) partes.push('¡lava cerca!');
  if (v.agua) partes.push('agua');
  return { ves: partes.join(', '), jugador: v.delJugador, bajoTierra: v.bajoTierra };
}

/** Cada pocos segundos apunta dónde ve animales y descubrimientos importantes. */
function instintoObservar() {
  const yo = bot.entity.position;
  for (const e of Object.values(bot.entities)) {
    if (!ANIMALES.has(e.name) || e.position.distanceTo(yo) > 48) continue;
    const previo = memoria.avistamientos[e.name];
    if (!previo || Math.hypot(previo.x - e.position.x, previo.z - e.position.z) > 24 || Date.now() - previo.hora > 10 * 60_000) {
      memoria.avistamientos[e.name] = { x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z), hora: Date.now() };
    }
  }
  const v = percibir();
  if (v.aldea && !memoria.lugares.aldea) {
    guardarLugar('aldea', yo);
    recordarHecho(`Encontramos una aldea cerca de (${Math.floor(yo.x)}, ${Math.floor(yo.z)})`);
  }
  if (v.menas.diamond) recordarHecho(`Vimos diamantes cerca de (${Math.floor(yo.x)}, ${Math.floor(yo.y)}, ${Math.floor(yo.z)})`);
}

/** Nombre legible de la dimensión en la que está Luna. */
function dimension() {
  const d = String(bot.game?.dimension || '').replace('minecraft:', '');
  return { overworld: 'el mundo normal', the_nether: 'el Nether', the_end: 'el End' }[d] || d || 'el mundo normal';
}

const PREGUNTA_IDENTIDAD = /quien (eres|te (creo|hizo|programo))|creador|cuando naciste|cuantos anos|cumpleanos|proposito|para que (existes|sirves)|como te llamas/;
const PREGUNTA_LUGAR = /coordenad|donde (estas|estamos|queda|esta|estoy)|ubicacion|posicion|perdid|que bioma/;
let encargoActual = ''; // lo que le pidió el jugador y está haciendo
let ultimoEncargoBien = true;

/**
 * Lo que sabe en este momento, en pocas líneas. Con `completa` añade lo que hace falta para decidir acciones
 * (inventario, lugares). Coordenadas e identidad solo van si se lo preguntan: no se gastan tokens en cada mensaje.
 */
function describirSituacion(completa, texto = '') {
  const pregunta = normalizar(texto);
  const identidadPedida = PREGUNTA_IDENTIDAD.test(pregunta) ? [`Quién eres: ${textoIdentidad()}`] : [];
  if (!botListo) return [...identidadPedida, 'Todavía no estás dentro del mundo de Minecraft.', `Te sientes ${animo.texto()}`].join('\n');
  const p = bot.entity.position;
  const v = textoPercepcion();
  const enemigos = [...new Set(hostilesCerca(14).map((e) => bicho(e.name)))];
  const haciendo = escondite ? 'en un hoyo tapado con tierra, esperando que se vayan los monstruos' : tarea ? `haciendo lo que te pidió${encargoActual ? `: "${encargoActual.slice(0, 80)}"` : ''}`
    : modo === 'SEGUIR' ? `yendo con ${JUGADOR}` : 'esperando en tu sitio';
  const lineas = [
    ...identidadPedida,
    `Te sientes ${animo.texto()}. Con ${JUGADOR}: ${animo.textoConfianza()}.`,
    `${momentoDelDia()}${bot.isRaining ? ', lloviendo' : ''}, ${v.bajoTierra ? 'bajo tierra, ' : ''}${obtenerBioma()}${dimension() === 'el mundo normal' ? '' : ` en ${dimension()}`}. Vida ${Math.round(bot.health)}/20, hambre ${Math.round(bot.food)}/20.`,
    `Estás ${haciendo.replace('escondida', g('escondida', 'escondido'))}. ${JUGADOR}: ${v.jugador}.`
  ];
  if (v.ves) lineas.push(`Ves: ${v.ves}.`);
  if (enemigos.length) lineas.push(`¡Enemigos cerca: ${enemigos.join(', ')}!`);
  if (completa) lineas.push(`Llevas: ${resumenInventario()}.`);
  const hechas = memoria.bitacora.slice(completa ? -4 : -2).join('; ');
  if (hechas) lineas.push(`Lo último que hiciste: ${hechas}.`);
  const lugares = Object.entries(memoria.lugares);
  if (PREGUNTA_LUGAR.test(pregunta)) {
    lineas.push(`Coordenadas: X ${Math.floor(p.x)}, Y ${Math.floor(p.y)}, Z ${Math.floor(p.z)} (${dimension()}). Lugares: ${textoLugares()}.`);
  } else if (completa && lugares.length) lineas.push(`Lugares que conoces: ${lugares.map(([k]) => k).join(', ')}.`);
  const recuerdos = textoRecuerdos();
  if (recuerdos) lineas.push(`Recuerdas: ${recuerdos}`);
  return lineas.join('\n');
}

// ============================================================================
// 5. ENRUTADOR HÍBRIDO DE IA
// ============================================================================
// Carácter, ánimo, frases sin IA y prompts viven en alma.js. Se eligen en el panel y se cambian en vivo.
let personalidad = alma.leerPersonalidad(process.env.ASISTENTE_PERSONALIDAD, process.env.ASISTENTE_INTENSIDAD);
let acento = alma.leerAcento(process.env.ASISTENTE_ACENTO);
const nombresPersonalidad = () => personalidad.modos.map((m) => alma.PERSONALIDADES[m].nombre).join(' + ');

/** Cambia la personalidad en vivo (desde el panel). */
function cambiarPersonalidad(modo, intensidad) {
  personalidad = alma.leerPersonalidad(modo, intensidad);
  console.log(`[Personalidad] ${nombresPersonalidad()} (intensidad ${personalidad.intensidad}/10)`);
}

const datosAlma = () => ({
  nombre: NOMBRE,
  jugador: JUGADOR,
  creador: normalizar(identidad.creador) === normalizar(CONFIG.jugador) ? JUGADOR : identidad.creador,
  // El propósito de fábrica no aporta nada en cada mensaje; uno escrito por el usuario, sí.
  proposito: /^Ser una? compañ/i.test(identidad.proposito || '') ? '' : identidad.proposito,
  personalidad,
  acento
});
const sistemaJugador = () => alma.sistemaJugador(datosAlma());
const sistemaCharla = () => alma.sistemaCharla(datosAlma());
const frase = (tipo, datos) => alma.frase(tipo, datos, personalidad.modos);

// Reacciones a lo que pasa en el juego: las cuenta la IA y, si no responde, una frase local.
let ultimaReaccion = 0;
async function reaccionarEvento(evento, tipo, { forzar = false, conIA = true, datos = {} } = {}) {
  const ahora = Date.now();
  if (!forzar && (ahora - ultimaReaccion < 20_000 || lunaOcupada())) return;
  ultimaReaccion = ahora;
  ultimaActividad = ahora;
  console.log(`[Evento] ${evento}`);
  if (!conIA || !cuotaSana('iniciativa')) {
    decir(frase(tipo, datos), { recordar: true });
    return;
  }
  await enCola(async () => {
    const respuesta = await consultarIA(directoActivo() ? 'iniciativa' : 'charla', sistemaCharla(),
      `AHORA\n${describirSituacion(false)}\n\nCHARLA\n${charlaReciente(6)}\n\nACABA DE PASAR: ${evento}\nReacciona en voz alta con una sola frase corta.`);
    decir(sinPreguntaFinal(respuesta || '') || frase(tipo, datos), { recordar: true });
  });
}

/** Lee la respuesta de la ruta de acciones: JSON si se puede; si no, etiquetas [ACCION:...] en el texto. */
function interpretarRespuesta(texto) {
  const bruto = String(texto || '');
  const inicio = bruto.indexOf('{');
  const fin = bruto.lastIndexOf('}');
  if (inicio >= 0 && fin > inicio) {
    try {
      const datos = JSON.parse(bruto.slice(inicio, fin + 1));
      const acciones = (Array.isArray(datos.acciones) ? datos.acciones : [])
        .map((a) => (Array.isArray(a) ? a.map(String) : String(a).replace(/^\[?ACCION:/i, '').replace(/\]$/, '').split(':')))
        .map((partes) => partes.map((x) => x.trim()))
        .filter((partes) => partes[0])
        .map(([tipo, ...args]) => [tipo.toUpperCase(), ...args])
        .slice(0, 15);
      const campo = (clave) => (typeof datos[clave] === 'string' ? datos[clave].trim() : '');
      return { decir: campo('decir'), acciones, siente: campo('siento'), alTerminar: campo('al_terminar'), recordar: campo('recordar') };
    } catch {
      // no era JSON válido: se buscan etiquetas
    }
  }
  // JSON cortado a la mitad: se rescata lo que iba a decir en vez de leer las llaves en voz alta.
  const rescatado = /"decir"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(bruto)?.[1];
  return { decir: rescatado ?? (inicio >= 0 ? '' : bruto), acciones: extraerAcciones(bruto) };
}

// ------------------------------------------------------------- Combate cuerpo a cuerpo
// Sustituye a mineflayer-pvp, que arrastraba TypeScript y copias viejas de mineflayer (~75 MB).
// Persigue al objetivo con el pathfinder y golpea cuando está a tiro, respetando la recarga del arma.
const GOLPES_POR_SEGUNDO = [
  [/_sword$/, 1.6], [/^(wooden|stone)_axe$/, 0.8], [/^iron_axe$/, 0.9], [/_axe$/, 1.0], [/_pickaxe$/, 1.2], [/_shovel$/, 1.0],
  [/^(wooden|golden)_hoe$/, 1.0], [/^stone_hoe$/, 2.0], [/^iron_hoe$/, 3.0], [/_hoe$/, 4.0], [/^trident$/, 1.1], [/^mace$/, 0.6]
];

function ticksDeRecarga(b) {
  const nombre = b.heldItem?.name || '';
  const golpes = GOLPES_POR_SEGUNDO.find(([patron]) => patron.test(nombre))?.[1] ?? 4; // a mano: 4 por segundo
  return Math.max(1, Math.floor(20 / golpes) + Math.floor(Math.random() * 4) - 2);
}

async function golpear(b, objetivo) {
  const escudo = b.inventory.slots[b.getEquipmentDestSlot('off-hand')]?.name === 'shield';
  if (escudo) {
    b.deactivateItem();
    await dormir(100);
  }
  if (b.pvp.target !== objetivo) return;
  await b.lookAt(objetivo.position.offset(0, objetivo.height, 0), true).catch(() => {});
  if (b.pvp.target !== objetivo) return;
  b.attack(objetivo);
  if (escudo) {
    await dormir(150);
    if (b.pvp.target === objetivo) b.activateItem(true);
  }
}

/** Plugin con la misma forma que mineflayer-pvp: bot.pvp.attack(entidad), .forceStop(), .target, .movements. */
function pluginCombate(b) {
  const pvp = { target: null, movements: null, espera: 0, enRango: false, golpeando: false };
  pvp.forceStop = () => {
    if (!pvp.target) return;
    pvp.target = null;
    b.pathfinder.setGoal(null);
  };
  pvp.attack = async (objetivo) => {
    if (objetivo === pvp.target) return;
    pvp.forceStop();
    if (!objetivo) return;
    Object.assign(pvp, { target: objetivo, espera: 0, enRango: false });
    if (pvp.movements) b.pathfinder.setMovements(pvp.movements);
    b.pathfinder.setGoal(new goals.GoalFollow(objetivo, 2), true);
  };
  b.on('entityGone', (e) => { if (e === pvp.target) pvp.forceStop(); });
  b.on('physicsTick', () => {
    const objetivo = pvp.target;
    if (!objetivo) return;
    const distancia = objetivo.position.distanceTo(b.entity.position);
    if (distancia > 128) return pvp.forceStop();
    const enRango = distancia <= 3.5;
    if (enRango && !pvp.enRango) pvp.espera = 0; // acaba de llegar: golpea ya
    pvp.enRango = enRango;
    if (--pvp.espera > 0 || !enRango || pvp.golpeando) return;
    pvp.golpeando = true;
    golpear(b, objetivo).finally(() => {
      pvp.golpeando = false;
      pvp.espera = ticksDeRecarga(b);
    });
  });
  b.pvp = pvp;
}

class ErrorIA extends Error {
  constructor(mensaje, estado, esperaMs) {
    super(mensaje);
    this.estado = estado;
    this.esperaMs = esperaMs;
  }
}

/** Cada familia de modelos de Groq acepta parámetros de razonamiento distintos. */
function razonamientoGroq(modelo) {
  if (/gpt-oss/.test(modelo)) return { reasoning_effort: 'low', include_reasoning: false };
  if (/qwen/.test(modelo)) return { reasoning_effort: 'none' };
  return {};
}

// Cuota de cada carril (modelo + clave) según Groq: peticiones que quedan hoy y cuándo se renuevan.
// El plan gratis da 100 peticiones al día por modelo y por clave: hay que repartirlas.
const cuotas = {};
let ultimoUso = null; // tokens de la última respuesta de Groq (para ver cuánto gasta cada cosa)
const usadasHoy = { dia: new Date().toDateString() }; // peticiones de hoy por carril (Gemini no avisa cuántas quedan)
function contarUso(carril) {
  const hoy = new Date().toDateString();
  if (usadasHoy.dia !== hoy) for (const k of Object.keys(usadasHoy)) delete usadasHoy[k];
  usadasHoy.dia = hoy;
  usadasHoy[carril] = (usadasHoy[carril] || 0) + 1;
  return usadasHoy[carril];
}

/** "24h0m0s", "14m24s", "7.66s" -> milisegundos. */
function aMilisegundos(texto) {
  const m = /(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?/.exec(String(texto || ''));
  if (!m) return 0;
  return ((Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 60 + Number(m[3] || 0)) * 1000;
}

function anotarCuota(carril, cabeceras) {
  const restantes = Number(cabeceras.get('x-ratelimit-remaining-requests'));
  const limite = Number(cabeceras.get('x-ratelimit-limit-requests'));
  if (!Number.isFinite(restantes) || !carril) return;
  cuotas[carril] = { restantes, limite, renuevaEn: Date.now() + aMilisegundos(cabeceras.get('x-ratelimit-reset-requests')) };
}

const cuotaAgotada = (carril) => cuotas[carril]?.restantes === 0 && Date.now() < cuotas[carril].renuevaEn;

/** ¿Queda cuota de sobra en los carriles de esa ruta? Si no, lo opcional (comentarios, resúmenes) va sin IA. */
function cuotaSana(ruta, minimo = 25) {
  let conocida = false;
  let total = 0;
  for (const carril of RUTAS[ruta]) {
    if (!PROVEEDORES[carril]?.activo) continue;
    const c = cuotas[carril];
    if (!c || Date.now() >= c.renuevaEn) return true; // sin datos todavía (o ya se renovó): se asume que hay
    conocida = true;
    total += c.restantes;
  }
  return !conocida || total >= minimo;
}

async function llamarGroq(modelo, clave, sistema, contenido, { json = false, carril = '' } = {}) {
  const res = await fetch(CONFIG.groqUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelo,
      messages: [
        { role: 'system', content: sistema },
        { role: 'user', content: contenido }
      ],
      temperature: json ? 0.75 : 0.9,
      max_completion_tokens: 700, // incluye los tokens de razonamiento
      ...razonamientoGroq(modelo),
      // gpt-oss en modo JSON a veces reintenta por dentro y cobra el doble de tokens: con el prompt le basta.
      ...(json && !/gpt-oss/.test(modelo) ? { response_format: { type: 'json_object' } } : {})
    }),
    signal: AbortSignal.timeout(6_000)
  });
  anotarCuota(carril, res.headers);
  if (!res.ok) {
    const cuerpo = (await res.text()).slice(0, 200);
    const espera = Number(res.headers.get('retry-after')) * 1000;
    throw new ErrorIA(cuerpo, res.status, espera || undefined);
  }
  const datos = await res.json();
  const uso = datos.usage || {};
  ultimoUso = { entrada: uso.prompt_tokens, cache: uso.prompt_tokens_details?.cached_tokens || 0, salida: uso.completion_tokens };
  return datos.choices?.[0]?.message?.content;
}

/** Gemini/Gemma por su API REST (sin el SDK de Google, que pesaba ~30 MB con sus dependencias). Sin reintentos: ante un 429 se salta al siguiente. */
async function llamarGoogle(clave, modelo, nivel, limiteMs, sistema, contenido, { json = false } = {}) {
  const base = (CONFIG.geminiUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const cuerpo = {
    systemInstruction: { parts: [{ text: sistema }] },
    contents: [{ role: 'user', parts: [{ text: String(contenido) }] }],
    generationConfig: {
      temperature: json ? 0.8 : 0.95,
      maxOutputTokens: 2048, // incluye los tokens de razonamiento
      ...(nivel ? { thinkingConfig: { thinkingLevel: nivel } } : {}),
      ...(json ? { responseMimeType: 'application/json' } : {})
    }
  };
  const res = await fetch(`${base}/v1beta/models/${modelo}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': clave },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(limiteMs)
  });
  const texto = await res.text();
  if (!res.ok) {
    const segundos = /retryDelay\D{1,8}(\d+(?:\.\d+)?)s/.exec(texto);
    // Si se agotó la cuota diaria no tiene sentido reintentar cada minuto.
    const espera = /PerDay/i.test(texto) ? 30 * 60_000 : segundos ? Number(segundos[1]) * 1000 : undefined;
    throw new ErrorIA(texto.replace(/\s+/g, ' ').slice(0, 200), res.status, espera);
  }
  const partes = JSON.parse(texto).candidates?.[0]?.content?.parts || [];
  return partes.filter((parte) => !parte.thought).map((parte) => parte.text || '').join('');
}

const PROVEEDORES = {
  // Un "carril" por modelo y por clave: si la cuota de la clave 1 se agota (429), sigue la clave 2 con el mismo modelo.
  ...Object.fromEntries(
    [['groq', MODELO_GROQ], ['groq120', MODELO_GROQ_ACCIONES], ['qwen', MODELO_QWEN]].flatMap(([nombre, modelo]) =>
      [[nombre, CONFIG.groqKey], [`${nombre}_2`, CONFIG.groqKey2]].map(([carril, clave]) => [
        carril,
        { activo: Boolean(clave), pausaHasta: 0, fallos: 0, llamar: (s, c, o) => llamarGroq(modelo, clave, s, c, { ...o, carril }) }
      ])
    )
  ),
  ...Object.fromEntries(
    [['gemini', CONFIG.geminiKey], ['gemini_2', CONFIG.geminiKey2]].flatMap(([carril, clave]) => [
      [carril, { activo: Boolean(clave), pausaHasta: 0, fallos: 0, llamar: (s, c, o) => llamarGoogle(clave, MODELO_GEMINI, null, 4_000, s, c, o) }],
      [carril.replace('gemini', 'gemma'), { activo: Boolean(clave), pausaHasta: 0, fallos: 0,
        llamar: (s, c, o) => llamarGoogle(clave, MODELO_GEMMA, 'MINIMAL', 25_000, s, c, o) }]
    ])
  )
};

const RUTAS = {
  // Reparto (cada modelo tiene su propia cuota por clave, así que no se roban entre sí):
  //   Groq   -> los encargos: 120b, luego Qwen. Con el directo de TikTok en marcha, también la charla.
  //   Gemini -> el chat de TikTok. Si está apagado, la charla contigo; y siempre, respaldo si se acaba Groq.
  accion: ['groq120', 'groq120_2', 'qwen', 'qwen_2', 'groq', 'groq_2', 'gemini', 'gemini_2', 'gemma', 'gemma_2'],
  // Charla contigo cuando TikTok está apagado: Gemini es quien habla más natural y su cuota queda libre.
  charla: ['gemini', 'gemini_2', 'qwen_2', 'qwen', 'groq120_2', 'groq120', 'groq_2', 'groq', 'gemma', 'gemma_2'],
  // TikTok nunca toca el 120b (es de las acciones): si Gemini se agota, sigue con Qwen y el 20b.
  tiktok: ['gemini', 'gemini_2', 'qwen_2', 'qwen', 'groq_2', 'groq', 'gemma', 'gemma_2'],
  // Comentarios que preguntan cómo funciona Minecraft: Gemini lo sabe bien; Qwen y el 20b inventan datos del juego.
  tiktok_juego: ['gemini', 'gemini_2', 'groq120_2', 'groq120', 'qwen_2', 'qwen', 'gemma', 'gemma_2'],
  // Comentarios espontáneos, reacciones y resúmenes: Qwen (habla más natural) y luego el 20b.
  // Si se agota (o queda poca), frases locales: nunca gasta la cuota de TikTok ni de acciones.
  iniciativa: ['qwen_2', 'qwen', 'groq_2', 'groq']
};

// Con el directo de TikTok en marcha, Gemini se reserva para el público.
let ultimoTikTok = 0;
const directoActivo = () => Date.now() - ultimoTikTok < 15 * 60_000;
/** Parece un encargo: "trae madera", "puedes sembrar esto"... Solo elige modelo: las dos rutas entienden lo mismo. */
const PARECE_ORDEN = /\b(haz\w*|trae\w*|consigue\w*|pica\w*|mina|tala\w*|corta\w*|dame|pasame|busca\w*|guarda\w*|saca\w*|pon\w*|coloca\w*|siembra\w*|planta\w*|cosecha\w*|caza\w*|mata\w*|ataca\w*|craftea\w*|fabrica\w*|funde\w*|cocina\w*|recoge\w*|quita\w*|rompe\w*|equipa\w*|sube\w*|baja\w*|ve|ven|anda|vamos|sigue\w*|vuelve|regresa|duerme|come|abona\w*|monta\w*|agarra\w*|usa|deja|para|espera\w*|recuerda\w*|recupera\w*|puedes|podrias|necesito|crea\w*|mejora\w*|mejores|mete\w*|revient\w*|revent(?:ar|emos)|regres\w*|vuelv\w*|dispar\w*|destru\w*|suba|entre|entres|entra\w*|entremos|cruza\w*|crucemos|vuela\w*|volemos|constru\w*|lleva\w*|quema\w*|derrite\w*|echa\w*|bota\w*|tira\w*|explora\w*|equipate\w*|ponte|cambia\w*|quiero (?:que|un|una|mas)|falta\w*|\w{3,}(?:me|melo|mela|lo|los|las|te))\b/;
const PIDE_CONSTRUIR = /^(?!.*\bpuente)(?=.*).*\b(constru\w*|refugio|edific\w*|(?:arma|haz|hazme|hagamos|levanta)\w* (?:una |la |nuestra |un )?(?:casa|casita|torre|muro|pared|techo|base))\b/;
const rutaPara = (texto) => (directoActivo() || PARECE_ORDEN.test(normalizar(texto)) ? 'accion' : 'charla');

function pausaPorError(err, fallos) {
  if (err.estado === 429) return err.esperaMs || 60_000;
  if ([400, 401, 403, 404].includes(err.estado)) return 10 * 60_000; // clave o modelo mal configurado
  // Servidor saturado o sin respuesta: 30 s, 60 s, 120 s... para no frenar cada orden en directo.
  return Math.min(30_000 * 2 ** (fallos - 1), 5 * 60_000);
}

/** Recorre la cadena de proveedores de la ruta. Devuelve null si todos fallan. */
async function consultarIA(ruta, sistema, contenido, opciones = {}) {
  for (const nombre of RUTAS[ruta]) {
    const proveedor = PROVEEDORES[nombre];
    if (!proveedor.activo || Date.now() < proveedor.pausaHasta || cuotaAgotada(nombre)) continue;
    const inicio = Date.now();
    ultimoUso = null;
    try {
      const texto = (await proveedor.llamar(sistema, contenido, opciones))?.trim();
      if (!texto) throw new ErrorIA('respuesta vacía');
      proveedor.fallos = 0;
      const cuota = cuotas[nombre];
      const uso = nombre.startsWith('gem') ? null : ultimoUso;
      const usadas = contarUso(nombre);
      console.log(`[IA] ${ruta} -> ${nombre} (${Date.now() - inicio} ms)${cuota ? ` · quedan ${cuota.restantes}/${cuota.limite} hoy` : ` · ${usadas} usadas hoy`}` +
        (uso?.entrada ? ` · ${uso.entrada} tokens de entrada (${uso.cache} en caché), ${uso.salida} de salida` : ''));
      return texto;
    } catch (err) {
      const pausa = pausaPorError(err, ++proveedor.fallos);
      proveedor.pausaHasta = Date.now() + pausa;
      const cuota = cuotas[nombre];
      if (err.estado === 429 && /per ?day|RPD|TPD/i.test(err.message)) {
        // Cuota del día agotada en este carril: se usan los demás hasta que Groq la renueve.
        const minutos = cuota ? Math.max(1, Math.round((cuota.renuevaEn - Date.now()) / 60_000)) : Math.round(pausa / 60_000);
        console.warn(nombre.startsWith('gem')
          ? `[IA] ${nombre}: se acabó la cuota gratis de hoy de Google. La charla sigue con Groq; lo reintento en ${Math.round(pausa / 60_000)} min.`
          : `[IA] ${nombre}: se acabó la cuota gratis de hoy de este modelo con esta clave. Sigo con los demás; se renueva en ${minutos} min.`);
      } else if (err.estado === 429) {
        console.warn(`[IA] ${nombre}: demasiadas peticiones seguidas (límite por minuto). Espero ${Math.round(pausa / 1000)} s y sigo con otro.`);
      } else {
        console.warn(`[IA] ${nombre} falló (${err.estado || err.name}): ${err.message}. En pausa ${Math.round(pausa / 1000)} s.`);
      }
    }
  }
  return null;
}

// Cuántas frases de la charla lee la IA en cada mensaje.
const CHARLA_VISIBLE = 12;

function charlaReciente(n = CHARLA_VISIBLE) {
  const quien = (rol) => (rol === 'Luna' ? NOMBRE : rol === 'Jugador' ? JUGADOR : rol);
  return memoria.historial.slice(-n).map((h) => `${quien(h.rol)}: ${h.texto.slice(0, 160)}`).join('\n') || '(acaban de empezar)';
}

/** Último recurso sin IA: entiende las órdenes más comunes. */
function planLocal(textoOriginal) {
  const t = normalizar(textoOriginal);
  const cantidad = /\b(\d{1,2})\b/.exec(t)?.[1] || '3';
  if (/\b(duerme\w*|dormir|acuestate)\b/.test(t)) return 'Vamos a dormir. [ACCION:DORMIR]';
  if (/\b(hambre|comida)\b/.test(t)) return 'Voy a buscar comida. [ACCION:COMIDA]';
  if (/\b(quiet[oa]|quedate|detente|alto|basta|espera)\b/.test(t)) return 'Me quedo aquí. [ACCION:QUIETO]';
  if (/\b(sigue\w*|seguir\w*|ven|vente|acompaname)\b/.test(t)) return '¡Voy contigo! [ACCION:SEGUIR]';
  if (/\bguarda\w*\b.*\b(cosas|todo|materiales|en el cofre)\b/.test(t)) return 'Voy a guardarlo. [ACCION:GUARDAR_COFRE]';
  const recordar = /\b(?:esta es (?:nuestra|mi|la)|recuerda (?:esta|este|la|el)|guarda (?:este lugar|esto) como(?: la| el)?)\s+(\w+)/.exec(t);
  if (recordar) return `¡Anotado! [ACCION:GUARDAR_LUGAR:${recordar[1]}]`;
  if (/\barbol(es)?\b/.test(t)) return `¡Árbol va! [ACCION:TALAR_ARBOL:${/\b(\d{1,2})\b/.exec(t)?.[1] || 1}]`;
  if (/\b(madera|tronco\w*|tala\w*|arbol\w*)\b/.test(t)) return `¡Voy por madera! [ACCION:PICAR:log:${cantidad}]`;
  if (/\b(pica|picar|mina|minar|consigue)\b.*\bpiedra\b/.test(t)) return `¡Voy por piedra! [ACCION:PICAR:stone:${cantidad}]`;
  if (/\b(bajate|baja\w*)\b/.test(t)) return '¡Me bajo! [ACCION:BAJAR]';
  if (/\b(subete|sube\w*|monta\w*)\b/.test(t)) return '¡Allá voy! [ACCION:MONTAR]';
  const herramienta = /\b(?:equipa\w*|ponte|agarra\w*)\b.*\b(espada|pico|hacha|pala|azada|escudo|arco|ballesta|antorcha)\b/.exec(t);
  if (herramienta) return `Me lo pongo. [ACCION:EQUIPAR:${herramienta[1]}]`;
  if (/\b(cosech\w*)\b/.test(t)) return '¡A cosechar! [ACCION:COSECHAR]';
  const presa = /\b(?:caza\w*|mata\w*|ataca\w*|pega\w*)\b.*?\b(chanch\w*|cerd\w*|vacas?|ovejas?|gallinas?|pollos?|conejos?|zombis?|esqueletos?|aranas?)\b/.exec(t);
  if (presa) return `¡Voy! [ACCION:CAZAR:${presa[1]}:${/\b(\d{1,2})\b/.exec(t)?.[1] || 1}]`;
  if (/\b(polvo de hueso|abona\w*)\b/.test(t)) return 'Les echo un poco de abono. [ACCION:ABONAR]';
  if (/\b(planta\w*|siembr\w*)\b.*\barbol\w*/.test(t)) return '¡Voy a plantar! [ACCION:PLANTAR_ARBOL]';
  if (/\b(siembr\w*|sembr\w*|planta\w*)\b/.test(t)) return '¡A sembrar! [ACCION:SEMBRAR]';
  if (/\b(dame|darme|entrega\w*|pasame)\b/.test(t)) return '¡Toma! [ACCION:DAR]';
  const ir = /\b(?:ve|ir|vete|regresa|vuelve|vamos) a(?:l| la)?\s+(\w+)/.exec(t);
  if (ir) return `¡En camino! [ACCION:IR_A:${ir[1]}]`;
  return null;
}

// Portales, Nether, End y élitros (aventura.js): se le prestan las habilidades de aquí.
const aventura = crearAventura({
  get bot() { return bot; },
  Vec3, goals, dormir, g,
  listo: () => botListo,
  verificar: (t) => verificar(t),
  decir: (...x) => decir(...x),
  fresca: (x) => alma.fresca(x),
  contar: (x) => contar(x),
  picar: (...x) => picar(...x),
  irHasta: (...x) => irHasta(...x),
  cerca: (...x) => cerca(...x),
  conLimite: (...x) => conLimite(...x),
  recogerItems: (...x) => recogerItems(...x),
  equiparArma: () => equiparArma(),
  prepararNether: (t) => prepararNether(t),
  movimientosEscalada: () => movimientosEscalada(),
  indiceMeta: (...x) => indiceMeta(...x),
  registrarAccion: (x) => registrarAccion(x),
  guardarLugar: (...x) => guardarLugar(...x),
  jugador: () => entidadJugador(),
  alCambiarDimension: () => {
    rastro = null;
    ruta = [];
    bot.pathfinder.setGoal(null);
    movSeguir = crearMovimientos({ colocaBloques: aventura.enPeligro() });
    movTrabajo = crearMovimientos({ colocaBloques: true });
  }
});

// ============================================================================
// 6. HABILIDADES FÍSICAS
// ============================================================================
class Cancelada extends Error {}

function verificar(t) {
  if (t.cancelada || !botListo) throw new Cancelada('tarea cancelada');
}

async function esperarCalma(t) {
  verificar(t);
  let sinEnemigos = 0;
  while (subiendo && botListo) { // primero respirar
    await dormir(200);
    verificar(t);
  }
  while (enCombate) {
    await dormir(300);
    verificar(t);
    // Red de seguridad: "en combate" sin ningún monstruo a 16 bloques durante 20 s es un estado colgado.
    sinEnemigos = botListo && !escondite && !escondiendose && hostilesCerca(16).length === 0 ? sinEnemigos + 300 : 0;
    if (sinEnemigos >= 20_000) {
      console.log('[Combate] Sin enemigos cerca desde hace 20 s: doy el combate por terminado.');
      huyendoDe = null;
      cubriendose = false;
      terminarCombate();
    }
  }
}

function conLimite(promesa, ms, alVencer) {
  let reloj;
  const limite = new Promise((_, reject) => {
    reloj = setTimeout(() => {
      alVencer?.();
      reject(new Error('tiempo agotado'));
    }, ms);
  });
  promesa.catch(() => {}); // si vence el límite, el rechazo tardío ya no importa
  return Promise.race([promesa, limite]).finally(() => clearTimeout(reloj));
}

const soltarRuta = () => { if (botListo) bot.pathfinder.setGoal(null); };

/** Construcciones del jugador que Luna nunca rompe para abrirse camino. */
const REGEX_CONSTRUCCION =
  /planks|door|glass|_bed$|chest|barrel|furnace|smoker|crafting_table|stairs|slab|fence|wool|carpet|bricks|shulker|sign|bookshelf|torch|lantern|anvil|_bars$|farmland|spawner|concrete|_wall$|enchanting|brewing|hopper|rail|piston|lectern|composter/;

// Se abren con la mano todas menos la de hierro. Las trampillas no cuentan.
const esPuerta = (bloque) => Boolean(bloque) && /_door$/.test(bloque.name) && bloque.name !== 'iron_door';

/** El pathfinder ve las puertas como muros, incluso abiertas. Aquí son un paso, pero solo de frente. */
class MovimientosLuna extends Movements {
  getBlock(pos, dx, dy, dz) {
    const b = super.getBlock(pos, dx, dy, dz);
    if (esPuerta(b)) {
      b.safe = true;
      b.physical = false;
      b.height = pos.y + dy;
    }
    return b;
  }

  hayPuerta(node, dx, dz) {
    return esPuerta(this.bot.blockAt(new Vec3(node.x + dx, node.y, node.z + dz), false));
  }

  getMoveDiagonal(node, dir, neighbors) {
    if (this.hayPuerta(node, 0, 0) || this.hayPuerta(node, dir.x, dir.z) || this.hayPuerta(node, dir.x, 0) || this.hayPuerta(node, 0, dir.z)) return;
    super.getMoveDiagonal(node, dir, neighbors);
  }

  /** Con soloTorre, los andamios van en vertical: sin puentes ni escaleras difíciles de desmontar. */
  sinPuentes(mover, neighbors) {
    const antes = neighbors.length;
    mover();
    if (this.soloTorre && neighbors.length > antes && neighbors.at(-1).toPlace.some((p) => !p.useOne)) neighbors.pop();
  }

  getMoveForward(node, dir, neighbors) {
    this.sinPuentes(() => super.getMoveForward(node, dir, neighbors), neighbors);
  }

  getMoveJumpUp(node, dir, neighbors) {
    this.sinPuentes(() => super.getMoveJumpUp(node, dir, neighbors), neighbors);
  }

  getMoveParkourForward(node, dir, neighbors) {
    if (this.hayPuerta(node, 0, 0) || this.hayPuerta(node, dir.x, dir.z)) return;
    super.getMoveParkourForward(node, dir, neighbors);
  }
}

function crearMovimientos({ colocaBloques, permitidos = [] }) {
  const mov = new MovimientosLuna(bot);
  mov.allowSprinting = true;
  mov.allowParkour = true;
  mov.allow1by1towers = false;
  mov.canOpenDoors = true; // en pathfinder solo afecta a puertas de valla
  mov.canDig = true;
  mov.digCost = 4; // rodear antes que excavar, como haría una persona
  if (!colocaBloques) mov.scafoldingBlocks = [];
  // Nadar por arriba, bien; bucear, solo si no hay otra manera.
  mov.exclusionAreasStep.push((b) => (b.name === 'water' && b.position && hondura(b.position, 3) > 2 ? 20 : 0));
  for (const bloque of bot.registry.blocksArray) {
    if (REGEX_CONSTRUCCION.test(bloque.name)) mov.blocksCantBreak.add(bloque.id);
  }
  for (const id of permitidos) mov.blocksCantBreak.delete(id);
  // Los portales no son un atajo: buscando sitio para disparar pisó la salida del End. Cruzarlos es otra orden (cruzarPortal).
  for (const id of idsDeBloques('end_portal', 'nether_portal', 'end_gateway')) mov.blocksToAvoid.add(id);
  return aventura.prudencia(mov);
}

/** Camina hasta un objetivo; si un combate la interrumpe, retoma el camino después. */
async function irHasta(objetivo, t, { limiteMs = 90_000, intentos = 3, movimientos = movTrabajo } = {}) {
  let fallos = 0;
  for (;;) {
    await esperarCalma(t);
    try {
      bot.pathfinder.thinkTimeout = Math.max(bot.pathfinder.thinkTimeout, 8_000);
      bot.pathfinder.setMovements(movimientos);
      await conLimite(bot.pathfinder.goto(objetivo), limiteMs, soltarRuta);
      verificar(t);
      // pathfinder también "resuelve" cuando no hay ruta: se comprueba la llegada real.
      if (objetivo.isEnd(bot.entity.position.floored())) return;
      throw new Error('no llegué al destino');
    } catch (err) {
      verificar(t);
      if (enCombate) continue;
      if (++fallos >= intentos || err.message === 'tiempo agotado') throw err;
      await dormir(300);
    }
  }
}

const cerca = (pos, rango) => new goals.GoalNear(pos.x, pos.y, pos.z, rango);

/** Movimientos de último recurso: puede subir apilando bloques y excavar escalones. */
function movimientosEscalada() {
  const mov = crearMovimientos({ colocaBloques: true });
  mov.allow1by1towers = true;
  mov.digCost = 2;
  // Una persona con toda la vida se tira de 8 o 10 bloques antes que quedarse atascada arriba. Se guarda 6 corazones.
  if (!aventura.enPeligro()) mov.maxDropDown = Math.max(4, Math.min(11, Math.round(bot.health) - 12 + 3));
  return mov;
}

/**
 * Para viajes difíciles (mucho desnivel): primero camina normal y, si no encuentra ruta,
 * piensa más tiempo y se permite subir apilando bloques o excavando escalones.
 */
async function irDificil(objetivo, t) {
  try {
    await irHasta(objetivo, t, { limiteMs: 60_000, intentos: 2 });
    return;
  } catch (err) {
    verificar(t);
    console.log(`[Ruta] Camino normal fallido (${err.message}); probando a escalar.`);
  }
  const pensarAntes = bot.pathfinder.thinkTimeout;
  bot.pathfinder.thinkTimeout = 25_000;
  try {
    await irHasta(objetivo, t, { limiteMs: 150_000, intentos: 2, movimientos: movimientosEscalada() });
  } finally {
    bot.pathfinder.thinkTimeout = pensarAntes;
  }
}

// Vigilante de atascos: si lleva un rato sin avanzar hacia su meta, prueba soluciones cada vez más fuertes.
const atasco = { ancla: null, segundos: 0 };

function bloqueDelante() {
  const destino = ruta[0] || bot.pathfinder.goal;
  if (!destino || destino.x === undefined) return [];
  const yo = bot.entity.position;
  const dx = Math.sign(Math.round(destino.x - yo.x));
  const dz = Math.sign(Math.round(destino.z - yo.z));
  if (!dx && !dz) return [];
  const base = yo.floored().offset(dx, 0, dz);
  return [base.offset(0, 1, 0), base].map((p) => bot.blockAt(p)).filter((b) => b && b.boundingBox === 'block');
}

async function instintoDesatasco() {
  const meta = bot.pathfinder.goal;
  const ocupada = !meta || enCombate || bot.isSleeping || bot.vehicle || bot.targetDigBlock || bot.pathfinder.isMining() ||
    bot.pathfinder.isBuilding() || usandoPuerta || bot.autoEat.isEating || bot.currentWindow;
  const pos = bot.entity.position;
  if (ocupada || meta.isEnd(pos.floored())) {
    atasco.ancla = null;
    atasco.segundos = 0;
    return;
  }
  if (!atasco.ancla || pos.distanceTo(atasco.ancla) > 1) {
    atasco.ancla = pos.clone();
    atasco.segundos = 0;
    return;
  }
  atasco.segundos++;

  // Lo está siguiendo y no hay camino (un hoyo, un acantilado, una cueva): escala o excava enseguida, sin esperar 16 s.
  const tras = !tarea && modo === 'SEGUIR' && entidadJugador();
  if (tras && meta.entity === tras && tras.position.distanceTo(pos) > 5) {
    if (atasco.segundos === 3) escalarHaciaJugador();
  }

  if (atasco.segundos === 5) {
    // Paso 1: un salto hacia delante suele librarla de esquinas, vallas y bordes.
    console.log('[Atasco] Sin avanzar 5 s: salto.');
    bot.setControlState('jump', true);
    await dormir(500);
    if (botListo) bot.setControlState('jump', false);
  } else if (atasco.segundos === 10 && !escalandoHaciaTi) {
    // Paso 2: picar lo que tiene delante, si no es parte de una construcción.
    const bloques = bloqueDelante().filter((b) => movTrabajo.safeToBreak(b));
    console.log(`[Atasco] Sin avanzar 10 s: ${bloques.length ? `pico ${bloques.map((b) => b.name).join(', ')}` : 'recalculo la ruta'}.`);
    for (const b of bloques) {
      try {
        await bot.tool.equipForBlock(b, {});
        await conLimite(bot.dig(b, true), 8_000, () => botListo && bot.targetDigBlock && bot.stopDigging());
      } catch (err) {
        console.log('[Atasco]', err.message);
      }
    }
    if (botListo && bot.pathfinder.goal === meta) bot.pathfinder.setGoal(meta, meta instanceof goals.GoalFollow || meta instanceof GoalHuir);
  } else if (atasco.segundos === 16) {
    // Paso 3: rehacer la ruta permitiéndose escalar.
    if (aventura.enPeligro()) return escalarHaciaJugador();
    console.log('[Atasco] Sin avanzar 16 s: intento escalar.');
    bot.pathfinder.setMovements(movimientosEscalada());
  }
}

// Último sitio donde supo del jugador. Más allá de unos 100 bloques el servidor ya no manda su posición, pero desde la
// 1.21.6 la barra localizadora sí dice hacia dónde está: sin esto, si se quedaba atrás, se quedaba para siempre.
let rastro = null; // { x, z, y?, hora }
const dondeAnda = () => entidadJugador()?.position || (rastro && Date.now() - rastro.hora < 10 * 60_000 ? rastro : null);

function seguirBarraLocalizadora({ operation, waypoint }) {
  const id = bot.players?.[CONFIG.jugador]?.uuid;
  if (!id || waypoint?.uuid !== id || operation === 'untrack' || !waypoint.data) return;
  const d = waypoint.data;
  const hora = Date.now();
  if (waypoint.type === 'vec3i') rastro = { x: d.x, y: d.y, z: d.z, hora };
  else if (waypoint.type === 'chunk') rastro = { x: d.chunkX * 16 + 8, z: d.chunkZ * 16 + 8, hora };
  else if (waypoint.type === 'azimuth' && bot.entity) {
    const yo = bot.entity.position; // muy lejos solo se sabe la dirección (en ángulo de Minecraft)
    rastro = { x: yo.x - Math.sin(d) * 96, z: yo.z + Math.cos(d) * 96, hora };
  }
}

/** Un tramo de hasta 40 bloques hacia el rastro: el pathfinder solo conoce los chunks cargados. */
function metaHacia(sitio) {
  const yo = bot.entity.position;
  const dx = sitio.x - yo.x;
  const dz = sitio.z - yo.z;
  const lejos = Math.hypot(dx, dz);
  const parte = Math.min(1, 40 / Math.max(lejos, 1));
  return new goals.GoalNearXZ(yo.x + dx * parte, yo.z + dz * parte, lejos > 40 ? 6 : 3);
}

/** Va hacia el jugador hasta volver a verlo (como mucho, unos 600 bloques). */
async function alcanzarJugador(t) {
  for (let tramo = 0; tramo < 15 && !entidadJugador() && dondeAnda(); tramo++) {
    const sitio = dondeAnda();
    if (Math.hypot(sitio.x - bot.entity.position.x, sitio.z - bot.entity.position.z) < 5) break;
    await irHasta(metaHacia(sitio), t, { limiteMs: 45_000, intentos: 2 });
  }
  return Boolean(entidadJugador());
}

let ultimoPortalSeguido = 0;
let ultimoAlcanzar = 0;
let llamadaHasta = 0; // la acaban de llamar: ir con él va antes que pelear por gusto
let escalandoHaciaTi = false;

/** Siguiéndolo no encuentra camino (está arriba, en un hoyo, al otro lado de un muro): se permite apilar bloques y excavar. */
function escalarHaciaJugador() {
  const jugador = entidadJugador();
  if (aventura.estado.esquivando || escalandoHaciaTi || tarea || enCombate || modo !== 'SEGUIR' || !jugador || bot.pathfinder.goal?.entity !== jugador) return;
  if (jugador.position.distanceTo(bot.entity.position) < 5) return;
  if (aventura.enPeligro()) { // aquí un mal paso es la muerte: nada de atajos, un puente recto y agachada
    if (Date.now() - ultimoAlcanzar < 12_000) return;
    ultimoAlcanzar = Date.now();
    ejecutarPlan([['ALCANZAR']]).catch((err) => console.error('[Plan]', err.message));
    return;
  }
  console.log('[Ruta] No hay camino andando hasta el jugador: pruebo escalando.');
  escalandoHaciaTi = true;
  bot.pathfinder.thinkTimeout = 8_000;
  bot.pathfinder.setMovements(movimientosEscalada());
}

// Siguiéndolo: cuándo se acercó por última vez. Si en 30 s no avanza, pide ayuda y descansa, en vez de insistir sin fin.
const avance = { mejor: Infinity, hora: 0, meta: null };
let atrapada = null; // { desde, jugador: dónde estaba él }
let ultimaAyuda = 0;
const olvidarAtasco = () => { atrapada = null; avance.mejor = Infinity; avance.hora = Date.now(); avance.meta = null; };

/** true = se quedó atrapada y está esperando ayuda: que no siga buscando camino. */
function esperandoAyuda(jugador) {
  const lejos = jugador.position.distanceTo(bot.entity.position);
  const ahora = Date.now();
  if (atrapada) {
    // Lo vuelve a intentar si él se mueve (quizá ahora sí hay paso) o al minuto, por si le abrieron camino.
    if (jugador.position.distanceTo(atrapada.jugador) < 5 && ahora - atrapada.desde < 60_000 && lejos > 3.5) return true;
    olvidarAtasco();
    return false;
  }
  if (lejos < 5 || !avance.meta || avance.meta.distanceTo(jugador.position) > 3 || lejos < avance.mejor - 1 || ahora - avance.visto > 4_000) {
    avance.mejor = lejos;
    avance.hora = ahora;
    avance.meta = jugador.position.clone();
  }
  avance.visto = ahora; // si estuvo peleando o con otra cosa, ese rato no cuenta
  if (ahora - avance.hora < 30_000) return false;
  atrapada = { desde: ahora, jugador: jugador.position.clone() };
  bot.pathfinder.setGoal(null);
  escalandoHaciaTi = false;
  console.log(`[Atrapada] 30 s sin acercarme (a ${lejos.toFixed(0)} bloques): pido ayuda y descanso.`);
  if (ahora - ultimaAyuda > 2 * 60_000) {
    ultimaAyuda = ahora;
    animo.sentir('miedo', 0.3, 'te quedaste atrapada');
    decir(alma.fresca(['¡Ayúdame! Me quedé atrapada y no puedo salir.', 'No encuentro cómo salir de aquí. ¿Me ayudas?', 'Estoy atrapada. ¿Me abres paso, porfa?', '¿Vienes por mí? No puedo salir de aquí.'])
      .replace('atrapada', g('atrapada', 'atrapado')), { recordar: true });
  }
  return true;
}

function seguirJugador() {
  const jugador = entidadJugador();
  if (jugador) rastro = { x: jugador.position.x, y: jugador.position.y, z: jugador.position.z, hora: Date.now() };
  if (bot.vehicle) {
    // Montada no puede caminar. Si va sola y el jugador se aleja a pie, se baja para seguirlo.
    if (bot.pathfinder.goal) bot.pathfinder.setGoal(null);
    if (!viajeCompartido && jugador && !jugador.vehicle && jugador.position.distanceTo(bot.entity.position) > 8) bajarse();
    return;
  }
  // Desapareció justo en un portal: cruzó. Lo sigue por ahí.
  if (!jugador && rastro?.y !== undefined && Date.now() - rastro.hora < 60_000 && Date.now() - ultimoPortalSeguido > 40_000) {
    const portal = aventura.buscarPortal(undefined, 48);
    if (portal && Math.hypot(portal.x - rastro.x, portal.z - rastro.z) < 5 && Math.abs(portal.y - rastro.y) < 5) {
      ultimoPortalSeguido = Date.now();
      console.log('[Portal] El jugador cruzó un portal: voy detrás.');
      decir(alma.fresca(['Espérame, cruzo contigo.', '¡No me dejes de este lado!', 'Voy detrás de ti por el portal.']));
      ejecutarPlan([['CRUZAR_PORTAL']]).catch((err) => console.error('[Plan]', err.message));
      return;
    }
  }
  if (!jugador) {
    const sitio = dondeAnda();
    if (!sitio || Math.hypot(sitio.x - bot.entity.position.x, sitio.z - bot.entity.position.z) < 5) {
      if (bot.pathfinder.goal) bot.pathfinder.setGoal(null);
    } else if (!bot.pathfinder.goal || bot.pathfinder.goal.entity || bot.pathfinder.goal.isEnd(bot.entity.position.floored())) {
      bot.pathfinder.setMovements(movSeguir);
      bot.pathfinder.setGoal(metaHacia(sitio));
    }
    return;
  }
  if (esperandoAyuda(jugador)) return;
  // Ya llegó después de escalar: vuelve a caminar normal (sin ir dejando bloques por el camino).
  if (escalandoHaciaTi && jugador.position.distanceTo(bot.entity.position) < 4) {
    escalandoHaciaTi = false;
    bot.pathfinder.setMovements(movSeguir);
  }
  if (bot.pathfinder.goal?.entity === jugador) return;
  escalandoHaciaTi = false;
  bot.pathfinder.thinkTimeout = 3_000; // persiguiendo a alguien que se mueve, mejor decidir rápido y corregir
  bot.pathfinder.setMovements(movSeguir);
  bot.pathfinder.setGoal(new goals.GoalFollow(jugador, 2), true);
}

function ejecutarModo(nuevo) {
  cambiarModo(nuevo);
  if (botListo && nuevo === 'QUIETO' && !enCombate) bot.pathfinder.setGoal(null);
}

async function recogerItems(t, radio = 8) {
  const limite = Date.now() + 15_000;
  const intentos = new Map(); // un ítem puede estar cayendo todavía: se le dan dos oportunidades
  while (Date.now() < limite) {
    await esperarCalma(t);
    const item = bot.nearestEntity(
      (e) => e.name === 'item' && (intentos.get(e.id) || 0) < 2 && e.position.distanceTo(bot.entity.position) < radio
    );
    if (!item) return;
    if (intentos.has(item.id)) await dormir(600);
    intentos.set(item.id, (intentos.get(item.id) || 0) + 1);
    try {
      bot.pathfinder.setMovements(movTrabajo);
      await conLimite(bot.pathfinder.goto(cerca(item.position, 0)), 6_000, soltarRuta);
      await dormir(250);
    } catch {
      verificar(t); // objeto inalcanzable: se prueba con el siguiente
    }
  }
}

/**
 * IDs de bloque para un nombre. Con `parecidos` (solo cuando el jugador pide picar algo concreto) acepta
 * nombres aproximados: "bed" = cualquier cama. Nunca para CONSEGUIR: "torch" rompería las antorchas de la pared.
 */
function bloquesPedidos(nombre, { parecidos = false } = {}) {
  const n = normalizar(nombre).replace('minecraft:', '');
  const { blocksByName } = bot.registry;
  if (['log', 'logs', 'wood', 'madera', 'tronco', 'troncos'].includes(n)) return Object.keys(blocksByName).filter((b) => REGEX_TRONCO.test(b));
  if (['stone', 'piedra', 'cobblestone'].includes(n)) return ['stone', 'cobblestone'];
  if (['dirt', 'tierra'].includes(n)) return ['dirt', 'grass_block'];
  if (n === 'flower' || n === 'flor') return lengua.FLORES.filter((f) => blocksByName[f]);
  if (n.startsWith('flower_')) return lengua.FLORES.filter((f) => blocksByName[f] && lengua.FLOR_A_TINTE[f] === n.slice(7));
  const deColor = /^([a-z]+(?:_[a-z]+)?)_flower$/.exec(n); // la IA a veces lo dice al revés: "yellow_flower"
  if (deColor && !blocksByName[n]) return bloquesPedidos(`flower_${deColor[1]}`);
  if (n === 'tulip') return lengua.FLORES.filter((f) => blocksByName[f] && f.endsWith('_tulip'));
  if (n === 'mushroom') return ['brown_mushroom', 'red_mushroom'];
  const mineral = ['coal', 'iron', 'gold', 'diamond', 'copper', 'redstone', 'lapis', 'emerald'].includes(n) ? `${n}_ore` : n;
  const exactos = [mineral, mineral.endsWith('_ore') ? `deepslate_${mineral}` : null].filter((b) => b && blocksByName[b]);
  // "bed" -> cualquier cama (red_bed...), "hay_bale"/"heno" -> hay_block.
  return exactos.length > 0 || !parecidos ? exactos : nombreParecido(n, Object.keys(blocksByName));
}

// Nombres que el jugador (o la IA) usa para cosas cuyo ID real es otro.
const ALIAS_NOMBRES = {
  cama: 'bed', camas: 'bed', heno: 'hay_block', paca: 'hay_block', pacas: 'hay_block', hay: 'hay_block', hay_bale: 'hay_block',
  hay_bales: 'hay_block', paca_de_heno: 'hay_block', pacas_de_heno: 'hay_block', bala_de_heno: 'hay_block', fardo_de_heno: 'hay_block',
  barril: 'barrel', yunque: 'anvil', calabaza: 'pumpkin', sandia: 'melon', melon: 'melon', trigo: 'wheat', semillas: 'wheat_seeds',
  zanahoria: 'carrot', zanahorias: 'carrot', papa: 'potato', papas: 'potato', patata: 'potato', patatas: 'potato', arena: 'sand',
  grava: 'gravel', vidrio: 'glass', cristal: 'glass', ladrillos: 'bricks', lana: 'wool', huevo: 'egg', huevos: 'egg', hueso: 'bone', huesos: 'bone',
  flecha: 'arrow', flechas: 'arrow', arco: 'bow', ballesta: 'crossbow', manzana: 'apple', manzanas: 'apple', pan: 'bread', esmeralda: 'emerald',
  esmeraldas: 'emerald', diamante: 'diamond', diamantes: 'diamond', carbon: 'coal', barco: 'boat', bote: 'boat', vagoneta: 'minecart'
};
const RELLENO_NOMBRE = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'minecraft']);
const piezasNombre = (n) => n.split('_').filter((p) => p && !RELLENO_NOMBRE.has(p));

/**
 * Nombres reales (de `candidatos`) que corresponden a lo pedido: exacto, alias, cualquier color o madera
 * ("bed" -> red_bed, white_bed...) o, si no, los que comparten más de la mitad de las palabras.
 */
function nombreParecido(pedido, candidatos) {
  const limpio = normalizar(pedido || '').replace('minecraft:', '').trim().replace(/\s+/g, '_');
  if (!limpio) return [];
  const real = ALIAS_NOMBRES[limpio] || ALIAS_ITEMS[limpio] || limpio;
  if (candidatos.includes(real)) return [real];
  const variantes = candidatos.filter((c) => c.endsWith(`_${real}`));
  if (variantes.length > 0) return variantes;
  const buscadas = piezasNombre(real);
  let mejores = [];
  let mejorPuntaje = 0.5; // con exactamente la mitad, "iron_sword" acabaría en "iron_pickaxe"
  for (const c of candidatos) {
    const piezas = piezasNombre(c);
    const puntaje = piezas.filter((p) => buscadas.includes(p)).length / Math.max(piezas.length, buscadas.length);
    if (puntaje > mejorPuntaje) {
      mejores = [c];
      mejorPuntaje = puntaje;
    } else if (puntaje === mejorPuntaje && mejores.length > 0) mejores.push(c);
  }
  return mejores;
}

const NOMBRES_ES = {
  log: 'troncos', stone: 'piedra', cobblestone: 'piedra', dirt: 'tierra', sand: 'arena', gravel: 'grava', coal: 'carbón', coal_ore: 'carbón',
  iron_ore: 'hierro', raw_iron: 'hierro crudo', iron_ingot: 'lingotes de hierro', gold_ingot: 'lingotes de oro', copper_ingot: 'lingotes de cobre',
  raw_gold: 'oro crudo', raw_copper: 'cobre crudo', glass: 'vidrio', charcoal: 'carbón vegetal', cooked_beef: 'carne asada', beef: 'carne cruda', diamond_ore: 'diamante', planks: 'tablones', stick: 'palos',
  crafting_table: 'mesa de crafteo', chest: 'cofre', torch: 'antorchas', furnace: 'horno',
  cow: 'una vaca', mooshroom: 'una champiñaca', pig: 'un cerdo', sheep: 'una oveja', chicken: 'una gallina', rabbit: 'un conejo',
  porkchop: 'chuleta cruda', cooked_porkchop: 'chuleta asada', mutton: 'cordero crudo', cooked_mutton: 'cordero asado',
  goat: 'una cabra', llama: 'una llama', wolf: 'un lobo', cat: 'un gato', fox: 'un zorro', turtle: 'una tortuga', bee: 'una abeja', phantom: 'un fantasma',
  gold_ore: 'oro', copper_ore: 'cobre', redstone_ore: 'redstone', lapis_ore: 'lapislázuli', emerald_ore: 'esmeraldas',
  cooked_chicken: 'pollo asado', cooked_rabbit: 'conejo asado',
  stray: 'un esqueleto de hielo', bogged: 'un esqueleto del pantano', pillager: 'un saqueador',
  zombie: 'zombi', skeleton: 'esqueleto', spider: 'araña', cave_spider: 'araña de cueva', witch: 'bruja', drowned: 'ahogado', husk: 'zombi momificado',
  wooden: 'madera', iron: 'hierro', golden: 'oro', diamond: 'diamante', netherite: 'netherita',
  shield: 'escudo', leather: 'cuero', feather: 'plumas', white_wool: 'lana blanca', book: 'libros', paper: 'papel',
  hay_block: 'pacas de heno', wheat: 'trigo', wheat_seeds: 'semillas de trigo', carrot: 'zanahorias', potato: 'papas',
  beetroot_seeds: 'semillas de remolacha', pumpkin_seeds: 'semillas de calabaza', melon_seeds: 'semillas de sandía', wooden_hoe: 'azada de madera', minecart: 'vagoneta', horse: 'caballo', bow: 'arco', crossbow: 'ballesta',
  sugar_cane: 'caña de azúcar', shears: 'tijeras', bookshelf: 'estantería', rabbit_hide: 'piel de conejo', bucket: 'cubo', water_bucket: 'cubo de agua', sword: 'espada', pickaxe: 'pico', axe: 'hacha', shovel: 'pala', hoe: 'azada'
};

function enEspanol(nombre) {
  if (NOMBRES_ES[nombre]) return NOMBRES_ES[nombre];
  const herramienta = /^(wooden|stone|iron|golden|diamond|netherite)_(sword|pickaxe|axe|shovel|hoe)$/.exec(nombre);
  if (herramienta) return `${NOMBRES_ES[herramienta[2]]} de ${NOMBRES_ES[herramienta[1]]}`;
  if (/_log$/.test(nombre)) return 'troncos';
  if (/(^|_)bed$/.test(nombre)) return 'cama';
  if (/(^|_)(boat|raft)$/.test(nombre)) return 'barco';
  if (/_planks$/.test(nombre)) return 'tablones';
  return lengua.nombreEs(nombre) || nombre.replace(/_/g, ' ');
}

/** "pico de madera" -> "un pico de madera"; "piedra" o "tablones" se quedan igual. */
function un(nombre) {
  const texto = enEspanol(nombre);
  if (/^(espada|hacha|pala|azada|mesa|cama|vagoneta|estantería|ballesta|brújula)(\s|$)/.test(texto)) return `una ${texto}`;
  if (/^(pico|cofre|horno|escudo|cubo|barco|arco|caballo|barril|yunque)(\s|$)/.test(texto)) return `un ${texto}`;
  return !NOMBRES_ES[nombre] && lengua.nombreEs(nombre) ? lengua.conArticulo(texto) : texto;
}

/** En general: "flores", "tintes rojos"; lo que no se cuenta ("piedra") se queda igual. Para "no veo ... por aquí". */
function enGeneral(nombre) {
  const texto = enEspanol(nombre);
  return un(nombre) === texto ? texto : lengua.plural(texto);
}

/** Criatura con artículo: "zombie" -> "un zombi". */
function bicho(nombre) {
  const texto = enEspanol(nombre);
  return /^una? /.test(texto) ? texto : `${/^(araña|bruja)/.test(texto) ? 'una' : 'un'} ${texto}`;
}

/** "3 de piedra", "3 troncos", "1 tronco". */
function cuantos(n, nombre) {
  const texto = enEspanol(nombre);
  if (!NOMBRES_ES[nombre] && lengua.nombreEs(nombre) && un(nombre) !== texto) return n === 1 ? un(nombre) : `${n} ${lengua.plural(texto)}`;
  const [primera, ...resto] = texto.split(' ');
  if (!/s$/.test(primera)) return n === 1 && un(nombre) !== texto ? un(nombre) : `${n} de ${texto}`;
  if (n !== 1) return `${n} ${texto}`;
  return ['1', primera.replace(/ones$/, 'ón').replace(/s$/, ''), ...resto].join(' ');
}

function puedeCosechar(bloque) {
  return !bloque.harvestTools || bot.inventory.items().some((i) => bloque.harvestTools[i.type]);
}

/** Cuánta agua tiene encima ese hueco (0 = no es agua). */
function hondura(pos, tope = 4) {
  let n = 0;
  while (n < tope && bot.blockAt(pos.offset(0, n, 0))?.name === 'water') n++;
  return n;
}

/** Bajo el agua o pegado a lava: por un trozo de hierro no vale la pena ahogarse ni quemarse. */
const CARAS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
const sitioPeligroso = (pos) => CARAS.some(([x, y, z]) => {
  const lado = pos.offset(x, y, z);
  return bot.blockAt(lado)?.name === 'lava' || hondura(lado) > 2;
});

/** Elige el bloque más bajo y accesible; en un árbol, siempre la base del tronco. */
function elegirBloque(ids, descartados) {
  const yo = bot.entity.position;
  const puntuar = (p) => Math.hypot(p.x - yo.x, p.z - yo.z) + (p.y > yo.y ? (p.y - yo.y) * 3 : (yo.y - p.y) * 2);
  for (const distancia of [32, 64]) {
    const candidatos = bot
      .findBlocks({ matching: ids, maxDistance: distancia, count: 120 })
      .filter((p) => !descartados.has(p.toString()) && !sitioPeligroso(p));
    if (candidatos.length === 0) continue;
    // Una copa flotante obliga a hacer torre: mejor otro árbol si lo hay a menos de 30 bloques más.
    const coste = (p) => {
      const suelto = REGEX_TRONCO.test(bot.blockAt(p).name) && !ids.includes(bot.blockAt(p.offset(0, -1, 0))?.type);
      return puntuar(p) + (suelto && alturaSobreSuelo(p) > 4 ? 30 : 0);
    };
    const bases = new Map(candidatos.map((p) => [p, coste(p)]));
    let mejor = candidatos.reduce((a, b) => (bases.get(b) < bases.get(a) ? b : a));
    if (REGEX_TRONCO.test(bot.blockAt(mejor).name)) {
      for (;;) {
        const abajo = mejor.offset(0, -1, 0);
        if (descartados.has(abajo.toString()) || !ids.includes(bot.blockAt(abajo)?.type)) break;
        mejor = abajo;
      }
    }
    return bot.blockAt(mejor);
  }
  return null;
}

function abandonarRecoleccion() {
  if (!botListo) return;
  // Lista nueva de objetivos: si la recolección vieja despierta, no encontrará nada que hacer.
  bot.collectBlock.targets.clear();
  bot.collectBlock.targets = new bot.collectBlock.targets.constructor(bot);
  if (bot.targetDigBlock) bot.stopDigging();
  bot.pathfinder.setGoal(null);
}

/** Como GoalLookAtBlock, pero midiendo desde los ojos: el original solo alcanza 2 bloques de alto. */
class GoalAlcanzar extends goals.GoalLookAtBlock {
  isEnd(nodo) {
    const ojos = new Vec3(Math.floor(nodo.x) + 0.5, nodo.y + 1.62, Math.floor(nodo.z) + 0.5);
    const direccion = this.pos.offset(0.5, 0.5, 0.5).minus(ojos);
    const distancia = direccion.norm();
    if (distancia > 4.4) return false;
    if (distancia < 1) return true;
    const visto = this.world.raycast(ojos, direccion.normalize(), distancia + 0.5, (b, rayo) => !/_leaves$/.test(b.name) && rayo.intersect(b.shapes, b.position));
    return Boolean(visto) && visto.position.equals(this.pos);
  }
}

const ANDAMIOS = ['dirt', 'cobblestone', 'cobbled_deepslate', 'netherrack'];
let andamios = null; // bloques puestos por la torre actual; null = no está construyendo

/** Apunta cada bloque que coloca mientras sube, para poder quitarlo después. */
function vigilarColocacion() {
  const original = bot.placeBlock;
  bot.placeBlock = async (referencia, cara) => {
    const destino = referencia.position.plus(cara);
    if (andamios && !andamios.some((p) => p.equals(destino))) andamios.push(destino);
    return original(referencia, cara);
  };
}

/** Bloques de aire, hojas o tronco que hay entre el suelo y ese bloque. */
function alturaSobreSuelo(pos) {
  for (let n = 1; n <= 24; n++) {
    const b = bot.blockAt(pos.offset(0, -n, 0));
    if (b && b.boundingBox === 'block' && !/_leaves$|_log$/.test(b.name)) return n - 1;
  }
  return Infinity;
}

const VECINOS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z])));

/**
 * Todos los troncos conectados a ese, del más bajo al más alto.
 * Devuelve [] si no tiene hojas naturales: entonces es una construcción y no se toca.
 */
function troncosDelArbol(origen) {
  const tipo = bot.blockAt(origen).type;
  const vistos = new Set([origen.toString()]);
  const arbol = [origen];
  let natural = false;
  for (let i = 0; i < arbol.length && arbol.length < 200; i++) {
    for (const [x, y, z] of VECINOS) {
      const pos = arbol[i].offset(x, y, z);
      const clave = pos.toString();
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      const b = bot.blockAt(pos);
      if (b?.type === tipo && Math.hypot(pos.x - origen.x, pos.z - origen.z) <= 7) arbol.push(pos);
      // Las hojas que coloca un jugador son "persistent"; las de un árbol, no.
      else if (b && /_leaves$/.test(b.name) && String(b.getProperties().persistent) !== 'true') natural = true;
    }
  }
  return natural ? arbol.sort((a, b) => a.y - b.y) : [];
}

/** Reúne tierra suficiente para llegar hasta `cima`. Devuelve false si el tronco está demasiado alto. */
async function prepararTorre(bloque, cima, t) {
  if (alturaSobreSuelo(bloque.position) - 2 > 14) return false;
  const necesarios = Math.min(14, alturaSobreSuelo(bloque.position) - 2 + cima.y - bloque.position.y);
  const disponibles = ANDAMIOS.reduce((n, nombre) => n + contar(nombre), 0);
  if (disponibles < necesarios) await picar('dirt', necesarios - disponibles, t);
  return ANDAMIOS.reduce((n, nombre) => n + contar(nombre), 0) >= necesarios;
}

/** Baja quitando la torre de arriba abajo, como haría una persona. */
async function desmontarTorre(t) {
  const puestos = [...(andamios || [])];
  puestos.sort((a, b) => b.y - a.y);
  for (const pos of puestos) {
    await esperarCalma(t);
    const bloque = bot.blockAt(pos);
    if (!bloque || !ANDAMIOS.includes(bloque.name)) continue;
    try {
      if (bot.entity.position.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.4) {
        await irHasta(new GoalAlcanzar(pos, bot.world), t, { limiteMs: 15_000, intentos: 1, movimientos: movSeguir });
      }
      await conLimite(bot.dig(bloque, true), 10_000, () => botListo && bot.targetDigBlock && bot.stopDigging());
      await dormir(350); // deja que caiga al siguiente escalón
    } catch (err) {
      verificar(t);
      console.log(`[Torre] No pude quitar ${pos}: ${err.message}`);
    }
  }
  andamios = null;
}

/** Pica un bloque ya alcanzable. Si el bloque cayó pero su ítem no llega, no se queda esperándolo. */
async function picarBloque(bloque) {
  // En el aire se pica 5 veces más lento: espera a terminar el salto.
  for (let i = 0; i < 30 && !bot.entity.onGround && !bot.entity.isInWater; i++) await dormir(50);
  // collectBlock volvería a caminar si está más alto de lo que él cree alcanzar: se pica directamente.
  if (!new goals.GoalLookAtBlock(bloque.position, bot.world).isEnd(bot.entity.position.floored())) {
    await bot.tool.equipForBlock(bloque, { requireHarvest: true });
    await conLimite(bot.dig(bloque, true), 25_000, () => botListo && bot.targetDigBlock && bot.stopDigging());
    await dormir(700); // tiempo para que el ítem caiga
    return;
  }
  let rotoDesde = 0;
  const vigia = setInterval(() => {
    if (!botListo || bot.blockAt(bloque.position)?.type === bloque.type) return;
    rotoDesde ||= Date.now();
    if (Date.now() - rotoDesde > 4_000) {
      clearInterval(vigia);
      abandonarRecoleccion();
    }
  }, 250);
  try {
    await conLimite(bot.collectBlock.collect(bloque), 25_000, abandonarRecoleccion);
  } finally {
    clearInterval(vigia);
  }
}

/** Descarta el bloque; en un árbol, también el resto del tronco que tiene encima. */
function descartar(bloque, ids, descartados) {
  let pos = bloque.position;
  do {
    descartados.add(pos.toString());
    pos = pos.offset(0, 1, 0);
  } while (REGEX_TRONCO.test(bloque.name) && ids.includes(bot.blockAt(pos)?.type));
}

/** Cuántos ítems lleva de los que sueltan esos bloques (stone -> cobblestone, coal_ore -> coal...). */
function contarBotin(ids) {
  const botin = new Set(ids.flatMap((id) => [bot.registry.blocks[id].name, ...bot.registry.blocks[id].drops.map((d) => bot.registry.items[d]?.name)]));
  return bot.inventory.items().reduce((n, i) => (botin.has(i.name) ? n + i.count : n), 0);
}

const ARBOL_ENTERO = Infinity;
const ARBOL_NORMAL = 9; // troncos que le pueden quedar a un árbol para que valga la pena terminarlo
// Troncos que quedaron del último árbol: el siguiente encargo de madera empieza por ahí y no por otro árbol.
let arbolPendiente = [];

/** Pica hasta tener `cantidad` bloques recogidos de verdad (ARBOL_ENTERO = el árbol más cercano completo). Devuelve cuántos consiguió. */
async function picar(nombre, cantidad, t, { parecidos = false, sinExplorar = false } = {}) {
  const nombres = bloquesPedidos(nombre, { parecidos });
  if (nombres.length === 0) return 0;
  const ids = idsDeBloques(...nombres);
  const movimientos = crearMovimientos({ colocaBloques: true, permitidos: ids });
  // Las torres solo existen para talar: al caminar sigue moviéndose como una persona.
  const movTorre = crearMovimientos({ colocaBloques: true, permitidos: ids });
  movTorre.allow1by1towers = true;
  movTorre.soloTorre = true;
  movTorre.scafoldingBlocks = ANDAMIOS.map((n) => bot.registry.itemsByName[n]?.id).filter((id) => id !== undefined);
  const descartados = new Set();
  // Con madera termina siempre el árbol empezado (aunque sobren troncos): un árbol a medias queda feo
  // y, en el siguiente encargo, la haría ir a por otro árbol.
  const esMadera = nombres.some((n) => REGEX_TRONCO.test(n));
  const sigueAhi = (p) => !descartados.has(p.toString()) && ids.includes(bot.blockAt(p)?.type);
  let arbol = esMadera
    ? arbolPendiente.filter((p) => sigueAhi(p) && p.distanceTo(bot.entity.position) < 24)
    : []; // troncos que quedan del árbol actual: no pasa a otro hasta acabarlo
  let picados = 0;
  // Un árbol normal se termina (a medias queda feo). Un abeto o una jungla gigante, no: por un pico de madera
  // se quedaba talando más de 100 troncos.
  const quedaArbol = () => esMadera && arbol.length <= ARBOL_NORMAL && arbol.some(sigueAhi);

  const siguienteBloque = () => {
    for (let i = 0; i < 40; i++) {
      arbol = arbol.filter(sigueAhi);
      if (arbol.length > 0 && (picados < cantidad || quedaArbol())) return bot.blockAt(arbol[0]);
      if (picados >= cantidad) return null; // ya tiene lo pedido y el árbol está terminado
      const bloque = elegirBloque(ids, descartados);
      if (!bloque || !REGEX_TRONCO.test(bloque.name)) return bloque;
      arbol = troncosDelArbol(bloque.position);
      if (arbol.length === 0) descartar(bloque, ids, descartados);
    }
    return null;
  };

  const inicial = contarBotin(ids);
  let exploradoPicar = 0;
  let enTorre = 0;
  let inalcanzables = 0;
  let perdidos = 0; // bloques rotos cuyo ítem quedó fuera de su alcance

  for (let vuelta = 0; vuelta < 3; vuelta++) {
    while ((picados < cantidad || quedaArbol()) && perdidos < 4 && inalcanzables < 6) {
      await esperarCalma(t);
      let bloque = siguienteBloque();
      if (!bloque && exploradoPicar < 2 && !sinExplorar) {
        exploradoPicar++;
        decir(alma.fresca([`No veo ${enGeneral(nombre)} por aquí, voy a buscar más lejos.`, `Aquí no hay ${enGeneral(nombre)}. Camino un poco.`, `¿Dónde habrá ${enGeneral(nombre)}? Voy a explorar.`]));
        await explorar(t);
        bloque = siguienteBloque();
      }
      if (!bloque) break;
      if (cantidad === ARBOL_ENTERO) cantidad = Math.min(arbol.length, 30); // los gigantes pasan de 100

      if (!puedeCosechar(bloque)) {
        // Fabrica el pico más sencillo que sirva para ese mineral.
        const pico = ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe'].find((n) => bloque.harvestTools[bot.registry.itemsByName[n]?.id]);
        if (!pico) {
          decir(`Necesito una herramienta mejor para sacar ${enEspanol(nombre)}.`);
          break;
        }
        if (!(await fabricar(pico, 1, t))) break;
        continue;
      }

      bot.collectBlock.movements = movimientos;
      const antes = contarBotin(ids);
      let interrumpida = false;
      try {
        const distancia = bloque.position.distanceTo(bot.entity.position);
        const alto = REGEX_TRONCO.test(bloque.name) && alturaSobreSuelo(bloque.position) > 4;
        if (alto && !andamios) {
          const cima = arbol[(esMadera ? arbol.length : Math.min(arbol.length, cantidad - picados)) - 1] || bloque.position;
          if (!(await prepararTorre(bloque, cima, t))) throw new Error('demasiado alto');
          andamios = [];
        }
        // Una flor o una caña no tienen cuerpo: "verlas" con un rayo es imposible, basta con tenerlas a mano.
        if (bloque.boundingBox === 'empty') await acercarseA(bloque.position, t, 12_000 + distancia * 1_200);
        else await irHasta(new GoalAlcanzar(bloque.position, bot.world), t, {
          limiteMs: 12_000 + distancia * 1_200 + (alto ? 20_000 : 0),
          intentos: 1,
          movimientos: alto ? movTorre : movimientos
        });
        await picarBloque(bloque);
      } catch (err) {
        verificar(t);
        interrumpida = enCombate;
        console.log(`[Picar] ${bloque.name} ${bloque.position}: ${err.message}`);
      }
      verificar(t);
      // collectBlock puede terminar sin picar (bloque inseguro): solo cuenta si desapareció.
      if (bot.blockAt(bloque.position)?.type === bloque.type) {
        if (!interrumpida && !enCombate) {
          descartar(bloque, ids, descartados);
          inalcanzables++;
        }
        continue;
      }
      await dormir(300);
      if (andamios) {
        picados++; // desde la torre no se baja por cada ítem: se recogen todos al final
        enTorre++;
        continue;
      }
      if (contarBotin(ids) <= antes) await recogerItems(t, 10);
      if (contarBotin(ids) > antes) picados++;
      else perdidos++;
    }
    if (!andamios) break;
    await desmontarTorre(t);
    await dormir(800);
    await recogerItems(t, 12);
    // Solo cuentan los troncos que acabaron en el inventario; si faltan, sigue talando.
    const sinRecoger = Math.min(enTorre, Math.max(0, picados - (contarBotin(ids) - inicial)));
    picados -= sinRecoger;
    perdidos += sinRecoger;
    enTorre = 0;
    if (picados >= cantidad) break;
  }

  if (esMadera) arbolPendiente = arbol.filter(sigueAhi);
  if (perdidos > 0) console.log(`[Picar] ${perdidos} ítems quedaron fuera de alcance.`);
  if (picados > 0) {
    registrarAccion(`Picó ${picados} de ${enEspanol(nombre)}`);
  }
  return picados;
}

const contar = (nombre) => bot.inventory.items().reduce((n, i) => (i.name === nombre ? n + i.count : n), 0);

const ALREDEDOR = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, -1], [1, -1], [-1, 1]];
const REEMPLAZABLES = new Set(['air', 'cave_air', 'short_grass', 'grass']);

function sitioLibre(destino) {
  if (!REEMPLAZABLES.has(bot.blockAt(destino)?.name)) return false;
  if (bot.blockAt(destino.offset(0, -1, 0))?.boundingBox !== 'block') return false;
  if (bot.blockAt(destino.offset(0, 1, 0))?.boundingBox === 'block') return false;
  const centro = destino.offset(0.5, 0, 0.5);
  return !Object.values(bot.entities).some((e) => e.name !== 'item' && e.position.distanceTo(centro) < 0.9);
}

/** Coloca un bloque del inventario cerca de ella. Devuelve el bloque colocado o null. */
async function colocar(nombre, t) {
  await esperarCalma(t);
  const base = bot.entity.position.floored();
  const esCamaItem = /_bed$/.test(nombre);
  for (const [dx, dz] of ALREDEDOR) {
    // La cama ocupa 2 bloques: la cabecera queda hacia donde mira Luna al colocarla (alejándose de ella).
    if (esCamaItem && dx !== 0 && dz !== 0) continue;
    for (const dy of [0, -1, 1]) {
      const destino = base.offset(dx, dy, dz);
      if (!sitioLibre(destino)) continue;
      if (esCamaItem && !sitioLibre(destino.offset(Math.sign(dx), 0, Math.sign(dz)))) continue;
      const item = bot.inventory.items().find((i) => i.name === nombre);
      if (!item) return null;
      try {
        await bot.equip(item, 'hand');
        await bot.placeBlock(bot.blockAt(destino.offset(0, -1, 0)), new Vec3(0, 1, 0));
      } catch (err) {
        // El servidor puede tardar en confirmar: se comprueba el mundo, no la promesa.
        await dormir(400);
        verificar(t);
        if (bot.blockAt(destino)?.name !== nombre) {
          console.log(`[Colocar] ${nombre}: ${err.message}`);
          continue;
        }
      }
      if (nombre === 'chest' || nombre === 'barrel') guardarLugar('cofre', destino);
      if (nombre === 'crafting_table') guardarLugar('mesa', destino);
      if (nombre === 'furnace') guardarLugar('horno', destino);
      if (esCamaItem) guardarLugar('cama', destino);
      return bot.blockAt(destino);
    }
  }
  return null;
}

// Materias primas que Luna sabe conseguir picando.
const FUENTES = {
  cobblestone: 'stone', coal: 'coal_ore', diamond: 'diamond_ore', dirt: 'dirt', sand: 'sand', clay_ball: 'clay',
  raw_iron: 'iron_ore', raw_gold: 'gold_ore', raw_copper: 'copper_ore', redstone: 'redstone_ore', lapis_lazuli: 'lapis_ore',
  sugar_cane: 'sugar_cane'
};
/** Qué bloque hay que picar para conseguir ese material (una flor, un cactus... se pican ellos mismos). */
const fuenteDe = (nombre) => FUENTES[nombre] || (lengua.esNatural(nombre) && bot.registry.blocksByName[nombre] ? nombre : null);
// Materiales que dan los animales. La lana se esquila si lleva tijeras (la oveja sigue viva).
const COLORES_LANA = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const DE_ANIMALES = {
  leather: ['cow', 'mooshroom'], feather: ['chicken'], rabbit_hide: ['rabbit'],
  porkchop: ['pig'], beef: ['cow', 'mooshroom'], mutton: ['sheep'], chicken: ['chicken'], rabbit: ['rabbit'],
  string: ['spider', 'cave_spider'], bone: ['skeleton', 'stray'], spider_eye: ['spider']
};
const esLana = (n) => /_wool$/.test(n) && COLORES_LANA.includes(n.replace(/_wool$/, ''));
const viene_de_animal = (n) => Boolean(DE_ANIMALES[n]) || esLana(n);

/**
 * Posición de un dato dentro de los metadatos de una entidad. Desde la 1.19 minecraft-data trae los nombres;
 * en versiones anteriores se usa la tabla del protocolo de cada época (wiki.vg). -1 = no existe en esa versión.
 */
function indiceMeta(entidad, clave) {
  const indice = bot.registry.entitiesByName[entidad]?.metadataKeys?.indexOf(clave) ?? -1;
  if (indice >= 0 || bot.registry.entitiesByName[entidad]?.metadataKeys) return indice;
  const desde = (v) => bot.registry.version['>='](v);
  const tabla = {
    air_supply: 1,
    pose: desde('1.14') ? 6 : -1,
    living_entity_flags: desde('1.17') ? 8 : desde('1.14') ? 7 : desde('1.10') ? 6 : desde('1.9') ? 5 : -1,
    baby: desde('1.17') ? 16 : desde('1.15') ? 15 : desde('1.14') ? 14 : desde('1.10') ? 12 : desde('1.9') ? 11 : 12,
    wool: desde('1.17') ? 17 : desde('1.15') ? 16 : desde('1.14') ? 15 : desde('1.10') ? 13 : desde('1.9') ? 12 : 16,
    swell_dir: desde('1.17') ? 16 : desde('1.15') ? 15 : desde('1.14') ? 14 : desde('1.10') ? 12 : desde('1.9') ? 11 : 16,
    is_ignited: desde('1.17') ? 18 : desde('1.15') ? 17 : desde('1.14') ? 16 : desde('1.10') ? 14 : desde('1.9') ? 13 : -1
  };
  return tabla[clave] ?? -1;
}

/** Datos de lana de una oveja: color y si ya está esquilada. */
function lanaDe(oveja) {
  const indice = indiceMeta('sheep', 'wool');
  const valor = Number(oveja.metadata?.[indice] ?? 0);
  return { color: COLORES_LANA[valor & 15], esquilada: (valor & 16) !== 0 };
}

async function esquilar(oveja, t) {
  await irHasta(new goals.GoalFollow(oveja, 2), t, { limiteMs: 20_000, intentos: 1 });
  await bot.equip(bot.inventory.items().find((i) => i.name === 'shears'), 'hand');
  await bot.lookAt(oveja.position.offset(0, oveja.height ?? 1, 0), true);
  await bot.activateEntity(oveja);
  await dormir(700);
  await recogerItems(t, 6);
}

/** ¿Qué hay en la superficie de esa columna? 1 = tierra, 0 = agua o lava, 0.5 = no se sabe (lejos). */
function superficie(x, z, yRef) {
  for (let y = Math.floor(yRef) + 24; y >= Math.floor(yRef) - 24; y--) {
    const b = bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z)));
    if (!b) return 0.5;
    if (b.name === 'water' || b.name === 'lava') return 0;
    if (b.boundingBox === 'block' && !/_leaves$/.test(b.name)) return 1;
  }
  return 0.5;
}

const direccionesProbadas = [];

/** Elige hacia dónde explorar: la dirección con más tierra firme y que no haya probado hace poco. */
function mejoresDirecciones(distancia) {
  const yo = bot.entity.position;
  const base = Math.random() * Math.PI * 2;
  return Array.from({ length: 8 }, (_, i) => base + (i * Math.PI) / 4)
    .map((angulo) => {
      let tierra = 0;
      for (let d = 12; d <= distancia; d += 12) tierra += superficie(yo.x + Math.cos(angulo) * d, yo.z + Math.sin(angulo) * d, yo.y);
      const repetida = direccionesProbadas.some((a) => Math.abs(Math.atan2(Math.sin(a - angulo), Math.cos(a - angulo))) < 0.6);
      return { angulo, puntos: tierra - (repetida ? 3 : 0) };
    })
    .sort((a, b) => b.puntos - a.puntos);
}

/** Camina unos 64 bloques hacia la mejor dirección con tierra firme. Si no hay camino, prueba otra. */
async function explorar(t) {
  const distancia = 64;
  for (const { angulo } of mejoresDirecciones(distancia).slice(0, 3)) {
    direccionesProbadas.push(angulo);
    if (direccionesProbadas.length > 6) direccionesProbadas.shift();
    const yo = bot.entity.position;
    const destino = new goals.GoalNearXZ(yo.x + Math.cos(angulo) * distancia, yo.z + Math.sin(angulo) * distancia, 8);
    try {
      await irHasta(destino, t, { limiteMs: 70_000, intentos: 1 });
      return true;
    } catch (err) {
      verificar(t);
      console.log(`[Explorar] Por ahí no (${err.message}); pruebo otra dirección.`);
    }
  }
  return false;
}

/** Consigue `n` de un material de animal: del cofre, esquilando o cazando. */
async function conseguirDeAnimal(material, n, t) {
  const falta = () => n - contar(material);
  if (falta() > 0 && buscarCofre()) await sacarDelCofre((i) => i.name === material, falta(), t).catch(() => {});
  const color = esLana(material) ? material.replace(/_wool$/, '') : null;
  // Para la lana, unas tijeras (2 de hierro) evitan matar ovejas. Solo si ya tiene el hierro.
  if (color && contar('shears') === 0 && contar('iron_ingot') >= 2) await fabricar('shears', 1, t).catch(() => false);
  const intentados = new Set();
  let exploraciones = 0;
  let usadoAvistamiento = false;

  for (let intento = 0; intento < n * 3 + 5 && falta() > 0; intento++) {
    await esperarCalma(t);
    const yo = bot.entity.position;
    const animal = bot.nearestEntity((e) => {
      if (intentados.has(e.id) || esCria(e) || e.position.distanceTo(yo) > 48) return false;
      if (color) return e.name === 'sheep' && lanaDe(e).color === color && !(lanaDe(e).esquilada && contar('shears') > 0);
      return DE_ANIMALES[material].includes(e.name);
    });
    if (!animal) {
      // Primero vuelve a donde los vio la última vez; si no, explora.
      const tipos = color ? ['sheep'] : DE_ANIMALES[material];
      const visto = tipos.map((n) => memoria.avistamientos[n]).filter(Boolean)
        .map((a) => new Vec3(a.x, a.y, a.z)).filter((p) => p.distanceTo(yo) > 24 && p.distanceTo(yo) < 300)
        .sort((a, b) => a.distanceTo(yo) - b.distanceTo(yo))[0];
      if (visto && !usadoAvistamiento) {
        usadoAvistamiento = true;
        decir('Creo que vi por allá, voy a mirar.');
        try {
          await irDificil(cerca(visto, 6), t);
        } catch (err) {
          verificar(t);
          console.log('[Animales]', err.message);
        }
        continue;
      }
      if (exploraciones >= 3) break;
      if (exploraciones === 0) decir('Por aquí no veo animales, voy a buscar más lejos.');
      exploraciones++;
      await explorar(t);
      continue;
    }
    intentados.add(animal.id);
    if (intento === 0) decir(color ? 'Voy por lana.' : `Voy por ${enEspanol(material)}.`);
    try {
      if (color && contar('shears') > 0 && !lanaDe(animal).esquilada) await esquilar(animal, t);
      else await cazar(animal, t);
    } catch (err) {
      verificar(t);
      console.log(`[Animales] ${animal.name}: ${err.message}`);
    }
  }
  if (falta() <= 0) registrarAccion(`Consiguió ${n} de ${enEspanol(material)}`);
  else console.log(`[Animales] Solo conseguí ${contar(material)} de ${n} de ${material}.`);
  return falta() <= 0;
}

// Resultado del horno -> lo que hay que meter.
const HORNO = {
  iron_ingot: 'raw_iron', gold_ingot: 'raw_gold', copper_ingot: 'raw_copper', glass: 'sand', stone: 'cobblestone', brick: 'clay_ball',
  charcoal: 'log', green_dye: 'cactus', cooked_beef: 'beef', cooked_porkchop: 'porkchop', cooked_chicken: 'chicken', cooked_mutton: 'mutton',
  cooked_rabbit: 'rabbit', cooked_cod: 'cod', cooked_salmon: 'salmon', baked_potato: 'potato'
};
const ALIAS_ITEMS = {
  tablones: 'planks', plank: 'planks', palo: 'stick', palos: 'stick', sticks: 'stick', mesa: 'crafting_table', cofre: 'chest',
  antorcha: 'torch', antorchas: 'torch', torches: 'torch', horno: 'furnace', escudo: 'shield', cubo: 'bucket', cubeta: 'bucket', balde: 'bucket', cama: 'bed', camas: 'bed', lana: 'white_wool', cuero: 'leather',
  pluma: 'feather', plumas: 'feather', libro: 'book', libros: 'book', papel: 'paper', estanteria: 'bookshelf', tijeras: 'shears'
};
const esIntermedio = (n) => /_planks$/.test(n) || ['stick', 'crafting_table', 'chest'].includes(n);

function tiposDeTronco() {
  const nombres = new Set(bot.inventory.items().filter((i) => REGEX_TRONCO.test(i.name)).map((i) => i.name));
  return [...nombres].sort((a, b) => contar(b) - contar(a));
}

/** Coste de fabricar `n` unidades con la receta más barata (Infinity si algún ingrediente no se puede conseguir). */
function costeFabricar(nombre, n, profundidad) {
  const info = bot.registry.itemsByName[nombre];
  if (!info || profundidad > 3) return Infinity;
  let mejor = Infinity;
  for (const receta of bot.recipesAll(info.id, null, true)) {
    const veces = Math.ceil(n / receta.result.count);
    let coste = 4;
    for (const d of receta.delta) {
      if (d.count >= 0) continue;
      const ingrediente = bot.registry.items[d.id].name;
      const falta = -d.count * veces - contar(ingrediente);
      if (falta > 0) coste += costeIngrediente(ingrediente, falta, profundidad + 1);
      if (coste === Infinity) break;
    }
    mejor = Math.min(mejor, coste);
  }
  return mejor;
}

/** Coste aproximado de conseguir `n` unidades de un ingrediente que falta. */
function costeIngrediente(nombre, n, profundidad = 0) {
  if (/_planks$/.test(nombre)) return contar(nombre.replace('_planks', '_log')) * 4 >= n ? n : 10 + n;
  if (esIntermedio(nombre)) return 2 * n;
  if (HORNO[nombre]) return fuenteDe(HORNO[nombre]) ? 40 + 3 * n : Infinity;
  if (viene_de_animal(nombre)) return 30 + 4 * n;
  if (REGEX_TRONCO.test(nombre)) return 10 + n;
  if (FUENTES[nombre]) return 20 + n;
  // Entre varias flores que dan el mismo tinte, la que tenga cerca.
  if (fuenteDe(nombre)) return (bot.findBlock({ matching: idsDeBloques(nombre), maxDistance: 48 }) ? 8 : 60) + n;
  return costeFabricar(nombre, n, profundidad); // papel, lingotes en bloque, tintes...
}

// Mesas y hornos que conoce (los que puso ella o encontró). Se reutilizan en vez de fabricar otros.
const DISTANCIA_ESTACION = 80;

function recordarEstacion(tipo, pos) {
  const lista = memoria.estaciones[tipo];
  if (lista.some((p) => p.x === pos.x && p.y === pos.y && p.z === pos.z)) return;
  lista.push({ x: pos.x, y: pos.y, z: pos.z, ...(aventura.enPeligro() ? { dim: aventura.dim() } : {}) });
  memoria.estaciones[tipo] = lista.slice(-12);
  guardarMemoria();
}

/** La más cercana que sigue existiendo, a menos de 80 bloques. Olvida las que ya no están. */
function estacionConocida(tipo) {
  const yo = bot.entity.position;
  const mismaDim = (p) => (p.dim || 'overworld') === aventura.dim();
  memoria.estaciones[tipo] = memoria.estaciones[tipo].filter((p) => {
    if (!mismaDim(p)) return true; // está en otra dimensión: ni se mira ni se olvida
    const b = bot.blockAt(new Vec3(p.x, p.y, p.z));
    return !b || b.name === tipo; // sin cargar (lejos): se conserva; cargada y distinta: la rompieron
  });
  const cercanas = memoria.estaciones[tipo].filter(mismaDim)
    .map((p) => new Vec3(p.x, p.y, p.z))
    .filter((p) => p.distanceTo(yo) <= DISTANCIA_ESTACION)
    .sort((a, b) => a.distanceTo(yo) - b.distanceTo(yo));
  return cercanas[0] || null;
}

/**
 * Devuelve una mesa o un horno listo para usar, en este orden:
 * uno a la vista, uno que recuerda (aunque tenga que caminar), el que lleva en el inventario y,
 * solo si no hay ninguno, fabrica uno nuevo. El que coloca lo apunta para la próxima vez.
 */
async function obtenerEstacion(tipo, t, nivel) {
  const aLaVista = bot.findBlock({ matching: idsDeBloques(tipo), maxDistance: 24 });
  const candidatos = [aLaVista?.position, estacionConocida(tipo)].filter(Boolean);
  for (const pos of candidatos) {
    try {
      if (pos.distanceTo(bot.entity.position) > 24) console.log(`[Estación] Vuelvo a mi ${enEspanol(tipo)} en ${pos}.`);
      const lejos = pos.distanceTo(bot.entity.position);
      await irHasta(cerca(pos, 2), t, { limiteMs: 20_000 + lejos * 1_200, intentos: 2 });
      const bloque = bot.blockAt(pos);
      if (bloque?.name === tipo) {
        recordarEstacion(tipo, pos);
        return bloque;
      }
    } catch (err) {
      verificar(t);
      console.log(`[Estación] No llegué a ${enEspanol(tipo)} en ${pos}: ${err.message}`);
    }
  }
  if (contar(tipo) === 0 && !(await fabricar(tipo, 1, t, nivel + 1))) return null;
  const nueva = await colocar(tipo, t);
  if (nueva) recordarEstacion(tipo, nueva.position);
  return nueva;
}

function obtenerMesa(t, nivel) {
  return obtenerEstacion('crafting_table', t, nivel);
}

async function conseguirIngrediente(nombre, faltan, t, nivel) {
  if (/_planks$/.test(nombre)) {
    // Si ya hay troncos de esa madera se usa esa; si no, vale cualquiera.
    return fabricar(contar(nombre.replace('_planks', '_log')) * 4 >= faltan ? nombre : 'planks', faltan, t, nivel + 1);
  }
  if (esIntermedio(nombre)) return fabricar(nombre, faltan, t, nivel + 1);
  if (REGEX_TRONCO.test(nombre)) return (await picar('log', faltan, t)) > 0;
  if (HORNO[nombre]) return fundir(nombre, faltan, t, nivel + 1);
  if (viene_de_animal(nombre)) return conseguirDeAnimal(nombre, faltan, t);
  if (!fuenteDe(nombre)) return fabricar(nombre, faltan, t, nivel + 1); // tiene su propia receta (papel...)
  return (await picar(fuenteDe(nombre), faltan, t)) > 0;
}

/** Abre un contenedor, ejecuta `fn` y lo cierra siempre. Comer con una ventana abierta la descoloca. */
async function conVentana(abrir, fn) {
  bot.autoEat.disableAuto();
  let ventana = null;
  try {
    ventana = await conLimite(abrir(), 8_000);
    return await fn(ventana);
  } finally {
    if (botListo) {
      ventana?.close();
      bot.autoEat.enableAuto();
    }
  }
}

/** Saca hasta `cantidad` ítems que cumplan el filtro del cofre más cercano. Devuelve cuántos. */
/**
 * Saca hasta `cantidad` objetos que cumplan `filtro`, mirando TODOS los cofres y barriles cercanos (del más cercano al
 * más lejano) hasta reunirlos. Con `pedido`, si un cofre no tiene el nombre exacto, acepta el más parecido.
 */
const cofresSinPaso = new Map(); // cofre al que no pudo llegar -> hasta cuándo no insiste
// Lo que vio en cada cofre la última vez que lo abrió: posición -> { hora, cosas: { nombre: cantidad } }.
const contenidoCofres = new Map();
const enCofres = (nombre) => [...contenidoCofres.values()].filter((c) => Date.now() - c.hora < 3 * 60_000).reduce((n, c) => n + (c.cosas[nombre] || 0), 0);
/** Se asoma a los cofres cercanos que no haya mirado hace poco. */
async function mirarCofres(t) {
  const cerca_ = bot.findBlocks({ matching: idsDeBloques('chest', 'trapped_chest', 'barrel'), maxDistance: 24, count: 8 });
  const sinVer = cerca_.filter((p) => ![...contenidoCofres].some(([k, c]) => Date.now() - c.hora < 60_000 && (k === String(p) || c.pos.distanceTo(p) <= 1)));
  if (sinVer.length) await sacarDelCofre(() => false, 1, t).catch(() => verificar(t));
}
async function sacarDelCofre(filtro, cantidad, t, pedido = '', orden = null) {
  if (cantidad <= 0) return 0;
  const yo = bot.entity.position;
  const cofres = bot.findBlocks({ matching: idsDeBloques('chest', 'trapped_chest', 'barrel'), maxDistance: 32, count: 30 })
    .sort((a, b) => a.distanceTo(yo) - b.distanceTo(yo));
  const llevo = (f) => bot.inventory.items().filter(f).reduce((n, i) => n + i.count, 0);
  let sacados = 0;
  let filtroUsado = filtro;
  const vistos = new Set();
  for (const pos of cofres) {
    if (sacados >= cantidad || vistos.size >= 8) break;
    // Un cofre doble son dos bloques: se abre una sola vez.
    if ([...vistos].some((v) => v.distanceTo(pos) <= 1)) continue;
    vistos.add(pos);
    const cofre = bot.blockAt(pos);
    if (!cofre || (cofresSinPaso.get(String(pos)) || 0) > Date.now()) continue;
    try {
      await irHasta(cerca(pos, 2), t, { limiteMs: 25_000, intentos: 1 });
      const antes = llevo(filtroUsado);
      await conVentana(() => bot.openContainer(cofre), async (ventana) => {
        let candidatos = ventana.containerItems().filter(filtroUsado);
        if (candidatos.length === 0 && pedido) {
          const parecidos = nombreParecido(pedido, [...new Set(ventana.containerItems().map((i) => i.name))]);
          if (parecidos.length) {
            filtroUsado = (i) => parecidos.includes(i.name);
            candidatos = ventana.containerItems().filter(filtroUsado);
          }
        }
        if (orden) candidatos.sort(orden);
        let total = 0;
        for (const item of candidatos) {
          verificar(t);
          const n = Math.min(item.count, cantidad - sacados - total);
          if (n <= 0) break;
          await ventana.withdraw(item.type, null, n);
          total += n;
        }
        const cosas = {};
        for (const i of ventana.containerItems()) cosas[i.name] = (cosas[i.name] || 0) + i.count;
        contenidoCofres.set(String(pos), { pos, hora: Date.now(), cosas });
      });
      await dormir(400);
      sacados += llevo(filtroUsado) - antes;
    } catch (err) {
      verificar(t);
      if (/destino|agotado|path|goal/i.test(err.message)) cofresSinPaso.set(String(pos), Date.now() + 3 * 60_000);
      console.log(`[Cofre] ${pos}: ${err.message}`);
    }
  }
  if (sacados > 0) registrarAccion(`Sacó ${sacados} objetos de los cofres`);
  return sacados;
}

const PIEZAS = { boots: 'feet', helmet: 'head', leggings: 'legs', chestplate: 'torso' }; // de la que menos protege a la que más
const llevaOroPuesto = () => Object.values(PIEZAS).some((s) => /^golden_/.test(bot.inventory.slots[bot.getEquipmentDestSlot(s)]?.name || ''));

/** En el Nether, una pieza de oro puesta y los piglins no atacan. Se cambia la que menos protege. */
async function vestirOro() {
  if (llevaOroPuesto()) return true;
  for (const [pieza, sitio] of Object.entries(PIEZAS)) {
    const oro = bot.inventory.items().find((i) => i.name === `golden_${pieza}`);
    if (!oro) continue;
    await bot.equip(oro, sitio);
    console.log(`[Oro] Me puse ${oro.name} para que los piglins no me ataquen.`);
    return true;
  }
  return false;
}

/** La mejor armadura que tenga; en el Nether no se quita el oro para ponerse otra cosa. */
async function ponerArmadura() {
  if (aventura.dim() === 'the_nether' && (await vestirOro())) {
    for (const [pieza, sitio] of Object.entries(PIEZAS)) {
      if (bot.inventory.slots[bot.getEquipmentDestSlot(sitio)]) continue;
      const mejor = bot.inventory.items().filter((i) => i.name.endsWith(`_${pieza}`)).sort((a, c) => rangoMaterial(a.name) - rangoMaterial(c.name))[0];
      if (mejor) await bot.equip(mejor, sitio);
    }
    return;
  }
  await bot.armorManager.equipAll();
}

/** Antes de cruzar al Nether: el oro, de la mochila o de un cofre cercano, y puesto. */
async function prepararNether(t) {
  if (await vestirOro()) return;
  await sacarDelCofre((i) => /^golden_(boots|helmet|leggings|chestplate)$/.test(i.name), 1, t, '', (a, c) => (/boots/.test(c.name) ? 1 : 0) - (/boots/.test(a.name) ? 1 : 0));
  if (!(await vestirOro())) decir(alma.fresca(['No tengo nada de oro puesto: si vemos piglins, van a venir por mí.', 'Voy sin oro. A los piglins no les va a gustar.']), { recordar: true });
}

/** Una sola armadura (la mejor pieza de cada tipo) y algo de comida, de los cofres cercanos. No toca nada más. */
async function tomarEquipo(que, t) {
  const tomado = [];
  const rango = (n) => (/leather/.test(n) ? 99 : rangoMaterial(n));
  if (que !== 'comida') {
    const sitios = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' };
    for (const [pieza, sitio] of Object.entries(sitios)) {
      const puesta = bot.inventory.slots[bot.getEquipmentDestSlot(sitio)];
      if (puesta || bot.inventory.items().some((i) => i.name.endsWith(`_${pieza}`))) continue; // ya tiene: no acapara otra
      // Primero mira cuál es la mejor que hay; luego saca solo esa.
      if (await sacarDelCofre((i) => i.name.endsWith(`_${pieza}`), 1, t, '', (a, c) => rango(a.name) - rango(c.name))) tomado.push(pieza);
    }
  }
  if (que !== 'armadura') {
    const falta = 16 - bot.inventory.items().filter(esComida).reduce((n, i) => n + i.count, 0);
    const puntos = (i) => bot.registry.foodsByName[i.name].foodPoints;
    if (falta > 0 && await sacarDelCofre((i) => esComida(i) && !/golden_apple/.test(i.name), falta, t, '', (a, c) => puntos(c) - puntos(a))) tomado.push('comida');
  }
  if (que === 'viaje') {
    const lleva = (re) => bot.inventory.items().filter((i) => re.test(i.name)).reduce((n, i) => n + i.count, 0);
    const mejor = (a, c) => rangoMaterial(a.name) - rangoMaterial(c.name);
    const hasta = async (nombre, re, n) => { if (lleva(re) < n && await sacarDelCofre((i) => re.test(i.name), n - lleva(re), t, '', mejor)) tomado.push(nombre); };
    await hasta('pico', /_pickaxe$/, 1);
    await hasta('espada', /_sword$/, 1);
    // Un solo arco (encantado, si hay) y flechas.
    if (!lleva(/^bow$/) && await sacarDelCofre((i) => i.name === 'bow', 1, t, '', (x, y) => (y.enchants?.length || 0) - (x.enchants?.length || 0))) tomado.push('arco');
    if (lleva(/^bow$/)) await hasta('flechas', /^(?:spectral_)?arrow$/, 128);
    await hasta('oro', /^golden_(?:boots|helmet|leggings|chestplate)$/, 1);
    await hasta('troncos', /_(?:log|stem)$/, 16);
    await hasta('piedra', /^(?:cobblestone|stone|cobbled_deepslate|deepslate)$/, 64);
    if (!escudoEnMano()) await hasta('escudo', /^shield$/, 1);
    if (!lleva(/_(?:sword|axe)$/) && lleva(/_(?:log|stem)$/)) {
      if (await fabricar(lleva(/^cobblestone$/) >= 2 ? 'stone_sword' : 'wooden_sword', 1, t)) tomado.push('espada hecha');
    }
    await equiparEscudo().catch(() => {});
  }
  await conLimite(ponerArmadura(), 6_000).catch((err) => console.log(`[Equipar] ${err.message}`));
  console.log(`[Cofre] Tomé: ${tomado.join(', ') || 'nada'}.`);
  const armadura = tomado.some((x) => x !== 'comida');
  if (!tomado.length) decir(que === 'comida' ? 'No encontré comida en el cofre.' : 'En el cofre no encontré nada que me falte.');
  else if (que === 'viaje') decir(alma.fresca(['Ya tengo lo necesario. Lo demás te lo dejo en el cofre.', 'Mochila lista para salir.']), { resultado: true });
  else decir(armadura && tomado.includes('comida') ? alma.fresca(['Ya tengo armadura y comida. El resto te lo dejo.', 'Me puse una armadura y tomé algo de comer. Lo demás sigue ahí.']) : armadura ? 'Me puse la armadura. Lo demás sigue en el cofre.' : 'Tomé algo de comer.', { resultado: true });
  return tomado.length > 0;
}

/** Toca una cama para reaparecer ahí. De día también vale: el juego guarda el punto aunque no deje dormir. */
async function fijarCama(t) {
  if (aventura.enPeligro()) {
    decir('Aquí una cama explota. Eso, en el mundo normal.');
    return false;
  }
  const camas = bot.findBlocks({ matching: bot.registry.blocksArray.filter(esCama).map((b) => b.id), maxDistance: 40, count: 10 })
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
  if (!camas.length) {
    decir('No veo ninguna cama por aquí.');
    return false;
  }
  for (const pos of camas.slice(0, 4)) {
    try {
      await irHasta(new GoalAlcanzar(pos, bot.world), t, { limiteMs: 40_000, intentos: 1 });
      let fijada = false;
      const escuchar = (mensaje) => { if (/set_spawn/.test(mensaje?.translate || '')) fijada = true; };
      bot.on('message', escuchar);
      try {
        await bot.activateBlock(bot.blockAt(pos));
        await dormir(1_000);
      } finally {
        bot.removeListener('message', escuchar);
      }
      console.log(`[Cama] ${pos}: ${fijada ? 'punto de reaparición fijado' : 'sin aviso del servidor (ya era la suya, o está ocupada)'}.`);
      guardarLugar('cama', pos);
      decir(fijada ? alma.fresca(['Listo, si me muero vuelvo a esta cama.', 'Esta cama es mi punto de regreso.']) : 'Toqué la cama. Creo que ya era mi punto de regreso.', { resultado: true });
      return true;
    } catch (err) {
      verificar(t);
      console.log(`[Cama] ${pos}: ${err.message}`);
    }
  }
  decir('Veo la cama, pero no llego hasta ella.');
  return false;
}

function obtenerHorno(t, nivel) {
  return obtenerEstacion('furnace', t, nivel);
}

/** Elige combustible suficiente para `n` fundiciones; si no hay, usa tablones. */
async function obtenerCombustible(n, t, nivel) {
  const carbon = () => ['coal', 'charcoal'].find((c) => contar(c) * 8 >= n);
  if (!carbon()) await sacarDelCofre((i) => i.name === 'coal', Math.ceil(n / 8) - contar('coal'), t);
  if (carbon()) return { nombre: carbon(), cantidad: Math.ceil(n / 8) };
  const tablones = Math.ceil(n / 1.5);
  const suficientes = () => bot.inventory.items().find((i) => /_planks$/.test(i.name) && contar(i.name) >= tablones)?.name;
  for (let intento = 0; intento < 3 && !suficientes(); intento++) {
    if (!(await fabricar('planks', tablones, t, nivel + 1))) break;
  }
  return suficientes() ? { nombre: suficientes(), cantidad: tablones } : null;
}

/** Reúne `n` unidades del ingrediente: lo que lleva, luego el cofre y por último picando. */
async function obtenerInsumo(ingrediente, n, t) {
  const sirve = ingrediente === 'log' ? (i) => REGEX_TRONCO.test(i.name) : (i) => i.name === ingrediente;
  const total = () => bot.inventory.items().filter(sirve).reduce((s, i) => s + i.count, 0);
  if (total() < n) await sacarDelCofre(sirve, n - total(), t);
  const fuente = ingrediente === 'log' ? 'log' : fuenteDe(ingrediente);
  if (total() < n && fuente) await picar(fuente, n - total(), t);
  return bot.inventory.items().filter(sirve).sort((a, b) => contar(b.name) - contar(a.name))[0]?.name || null;
}

// Lo que dejó cocinándose porque la llamaron: vuelve a recogerlo cuando esté listo.
let hornoPendiente = null; // { pos, producto, listo }

async function sacarDelHorno(t) {
  const { pos, producto } = hornoPendiente;
  hornoPendiente = null;
  await irHasta(cerca(pos, 2), t, { limiteMs: 60_000, intentos: 2 });
  const horno = bot.blockAt(pos);
  if (horno?.name !== 'furnace') return false;
  const sacados = await conVentana(() => bot.openFurnace(horno), async (v) => {
    const salida = v.outputItem();
    if (salida?.name !== producto) return 0;
    await v.takeOutput();
    return salida.count;
  });
  if (sacados > 0) {
    registrarAccion(`Sacó ${sacados} de ${enEspanol(producto)} del horno`);
    decir(alma.fresca([`Saqué ${cuantos(sacados, producto)} del horno.`, `Ya estaba en su punto: ${cuantos(sacados, producto)}.`]), { recordar: true });
  }
  return sacados > 0;
}

/** Lo que lleva y se puede meter al horno: primero los minerales, luego la comida. */
const crudoQueLleva = () => ['raw_iron', 'raw_gold', 'raw_copper', ...Object.values(ANIMALES_COMIDA), 'cod', 'salmon', 'potato'].find((n) => contar(n) > 0);

/** Funde o cocina `unidades` de un producto del horno, de principio a fin. */
async function fundir(producto, unidades, t, nivel = 0) {
  if (nivel > 6) return false;
  // Este orden importa: el horno gasta piedra y el combustible madera, que podrían ser también el ingrediente.
  if (!(await obtenerHorno(t, nivel))) return false;
  const combustible = await obtenerCombustible(unidades, t, nivel);
  if (!combustible) {
    decir('Me falta combustible para el horno.');
    return false;
  }
  const insumo = await obtenerInsumo(HORNO[producto], unidades, t);
  if (!insumo) {
    decir(`No tengo ${enEspanol(HORNO[producto])} para el horno.`);
    return false;
  }
  const cantidad = Math.min(unidades, contar(insumo));
  const horno = await obtenerHorno(t, nivel); // pudo alejarse buscando materiales
  if (!horno) return false;

  const puesto = await conVentana(() => bot.openFurnace(horno), async (v) => {
    // Si hay otra cosa dentro es de otra persona: no se toca. Lo mismo que va a fundir ella, sí: se recoge o se suma.
    if ((v.inputItem() && v.inputItem().name !== insumo) || (v.outputItem() && v.outputItem().name !== producto)) return false;
    if (v.outputItem()) await v.takeOutput();
    const dentro = v.fuelItem();
    if (!dentro || dentro.name === combustible.nombre) {
      await v.putFuel(bot.registry.itemsByName[combustible.nombre].id, null, Math.min(combustible.cantidad, contar(combustible.nombre)));
    }
    await v.putInput(bot.registry.itemsByName[insumo].id, null, cantidad);
    return true;
  });
  if (!puesto) {
    decir('El horno ya tiene algo dentro, no quiero estropearlo.');
    return false;
  }
  registrarAccion(`Puso ${cantidad} de ${enEspanol(insumo)} en el horno`);
  if (cantidad > 1) decir(alma.fresca(['Está en el horno. A esperar.', `Lo puse en el horno, unos ${cantidad * 10} segundos.`]));

  let hechos = 0;
  let espera = cantidad * 10_000 + 1_500;
  for (let intento = 0; intento < 4 && hechos < cantidad; intento++) {
    const fin = Date.now() + espera;
    while (Date.now() < fin) {
      await dormir(400);
      if (t.cancelada && botListo) hornoPendiente = { pos: horno.position, producto, listo: fin };
      verificar(t);
    }
    espera = 12_000;
    await irHasta(cerca(horno.position, 2), t);
    hechos += await conVentana(() => bot.openFurnace(horno), async (v) => {
      const salida = v.outputItem();
      if (!salida) return 0;
      await v.takeOutput();
      return salida.count;
    });
  }
  await dormir(250);
  if (hechos > 0) registrarAccion(`Sacó ${hechos} de ${enEspanol(producto)} del horno`);
  return hechos > 0 && hechos >= cantidad;
}

/** Tablones de cualquier madera: usa los troncos que haya y tala los que falten. */
async function fabricarTablones(unidades, t, nivel) {
  const necesarios = Math.ceil(unidades / 4);
  const disponibles = tiposDeTronco().reduce((n, tipo) => n + contar(tipo), 0);
  let faltan = necesarios - disponibles;
  if (faltan > 0) faltan -= await sacarDelCofre((i) => REGEX_TRONCO.test(i.name), faltan, t); // antes de salir a talar, el cofre
  if (faltan > 0) await picar('log', faltan, t);
  let restantes = unidades;
  for (const tipo of tiposDeTronco()) {
    const hacer = Math.min(restantes, contar(tipo) * 4);
    if (hacer > 0 && (await fabricar(tipo.replace('_log', '_planks'), hacer, t, nivel + 1))) restantes -= hacer;
    if (restantes <= 0) return true;
  }
  return false;
}

/**
 * Termina un crafteo hecho a mano. En 26.1 mineflayer no confirma el último clic en la rejilla 2x2:
 * el resultado y los ingredientes se quedan dentro y parecen perdidos. Aquí se pide el estado real
 * al servidor, se recoge lo que falte y se devuelve el resto al inventario.
 */
async function cerrarRejilla(nombre, meta) {
  const ventana = bot.inventory;
  const sincronizar = () => conLimite(bot._syncWindow(ventana), 3_000);
  await sincronizar();
  if (ventana.selectedItem) await bot.putSelectedItemRange(ventana.inventoryStart, ventana.inventoryEnd, ventana, null);
  for (let i = 0; i < 4 && contar(nombre) < meta && ventana.slots[0]?.name === nombre; i++) {
    await conLimite(bot.putAway(0), 3_000).catch(() => {});
    await sincronizar();
  }
  for (let ranura = 1; ranura <= 4; ranura++) {
    if (ventana.slots[ranura]) await conLimite(bot.putAway(ranura), 3_000).catch(() => {});
  }
  await sincronizar();
}

const COSAS_DE_MADERA = ['door', 'fence', 'slab', 'stairs', 'trapdoor', 'sign', 'boat', 'button'];
/** "un pico" -> el mejor que puede hacer ahora; "una puerta" -> de la madera que lleva o tiene cerca. */
function concretar(nombre) {
  if (['pickaxe', 'sword', 'axe', 'shovel', 'hoe'].includes(nombre)) {
    if (contar('iron_ingot') >= 3) return `iron_${nombre}`;
    return `${bot.inventory.items().some((i) => /_pickaxe$/.test(i.name)) ? 'stone' : 'wooden'}_${nombre}`;
  }
  if (['helmet', 'chestplate', 'leggings', 'boots'].includes(nombre)) return `${contar('iron_ingot') >= 4 ? 'iron' : 'leather'}_${nombre}`;
  if (['carpet', 'candle', 'concrete'].includes(nombre)) return `white_${nombre}`;
  if (!COSAS_DE_MADERA.includes(nombre)) return nombre;
  const llevo = bot.inventory.items().filter((i) => REGEX_TRONCO.test(i.name) || /_planks$/.test(i.name)).sort((a, b) => b.count - a.count)[0]?.name;
  const cercano = llevo || bot.findBlock({ matching: bot.registry.blocksArray.filter((b) => REGEX_TRONCO.test(b.name)).map((b) => b.id), maxDistance: 48 })?.name || 'oak_log';
  const pieza = `${cercano.replace(/_(?:log|planks)$/, '')}_${nombre}`;
  return bot.registry.itemsByName[pieza] ? pieza : `oak_${nombre}`;
}

/**
 * Hace tintes. Con color: el que pidan, de la flor o el mineral más a mano. Sin color ("hazlo tinte"): con las flores
 * que lleve y, si no lleva ninguna, con la más cercana. Devuelve cuántos y de qué color, o null.
 */
async function hacerTinte(color, unidades, t) {
  if (color && bot.registry.itemsByName[`${color}_dye`]) return (await fabricar(`${color}_dye`, unidades || 1, t)) ? { n: unidades || 1, nombre: `${color}_dye` } : null;
  const flores = () => [...new Set(bot.inventory.items().map((i) => i.name))].filter((n) => lengua.FLOR_A_TINTE[n] && n !== 'golden_dandelion');
  // La que le acaban de tirar puede haber caído a unos pasos: mira en el suelo antes de ir a cortar otra.
  if (flores().length === 0 && Object.values(bot.entities).some((e) => e.name === 'item' && lengua.FLOR_A_TINTE[e.getDroppedItem?.()?.name] && e.position.distanceTo(bot.entity.position) < 12)) await recogerItems(t, 12);
  if (flores().length === 0 && (await picar('flower', unidades || 1, t)) === 0) {
    decir('No encontré ninguna flor para el tinte.');
    return null;
  }
  let hechos = 0;
  let nombre = '';
  for (const flor of flores()) {
    const usar = Math.min(contar(flor), unidades ? unidades - hechos : 64);
    if (usar <= 0) break;
    const tinte = `${lengua.FLOR_A_TINTE[flor]}_dye`;
    const antes = contar(tinte);
    const doble = ['sunflower', 'lilac', 'rose_bush', 'peony'].includes(flor); // las flores altas dan dos
    // De una en una: pidiendo varias a la vez, la segunda flor se quedaba en la rejilla y salía a buscar más.
    for (let i = 0; i < usar && contar(flor) > 0; i++) await fabricar(tinte, doble ? 2 : 1, t);
    const nuevos = contar(tinte) - antes;
    if (nuevos > 0) nombre = nombre && nombre !== tinte ? 'dye' : tinte;
    hechos += Math.max(0, nuevos);
  }
  return hechos > 0 ? { n: hechos, nombre } : null;
}

/** Fabrica `unidades` de un ítem resolviendo sola los ingredientes y la mesa. */
async function fabricar(pedido, unidades, t, nivel = 0) {
  if (nivel > 6) return false;
  let nombre = normalizar(pedido).replace('minecraft:', '');
  nombre = concretar(ALIAS_ITEMS[nombre] || nombre);
  if (nombre === 'dye') return Boolean(await hacerTinte('', unidades, t));
  if (/^raw_/.test(nombre) && fuenteDe(nombre)) return (await picar(fuenteDe(nombre), unidades, t)) > 0;
  if (nombre === 'planks' || (/_planks$/.test(nombre) && contar(nombre.replace('_planks', '_log')) * 4 < unidades)) {
    return fabricarTablones(unidades, t, nivel);
  }

  if (HORNO[nombre]) return fundir(nombre, unidades, t, nivel);
  if (viene_de_animal(nombre)) return conseguirDeAnimal(nombre, unidades, t);
  if (nombre === 'bed' || nombre === 'wool') {
    const color = COLORES_LANA.slice().sort((a, b) => contar(`${b}_wool`) - contar(`${a}_wool`))[0];
    nombre = `${contar(`${color}_wool`) > 0 ? color : 'white'}_${nombre}`;
    if (nombre.endsWith('_wool')) return conseguirDeAnimal(nombre, unidades, t);
  }

  const info = bot.registry.itemsByName[nombre];
  const recetas = info ? bot.recipesAll(info.id, null, true) : [];
  if (recetas.length === 0) {
    console.log(`[Craftear] No hay receta de ${nombre}`);
    return false;
  }
  const necesitaMesa = recetas.every((r) => r.requiresTable);

  for (let intento = 0; intento < 8; intento++) {
    await esperarCalma(t);
    let mesa = null;
    if (necesitaMesa) {
      mesa = await obtenerMesa(t, nivel);
      if (!mesa) return false;
    }

    const lista = bot.recipesFor(info.id, null, unidades, mesa)[0];
    if (lista) {
      const antes = contar(nombre);
      bot.autoEat.disableAuto(); // comer a mitad de un crafteo descoloca la ventana
      try {
        await conLimite(bot.craft(lista, Math.ceil(unidades / lista.result.count), mesa), 20_000, () => {
          if (botListo && bot.currentWindow) bot.closeWindow(bot.currentWindow);
        });
      } catch (err) {
        console.log(`[Craftear] ${nombre}: ${err.message}`);
      }
      try {
        if (botListo && !mesa) await cerrarRejilla(nombre, antes + unidades);
      } catch (err) {
        console.log(`[Craftear] Rejilla: ${err.message}`);
      } finally {
        if (botListo) bot.autoEat.enableAuto();
      }
      await dormir(250);
      verificar(t);
      const hechos = contar(nombre) - antes;
      if (hechos > 0) registrarAccion(`Crafteó ${hechos}x ${enEspanol(nombre)}`);
      if (hechos >= unidades) return true;
      if (hechos > 0) unidades -= hechos;
      continue;
    }

    // Faltan materiales: primero lo que haya en los cofres (antes salía a picar diamantes teniéndolos guardados al lado).
    if (intento === 0) await mirarCofres(t);
    // Se elige la receta más fácil de completar.
    let mejor = null;
    for (const receta of recetas) {
      const veces = Math.ceil(unidades / receta.result.count);
      const faltantes = receta.delta
        .filter((d) => d.count < 0)
        .map((d) => {
          const ingrediente = bot.registry.items[d.id].name;
          return { nombre: ingrediente, faltan: -d.count * veces - contar(ingrediente) };
        })
        .filter((f) => f.faltan > 0)
        .map((f) => ({ ...f, coste: enCofres(f.nombre) >= f.faltan ? 0.5 : costeIngrediente(f.nombre, f.faltan) }));
      const coste = faltantes.reduce((s, f) => s + f.coste, 0);
      if (faltantes.length > 0 && (!mejor || coste < mejor.coste)) mejor = { faltantes, coste };
    }
    if (!mejor || mejor.coste === Infinity) {
      const falta = mejor?.faltantes.map((f) => `${f.faltan} de ${enEspanol(f.nombre)}`).join(' y ');
      decir(`Para hacer ${un(nombre)} me falta ${falta || 'material'}, y no sé de dónde sacarlo.`);
      return false;
    }
    // Lo más caro primero: así la madera reunida alcanza para todo lo demás.
    const siguiente = mejor.faltantes.sort((a, b) => b.coste - a.coste)[0];
    if (enCofres(siguiente.nombre) > 0 && (await sacarDelCofre((i) => i.name === siguiente.nombre, siguiente.faltan, t)) > 0) continue;
    if (!(await conseguirIngrediente(siguiente.nombre, siguiente.faltan, t, nivel))) return false;
  }
  return false;
}

async function irALugar(nombre, t) {
  const clave = normalizar(nombre);
  if (['jugador', 'player', normalizar(CONFIG.jugador)].includes(clave)) {
    return ejecutarAccion(['SEGUIR'], t); // "ven": va y se queda con él aunque siga caminando
  }
  const destino = memoria.lugares[clave];
  if (!destino) {
    decir(`Todavía no sé dónde queda ${nombre}. Llévame y dime que lo recuerde.`);
    return false;
  }
  if ((destino.dim || 'overworld') !== aventura.dim()) {
    const otra = { the_nether: 'en el Nether', the_end: 'en el End' }[destino.dim] || 'en el mundo normal';
    decir(`${lengua.conArticulo(clave).replace(/^una? /, (x) => (x === 'una ' ? 'La ' : 'El '))} está ${otra}. Primero hay que cruzar un portal.`);
    return false;
  }
  // Viajes largos por tramos: el pathfinder solo conoce los chunks cargados.
  for (let tramo = 0; tramo < 60; tramo++) {
    const yo = bot.entity.position;
    const dx = destino.x - yo.x;
    const dz = destino.z - yo.z;
    const distancia = Math.hypot(dx, dz);
    if (distancia <= 48) break;
    await irDificil(new goals.GoalNearXZ(yo.x + (dx / distancia) * 32, yo.z + (dz / distancia) * 32, 6), t);
  }
  await irDificil(cerca(destino, 2), t);
  registrarAccion(`Viajó a "${clave}"`);
  return true;
}

function debeConservar(item) {
  if (/_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(item.name)) return true;
  if (['shield', 'bow', 'crossbow', 'arrow', 'totem_of_undying', 'bucket', 'water_bucket'].includes(item.name)) return true;
  return Boolean(bot.registry.foodsByName[item.name]) && !['rotten_flesh', 'spider_eye', 'poisonous_potato'].includes(item.name);
}

async function guardarEnCofre(t) {
  await dormir(400); // deja que el servidor confirme lo último que colocó o fabricó
  const materiales = () => bot.inventory.items().filter((i) => !debeConservar(i));
  const total = () => materiales().reduce((n, i) => n + i.count, 0);
  const antes = total();
  if (antes === 0) {
    decir('No llevo materiales que guardar.');
    return true;
  }
  let cofre = buscarCofre();
  if (!cofre && memoria.lugares.cofre) {
    await irALugar('cofre', t);
    cofre = buscarCofre(8);
  }
  if (!cofre) {
    decir('No veo ningún cofre cerca ni recuerdo dónde hay uno.');
    return false;
  }

  await irHasta(cerca(cofre.position, 2), t);
  let lleno = false;
  // El servidor puede rechazar un movimiento: se mira el inventario real y se repite si quedó algo.
  for (let intento = 0; intento < 3 && !lleno && total() > 0; intento++) {
    await conVentana(() => bot.openContainer(cofre), async (ventana) => {
      const pilas = new Map();
      for (const i of ventana.items()) if (!debeConservar(i)) pilas.set(i.type, (pilas.get(i.type) || 0) + i.count);
      for (const [tipo, cantidad] of pilas) {
        verificar(t);
        try {
          await ventana.deposit(tipo, null, cantidad);
        } catch (err) {
          console.log('[Cofre]', err.message);
          if (/full/i.test(err.message)) {
            lleno = true;
            break;
          }
        }
      }
    });
    await dormir(600);
  }
  const guardados = antes - total();
  guardarLugar('cofre', cofre.position);
  if (guardados > 0) registrarAccion(`Guardó ${guardados} objetos en el cofre`);
  if (total() === 0) decir(alma.fresca(['Guardé todo; me quedé con las herramientas y la comida.', 'Cofre ordenado. Qué satisfacción.', 'Todo guardado en su sitio.']), { resultado: true });
  else decir(lleno ? 'El cofre no acepta más cosas, guardé lo que pude.' : 'No pude guardar todo en el cofre.');
  return total() === 0;
}

function filtroEntrega(buscado) {
  if (!buscado || buscado === 'todo' || buscado === 'all') return () => true;
  if (buscado === 'log') return (i) => REGEX_TRONCO.test(i.name);
  if (buscado === 'planks') return (i) => /_planks$/.test(i.name);
  if (['dye', 'wool', 'bed'].includes(buscado)) return (i) => i.name.endsWith(`_${buscado}`);
  if (/^(flower|flower_\w+|tulip|mushroom)$/.test(buscado)) return (i) => bloquesPedidos(buscado).includes(i.name);
  if (buscado === 'stone') return (i) => i.name === 'stone' || i.name === 'cobblestone';
  if (/_ore$/.test(buscado)) {
    const mineral = buscado.replace('_ore', '');
    return (i) => [buscado, mineral, `raw_${mineral}`, `${mineral}_ingot`].includes(i.name);
  }
  return (i) => i.name === buscado;
}

/** Cuántos lleva de lo que le piden, aunque sea por aproximación ("bed" = cualquier cama). */
function cuantosLleva(pedido) {
  const items = bot.inventory.items();
  return items.filter(filtroEntrega(pedido)).reduce((n, i) => n + i.count, 0) ||
    nombreParecido(pedido, [...new Set(items.map((i) => i.name))]).reduce((n, x) => n + contar(x), 0);
}

async function darAlJugador(nombre, cantidad, t) {
  if (!entidadJugador() && dondeAnda()) await alcanzarJugador(t);
  const jugador = entidadJugador();
  if (!jugador) {
    decir('No te veo. Acércate y te lo doy.');
    return false;
  }
  const normal = normalizar(nombre || '').replace('minecraft:', '');
  const buscado = ALIAS_ITEMS[normal] || normal;
  let coincide = filtroEntrega(buscado);
  if (buscado && !bot.inventory.items().some(coincide)) {
    // Nombre aproximado ("hay_bale", "paca de heno", "bed"): lo más parecido que lleve encima.
    const parecidos = nombreParecido(buscado, [...new Set(bot.inventory.items().map((i) => i.name))]);
    if (parecidos.length > 0) coincide = (i) => parecidos.includes(i.name);
  }
  if (!bot.inventory.items().some(coincide)) {
    decir(buscado ? `No llevo ${enEspanol(buscado)}.` : 'Tengo los bolsillos vacíos.');
    return false;
  }

  // En el mismo barco ya está a su lado. Si está subido donde no puede llegar, se acerca lo que pueda y se lo deja debajo.
  let lejos = false;
  if (!bot.vehicle) {
    try {
      await irHasta(cerca(jugador.position, 2), t, { limiteMs: 60_000, intentos: 2 });
    } catch {
      verificar(t);
      const { x, z } = (entidadJugador() || jugador).position;
      await irHasta(new goals.GoalNearXZ(x, z, 3), t, { limiteMs: 20_000, intentos: 1 }).catch(() => verificar(t));
      const aqui = bot.entity.position;
      lejos = true;
      if (Math.hypot(aqui.x - x, aqui.z - z) > 6) {
        decir(alma.fresca(['No encuentro cómo llegar hasta donde estás. Baja y te lo doy.', 'No llego hasta ahí. ¿Vienes tú por ello?']), { resultado: true, parcial: true });
        return true; // las cosas las tiene: repetir el encargo no serviría de nada
      }
    }
  }
  // Apunta a los pies: tirando a la cara, las cosas pasaban de largo y caían dos bloques más allá.
  await bot.lookAt((entidadJugador() || jugador).position.offset(0, 0.1, 0), true);
  await dormir(150); // que el servidor ya sepa hacia dónde mira
  let restantes = cantidad || Infinity;
  for (const item of bot.inventory.items().filter(coincide)) {
    verificar(t);
    if (restantes <= 0) break;
    const n = Math.min(item.count, restantes);
    if (n === item.count) await bot.tossStack(item);
    else await bot.toss(item.type, null, n);
    restantes -= n;
    await dormir(250);
  }
  registrarAccion(`Le dio ${buscado ? un(buscado) : 'sus cosas'} a ${JUGADOR}`);
  if (lejos) decir(`No llego hasta ahí. Te dejé ${buscado ? un(buscado) : 'todo'} aquí abajo.`, { resultado: true, parcial: true });
  else decir(buscado ? alma.fresca([`Toma, ${un(buscado)}.`, `Aquí tienes ${un(buscado)}.`, `Te dejé ${un(buscado)} a tus pies.`]) : alma.fresca(['Te di todo lo que llevaba.', 'Ahí va toda mi mochila.']), { resultado: true });
  return true;
}

// ---------------------------------------------------- Equiparse lo que le piden
const HERRAMIENTA_ES = {
  espada: 'sword', pico: 'pickaxe', hacha: 'axe', pala: 'shovel', azada: 'hoe', escudo: 'shield', arco: 'bow', ballesta: 'crossbow',
  tridente: 'trident', casco: 'helmet', peto: 'chestplate', pechera: 'chestplate', armadura: 'chestplate', grebas: 'leggings',
  pantalones: 'leggings', botas: 'boots', antorcha: 'torch', antorchas: 'torch', tijeras: 'shears', cana: 'fishing_rod', mechero: 'flint_and_steel'
};
const RANGO_MATERIAL = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'copper', 'stone', 'wooden', 'leather', 'turtle'];
const rangoMaterial = (nombre) => {
  const i = RANGO_MATERIAL.indexOf(nombre.split('_')[0]);
  return i < 0 ? RANGO_MATERIAL.length : i;
};

function destinoEquipo(nombre) {
  if (/_helmet$|^carved_pumpkin$/.test(nombre)) return 'head';
  if (/_chestplate$|^elytra$/.test(nombre)) return 'torso';
  if (/_leggings$/.test(nombre)) return 'legs';
  if (/_boots$/.test(nombre)) return 'feet';
  if (nombre === 'shield') return 'off-hand';
  return 'hand';
}

/** Se pone en la mano (o en su sitio, si es armadura o escudo) lo que le piden. "sword" = la mejor espada que lleve. */
async function equiparPedido(pedido, t, { callada = false } = {}) {
  await esperarCalma(t);
  const limpio = normalizar(pedido || '').replace('minecraft:', '').trim().replace(/\s+/g, '_');
  if (limpio === 'mejor') { // "equípate": la mejor armadura, el escudo y el arma
    await dormir(800); // lo que le acaba de lanzar tarda un momento en llegar a la mochila
    verificar(t);
    await conLimite(ponerArmadura(), 6_000).catch((err) => console.log(`[Equipar] ${err.message}`));
    await equiparEscudo().catch(() => {});
    await equiparArma().catch(() => {});
    const puesto = ['head', 'torso', 'legs', 'feet'].map((d) => bot.inventory.slots[bot.getEquipmentDestSlot(d)]).filter(Boolean);
    decir(puesto.length || tieneArma() ? alma.fresca(['Ya me puse lo mejor que tengo.', 'Lista, bien equipada.'.replace('Lista, bien equipada', g('Lista, bien equipada', 'Listo, bien equipado')), 'Puesto todo.']) : 'No llevo nada para ponerme.');
    return true;
  }
  const tipo = HERRAMIENTA_ES[limpio] || limpio;
  if (!tipo) return false;
  const coincide = (nombre) => nombre === tipo || nombre.endsWith(`_${tipo}`);
  const items = bot.inventory.items();
  let item = items.filter((i) => coincide(i.name)).sort((a, b) => rangoMaterial(a.name) - rangoMaterial(b.name))[0];
  if (!item) {
    const parecido = nombreParecido(tipo, [...new Set(items.map((i) => i.name))])[0];
    item = parecido && items.find((i) => i.name === parecido);
  }
  if (!item) {
    // Puede que ya lo lleve puesto (armadura, escudo o lo que tiene en la mano).
    const puestos = ['head', 'torso', 'legs', 'feet', 'off-hand'].map((d) => bot.inventory.slots[bot.getEquipmentDestSlot(d)]);
    if ([...puestos, bot.heldItem].some((i) => i && coincide(i.name))) {
      decir('Ya lo tengo puesto.');
      return true;
    }
    decir(`No llevo ${enEspanol(tipo)} encima.`);
    return false;
  }
  const destino = destinoEquipo(item.name);
  try {
    await bot.equip(item, destino);
  } catch (err) {
    console.log(`[Equipar] ${item.name}: ${err.message}`);
    decir(`No pude equiparme ${enEspanol(item.name)}.`);
    return false;
  }
  if (callada) return true;
  registrarAccion(`Se equipó ${enEspanol(item.name)}`);
  decir(destino === 'hand' ? `Tengo ${un(item.name)} en la mano.` : `Me puse ${un(item.name)}.`, { resultado: true });
  return true;
}

// ------------------------------------------------------------------ Cultivos
// Semilla (objeto) -> planta que crece en la tierra de cultivo, y la edad a la que está madura.
const SEMILLAS = {
  wheat_seeds: 'wheat', carrot: 'carrots', potato: 'potatoes', beetroot_seeds: 'beetroots',
  pumpkin_seeds: 'pumpkin_stem', melon_seeds: 'melon_stem'
};
const MADURO = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3 };
const SEMILLA_DE = { wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot_seeds' };
const ALIAS_SEMILLAS = {
  trigo: 'wheat_seeds', semilla: 'wheat_seeds', semillas: 'wheat_seeds', seeds: 'wheat_seeds', wheat: 'wheat_seeds',
  semillas_de_trigo: 'wheat_seeds', zanahoria: 'carrot', zanahorias: 'carrot', carrots: 'carrot', papa: 'potato', papas: 'potato',
  patata: 'potato', patatas: 'potato', potatoes: 'potato', remolacha: 'beetroot_seeds', remolachas: 'beetroot_seeds',
  beetroot: 'beetroot_seeds', calabaza: 'pumpkin_seeds', sandia: 'melon_seeds', melon: 'melon_seeds'
};
const TIERRA_ARABLE = ['dirt', 'grass_block', 'dirt_path'];
const ESTORBA_ENCIMA = /^(short_grass|grass|fern|dandelion|poppy|.*_tulip|oxeye_daisy|azure_bluet|cornflower|allium)$/;

/** Se acerca a un bloque hasta tenerlo a mano (4 bloques). Vale para bloques sin cuerpo, como brotes y cultivos. */
async function acercarseA(pos, t, limiteMs = 15_000) {
  const ojos = bot.entity.position.offset(0, 1.62, 0);
  if (ojos.distanceTo(pos.offset(0.5, 0.5, 0.5)) <= 4) return;
  await irHasta(cerca(pos, 2), t, { limiteMs, intentos: 1 });
}

/** Qué semilla usar: la pedida (en español o inglés) o, si no dice, la que más lleve. */
function elegirSemilla(pedido) {
  const limpio = normalizar(pedido || '').replace('minecraft:', '').replace(/\s+/g, '_');
  const exacta = SEMILLAS[limpio] ? limpio : ALIAS_SEMILLAS[limpio];
  if (exacta) return exacta;
  return Object.keys(SEMILLAS).filter((s) => contar(s) > 0).sort((a, b) => contar(b) - contar(a))[0] || 'wheat_seeds';
}

/** Sin semillas de trigo: se consiguen rompiendo hierba (sueltan semillas a veces). */
async function semillasDeHierba(cuantas, t) {
  const ids = idsDeBloques('short_grass', 'grass', 'tall_grass', 'fern');
  for (let intento = 0; intento < 40 && contar('wheat_seeds') < cuantas; intento++) {
    await esperarCalma(t);
    const hierba = bot.findBlock({ matching: ids, maxDistance: 24 });
    if (!hierba) break;
    try {
      await irHasta(new GoalAlcanzar(hierba.position, bot.world), t, { limiteMs: 12_000, intentos: 1 });
      await bot.dig(hierba, true);
    } catch (err) {
      verificar(t);
    }
    if (intento % 4 === 3) await recogerItems(t, 8);
  }
  await recogerItems(t, 8);
  return contar('wheat_seeds');
}

/**
 * Dónde sembrar: primero tierra de cultivo vacía; luego tierra o césped con aire encima, mejor cerca del agua
 * (a 4 bloques el cultivo crece más rápido y la tierra no se seca). Siempre cerca de donde está.
 */
function buscarParcelas(cuantas) {
  const yo = bot.entity.position;
  const agua = bot.findBlocks({ matching: idsDeBloques('water'), maxDistance: 12, count: 80 });
  const cercaDelAgua = (p) => agua.some((a) => Math.abs(a.y - p.y) <= 1 && Math.max(Math.abs(a.x - p.x), Math.abs(a.z - p.z)) <= 4);
  const jugador = entidadJugador()?.position.floored();
  const candidatos = bot.findBlocks({ matching: idsDeBloques('farmland', ...TIERRA_ARABLE), maxDistance: 10, count: 500 })
    .filter((p) => {
      const encima = bot.blockAt(p.offset(0, 1, 0));
      if (!encima || !(encima.name === 'air' || ESTORBA_ENCIMA.test(encima.name))) return false;
      if (bot.blockAt(p.offset(0, 2, 0))?.boundingBox === 'block') return false;
      const pie = yo.floored();
      if (p.x === pie.x && p.z === pie.z) return false; // donde ella está parada
      if (jugador && p.x === jugador.x && p.z === jugador.z) return false;
      return true;
    })
    .map((p) => {
      const cultivo = bot.blockAt(p).name === 'farmland';
      const mojada = cercaDelAgua(p);
      return { p, puntos: (cultivo ? 0 : 100) + (mojada ? 0 : 40) + p.distanceTo(yo) };
    })
    .sort((a, b) => a.puntos - b.puntos);
  return candidatos.slice(0, cuantas).map((c) => c.p);
}

async function sembrar(pedido, cantidad, t) {
  const semilla = elegirSemilla(pedido);
  const planta = SEMILLAS[semilla];
  const quiero = Math.min(cantidad || 16, MAX_POR_ORDEN);
  if (contar(semilla) === 0 && buscarCofre()) await sacarDelCofre((i) => i.name === semilla, quiero, t).catch(() => 0);
  if (contar(semilla) === 0 && semilla === 'wheat_seeds') {
    decir('No llevo semillas, voy a buscar entre la hierba.');
    await semillasDeHierba(Math.min(quiero, 8), t);
  }
  if (contar(semilla) === 0) {
    decir(`No tengo ${enEspanol(semilla)} para sembrar.`);
    return 0;
  }
  const parcelas = buscarParcelas(Math.min(quiero, contar(semilla)));
  if (parcelas.length === 0) {
    decir('Aquí no hay tierra donde sembrar. Llévame a un sitio con tierra o césped.');
    return 0;
  }
  // Arar hace falta si alguna parcela no es tierra de cultivo todavía.
  const hayQueArar = parcelas.some((p) => bot.blockAt(p).name !== 'farmland');
  const tieneAzada = () => bot.inventory.items().some((i) => /_hoe$/.test(i.name));
  if (hayQueArar && !tieneAzada()) await fabricar('wooden_hoe', 1, t).catch(() => false);

  let plantados = 0;
  for (const pos of parcelas) {
    await esperarCalma(t);
    if (contar(semilla) === 0) break;
    try {
      await irHasta(new GoalAlcanzar(pos, bot.world), t, { limiteMs: 15_000, intentos: 1 });
      const encima = bot.blockAt(pos.offset(0, 1, 0));
      if (encima && ESTORBA_ENCIMA.test(encima.name)) await bot.dig(encima, true); // la hierba no deja arar
      let suelo = bot.blockAt(pos);
      if (suelo.name !== 'farmland') {
        if (!tieneAzada()) continue;
        await equiparPedido('hoe', t, { callada: true });
        await bot.activateBlock(suelo, new Vec3(0, 1, 0));
        await dormir(300);
        suelo = bot.blockAt(pos);
        if (suelo.name !== 'farmland') continue;
      }
      await bot.equip(bot.inventory.items().find((i) => i.name === semilla), 'hand');
      await bot.placeBlock(suelo, new Vec3(0, 1, 0)).catch(() => {}); // se comprueba en el mundo, no en la promesa
      await dormir(250);
      if (bot.blockAt(pos.offset(0, 1, 0))?.name === planta) plantados++;
    } catch (err) {
      verificar(t);
      console.log(`[Sembrar] ${pos}: ${err.message}`);
    }
  }
  if (plantados > 0) registrarAccion(`Sembró ${plantados} de ${enEspanol(semilla)}`);
  return plantados;
}

/** Recoge lo que está maduro a su alrededor y vuelve a plantar en el mismo sitio. */
async function cosechar(t) {
  const maduros = bot.findBlocks({
    matching: (b) => MADURO[b.name] !== undefined && Number(b.getProperties().age) >= MADURO[b.name],
    useExtraInfo: true, maxDistance: 24, count: 64
  }).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
  let cosechados = 0;
  let replantados = 0;
  for (const pos of maduros) {
    await esperarCalma(t);
    const cultivo = bot.blockAt(pos);
    if (!cultivo || MADURO[cultivo.name] === undefined) continue;
    try {
      await acercarseA(pos, t);
      await bot.dig(cultivo, true);
      cosechados++;
      await dormir(250);
      const semilla = SEMILLA_DE[cultivo.name];
      const suelo = bot.blockAt(pos.offset(0, -1, 0));
      if (semilla && contar(semilla) > 0 && suelo?.name === 'farmland') {
        await bot.equip(bot.inventory.items().find((i) => i.name === semilla), 'hand');
        await bot.placeBlock(suelo, new Vec3(0, 1, 0)).catch(() => {});
        await dormir(200);
        if (bot.blockAt(pos)?.name === cultivo.name) replantados++;
      }
    } catch (err) {
      verificar(t);
      console.log(`[Cosechar] ${pos}: ${err.message}`);
    }
    if (cosechados % 6 === 0) await recogerItems(t, 8);
  }
  await recogerItems(t, 10);
  if (cosechados > 0) registrarAccion(`Cosechó ${cosechados} cultivos y replantó ${replantados}`);
  return { cosechados, replantados };
}

// ----------------------------------------------------- Charla corta sin IA
// Saludos, gracias, risas, despedidas y elogios se contestan con frases de su personalidad (0 peticiones).
// Si ella acaba de preguntar algo, un "sí" o un "dale" es una respuesta: eso lo entiende la IA.
// A un "ok", "dale" o "bueno" suelto no contesta: una persona tampoco lo haría.
const CHARLA_CORTA = [
  ['callar', /^(ok|okey|okay|ya|dale|si|bueno|listo|va|vale|ya ya|aja|perfecto|bien|ya pe|ya pues|ah ya|ah ok|entiendo|claro)$/],
  ['saludo', /^(hola+|holi+|buenas|buenos dias|buenas tardes|buenas noches|hey|que tal|que hubo|habla|que hay|wenas)( luna)?$/],
  ['gracias', /^(gracias|muchas gracias|mil gracias|grax|thanks|te pasaste|gracias pe)$/],
  ['risa', /^((ja|je|ji|js)+j?|xd+|lol|jsjs\w*|jaj\w*|kk+)$/],
  ['despedida', /^(chau+|chao+|adios|nos vemos|bye|hasta luego|hasta manana|me voy|ya me voy)$/],
  ['elogio', /^(bien hecho|buena|buenaza|bacan|genial|eres la mejor|eres el mejor|gg|crack|que pro|eres una crack|eres un crack|que capa|capa|lo hiciste bien|bien ahi)$/]
];
const PREGUNTA_VIVA_MS = 45_000;
function esperaRespuesta() {
  const ultima = memoria.historial.at(-1);
  return ultima?.rol === 'Luna' && /\?/.test(ultima.texto) && Date.now() - ultimaActividadCharla < PREGUNTA_VIVA_MS;
}

function charlaCorta(textoOriginal) {
  const nombres = [NOMBRE, CONFIG.nombreBot].map((n) => normalizar(n || '')).filter(Boolean);
  let t = normalizar(textoOriginal).replace(/[¿?¡!.,;:]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const n of nombres) t = t.replace(new RegExp(`^${n}\\s+|\\s+${n}$|^${n}$`, 'g'), '').trim();
  if (t.split(' ').length > 4 || esperaRespuesta()) return null;
  const tipo = CHARLA_CORTA.find(([, patron]) => patron.test(t))?.[0];
  if (!tipo) return null;
  if (tipo === 'callar') return '';
  if (tipo === 'gracias' && !ultimoEncargoBien) return null; // falló: "de nada" sonaría absurdo
  if (tipo === 'elogio') animo.sentir('orgullo', 0.45, `${JUGADOR} te felicitó`);
  if (tipo === 'gracias') animo.sentir('carino', 0.35, `${JUGADOR} te dio las gracias`);
  if (tipo === 'risa') animo.sentir('alegria', 0.25);
  if (tipo === 'despedida') animo.sentir('tristeza', 0.3, `${JUGADOR} se va`);
  return frase(tipo);
}

// ------------------------------------------------------- Lo que entiende sin IA (entender.js)
// Las órdenes claras se cumplen al instante y sin gastar peticiones: el plan gratis da 100 al día por modelo.
let ultimoObjeto = null; // de qué se hablaba: "pásamela", "conviértela en tinte"
const contextoLengua = () => ({ nombres: [NOMBRE, CONFIG.nombreBot], lugares: Object.keys(memoria.lugares), ultimoObjeto,
  dim: botListo ? aventura.dim() : '', portal: botListo && Boolean(aventura.buscarPortal(undefined, 24)) });

const RUMBOS = ['sur', 'suroeste', 'oeste', 'noroeste', 'norte', 'noreste', 'este', 'sureste'];
const rumbo = (dx, dz) => RUMBOS[Math.round((((Math.atan2(-dx, dz) * 180) / Math.PI + 360) % 360) / 45) % 8];

/** Preguntas que se contestan mirando alrededor o la mochila: datos exactos y sin IA. null = que conteste la IA. */
function responderPregunta({ tipo, dato }) {
  if (!botListo) return null;
  const yo = bot.entity.position;
  if (tipo === 'presente') return alma.fresca(['Aquí estoy.', 'Te escucho.', 'Sí, dime.', 'Sigo aquí.']);
  if (tipo === 'donde') {
    const el = dondeAnda();
    if (!el) return `Estoy en ${{ the_end: 'el End', the_nether: 'el Nether' }[aventura.dim()] || 'el mundo normal'}, cerca de ${Math.round(yo.x)}, ${Math.round(yo.z)}. No te veo.`;
    const lejos = Math.round(Math.hypot(yo.x - el.x, yo.z - el.z));
    const alto = el.y === undefined ? 0 : Math.round(yo.y - el.y);
    if (lejos < 6 && Math.abs(alto) < 5) return alma.fresca(['Aquí, a tu lado.', 'Pegada a ti.'.replace('Pegada', g('Pegada', 'Pegado')), 'Date la vuelta, estoy aquí.']);
    return `Estoy a ${Math.max(lejos, 1)} bloques de ti, hacia el ${rumbo(yo.x - el.x, yo.z - el.z)}${Math.abs(alto) >= 5 ? `, ${alto > 0 ? 'más arriba' : 'más abajo'}` : ''}.${modo === 'SEGUIR' ? ' Voy para allá.' : ''}`;
  }
  if (tipo === 'inventario') {
    const totales = {};
    for (const i of bot.inventory.items()) totales[i.name] = (totales[i.name] || 0) + i.count;
    const cosas = Object.entries(totales).sort((a, b) => b[1] - a[1]).map(([n, k]) => cuantos(k, n));
    if (cosas.length === 0) return 'Nada, tengo la mochila vacía.';
    return `Llevo ${cosas.slice(0, 6).join(', ')}${cosas.length > 6 ? ` y ${cosas.length === 7 ? cosas[6] : `${cosas.length - 6} cosas más`}` : ''}.`;
  }
  if (tipo === 'tienes') {
    const n = cuantosLleva(dato);
    return n > 0 ? `Sí, llevo ${cuantos(n, dato)}.` : `No llevo ${enGeneral(dato)}.`;
  }
  if (tipo === 'cristales') {
    if (aventura.dim() !== 'the_end') return null;
    const rotos = aventura.estado.cristalesRotos;
    return `${rotos ? `Llevo ${rotos}` : 'Todavía ninguno'}. ${aventura.cristales().length ? `Quedan ${aventura.cristales().length}.` : 'No veo más.'}`;
  }
  if (tipo === 'vida') return `Tengo ${Math.round(bot.health / 2)} corazones de 10${bot.food < 14 ? ' y bastante hambre' : ''}.`;
  if (tipo === 'haciendo') return encargoActual ? null : modo === 'SEGUIR' ? 'Yendo contigo.' : 'Esperando a que me digas algo.';
  if (tipo === 'hora') {
    const h = bot.time.timeOfDay;
    const falta = Math.round((h < 12_541 ? 12_541 - h : (24_000 - h) % 24_000) / 1200);
    return h < 12_541 ? `Es de día. Quedan unos ${Math.max(falta, 1)} minutos de luz.` : `Es de noche. Faltan unos ${Math.max(falta, 1)} minutos para que amanezca.`;
  }
  if (tipo === 'lugar' && memoria.lugares[dato]) {
    const l = memoria.lugares[dato];
    const desde = dondeAnda() || yo;
    return `A ${Math.round(Math.hypot(l.x - desde.x, l.z - desde.z))} bloques de ti, hacia el ${rumbo(l.x - desde.x, l.z - desde.z)}.`;
  }
  return null;
}

// ------------------------------------------------------------- Cazar y atacar
// Nombres en español (y en peruano) de los animales y monstruos que se le pueden pedir.
const ENTIDAD_ES = {
  cerdo: 'pig', cerdos: 'pig', cerdito: 'pig', cerditos: 'pig', chancho: 'pig', chanchos: 'pig', chanchito: 'pig', chanchitos: 'pig',
  puerco: 'pig', puercos: 'pig', vaca: 'cow', vacas: 'cow', toro: 'cow', oveja: 'sheep', ovejas: 'sheep', gallina: 'chicken',
  gallinas: 'chicken', pollo: 'chicken', pollos: 'chicken', conejo: 'rabbit', conejos: 'rabbit', cabra: 'goat', cabras: 'goat',
  zombi: 'zombie', zombis: 'zombie', zombie: 'zombie', esqueleto: 'skeleton', esqueletos: 'skeleton', arana: 'spider',
  aranas: 'spider', bruja: 'witch', calamar: 'squid', champinaca: 'mooshroom', creeper: 'creeper', creepers: 'creeper'
};
// Lo que suelta cada animal: "chuleta" -> cerdo, "carne" -> vaca...
const ENTIDAD_POR_BOTIN = { chuleta: 'pig', chuletas: 'pig', porkchop: 'pig', carne: 'cow', beef: 'cow', cordero: 'sheep',
  mutton: 'sheep', cuero: 'cow', leather: 'cow', plumas: 'chicken', feather: 'chicken', hilo: 'spider', string: 'spider',
  huesos: 'skeleton', bone: 'skeleton' };
const NO_SE_ATACA = new Set(['player', 'villager', 'wandering_trader', 'iron_golem', 'snow_golem', 'cat', 'wolf', 'parrot', 'allay',
  'horse', 'donkey', 'mule', 'llama', 'trader_llama', 'camel', 'happy_ghast', 'axolotl', 'sniffer', 'armadillo']);

function entidadPedida(pedido) {
  const limpio = normalizar(pedido || '').replace('minecraft:', '').trim().replace(/\s+/g, '_');
  if (!limpio) return null;
  if (bot.registry.entitiesByName[limpio]) return limpio;
  for (const palabra of limpio.split('_')) {
    if (ENTIDAD_ES[palabra]) return ENTIDAD_ES[palabra];
    if (ENTIDAD_POR_BOTIN[palabra]) return ENTIDAD_POR_BOTIN[palabra];
  }
  return null;
}

/** Caza o ataca a `cantidad` de esa criatura (las crías no) y recoge lo que suelten. */
async function cazarPedido(pedido, cantidad, t) {
  const tipo = entidadPedida(pedido);
  if (!tipo) {
    decir(`No sé qué bicho es "${pedido}".`);
    return 0;
  }
  if (NO_SE_ATACA.has(tipo)) {
    decir(`A ${enEspanol(tipo)} no le pego, ni de broma.`);
    return 0;
  }
  const intentados = new Set();
  let cazados = 0;
  let exploraciones = 0;
  for (let intento = 0; intento < cantidad * 3 + 4 && cazados < cantidad; intento++) {
    await esperarCalma(t);
    const yo = bot.entity.position;
    const presa = bot.nearestEntity((e) => e.name === tipo && !intentados.has(e.id) && !esCria(e) && e.position.distanceTo(yo) < 48);
    if (!presa) {
      if (exploraciones >= 2) break;
      if (exploraciones === 0) decir(`Por aquí no veo ${enEspanol(tipo)}, voy a buscar.`);
      exploraciones++;
      await explorar(t);
      continue;
    }
    intentados.add(presa.id);
    try {
      if (await cazar(presa, t)) cazados++;
    } catch (err) {
      verificar(t);
      console.log(`[Cazar] ${tipo}: ${err.message}`);
    }
  }
  await recogerItems(t, 10);
  if (cazados > 0) registrarAccion(`Cazó ${cazados} de ${enEspanol(tipo)}`);
  return cazados;
}

// ---------------------------------------------------------- Árboles y abono
const BROTES = { roble: 'oak_sapling', abedul: 'birch_sapling', abeto: 'spruce_sapling', pino: 'spruce_sapling', jungla: 'jungle_sapling',
  selva: 'jungle_sapling', acacia: 'acacia_sapling', oscuro: 'dark_oak_sapling', cerezo: 'cherry_sapling', mangle: 'mangrove_propagule',
  palido: 'pale_oak_sapling' };
const SUELO_ARBOL = ['dirt', 'grass_block', 'podzol', 'coarse_dirt', 'rooted_dirt', 'moss_block', 'mud'];
let ultimosPlantados = []; // dónde plantó los últimos brotes: "échales polvo de hueso" empieza por ahí

function elegirBrote(pedido) {
  const limpio = normalizar(pedido || '').replace('minecraft:', '').replace(/\s+/g, '_');
  if (/_(sapling|propagule)$/.test(limpio)) return limpio;
  for (const [palabra, brote] of Object.entries(BROTES)) if (limpio.includes(palabra)) return brote;
  return bot.inventory.items().find((i) => /_(sapling|propagule)$/.test(i.name))?.name || 'oak_sapling';
}

/** Planta brotes con sitio para crecer (6 bloques libres encima y separados entre sí y de otros árboles). */
async function plantarArboles(pedido, cantidad, t) {
  let brote = elegirBrote(pedido);
  if (contar(brote) === 0 && buscarCofre()) await sacarDelCofre((i) => i.name === brote, cantidad, t).catch(() => 0);
  if (contar(brote) === 0) {
    // Sin brotes: las hojas los sueltan a veces.
    const hojas = idsDeBloques(...Object.keys(bot.registry.blocksByName).filter((n) => /_leaves$/.test(n)));
    decir('No llevo brotes, voy a sacar de las hojas.');
    for (let i = 0; i < 40 && !bot.inventory.items().some((x) => /_(sapling|propagule)$/.test(x.name)); i++) {
      await esperarCalma(t);
      const hoja = bot.findBlock({ matching: hojas, maxDistance: 20 });
      if (!hoja) break;
      try {
        await irHasta(new GoalAlcanzar(hoja.position, bot.world), t, { limiteMs: 12_000, intentos: 1 });
        await bot.dig(hoja, true);
      } catch (err) {
        verificar(t);
      }
      if (i % 5 === 4) await recogerItems(t, 8);
    }
    await recogerItems(t, 10);
    brote = elegirBrote('');
  }
  if (contar(brote) === 0) {
    decir('No conseguí ningún brote para plantar.');
    return 0;
  }
  const yo = bot.entity.position;
  const troncos = bot.findBlocks({ matching: (b) => /_(log|sapling)$/.test(b.name), maxDistance: 12, count: 200 });
  const elegidos = [];
  const sitios = bot.findBlocks({ matching: idsDeBloques(...SUELO_ARBOL), maxDistance: 10, count: 400 })
    .filter((s) => {
      for (let h = 1; h <= 6; h++) {
        const b = bot.blockAt(s.offset(0, h, 0));
        if (!b || !(b.name === 'air' || (h === 1 && ESTORBA_ENCIMA.test(b.name)))) return false;
      }
      const pie = yo.floored();
      const jugador = entidadJugador()?.position.floored();
      if (Math.abs(s.x - pie.x) < 2 && Math.abs(s.z - pie.z) < 2) return false;
      if (jugador && Math.abs(s.x - jugador.x) < 2 && Math.abs(s.z - jugador.z) < 2) return false;
      return !troncos.some((l) => Math.abs(l.x - s.x) < 3 && Math.abs(l.z - s.z) < 3);
    })
    .sort((a, b) => a.distanceTo(yo) - b.distanceTo(yo));
  for (const s of sitios) {
    if (elegidos.length >= Math.min(cantidad, contar(brote))) break;
    if (elegidos.some((e) => Math.abs(e.x - s.x) < 3 && Math.abs(e.z - s.z) < 3)) continue;
    elegidos.push(s);
  }
  let plantados = 0;
  ultimosPlantados = [];
  for (const suelo of elegidos) {
    await esperarCalma(t);
    try {
      await irHasta(new GoalAlcanzar(suelo, bot.world), t, { limiteMs: 15_000, intentos: 1 });
      const encima = bot.blockAt(suelo.offset(0, 1, 0));
      if (encima && ESTORBA_ENCIMA.test(encima.name)) await bot.dig(encima, true);
      await bot.equip(bot.inventory.items().find((i) => i.name === brote), 'hand');
      await bot.placeBlock(bot.blockAt(suelo), new Vec3(0, 1, 0)).catch(() => {});
      await dormir(250);
      if (bot.blockAt(suelo.offset(0, 1, 0))?.name === brote) {
        plantados++;
        ultimosPlantados.push(suelo.offset(0, 1, 0));
      }
    } catch (err) {
      verificar(t);
      console.log(`[Plantar] ${suelo}: ${err.message}`);
    }
  }
  if (plantados > 0) registrarAccion(`Plantó ${plantados} ${enEspanol(brote)}`);
  return plantados;
}

/** Polvo de hueso sobre brotes y cultivos que aún no han crecido (primero lo último que plantó). */
async function abonar(t) {
  if (contar('bone_meal') === 0 && buscarCofre()) await sacarDelCofre((i) => i.name === 'bone_meal' || i.name === 'bone', 16, t).catch(() => 0);
  if (contar('bone_meal') === 0 && contar('bone') > 0) await fabricar('bone_meal', contar('bone') * 3, t).catch(() => false);
  if (contar('bone_meal') === 0) {
    decir('No tengo polvo de hueso ni huesos. Los esqueletos sueltan huesos, de noche.');
    return { usados: 0, crecidos: 0 };
  }
  const creciendo = (b) => b && (/_(sapling|propagule)$/.test(b.name) || (MADURO[b.name] !== undefined && Number(b.getProperties().age) < MADURO[b.name]));
  const objetivos = [...ultimosPlantados.filter((pos) => creciendo(bot.blockAt(pos))),
    ...bot.findBlocks({ matching: creciendo, useExtraInfo: true, maxDistance: 16, count: 40 })]
    .filter((pos, i, lista) => lista.findIndex((o) => o.equals(pos)) === i);
  let usados = 0;
  let crecidos = 0;
  for (const pos of objetivos) {
    if (contar('bone_meal') === 0) break;
    await esperarCalma(t);
    try {
      await acercarseA(pos, t);
      for (let i = 0; i < 12 && contar('bone_meal') > 0 && creciendo(bot.blockAt(pos)); i++) {
        await bot.equip(bot.inventory.items().find((x) => x.name === 'bone_meal'), 'hand');
        await bot.activateBlock(bot.blockAt(pos));
        usados++;
        await dormir(300);
      }
      if (!creciendo(bot.blockAt(pos))) crecidos++;
    } catch (err) {
      verificar(t);
      console.log(`[Abonar] ${pos}: ${err.message}`);
    }
  }
  if (usados > 0) registrarAccion(`Usó ${usados} de polvo de hueso; crecieron ${crecidos}`);
  return { usados, crecidos };
}

// ------------------------------------------------- Barcos, vagonetas y monturas
const MONTURAS = /(^|_)(boat|raft)$|^minecart$|^(horse|donkey|mule|camel|llama|trader_llama|pig|strider|skeleton_horse|zombie_horse|happy_ghast)$/;
const TIPOS_MONTURA = [
  [/barco|bote|balsa|lancha|boat|raft/, /(^|_)(boat|raft)$/],
  [/vagoneta|carrito|minecart/, /^minecart$/],
  [/caballo|burro|mula|horse|donkey|mule/, /^(horse|donkey|mule|skeleton_horse|zombie_horse)$/],
  [/camello|camel/, /^camel$/],
  [/llama/, /llama$/],
  [/cerdo|pig/, /^pig$/],
  [/ghast/, /^happy_ghast$/]
];
let viajeCompartido = null; // montura en la que va con el jugador: si él se baja, ella también

/** Sube al barco (o vagoneta, caballo...) que le piden: primero al del jugador, si no al más cercano. */
async function montar(pedido, t) {
  if (bot.vehicle) {
    decir(`Ya estoy ${g('subida', 'subido')}.`);
    return true;
  }
  const filtro = TIPOS_MONTURA.find(([palabras]) => palabras.test(normalizar(pedido || '')))?.[1];
  // (No se mira si queda sitio: mineflayer no borra de la lista a quien se baja. Si está llena, el servidor no la deja.)
  const sirve = (e) => e && e !== bot.entity && MONTURAS.test(e.name || '') && (!filtro || filtro.test(e.name));
  const jugador = entidadJugador();
  const montura = (sirve(jugador?.vehicle) && jugador.vehicle) ||
    bot.nearestEntity((e) => sirve(e) && e.position.distanceTo(bot.entity.position) < 32);
  if (!montura) {
    decir(`No veo ningún ${enEspanol(pedido || 'barco')} cerca.`);
    return false;
  }
  for (let intento = 0; intento < 4 && !bot.vehicle; intento++) {
    verificar(t);
    if (!bot.entities[montura.id]) break;
    if (montura.position.distanceTo(bot.entity.position) > 2.5) {
      await irHasta(new goals.GoalFollow(montura, 1.5), t, { limiteMs: 25_000, intentos: 1 }).catch(() => verificar(t));
    }
    bot.pathfinder.setGoal(null);
    await bot.lookAt(montura.position.offset(0, 0.4, 0), true);
    bot.mount(montura);
    for (let i = 0; i < 10 && !bot.vehicle; i++) await dormir(200);
  }
  if (!bot.vehicle) {
    decir('No consigo subirme, ¿me acerco más?');
    return false;
  }
  await dormir(300); // la lista de pasajeros llega justo después
  viajeCompartido = pasajerosMontura.includes(entidadJugador()?.id) ? bot.vehicle : null;
  registrarAccion(`Se subió a ${enEspanol(bot.vehicle.name)}`);
  console.log(`[Montura] Subida a ${bot.vehicle.name}${viajeCompartido ? ' con el jugador' : ''}.`);
  decir(viajeCompartido ? alma.fresca(['Estoy arriba. ¡Rema tú!', `${g('Lista', 'Listo')} para zarpar.`, 'Qué bonito, de paseo los dos.']) : 'Estoy arriba.');
  return true;
}

/**
 * Se baja. Desde la 1.21.3 se baja "agachándose" (Shift), como el jugador. El Shift se manda directo al servidor:
 * con setControlState, pathfinder lo suelta en el siguiente tick y el servidor ni lo ve.
 */
function bajarse() {
  viajeCompartido = null;
  if (!bot.vehicle) return true;
  console.log(`[Montura] Me bajo de ${bot.vehicle.name}.`);
  if (bot.supportFeature('newPlayerInputPacket')) {
    bot._client.write('player_input', { inputs: { shift: true } });
    setTimeout(() => botListo && bot._client.write('player_input', { inputs: { shift: false } }), 500);
  } else {
    bot.dismount();
  }
  return true;
}

// Quién va en su montura, según el servidor. mineflayer solo procesa a quien SUBE: a quien se baja
// (ella incluida) le deja el "vehicle" puesto. Aquí se corrige con la lista completa que manda el servidor.
let pasajerosMontura = [];
function vigilarPasajeros() {
  bot._client.on('set_passengers', ({ entityId, passengers }) => {
    const montura = bot.entities[entityId];
    if (montura) {
      for (const e of montura.passengers || []) if (!passengers.includes(e.id) && e.vehicle === montura) e.vehicle = null;
      montura.passengers = passengers.map((id) => bot.entities[id]).filter(Boolean);
    }
    if (passengers.includes(bot.entity?.id)) pasajerosMontura = passengers;
    else if (bot.vehicle && entityId === bot.vehicle.id) {
      const antes = bot.vehicle;
      bot.vehicle = null;
      pasajerosMontura = [];
      bot.emit('dismount', antes);
    }
  });
}

/** Si iba en el mismo barco que el jugador y él se bajó, ella también (tras un momento). */
let jugadorBajoDesde = 0;
function instintoMontura() {
  if (!bot.vehicle) {
    viajeCompartido = null;
    return;
  }
  if (!viajeCompartido) return;
  const jugador = entidadJugador();
  if (jugador && pasajerosMontura.includes(jugador.id)) {
    jugadorBajoDesde = 0;
    return;
  }
  jugadorBajoDesde ||= Date.now();
  if (Date.now() - jugadorBajoDesde > 1_200) {
    jugadorBajoDesde = 0;
    bajarse();
  }
}

// ============================================================================
// 7. EJECUTOR DE PLANES
// ============================================================================
async function cancelarTarea() {
  while (tarea) {
    const actual = tarea;
    actual.cancelada = true;
    if (botListo && !enCombate) {
      if (bot.targetDigBlock) bot.stopDigging();
      bot.pathfinder.setGoal(null);
    }
    await actual.fin;
  }
}

function leerCantidad(texto, porDefecto) {
  const n = parseInt(texto, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_POR_ORDEN) : porDefecto;
}

// Acciones que se pueden hacer sin bajarse del barco o del caballo.
const SIN_BAJARSE = new Set(['MONTAR', 'BAJAR', 'EQUIPAR', 'RECORDAR', 'GUARDAR_LUGAR', 'SEGUIR', 'QUIETO']);

/** Ejecuta una acción. Devuelve false si el resto del plan ya no tiene sentido. */
async function ejecutarAccion([tipo, arg1, arg2], t) {
  const cercaDelJugador = (entidadJugador()?.position.distanceTo(bot.entity.position) ?? Infinity) < 3;
  if (bot.vehicle && !SIN_BAJARSE.has(tipo) && !(tipo === 'DAR' && cercaDelJugador)) {
    bajarse();
    for (let i = 0; i < 15 && bot.vehicle; i++) await dormir(200);
    verificar(t);
  }
  switch (tipo) {
    case 'PICAR': {
      const bloque = FUENTES[arg1] || arg1 || 'log';
      // "todas las pacas": todas las que haya cerca (sin irse a explorar a por más).
      const todo = /^(todo|todos|todas|all|max)$/i.test(String(arg2 || '').trim());
      const pedidos = todo ? MAX_POR_ORDEN : leerCantidad(arg2, 3);
      // Su cama: empieza por la que puso ella, no por la del jugador que esté más cerca.
      const suCama = memoria.lugares.cama && new Vec3(memoria.lugares.cama.x, memoria.lugares.cama.y, memoria.lugares.cama.z);
      if (/^(bed|cama|\w+_bed)$/.test(normalizar(bloque)) && suCama && /_bed$/.test(bot.blockAt(suCama)?.name || '') &&
          suCama.distanceTo(bot.entity.position) < 48) {
        await irHasta(new GoalAlcanzar(suCama, bot.world), t, { limiteMs: 30_000, intentos: 1 }).catch(() => verificar(t));
      }
      const logrados = await picar(bloque, pedidos, t, { parecidos: true, sinExplorar: todo });
      if (logrados === 0) decir(alma.fresca([`No encontré ${enGeneral(bloque)} por aquí.`, `Busqué ${enGeneral(bloque)} y nada.`, `De ${enGeneral(bloque)}, ni rastro.`]));
      else if (todo) decir(`Recogí todo lo que había cerca, ${logrados} en total.`, { resultado: true });
      else if (logrados < pedidos) decir(`Querías ${pedidos}, pero solo encontré ${cuantos(logrados, bloque)}.`, { resultado: true, parcial: true });
      else decir(alma.fresca([`Tengo ${cuantos(logrados, bloque)}.`, `Conseguí ${cuantos(logrados, bloque)}.`, `En la mochila van ${cuantos(logrados, bloque)}.`]), { resultado: true });
      return logrados > 0;
    }
    case 'EQUIPAR':
      return equiparPedido(arg1, t);
    case 'CAZAR': {
      const pedidos = leerCantidad(arg2, 1);
      const cazados = await cazarPedido(arg1, pedidos, t);
      if (cazados > 0) {
        const nombre = bicho(entidadPedida(arg1));
        const solo = nombre.replace(/^(un|una) /, '');
        const plural = /[aeiou]$/.test(solo) ? `${solo}s` : `${solo}es`;
        const presas = cazados === 1 ? nombre : `${cazados} ${plural}`;
        decir(alma.fresca([`Cacé ${presas}.`, `Cacé ${presas} y recogí lo que dejó.`, `Pobre... pero hay que comer. Cacé ${presas}.`]), { resultado: true });
      }
      return cazados > 0;
    }
    case 'PLANTAR_ARBOL': {
      const plantados = await plantarArboles(arg1, leerCantidad(arg2, 1), t);
      if (plantados > 0) decir(plantados > 1 ? `Planté ${plantados} arbolitos.` : alma.fresca(['Quedó plantado. Ahora a esperar.', 'Ahí está el arbolito.', 'Un árbol más. Ojalá crezca bonito.']), { resultado: true });
      else if (bot.inventory.items().some((i) => /_(sapling|propagule)$/.test(i.name))) decir('No encontré sitio libre para plantar aquí.');
      return plantados > 0;
    }
    case 'ABONAR': {
      const { usados, crecidos } = await abonar(t);
      if (usados > 0) decir(crecidos ? alma.fresca(['¡Mira cómo creció!', 'Funcionó, creció.']) : 'Le eché abono, pero todavía no crece.', { resultado: true, parcial: !crecidos });
      return usados > 0;
    }
    case 'SEMBRAR': {
      const plantados = await sembrar(arg1, arg2 ? leerCantidad(arg2, 16) : undefined, t);
      if (plantados > 0) decir(alma.fresca([`Sembré ${cuantos(plantados, elegirSemilla(arg1))}. Ahora paciencia.`, 'Todo plantado. Que nadie lo pise, por favor.', 'Quedó sembrado. A ver si llueve.']), { resultado: true });
      return plantados > 0;
    }
    case 'COSECHAR': {
      const { cosechados, replantados } = await cosechar(t);
      if (cosechados > 0) decir(replantados ? `Coseché ${cosechados} y lo dejé sembrado otra vez.` : `Coseché ${cosechados}.`, { resultado: true });
      else decir('Todavía no hay nada maduro para cosechar.');
      return cosechados > 0;
    }
    case 'MONTAR':
      return montar(arg1, t);
    case 'BAJAR':
      return bajarse();
    case 'TALAR_ARBOL': {
      if (arg2) return ejecutarAccion(['PICAR', 'log', arg2], t); // "TALAR_ARBOL:log:4": quería 4 troncos
      let total = 0;
      for (let i = leerCantidad(arg1, 1); i > 0; i--) {
        const logrados = await picar('log', ARBOL_ENTERO, t);
        if (logrados === 0) break;
        total += logrados;
      }
      if (total > 0) decir(alma.fresca([`Saqué ${total} troncos.`, `${total} troncos, nada mal.`, `Con esto hay madera para rato: ${total} troncos.`]), { resultado: true });
      else decir('No encontré ningún árbol que pueda talar.');
      return total > 0;
    }
    case 'CRAFTEAR': {
      if (!arg1) return false;
      const ok = await fabricar(arg1, leerCantidad(arg2, 1), t);
      if (!ok) decir(alma.fresca([`No me salió ${un(arg1)}.`, `No pude terminar ${un(arg1)}.`]));
      else decir(alma.fresca([`Me salió ${un(arg1)}.`, `Hice ${un(arg1)}.`, `Terminé ${un(arg1)}.`]), { resultado: true });
      return ok;
    }
    case 'COLOCAR': {
      if (!arg1) return false;
      const pedido = ALIAS_ITEMS[normalizar(arg1)] || normalizar(arg1);
      // "bed" -> la cama que lleve (red_bed, white_bed...): el nombre exacto, o el más parecido del inventario.
      const enMochila = [...new Set(bot.inventory.items().map((i) => i.name))];
      const bloque = enMochila.includes(pedido) ? pedido : nombreParecido(pedido, enMochila)[0] || pedido;
      // Puede que ya colocara la mesa ella sola al fabricar algo.
      if (bloque === 'crafting_table' && contar(bloque) === 0 && buscarMesa(8)) return true;
      // "coloca el hierro en el horno": el hierro crudo no es un bloque, lo que quiere es fundirlo.
      if (!bot.registry.blocksByName[bloque] && Object.values(HORNO).includes(bloque)) return ejecutarAccion(['FUNDIR', bloque, arg2], t);
      if (contar(bloque) === 0 && !(await fabricar(bloque, 1, t))) {
        decir(`No llevo ${enGeneral(bloque)} y no me sale hacer${/s$/.test(enGeneral(bloque)) ? 'los' : 'lo'}.`);
        return false;
      }
      const ok = Boolean(await colocar(contar(bloque) ? bloque : concretar(bloque), t));
      if (!ok) decir(`No pude colocar ${enEspanol(bloque)} aquí.`);
      return ok;
    }
    case 'RECOGER': {
      const total = (f) => bot.inventory.items().filter(f).reduce((n, i) => n + i.count, 0);
      const pedido = ALIAS_ITEMS[normalizar(arg1 || '')] || normalizar(arg1 || '');
      const coincide = filtroEntrega(pedido);
      const antes = total(coincide);
      const tirados = Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 16);
      if (tirados.some((e) => !pedido || coincide({ name: e.getDroppedItem?.()?.name || '' }))) await recogerItems(t, 16);
      const recogidos = total(coincide) - antes;
      if (!pedido) {
        if (recogidos > 0) decir(alma.fresca(['Recogí lo que había tirado.', 'Ya no queda nada en el suelo.']), { resultado: true });
        else if (t.acciones.length === 1) decir('No veo nada tirado por aquí.', { resultado: true, parcial: true });
        return true;
      }
      const pedidos = /^todo/.test(arg2 || '') ? 1 : leerCantidad(arg2, 1);
      if (recogidos >= pedidos) {
        decir(alma.fresca([`Recogí ${cuantos(recogidos, pedido)}.`, `Tengo ${cuantos(recogidos, pedido)}.`]), { resultado: true });
        return true;
      }
      // No estaba en el suelo: "recoge una flor" es ir a cortarla.
      return ejecutarAccion([lengua.esNatural(pedido) || bloquesPedidos(pedido).length ? 'PICAR' : 'CONSEGUIR', pedido, arg2 || '1'], t);
    }
    case 'TRAER': {
      if (!arg1) return false;
      const pedido = ALIAS_ITEMS[normalizar(arg1)] || normalizar(arg1);
      const llevo = () => cuantosLleva(pedido);
      const pedidos = arg2 ? leerCantidad(arg2, 1) : null;
      const tengo = llevo();
      // Si ya lo lleva, se lo da; si no, lo consigue primero en vez de contestar "no llevo".
      if (tengo < (pedidos || 1) && hornoPendiente?.producto === pedido) { // todavía se está cocinando: lo espera, no sale a buscar más
        const falta = Math.max(0, hornoPendiente.listo - Date.now());
        if (falta > 4_000) decir(alma.fresca(['Todavía está en el horno. Apenas salga, te lo llevo.', 'Le falta un poquito al horno. Ya te lo paso.']), { recordar: true });
        for (const fin = Date.now() + Math.min(falta, 120_000); Date.now() < fin;) { await dormir(300); verificar(t); }
        if (hornoPendiente) await sacarDelHorno(t).catch((err) => { verificar(t); console.log(`[Horno] ${err.message}`); });
      }
      if (llevo() < (pedidos || 1)) {
        const falta = (pedidos || (['log', 'stone', 'dirt', 'sand', 'gravel', 'coal'].includes(pedido) ? 5 : 1)) - tengo;
        if (!(await ejecutarAccion(['CONSEGUIR', pedido, String(falta)], t)) && llevo() === 0) return false;
      }
      return darAlJugador(pedido, pedidos || undefined, t);
    }
    case 'TINTE': {
      const color = normalizar(arg1 || '').replace(/_dye$/, '');
      const hecho = await hacerTinte(color, arg2 ? leerCantidad(arg2, 1) : 0, t);
      if (hecho) decir(alma.fresca([`Me ${hecho.n === 1 ? 'salió' : 'salieron'} ${cuantos(hecho.n, hecho.nombre)}.`, `Hice ${cuantos(hecho.n, hecho.nombre)}.`]), { resultado: true });
      else if (color) decir(`No me salió el tinte ${enEspanol(`${color}_dye`).replace(/^tinte /, '')}.`);
      return Boolean(hecho);
    }
    case 'DAR':
      return darAlJugador(arg1, arg2 ? leerCantidad(arg2, undefined) : undefined, t);
    case 'GUARDAR_COFRE':
      return guardarEnCofre(t);
    case 'FUNDIR': {
      // Se admite el resultado (iron_ingot), el ingrediente (raw_iron, iron_ore), "carne" o nada ("ponlo al horno").
      let pedido = ALIAS_ITEMS[normalizar(arg1 || '')] || normalizar(arg1 || '').replace('minecraft:', '');
      const carnes = Object.values(ANIMALES_COMIDA);
      if (pedido === 'carne' || (carnes.includes(pedido) && contar(pedido) === 0)) pedido = carnes.find((n) => contar(n) > 0) || pedido;
      if (pedido === 'carne') {
        decir('No llevo carne cruda.');
        return false;
      }
      const productoDe = (x) => {
        const crudo = x.replace(/^(?:deepslate_)?(\w+)_ore$/, 'raw_$1').replace(/^(iron|gold|copper)$/, 'raw_$1');
        return HORNO[x] ? x : Object.keys(HORNO).find((k) => HORNO[k] === crudo) || (REGEX_TRONCO.test(x) ? 'charcoal' : null);
      };
      let producto = productoDe(pedido);
      if (!producto && !arg1) producto = productoDe(crudoQueLleva() || '');
      if (!producto) {
        decir(arg1 ? `Eso no va al horno: ${enEspanol(pedido)}.` : 'No llevo nada que se pueda cocinar.');
        return false;
      }
      const ok = await fundir(producto, leerCantidad(arg2, Math.min(contar(HORNO[producto]), 64) || 1), t);
      if (ok) decir(alma.fresca([`Recién salido del horno: ${enEspanol(producto)}.`, `Ya salieron del horno: ${enEspanol(producto)}.`]), { resultado: true });
      else decir(`No pude terminar con ${enEspanol(producto)} en el horno.`);
      return ok;
    }
    case 'SACAR_HORNO':
      return hornoPendiente ? sacarDelHorno(t) : false;
    case 'MEJORAR': {
      const tipo = HERRAMIENTA_ES[normalizar(arg1 || 'pico')] || normalizar(arg1 || 'pickaxe').replace(/^\w+_(?=pickaxe|sword|axe|shovel|hoe)/, '');
      const escala = ['wooden', 'stone', 'iron', 'diamond'];
      const mejor = Math.max(-1, ...bot.inventory.items().filter((i) => i.name.endsWith(`_${tipo}`)).map((i) => escala.indexOf(i.name.split('_')[0])));
      if (mejor >= 3) {
        decir('Ya es de diamante, mejor no se puede.', { resultado: true });
        return true;
      }
      return ejecutarAccion(['CRAFTEAR', `${escala[mejor + 1]}_${tipo}`, '1'], t);
    }
    case 'TIRAR': {
      const pedido = ALIAS_ITEMS[normalizar(arg1 || '')] || normalizar(arg1 || '');
      if (!pedido) return false;
      let coincide = pedido === 'wooden' ? (i) => i.name.startsWith('wooden_') : filtroEntrega(pedido);
      if (!bot.inventory.items().some(coincide)) {
        const parecidos = nombreParecido(pedido, [...new Set(bot.inventory.items().map((i) => i.name))]);
        coincide = (i) => parecidos.includes(i.name);
      }
      const cosas = bot.inventory.items().filter(coincide);
      if (cosas.length === 0) {
        decir(pedido === 'wooden' ? 'No llevo nada de madera.' : `No llevo ${enGeneral(pedido)}.`);
        return false;
      }
      // Lejos de los dos, o lo volverían a recoger al momento.
      const jugador = entidadJugador();
      const yo = bot.entity.position;
      const lado = jugador ? yo.minus(jugador.position) : new Vec3(1, 0, 0);
      const largo = Math.hypot(lado.x, lado.z) || 1;
      await bot.lookAt(yo.offset((lado.x / largo) * 5, 2, (lado.z / largo) * 5), true);
      await dormir(150);
      let restantes = arg2 ? leerCantidad(arg2, 1) : Infinity;
      for (const item of cosas) {
        verificar(t);
        if (restantes <= 0) break;
        const n = Math.min(item.count, restantes);
        await bot.toss(item.type, null, n);
        restantes -= n;
        await dormir(250);
      }
      registrarAccion(`Tiró ${pedido === 'wooden' ? 'las cosas de madera' : enEspanol(pedido)}`);
      decir(alma.fresca(['Fuera. Una cosa menos que cargar.', 'Lo tiré.', 'Adiós, no lo voy a extrañar.']), { resultado: true });
      return true;
    }
    case 'SACAR_COFRE': {
      const pedido = ALIAS_ITEMS[arg1] || arg1 || '';
      const sacados = await sacarDelCofre(filtroEntrega(pedido), leerCantidad(arg2, MAX_POR_ORDEN), t, pedido);
      if (sacados > 0) decir(pedido ? `En los cofres había ${cuantos(sacados, pedido)}.` : `Saqué ${sacados} cosas de los cofres.`, { resultado: true });
      else decir('No encontré eso en ningún cofre cercano.');
      return sacados > 0;
    }
    case 'COFRE_EQUIPO':
      return tomarEquipo(/viaje/.test(arg1 || '') ? 'viaje' : /comida/.test(arg1 || '') ? 'comida' : /armadura/.test(arg1 || '') ? 'armadura' : 'todo', t);
    case 'FIJAR_CAMA':
      return fijarCama(t);
    case 'CONSEGUIR': {
      const material = ALIAS_ITEMS[normalizar(arg1 || '')] || normalizar(arg1 || '');
      const cantidad = leerCantidad(arg2, 1);
      let ok;
      if (/^(dye|\w+_dye)$/.test(material)) return ejecutarAccion(['TINTE', material.replace(/_?dye$/, ''), String(cantidad)], t);
      if (viene_de_animal(material)) ok = await conseguirDeAnimal(material, cantidad, t);
      else if (['log', 'wood', 'madera', 'tronco', 'troncos'].includes(material) || REGEX_TRONCO.test(material)) ok = (await picar(REGEX_TRONCO.test(material) ? material : 'log', cantidad, t)) >= cantidad;
      else if (fuenteDe(material)) ok = (await picar(fuenteDe(material), cantidad, t)) > 0;
      else if (bloquesPedidos(material).length > 0) ok = (await picar(material, cantidad, t)) > 0; // iron_ore, stone, sand...
      else ok = await fabricar(material, cantidad, t);
      if (ok) decir(alma.fresca([`Conseguí ${cuantos(cantidad, material)}.`, `Tengo ${cuantos(cantidad, material)}.`]), { resultado: true });
      else decir(`No conseguí ${enGeneral(material)}.`);
      return ok;
    }
    case 'CUBO_AGUA': {
      const ok = await llenarCubo(t);
      if (ok) decir('Cubo lleno, por si nos caemos.', { resultado: true });
      else decir('No conseguí llenar un cubo de agua.');
      return ok;
    }
    case 'COMIDA': {
      const ok = await conseguirComida(t);
      if (ok) decir(alma.fresca(['Conseguí comida.', 'Hoy no pasamos hambre.', 'Tengo algo de comer.']), { resultado: true });
      else decir('No encontré comida por aquí.');
      return ok;
    }
    case 'DORMIR':
      return dormirEnCama(t);
    case 'RECUPERAR':
      if (!muerte && memoria.lugares.muerte) muerte = { pos: new Vec3(memoria.lugares.muerte.x, memoria.lugares.muerte.y, memoria.lugares.muerte.z), hora: Date.now(), llevaba: 0, dim: memoria.lugares.muerte.dim || 'overworld' };
      return recuperarCosas(t);
    case 'RECORDAR':
      recordarHecho(arg1 || '');
      return true;
    case 'GUARDAR_LUGAR': {
      const clave = normalizar(arg1 || 'lugar');
      const cofre = clave === 'cofre' ? buscarCofre(10) : null;
      guardarLugar(clave, cofre ? cofre.position : bot.entity.position);
      return true;
    }
    case 'IR_A':
      return irALugar(arg1 || 'casa', t);
    case 'CRUZAR_PORTAL':
      return aventura.cruzarPortal(/nether|infra/i.test(arg1 || '') ? 'nether' : /end|fin/i.test(arg1 || '') ? 'end' : '', t);
    case 'ALCANZAR':
      return aventura.alcanzar(t);
    case 'PORTALITO':
      return aventura.cruzarPortalito(t);
    case 'DRAGON':
      return aventura.pelearDragon(t, { soloCristales: /crist/i.test(arg1 || '') });
    case 'PUENTE':
      return aventura.puente(null, t, arg1 ? leerCantidad(arg1, 60) : 60);
    case 'CIUDAD_END':
      return aventura.marcoConElitros() ? aventura.tomarElitros(t) : aventura.buscarCiudad(t);
    case 'VOLAR': {
      const lugar = memoria.lugares[normalizar(arg1 || '')];
      if (arg1 && !lugar && !/^(jugador|player)$/i.test(arg1) && normalizar(arg1) !== normalizar(CONFIG.jugador)) {
        decir(`No sé dónde queda ${arg1} para ir volando.`);
        return false;
      }
      if (lugar && (lugar.dim || 'overworld') !== aventura.dim()) {
        decir('Eso está en otra dimensión, volando no llego.');
        return false;
      }
      if (!lugar && !dondeAnda()) {
        decir('No te veo para volar hacia ti.');
        return false;
      }
      return aventura.volar(lugar || (() => dondeAnda() || bot.entity.position), t);
    }
    case 'SEGUIR':
      ejecutarModo(tipo);
      llamadaHasta = Date.now() + 25_000;
      olvidarAtasco(); // la vuelve a llamar: lo intenta otra vez
      if (escondite) await salirDelHoyo(true);
      if (!dondeAnda()) decir('No te veo por ningún lado. ¿Por dónde andas?', { recordar: true });
      return true;
    case 'QUIETO':
      ejecutarModo(tipo);
      return true;
    default:
      console.log(`[Plan] Acción desconocida: ${tipo}`);
      return true;
  }
}

/**
 * Ejecuta las acciones en orden. Devuelve qué pasó en cada paso (y lo que Luna dijo),
 * para que la IA pueda corregir el plan si algo falla.
 */
async function ejecutarPlan(acciones) {
  await cancelarTarea();
  const resultado = { ok: false, cancelada: false, pasos: [] };
  if (!botListo) return resultado;
  const { promise, resolve } = Promise.withResolvers();
  const t = { cancelada: false, fin: promise, acciones };
  tarea = t;
  // Si tarda, avisa de vez en cuando: una persona no se queda muda dos minutos.
  const avisos = setInterval(() => {
    if (Date.now() - ultimaActividad > 40_000 && !enCombate && !escuchando) decir(frase('largo'));
  }, 5_000);
  try {
    if (!enCombate) bot.pathfinder.setGoal(null);
    let ultima = null;
    resultado.ok = true;
    for (const accion of acciones) {
      verificar(t);
      console.log(`[Plan] ${accion.join(':')}`);
      ecoTarea = [];
      const ok = await ejecutarAccion(accion, t);
      resultado.pasos.push({ accion: accion.join(':'), ok, dijo: ecoTarea });
      ecoTarea = null;
      if (!ok) {
        resultado.ok = false;
        break;
      }
      ultima = accion;
    }
    // Si la mandaste a un sitio, espera allí en vez de volver corriendo.
    if (ultima?.[0] === 'IR_A' && normalizar(ultima[1] || '') !== 'jugador') cambiarModo('QUIETO');
  } catch (err) {
    resultado.ok = false;
    if (err instanceof Cancelada || t.cancelada) {
      resultado.cancelada = true;
      console.log('[Plan] Cancelado.');
    } else {
      console.error('[Plan] Error:', err.message);
      resultado.pasos.push({ accion: 'error', ok: false, dijo: [err.message] });
      ecoTarea = null;
      if (resultado.pasos.length < 2) decir('Algo me bloqueó y no pude seguir. Déjame pensar.');
    }
  } finally {
    clearInterval(avisos);
    ecoTarea = null;
    if (botListo && !enCombate) bot.pathfinder.setGoal(null);
    ultimaActividad = Date.now();
    andamios = null;
    tarea = null;
    resolve();
  }
  return resultado;
}

const REINTENTOS_IA = 1; // cada intento es otra petición, y el segundo casi nunca arreglaba nada
let turnoOrden = 0; // número de la última orden: si llega otra, la anterior no sigue por su cuenta

/** Bucle de agente: ejecuta, y si algo falla le cuenta a la IA qué pasó para que busque otra forma. */
// Encargos del jugador en curso: mientras haya uno (incluso mientras la IA piensa otra forma), no lo sigue.
let ordenesEnCurso = 0;
// Acciones que no son "trabajo": con ellas no cambia de modo.
const SIN_TRABAJO = new Set(['COFRE_EQUIPO', 'FIJAR_CAMA', 'CRUZAR_PORTAL', 'PORTALITO', 'VOLAR', 'SEGUIR', 'QUIETO', 'RECORDAR', 'EQUIPAR', 'GUARDAR_LUGAR', 'MONTAR', 'BAJAR']);

async function cumplirOrden(orden, acciones, alTerminar = '', { local = false } = {}) {
  const turno = ++turnoOrden;
  ultimoObjeto = lengua.objetoDe(acciones) || ultimoObjeto;
  // Un encargo de trabajo: lo hace y se queda donde termina (no vuelve corriendo detrás del jugador).
  // Solo vuelve a seguirlo si el plan lo dice o si se lo pide ("sígueme", "ven").
  const vuelveConElJugador = acciones.some(([tipo, dato]) => tipo === 'SEGUIR' || (tipo === 'IR_A' && normalizar(dato || '') === 'jugador'));
  if (!vuelveConElJugador && acciones.some(([tipo]) => !SIN_TRABAJO.has(tipo)) && modo !== 'QUIETO') {
    cambiarModo('QUIETO');
    console.log('[Modo] Encargo de trabajo: al terminar se queda allí (dile "sígueme" para que vuelva contigo).');
  }
  ordenesEnCurso++;
  encargoActual = orden;
  animo.sentir('cansancio', 0.08, 'llevas un buen rato trabajando');
  try {
    await cumplirRondas(orden, acciones, alTerminar, turno, local);
  } finally {
    if (--ordenesEnCurso === 0) encargoActual = '';
  }
}

async function cumplirRondas(orden, acciones, alTerminar, turno, local) {
  for (let ronda = 0; ronda <= REINTENTOS_IA && acciones.length > 0; ronda++) {
    const logrado = [];
    informeOrden = logrado;
    let res;
    try {
      res = await ejecutarPlan(acciones);
    } finally {
      if (informeOrden === logrado) informeOrden = null;
    }
    ultimoEncargoBien = res.ok;
    if (res.ok) contarResultado(logrado, alTerminar);
    if (res.ok || res.cancelada || !botListo || turno !== turnoOrden) return;
    // Era una orden clara y ya le contó qué falló: preguntarle a la IA solo gastaría peticiones (y a veces inventa).
    if (local && res.pasos.some((p) => !p.ok && p.dijo.length)) return;
    const informe = res.pasos
      .map((p) => `${p.ok ? 'OK' : 'FALLÓ'} ${p.accion}${p.dijo.length ? ` (dijiste: ${p.dijo.join(' / ')})` : ''}`)
      .join('\n');
    animo.sentir('enojo', 0.2, 'algo no te salió');
    console.log(`[Agente] Ronda ${ronda + 1} falló; se lo cuento a la IA.`);
    if (ronda === REINTENTOS_IA) return;
    const respuesta = await enCola(async () =>
      consultarIA(
        'accion',
        sistemaJugador(),
        `AHORA\n${describirSituacion(true)}\n\n${JUGADOR} te pidió: "${orden}"\nLo intentaste y no salió:\n${informe}\n\n` +
          'Busca otra forma (conseguir antes lo que faltó, explorar, otro material) y pon las acciones; en "decir", lo que vas a probar ahora. ' +
          'Si de verdad no se puede, dile con tus palabras QUÉ falló y deja "acciones" vacío. No repitas lo que ya dijiste.',
        { json: true }
      )
    );
    // Mientras pensaba le pidieron otra cosa ("ven"): lo viejo se olvida.
    if (!respuesta || turno !== turnoOrden) return;
    const plan = interpretarRespuesta(respuesta);
    decir(plan.decir, { recordar: true });
    animo.sentir(plan.siente, 0.3);
    acciones = plan.acciones.filter(([tipo]) => tipo !== 'RECORDAR');
    alTerminar = plan.alTerminar;
  }
}

/**
 * Cuenta cómo le fue, sin otra petición a la IA: usa el remate que ya escribió al recibir el encargo o, si salió
 * a medias (o la orden no pasó por la IA), lo que ocurrió de verdad y a veces una coletilla de su carácter.
 */
function contarResultado(hechos, alTerminar) {
  if (hechos.length) animo.sentir('orgullo', 0.25, 'te salió bien lo que hacías');
  if (alTerminar && !hechos.parcial) {
    decir(alTerminar, { recordar: true });
  } else if (hechos.length) {
    const texto = hechos.at(-1); // lo último es lo que importa: la entrega, no cada paso
    decir(!hechos.parcial && Math.random() < 0.4 ? `${texto} ${frase('cierre')}` : texto, { recordar: true });
  }
  expresar(animo.dominante());
}

function extraerAcciones(texto) {
  return [...texto.matchAll(/\[ACCION:([^\]]+)\]/gi)].slice(0, 15).map((m) => {
    const [tipo, ...args] = m[1].split(':').map((p) => p.trim());
    return [tipo.toUpperCase(), ...args];
  });
}

// Las consultas a la IA van de una en una para que las respuestas no se crucen.
let colaIA = Promise.resolve();

function enCola(fn) {
  colaIA = colaIA.then(fn).catch((err) => console.error('[Cerebro]', err.message));
  return colaIA;
}

// Frases que Whisper "oye" con ruido o silencio (vienen de subtítulos de YouTube): no las dijo nadie.
const FANTASMAS_WHISPER = /subt[ií]tul|amara\.org|gracias por (ver|mirar|su atenci)|suscr[ií]b|dale like|deja tu like|www\.|\.com\b|pr[oó]ximo (video|v[ií]deo)/i;

/** Cada charla los hace más amigos (como mucho un punto cada 20 s). Se guarda entre sesiones. */
let ultimaConfianza = 0;
function sumarConfianza(puntos) {
  if (puntos > 0 && Date.now() - ultimaConfianza < 20_000) return;
  ultimaConfianza = Date.now();
  animo.confianza = Math.min(200, Math.max(0, animo.confianza + puntos));
  guardarEstado('confianza', animo.confianza);
  guardarEstado('ultima_vez', Date.now());
}

// Mensajes que llegan mientras Luna todavía piensa la respuesta anterior: se juntan en una sola petición.
const pendientesJugador = [];
let respuestaPendiente = false;

/** Charla corta, preguntas de mirar y órdenes claras: se atienden al instante, sin IA y sin esperar su cola. */
function atenderSinIA(texto) {
  const corta = charlaCorta(texto);
  if (corta !== null) {
    recordarCharla('Jugador', texto);
    console.log('[Plan] Charla corta, sin IA.');
    if (corta) decir(corta, { recordar: true });
    return true;
  }
  const duda = lengua.pregunta(texto, contextoLengua());
  const dato = duda && responderPregunta(duda);
  if (dato) {
    recordarCharla('Jugador', texto);
    console.log(`[Plan] Pregunta "${duda.tipo}", sin IA.`);
    decir(dato, { recordar: true });
    return true;
  }
  const orden = botListo && lengua.entender(texto, contextoLengua());
  if (!orden) return false;
  console.log(`[Plan] Orden clara, sin IA: ${orden.acciones.map((a) => a.join(':')).join(', ')}`);
  // "busca una flor"... y mientras la busca: "pásamela". No cancela lo que hace: lo añade al final.
  const sobreLoMismo = tarea && ordenesEnCurso && !enCombate && orden.acciones.every(([tipo, dato]) => tipo === 'TINTE' || (tipo === 'DAR' && dato && dato === ultimoObjeto && cuantosLleva(dato) === 0));
  if (sobreLoMismo) {
    recordarCharla('Jugador', texto);
    tarea.acciones.push(...orden.acciones);
    ultimoObjeto = lengua.objetoDe(orden.acciones) || ultimoObjeto;
    decir(alma.fresca(['Apenas lo tenga, voy contigo.', 'Sí, en cuanto lo consiga.', 'Dame un segundo y te lo doy.']), { recordar: true });
    return true;
  }
  if (!orden.charlar) {
    recordarCharla('Jugador', texto);
    const [pedida, cosa, n] = orden.acciones[0];
    const tipo = pedida === 'TRAER' && cuantosLleva(cosa) >= (Number(n) || 1) ? 'DAR' : pedida; // ya lo lleva: no "te lo consigo"
    const nombre = !cosa || /^(todo|carne|wooden)$/.test(cosa) ? '' : tipo === 'CAZAR' ? bicho(cosa) : tipo === 'IR_A' ? `la ${cosa}` : Number(n) > 1 ? cuantos(Number(n), FUENTES[cosa] || cosa) : un(FUENTES[cosa] || cosa);
    const local = { QUIETO: 'quieto', SEGUIR: 'seguir' }[tipo];
    decir(local ? frase(local) : alma.alEmpezar(tipo, nombre, personalidad.modos), { recordar: true });
  }
  cumplirOrden(texto, orden.acciones, '', { local: true }).catch((err) => console.error('[Agente]', err.message));
  return !orden.charlar; // si además contó algo, ya va en camino y la IA le contesta
}

function procesarOrden(textoOriginal) {
  const texto = textoOriginal.replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!texto || !/[a-záéíóúñ]/i.test(texto)) return Promise.resolve();
  if (FANTASMAS_WHISPER.test(texto)) {
    console.log(`[Jugador] (ignorado, ruido del micrófono: "${texto}")`);
    return Promise.resolve();
  }
  ultimaActividad = Date.now();
  ultimaOrden = Date.now();
  sumarConfianza(1);
  console.log(`[Jugador] ${texto}`);
  if (atenderSinIA(texto)) return Promise.resolve();
  pendientesJugador.push(texto);
  if (respuestaPendiente) return Promise.resolve(); // ya hay una respuesta en cola: irá con ella
  respuestaPendiente = true;
  pensando++;
  return enCola(async () => {
    const junto = pendientesJugador.splice(0).join('. ');
    respuestaPendiente = false; // lo que llegue desde ahora irá en la siguiente
    try {
      await responderOrden(junto);
    } finally {
      pensando--;
    }
  });
}

async function responderOrden(texto) {
  const turno = turnoOrden;
  const yaVa = botListo ? lengua.entender(texto, contextoLengua())?.acciones[0]?.[0] : null; // la parte clara ("ven") ya la está haciendo
  // Todo lo demás, en UNA petición: qué dice, qué siente, qué hace y cómo lo rematará al terminar.
  const relacionados = buscarRecuerdos(texto);
  const contenido =
    `AHORA\n${describirSituacion(true, texto)}\n\n` +
    (relacionados.length ? `RECUERDOS\n${relacionados.join('\n')}\n\n` : '') +
    `CHARLA\n${charlaReciente()}\n\n${JUGADOR} te dice ahora: "${texto}"${notaPregunta()}` +
    (PIDE_CONSTRUIR.test(normalizar(texto)) ? '\n(Construir no sabes todavía: díselo con gracia, sin acciones, y ofrece traer los materiales.)' : '');
  recordarCharla('Jugador', texto);

  const inicio = Date.now();
  const bruta = await consultarIA(rutaPara(texto), sistemaJugador(), contenido, { json: true });
  let respuesta = bruta ? interpretarRespuesta(bruta) : null;
  if (!respuesta?.decir && !respuesta?.acciones.length) {
    // Sin IA: las órdenes más comunes se entienden igual.
    const local = planLocal(texto);
    respuesta = local ? { decir: local, acciones: extraerAcciones(local) }
      : { decir: elegir(['Perdona, me distraje. ¿Qué decías?', 'No te escuché bien, ¿me lo repites?', 'Se me fue la señal un segundo. ¿Cómo?']), acciones: [] };
  }
  console.log(`[Tiempo] La IA tardó ${((Date.now() - inicio) / 1000).toFixed(1)} s en contestar.`);
  if (respuesta.siente) animo.sentir(respuesta.siente, 0.35);
  // Solo vale lo que acaba de contar: a veces la IA "recuerda" algo que ya sabía o que se inventó.
  const dichas = new Set(raices(texto));
  // Y se guarda con las palabras del jugador, no con la conclusión de la IA ("extraño a mi abuela" lo apuntó como "falleció").
  if (respuesta.recordar && raices(respuesta.recordar).some((w) => dichas.has(w))) recordarHecho(`${JUGADOR} te contó: "${texto.slice(0, 130)}"`);
  // Si no le pidió nada, no sale corriendo a hacer cosas por un "gracias". Si mientras pensaba le pidieron otra cosa, manda esa.
  const acciones = PARECE_ORDEN.test(normalizar(texto)) && turno === turnoOrden
    ? respuesta.acciones.filter(([tipo]) => tipo !== 'RECORDAR' && tipo !== yaVa && !(yaVa && tipo === 'IR_A')) : [];
  // A veces la IA da por hecho lo que todavía no empieza ("Listo, ya tengo el pico"): eso sería mentir.
  const presume = acciones.length > 0 && !['DAR', 'SEGUIR', 'QUIETO'].includes(acciones[0][0]) &&
    /^(listo|lista|hecho|toma|ya (esta|tengo|tienes|lo|la|los|las|te|quite|hice|termine)|aqui (tienes|esta|va)|(una?|el|la) \w+,? ya|lo tengo|la tengo)\b/.test(normalizar(respuesta.decir).replace(/^[¡¿\s]+/, ''));
  decir(presume ? alma.alEmpezar(acciones[0][0], acciones[0][1] && !/^todo/.test(acciones[0][1]) ? enEspanol(acciones[0][1]) : '', personalidad.modos) : sinPreguntaFinal(respuesta.decir), { recordar: true });
  if (acciones.length === 0) {
    expresar(animo.dominante());
    return;
  }
  // Sin await: mientras trabaja, Luna puede seguir conversando.
  if (botListo) cumplirOrden(texto, acciones, respuesta.alTerminar).catch((err) => console.error('[Agente]', err.message));
  else console.log(`[Plan] ${NOMBRE} no está en el mundo: se ignoran las acciones.`);
}

// ------------------------------------------------------------- Cola de TikTok
// Si llega un "!ia" mientras Luna habla, escucha o responde, espera su turno. Al responder,
// se disculpa por la demora y contesta hasta 3 preguntas a la vez.
const colaTikTok = [];
let atendiendoTikTok = false;
let pensando = 0; // respuestas a órdenes del jugador en curso

function lunaOcupada() {
  return hablando || escuchando || pensando > 0 || Date.now() < hablandoHasta;
}

function temaActual() {
  const ultima = [...memoria.historial].reverse().find((h) => h.rol === 'Luna' || h.rol === 'Jugador');
  return ultima ? ultima.texto.slice(0, 120) : '';
}

/** El público solo conversa: sus mensajes nunca generan acciones en el mundo. */
function procesarTikTok(usuario, texto) {
  if (!texto) return Promise.resolve();
  ultimoTikTok = Date.now();
  if (colaTikTok.length >= 8) colaTikTok.shift(); // mejor perder lo más viejo que responder con minutos de retraso
  const ocupada = lunaOcupada();
  colaTikTok.push({ usuario, texto, llegada: Date.now(), ocupada, tema: ocupada ? temaActual() : '' });
  console.log(`[TikTok] ${usuario}: ${texto}${ocupada ? ` (en cola: ${NOMBRE} está hablando)` : ''}`);
  if (!atendiendoTikTok) atenderTikTok().catch((err) => console.error('[TikTok]', err.message));
  return Promise.resolve();
}

async function atenderTikTok() {
  atendiendoTikTok = true;
  try {
    while (colaTikTok.length > 0) {
      // Espera a que termine de hablar (como mucho 90 s, por si algo se queda colgado).
      const limite = Date.now() + 90_000;
      while (lunaOcupada() && Date.now() < limite) await dormir(300);
      await dormir(600); // una pausa natural antes de cambiar de tema
      if (lunaOcupada()) continue;

      const tanda = colaTikTok.splice(0, 3);
      const esperaron = tanda.some((c) => c.ocupada || Date.now() - c.llegada > 6_000);
      const tema = tanda.find((c) => c.tema)?.tema;
      const preguntas = tanda.map((c) => `- "${c.usuario}": "${c.texto}"`).join('\n');
      const contenido =
        `AHORA\n${describirSituacion(false)}\n\nCHARLA\n${charlaReciente(4)}\n\n` +
        `Comentarios de espectadores de TikTok:\n${preguntas}\n` +
        (esperaron
          ? `Te escribieron mientras hablabas${tema ? ` de: "${tema}"` : ''}. Empieza con una disculpa breve y natural por responder tarde ` +
            '(estabas hablando de ese tema y se alargó) y luego respóndeles.\n'
          : '') +
        (tanda.length > 1 ? 'Respóndeles a todos en una sola intervención, nombrando a cada uno, cada uno sobre su propio tema. Máximo 3 frases.' : 'Respóndele mencionando su nombre, sobre lo que te pregunta.') +
        notaPregunta();
      const sobreElJuego = /\b(c[oó]mo se (hace|consigue|craftea|fabrica|encuentra)|receta|crafte|portal|nether|redstone|encantamiento|poci[oó]n|bioma|aldeano|obsidiana|elytra|wither|ender|netherite)/i.test(preguntas);
      const respuesta = await enCola(() => consultarIA(sobreElJuego ? 'tiktok_juego' : 'tiktok', sistemaCharla(), contenido));
      if (!respuesta) continue;
      for (const c of tanda) recordarCharla(`TikTok ${c.usuario}`, c.texto);
      decir(sinPreguntaFinal(respuesta), { recordar: true });
    }
  } finally {
    atendiendoTikTok = false;
  }
}

/** Los agradecimientos usan frases locales: son instantáneos y no gastan cuota. */
async function procesarRegalo(usuario, regalo, cantidad) {
  const detalle = cantidad > 1 ? `${cantidad} de ${regalo}` : regalo;
  animo.sentir('alegria', 0.5, `${usuario} te mandó un regalo en TikTok`);
  decir(frase('regalo', { usuario, detalle }));
  registrarAccion(`${usuario} envió ${detalle} en TikTok`);
  if (botListo && !tarea && !enCombate && !bot.vehicle) await gesto(); // agacharse la bajaría del barco
}

// ============================================================================
// 8. INSTINTOS: NATACIÓN, COMBATE, GOLPES E INICIATIVA
// ============================================================================
async function gesto() {
  const jugador = entidadJugador();
  if (jugador) await bot.lookAt(jugador.position.offset(0, 1.6, 0));
  for (let i = 0; i < 2 && botListo; i++) {
    bot.setControlState('sneak', true);
    await dormir(220);
    if (!botListo) return;
    bot.setControlState('sneak', false);
    await dormir(180);
  }
}

let ruta = []; // camino que sigue el pathfinder (él mismo va quitando los puntos alcanzados)
let usandoPuerta = false;
let ultimaPuerta = 0;
const puertasUsadas = new Map(); // posición -> { pos, abierta } tal como estaba antes de tocarla

/** El pathfinder coloca el punto de paso encima de la puerta: se devuelve al suelo y al centro. */
function corregirRuta({ path: puntos }) {
  for (const punto of puntos) {
    const celda = punto.floored();
    const aqui = bot.blockAt(celda);
    if (!esPuerta(aqui)) continue;
    punto.x = celda.x + 0.5;
    punto.y = aqui.getProperties().half === 'upper' ? celda.y - 1 : celda.y;
    punto.z = celda.z + 0.5;
  }
  ruta = puntos;
}

/** ¿La hoja de la puerta corta el paso al ir de `desde` a `hasta`? */
function puertaEstorba(puerta, desde, hasta) {
  const hoja = puerta.shapes[0];
  if (!hoja) return false;
  const vaEnX = Math.abs(hasta.x - desde.x) > Math.abs(hasta.z - desde.z);
  const cortaX = hoja[3] - hoja[0] < 0.5;
  return vaEnX === cortaX;
}

function usarPuerta(puerta) {
  usandoPuerta = true;
  ultimaPuerta = Date.now();
  bot.activateBlock(puerta)
    .catch((err) => console.log('[Puerta]', err.message))
    .finally(() => { usandoPuerta = false; });
}

/** En cada tick: abre la puerta que tenga delante y cierra la que dejó atrás. */
function instintoPuertas() {
  if (!botListo || usandoPuerta || Date.now() - ultimaPuerta < 500) return;
  const yo = bot.entity.position;

  for (let i = 0; i < Math.min(ruta.length, 3); i++) {
    const pos = ruta[i].floored();
    const puerta = bot.blockAt(pos);
    if (!esPuerta(puerta) || yo.distanceTo(pos.offset(0.5, 0, 0.5)) > 2.6) continue;
    if (!puertaEstorba(puerta, i > 0 ? ruta[i - 1] : yo, ruta[i + 1] || ruta[i])) continue;
    const clave = pos.toString();
    if (!puertasUsadas.has(clave)) puertasUsadas.set(clave, { pos, abierta: puerta.getProperties().open });
    usarPuerta(puerta);
    return;
  }

  for (const [clave, { pos, abierta }] of puertasUsadas) {
    const centro = pos.offset(0.5, 0, 0.5);
    const distancia = yo.distanceTo(centro);
    if (distancia < 1.6) continue;
    const puerta = bot.blockAt(pos);
    if (distancia > 4.3 || !esPuerta(puerta) || puerta.getProperties().open === abierta) {
      puertasUsadas.delete(clave);
      continue;
    }
    const vaAUsarla = ruta.some((n) => n.floored().equals(pos));
    const alguienPasa = Object.values(bot.entities).some((e) => e !== bot.entity && e.type === 'player' && e.position.distanceTo(centro) < 1.6);
    if (vaAUsarla || alguienPasa) continue;
    puertasUsadas.delete(clave);
    usarPuerta(puerta);
    return;
  }
}

// ------------------------------------------------------------ Cubo de agua
// Truco de jugador: al caer desde alto, echa agua justo antes de tocar el suelo y luego la recoge.
const caida = { cima: null, equipando: false, agua: null, intentos: 0 };

function sueloDebajo() {
  const pos = bot.entity.position;
  for (let d = 0; d <= 40; d++) {
    const b = bot.blockAt(pos.offset(0, -d, 0));
    if (!b) return null;
    if (b.name === 'water' || b.name === 'lava') return { bloque: b, liquido: true };
    if (b.boundingBox === 'block') return { bloque: b, liquido: false };
  }
  return null;
}

async function recogerAgua(pos) {
  for (let intento = 0; intento < 3 && botListo; intento++) {
    await dormir(250);
    const agua = bot.blockAt(pos);
    if (agua?.name !== 'water') return;
    const cubo = bot.inventory.items().find((i) => i.name === 'bucket');
    if (!cubo) return;
    try {
      if (bot.heldItem?.name !== 'bucket') await bot.equip(cubo, 'hand');
      await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
      bot.activateItem();
    } catch (err) {
      console.log('[Cubo]', err.message);
    }
  }
}

function instintoCaida() {
  if (!botListo || bot.vehicle) return; // en barco o a caballo no hay caída que frenar
  const yo = bot.entity;
  if (yo.onGround || yo.isInWater || yo.isInLava) {
    if (caida.agua) {
      const pos = caida.agua;
      caida.agua = null;
      recogerAgua(pos).catch(() => {});
    }
    caida.cima = null;
    caida.intentos = 0;
    return;
  }
  if (yo.velocity.y > -0.3 || /nether/.test(bot.game.dimension || '')) return; // en el Nether el agua se evapora
  caida.cima = Math.max(caida.cima ?? yo.position.y, yo.position.y);
  // Si el agua ya salió, no hay nada más que hacer en esta caída.
  if (caida.agua && bot.blockAt(caida.agua)?.name === 'water') return;
  if (contar('water_bucket') === 0 || caida.intentos >= 3) return;

  const suelo = sueloDebajo();
  if (!suelo || suelo.liquido) return; // cae al agua o a la lava: el cubo no ayuda
  const tope = suelo.bloque.position.y + 1;
  if (caida.cima - tope < 5) return; // menos de 5 bloques no hace daño de verdad

  if (bot.heldItem?.name !== 'water_bucket') {
    if (!caida.equipando) {
      caida.equipando = true;
      bot.equip(bot.inventory.items().find((i) => i.name === 'water_bucket'), 'hand')
        .catch((err) => console.log('[Cubo]', err.message))
        .finally(() => { caida.equipando = false; });
    }
    return;
  }
  // El cubo solo alcanza 4,5 bloques desde los ojos (a 1,62 de los pies): el suelo debe estar a menos de 2,9.
  // Cuanto más rápido cae, antes se echa, para no pasarse de largo en el siguiente tick.
  const queda = yo.position.y - tope;
  if (queda > Math.min(2.9, Math.max(2.0, -yo.velocity.y * 1.5))) return;
  bot.look(yo.yaw, -Math.PI / 2, true);
  bot.activateItem();
  caida.agua = suelo.bloque.position.offset(0, 1, 0);
  caida.intentos++;
  if (caida.intentos === 1) {
    console.log(`[Cubo] Agua para frenar una caída de ${Math.round(caida.cima - tope)} bloques (a ${queda.toFixed(1)} del suelo).`);
    registrarAccion(`Usó el cubo de agua en una caída de ${Math.round(caida.cima - tope)} bloques`);
  }
}

/** Con el cubo lleno puede bajar saltando desde más alto, como haría un jugador. */
function ajustarCaidaPermitida() {
  const salto = aventura.enPeligro() ? 3 : contar('water_bucket') > 0 ? 12 : 4; // en el Nether el agua se evapora y en el End no hay suelo
  for (const mov of [movSeguir, movTrabajo]) if (mov) mov.maxDropDown = salto;
}

async function llenarCubo(t) {
  if (contar('water_bucket') > 0) return true;
  if (contar('bucket') === 0 && !(await fabricar('bucket', 1, t))) return false;
  const fuentes = bot
    .findBlocks({ matching: idsDeBloques('water'), maxDistance: 64, count: 200 })
    .filter((p) => String(bot.blockAt(p).getProperties().level) === '0')
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
  for (const pos of fuentes.slice(0, 4)) {
    try {
      // El agua no tiene forma sólida: basta con quedarse a su lado, no hace falta "verla".
      await irHasta(new goals.GoalNear(pos.x, pos.y + 1, pos.z, 2), t, { limiteMs: 40_000, intentos: 1, movimientos: movSeguir });
      await bot.equip(bot.inventory.items().find((i) => i.name === 'bucket'), 'hand');
      await bot.lookAt(pos.offset(0.5, 0.8, 0.5), true);
      bot.activateItem();
      await dormir(600);
      if (contar('water_bucket') > 0) {
        registrarAccion('Llenó un cubo de agua');
        return true;
      }
    } catch (err) {
      verificar(t);
      console.log('[Cubo]', err.message);
    }
  }
  return false;
}

let nadando = false;
let enAguaDesde = 0;

/**
 * Aire de 0 a 20. bot.oxygenLevel no es fiable en 26.1 (da valores sin sentido),
 * así que se lee el dato del juego (air_supply, de 0 a 300) directamente.
 */
function aire() {
  const indice = indiceMeta('player', 'air_supply');
  const valor = bot.entity.metadata?.[indice];
  return typeof valor === 'number' ? Math.max(0, Math.min(20, valor / 15)) : 20;
}

let subiendo = false;
let buscandoOrilla = false;

/** Tierra firme más cercana con sitio para ponerse de pie, para salir del agua. */
function orillaCercana() {
  const yo = bot.entity.position;
  return bot
    .findBlocks({ matching: (b) => b.boundingBox === 'block' && !/leaves|ice|magma/.test(b.name), maxDistance: 48, count: 600 })
    .filter((p) => p.y >= yo.y - 2 && ['air', 'short_grass', 'cave_air'].includes(bot.blockAt(p.offset(0, 1, 0))?.name) && bot.blockAt(p.offset(0, 2, 0))?.name !== 'water')
    .sort((a, b) => a.distanceTo(yo) - b.distanceTo(yo))[0];
}

/** Flotando en la superficie, isInWater parpadea: se mira también el bloque donde está. */
function estaEnAgua() {
  const yo = bot.entity;
  return yo.isInWater || bot.blockAt(yo.position)?.name === 'water' || bot.blockAt(yo.position.offset(0, -0.4, 0))?.name === 'water';
}

let ultimaTierra = null; // último sitio en tierra firme: hacia ahí vuelve si se pierde en el mar

/** ¿Está yendo a algún sitio? Entonces nada como un jugador, no flota. */
const viajando = () => bot.pathfinder.isMoving() && ruta.length > 0;

/**
 * En cada tick, al viajar por el agua: se hunde un poco y "esprinta", que es lo que hace un jugador
 * para nadar (el juego la pone en postura de natación horizontal). Se ejecuta después del pathfinder,
 * que siempre salta y quita el sprint en el agua, para corregirlo.
 */
function brazadas() {
  if (!botListo || bot.vehicle) return;
  const yo = bot.entity;
  if (yo.onGround && !estaEnAgua()) {
    if (!ultimaTierra || yo.position.distanceTo(ultimaTierra) > 4) ultimaTierra = yo.position.clone();
    return;
  }
  if (!estaEnAgua() || subiendo || !viajando()) return;
  const pies = yo.position;
  // Ojos justo bajo la superficie: si el agua la cubre de sobra, sube un poco; si no, se deja hundir.
  const hondo = bot.blockAt(pies.offset(0, 2.2, 0))?.name === 'water';
  const salida = ruta[0] && ruta[0].y > pies.y + 0.4; // la orilla está más alta: hay que subir para salir
  bot.setControlState('jump', hondo || Boolean(salida));
  bot.setControlState('sprint', !salida);
}

/**
 * En cada tick, tras el pathfinder: si el siguiente paso es dejarse caer (ya calculó que es seguro), da el paso.
 * Él simula la caída antes y, si es alta, no logra confirmarla y se queda en el borde sin moverse.
 */
function dejarseCaer() {
  const paso = botListo && bot.pathfinder.goal && ruta[0];
  if (!paso || bot.vehicle || estaEnAgua() || paso.toBreak?.length || paso.toPlace?.length) return;
  const yo = bot.entity.position;
  const lejos = Math.hypot(paso.x - yo.x, paso.z - yo.z);
  if (paso.y > yo.y - 2.5 || lejos > 1.7) return;
  bot.look(Math.atan2(-(paso.x - yo.x), -(paso.z - yo.z)), 0, true);
  bot.setControlState('sprint', false);
  bot.setControlState('jump', false);
  bot.setControlState('forward', lejos > 0.25);
}

function instintoNatacion() {
  const yo = bot.entity;
  if (!estaEnAgua() || bot.vehicle) {
    if (nadando) {
      nadando = false;
      bot.setControlState('jump', false);
      bot.setControlState('sprint', false);
      if (subiendo) {
        subiendo = false;
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
      }
    }
    enAguaDesde = 0;
    return;
  }
  nadando = true;
  if (!enAguaDesde && ultimaTierra) {
    // Al entrar al agua apunta por dónde salió de tierra: sirve aunque reinicie en mitad del mar.
    const o = ultimaTierra.floored();
    const previa = memoria.lugares.orilla;
    if (!previa || Math.hypot(previa.x - o.x, previa.z - o.z) > 8) {
      memoria.lugares.orilla = { x: o.x, y: o.y, z: o.z };
      guardarMemoria();
    }
  }
  enAguaDesde ||= Date.now();
  // Quieta en el agua: patalea para mantener la cabeza fuera. Viajando, nada (lo hace brazadas()).
  if (!viajando()) bot.setControlState('jump', true);

  // Poco aire (menos de la mitad): mira arriba y nada hacia la superficie con todas sus fuerzas.
  if (aire() < (subiendo ? 17 : 10)) {
    if (!subiendo) console.log(`[Nadar] Le queda poco aire (${aire().toFixed(0)}/20): sube a la superficie.`);
    subiendo = true;
    // Suelta lo que hacía: la ruta (o el pico) la seguía llevando al fondo.
    if (bot.targetDigBlock) bot.stopDigging();
    if (bot.pathfinder.goal) bot.pathfinder.setGoal(null);
    bot.setControlState('jump', true);
    bot.look(yo.yaw, Math.PI / 2, true);
    bot.setControlState('forward', true);
    bot.setControlState('sprint', true);
    return;
  }
  if (subiendo) {
    subiendo = false; // ya respira: deja de nadar hacia delante
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
  }

  // Sin nada que hacer y más de 6 s en el agua: sale a la orilla en vez de quedarse flotando.
  if (!tarea && !enCombate && !buscandoOrilla && !bot.pathfinder.goal && Date.now() - enAguaDesde > 6_000) {
    const orilla = orillaCercana();
    // Sin tierra a la vista: vuelve al último sitio donde pisó tierra, o con el jugador.
    const lugarMasCercano = () => Object.values(memoria.lugares)
      .map((l) => new Vec3(l.x, l.y, l.z))
      .sort((a, b) => a.distanceTo(yo.position) - b.distanceTo(yo.position))[0];
    const orillaGuardada = memoria.lugares.orilla && new Vec3(memoria.lugares.orilla.x, memoria.lugares.orilla.y, memoria.lugares.orilla.z);
    const respaldo = ultimaTierra || entidadJugador()?.position || orillaGuardada || lugarMasCercano();
    if (!orilla && !respaldo) {
      console.log('[Nadar] No veo tierra a menos de 48 bloques ni sé por dónde volver.');
      enAguaDesde = Date.now() + 20_000; // no buscar en cada instante
      return;
    }
    const meta = orilla ? new goals.GoalBlock(orilla.x, orilla.y + 1, orilla.z) : cerca(respaldo, 3);
    console.log(`[Nadar] Salgo del agua hacia ${orilla || respaldo.floored()}${orilla ? '' : ' (último sitio en tierra)'}.`);
    buscandoOrilla = true;
    bot.pathfinder.setMovements(movSeguir);
    bot.pathfinder
      .goto(meta)
      .catch(() => {})
      .finally(() => { buscandoOrilla = false; enAguaDesde = Date.now(); });
  }
}

// ------------------------------------------------------- Comer por vida baja
// La vida solo se regenera con la barra de hambre casi llena: herida, conviene comer aunque no tenga mucha hambre.
async function instintoCurarse() {
  if (bot.autoEat.isEating || cubriendose || bot.isSleeping || bot.health <= 0 || bot.currentWindow) return;
  const dorada = bot.inventory.items().find((i) => i.name === 'golden_apple' || i.name === 'enchanted_golden_apple');
  // Muy herida: la manzana dorada cura al instante y se puede comer con el hambre llena.
  if (dorada && bot.health < 8) {
    await bot.autoEat.eat({ food: dorada }).catch(() => {});
    return;
  }
  if (bot.health >= 14 || bot.food >= 20 || puntosDeComida() === 0) return;
  // En plena pelea solo come si ya va muy mal: comer la deja quieta unos segundos.
  if (enCombate && !huyendoDe && bot.health >= 8) return;
  await bot.autoEat.eat({ priority: 'saturation' }).catch((err) => console.log('[Comer]', err.message));
}

async function equiparArma() {
  for (const tipo of ['sword', 'axe', 'pickaxe', 'shovel']) {
    for (const material of ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']) {
      const arma = bot.inventory.items().find((i) => i.name === `${material}_${tipo}`);
      if (arma) {
        await bot.equip(arma, 'hand');
        return;
      }
    }
  }
}

function terminarCombate() {
  if (!enCombate) return;
  enCombate = false;
  ultimaActividad = Date.now();
  if (bot.pvp.target) bot.pvp.forceStop();
  else bot.pathfinder.setGoal(null);
}

const tieneArma = () => bot.inventory.items().some((i) => /_(sword|axe)$/.test(i.name));
// Un pico o una pala también pegan: con eso no hace falta huir de un zombi suelto.
const tieneAlgoConQuePegar = () => tieneArma() || bot.inventory.items().some((i) => /_(pickaxe|shovel)$/.test(i.name));
const escudoEnMano = () => bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')]?.name === 'shield';

/** El escudo va siempre en la mano izquierda: así el plugin de combate puede levantarlo. */
async function equiparEscudo() {
  if (escudoEnMano()) return;
  const escudo = bot.inventory.items().find((i) => i.name === 'shield');
  if (escudo) await bot.equip(escudo, 'off-hand');
}

// Reflejo: si un creeper cercano se enciende, se para, lo mira y levanta el escudo,
// esté peleando con él o no (aunque se le acerque por la espalda).
let cubriendose = false;
let cubrirHasta = 0;
let ultimoAvisoEscudo = 0;

function creeperEncendido() {
  const mecha = indiceMeta('creeper', 'swell_dir');
  const encendido = indiceMeta('creeper', 'is_ignited');
  const yo = bot.entity.position;
  return Object.values(bot.entities).find(
    (e) => e.name === 'creeper' && e.position.distanceTo(yo) < 6 && (e.metadata?.[mecha] === 1 || e.metadata?.[encendido] === true)
  );
}

const ARQUEROS = new Set(['skeleton', 'stray', 'bogged', 'pillager']);

/** Esqueleto (o saqueador) que la tiene a tiro y está tensando el arco o la ballesta. */
function arqueroApuntando() {
  const yo = bot.entity.position;
  return Object.values(bot.entities).find((e) => {
    if (!ARQUEROS.has(e.name) || e.position.distanceTo(yo) > 16) return false;
    const indice = indiceMeta(e.name, 'living_entity_flags');
    const flags = e.metadata?.[indice];
    return typeof flags === 'number' && (flags & 1) === 1 && puedeVer(e); // bit 1 = usando el arma
  });
}

function reflejoEscudo() {
  if (!botListo || bot.health <= 0) return;
  const creeper = escudoEnMano() ? creeperEncendido() : null;
  const arquero = escudoEnMano() && !creeper ? arqueroApuntando() : null;
  const amenaza = creeper || arquero;
  if (amenaza) {
    if (!cubriendose) {
      cubriendose = true;
      if (bot.pvp.target) bot.pvp.forceStop();
      bot.pathfinder.setGoal(null);
      if (bot.targetDigBlock) bot.stopDigging();
      if (Date.now() - ultimoAvisoEscudo > (creeper ? 8_000 : 30_000)) {
        ultimoAvisoEscudo = Date.now();
        decir(creeper ? '¡Escudo arriba!' : '¡Me cubro de las flechas!');
        registrarAccion(creeper ? 'Se cubrió con el escudo de un creeper' : `Se cubrió de las flechas de ${enEspanol(arquero.name)}`);
      }
    }
    bot.lookAt(amenaza.position.offset(0, amenaza.height ?? 1.5, 0), true).catch(() => {});
    if (!bot.usingHeldItem) bot.activateItem(true); // mano izquierda
    cubrirHasta = Date.now() + (creeper ? 700 : 400); // la explosión o la flecha llegan un instante después
  } else if (cubriendose && Date.now() > cubrirHasta) {
    cubriendose = false;
    bot.deactivateItem();
  }
}

// Con escudo y espada, al creeper se le planta cara: el escudo frena la explosión.
// Sin escudo se huye, y con menos de 4 corazones o a puño limpio, también del resto.
function debeHuir(e) {
  if (e.name === 'creeper') return !(escudoEnMano() && tieneArma()) || bot.health < 8;
  if (tieneArma()) return bot.health < 8;
  // Al lado del jugador se envalentona: pelean juntos aunque sea a puñetazos.
  const jugador = entidadJugador();
  if (jugador && bot.health >= 10 && jugador.position.distanceTo(bot.entity.position) < 5 && !ARQUEROS.has(e.name)) return false;
  // Sin espada ni hacha solo se atreve con un enemigo cuerpo a cuerpo y con vida de sobra.
  const pocos = hostilesCerca(10).length <= (tieneAlgoConQuePegar() ? 2 : 1);
  return !pocos || bot.health < 12 || ARQUEROS.has(e.name) || !['zombie', 'husk', 'drowned', 'spider', 'zombie_villager', 'slime'].includes(e.name);
}
let huyendoDe = null;

/** Para huir, sin saltos largos ni bordes: escapando de un creeper se tiró por un barranco. */
function movimientosHuida() {
  const mov = crearMovimientos({ colocaBloques: false });
  mov.allowParkour = false;
  mov.canDig = false;
  mov.maxDropDown = 3;
  mov.exclusionAreasStep.push((b) => (b.position && LADOS.some(([x, z]) => aventura.caidaEn(b.position.offset(x, 0, z), 5) >= 5) ? 12 : 0));
  return mov;
}

// Un esqueleto dispara desde 15 bloques: apartarse a 7, o parar a 16, es seguir a tiro.
const alcanceDe = (e) => (ARQUEROS.has(e.name) ? 15 : 7);

/** Meta: estar a 16 bloques de todos los monstruos cercanos, no solo del primero. */
class GoalHuir extends goals.Goal {
  constructor() {
    super();
    this.actualizar();
  }

  actualizar() {
    const cerca = hostilesCerca(26);
    this.lejos = cerca.some((e) => ARQUEROS.has(e.name)) ? 22 : 16;
    this.peligros = cerca.filter((e) => ARQUEROS.has(e.name) || e.position.distanceTo(bot.entity.position) < 20).map((e) => e.position.clone());
  }

  margen(nodo) {
    return Math.min(...this.peligros.map((p) => Math.hypot(p.x - nodo.x, p.y - nodo.y, p.z - nodo.z)), this.lejos);
  }

  heuristic(nodo) {
    return this.lejos - this.margen(nodo);
  }

  isEnd(nodo) {
    return this.margen(nodo) >= this.lejos;
  }

  hasChanged() {
    const actuales = hostilesCerca(26).filter((e) => ARQUEROS.has(e.name) || e.position.distanceTo(bot.entity.position) < 20);
    const cambio = actuales.length !== this.peligros.length || actuales.some((e) => !this.peligros.some((p) => p.distanceTo(e.position) < 3));
    if (cambio) this.actualizar();
    return cambio;
  }
}

/** Si el jugador está cerca y el camino hacia él no pasa por el monstruo, lo natural es correr a su lado (con un creeper, no). */
function refugioJunto(peligro) {
  const jugador = entidadJugador();
  if (!jugador || peligro.name === 'creeper') return false;
  const yo = bot.entity.position;
  const lejos = jugador.position.distanceTo(yo);
  return lejos > 4 && lejos < 48 && peligro.position.distanceTo(jugador.position) > lejos - 2;
}

/** De un creeper se huye siempre: a golpes explota y Luna pierde todo lo que lleva. */
function huirSiConviene() {
  // En el agua huir no sirve (los ahogados nadan más rápido): lo seguro es seguir nadando hacia tierra.
  if (estaEnAgua() && !huyendoDe) return false;
  const yo = bot.entity.position;
  const peligro = hostilesCerca(20).find((e) => {
    const d = e.position.distanceTo(yo);
    if (e === huyendoDe && d < alcanceDe(e) + 4 && (!ARQUEROS.has(e.name) || d < 7 || puedeVer(e))) return true; // tras una pared el esqueleto ya no la alcanza
    return d < (huyendoDe ? alcanceDe(e) + 4 : alcanceDe(e)) && debeHuir(e) && puedeVer(e);
  });
  if (!peligro) {
    if (huyendoDe) {
      huyendoDe = null;
      terminarCombate();
      // Segunda huida en poco tiempo, o malherida: esto no se arregla corriendo.
      const ahora = Date.now();
      sustos.push(ahora);
      while (sustos.length && ahora - sustos[0] > 90_000) sustos.shift();
      if (sustos.length >= 2 || bot.health < 12) esconderse().catch((err) => console.log('[Hoyo]', err.message));
    }
    return false;
  }
  if (peligro !== huyendoDe || !bot.pathfinder.goal) {
    if (bot.pvp.target) bot.pvp.forceStop();
    if (bot.targetDigBlock) bot.stopDigging();
    enCombate = true; // pausa la tarea actual, que se retoma al estar a salvo
    bot.pathfinder.setMovements(movimientosHuida());
    bot.pathfinder.setGoal(refugioJunto(peligro) ? new goals.GoalFollow(entidadJugador(), 2) : new GoalHuir(), true);
    actualizarEmocion();
  }
  huyendoDe = peligro;
  ultimaActividad = Date.now();
  // De un creeper avisa siempre; que va desarmada, una vez cada tanto: repetirlo no ayuda a nadie.
  if (Date.now() - ultimoAvisoPeligro > (peligro.name === 'creeper' ? 15_000 : 75_000)) {
    ultimoAvisoPeligro = Date.now();
    animo.sentir('miedo', 0.6, `te persiguió ${bicho(peligro.name)}`);
    const tipo = peligro.name === 'creeper' ? 'creeper' : refugioJunto(peligro) ? 'ayuda' : bot.health < 8 ? 'retirada' : 'sin_arma';
    decir(frase(tipo, { jugador: JUGADOR, enemigo: bicho(peligro.name) }));
    registrarAccion(`Huyó de ${bicho(peligro.name)}`);
  }
  return true;
}

// ------------------------------------------------------------- El hoyo de la primera noche
// Sin arma, de noche y lejos del jugador, correr solo alarga la agonía. Hace lo que haría cualquiera: cava tres
// bloques, se tapa y espera a que amanezca o a que los monstruos se vayan.
let escondite = null; // { base, techo, desde, libreDesde }
let escondiendose = false;
const sustos = []; // cuándo tuvo que huir últimamente
const TIERRA_BLANDA = /^(dirt|grass_block|podzol|coarse_dirt|rooted_dirt|mycelium|sand|red_sand|gravel|snow_block)$/;
const LADOS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function buenSitioParaHoyo() {
  const base = bot.entity.position.floored();
  const solido = (x, y, z) => bot.blockAt(base.offset(x, y, z))?.boundingBox === 'block';
  return bot.entity.onGround && [-1, -2, -3].every((y) => TIERRA_BLANDA.test(bot.blockAt(base.offset(0, y, 0))?.name || '') && LADOS.every(([x, z]) => solido(x, y, z))) && solido(0, -4, 0);
}

async function esconderse() {
  const jugador = entidadJugador();
  const cercano = hostilesCerca(24)[0];
  if (escondite || escondiendose || tieneArma() || !esDeNoche() || !cercano || bot.vehicle || estaEnAgua() || !buenSitioParaHoyo()) return;
  if (jugador && jugador.position.distanceTo(bot.entity.position) < 40) return; // mejor correr hacia él
  if (cercano.position.distanceTo(bot.entity.position) < 8) return; // no le daría tiempo a taparse
  escondiendose = true;
  enCombate = true; // la tarea que tuviera queda en pausa
  const base = bot.entity.position.floored();
  try {
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    await bot.lookAt(base.offset(0.5, -1, 0.5), true);
    for (const y of [-1, -2, -3]) {
      const bloque = bot.blockAt(base.offset(0, y, 0));
      await bot.tool.equipForBlock(bloque, {}).catch(() => {});
      await conLimite(bot.dig(bloque, true), 6_000, () => botListo && bot.targetDigBlock && bot.stopDigging());
      for (let i = 0; i < 20 && bot.entity.position.y > base.y + y + 0.1; i++) await dormir(50);
    }
    const buscarTapa = () => bot.inventory.items().find((i) => /^(dirt|cobblestone|sand|gravel|cobbled_deepslate)$/.test(i.name) || /_planks$/.test(i.name));
    for (let i = 0; i < 30 && !buscarTapa(); i++) await dormir(100); // la tierra tarda un momento en llegar a la mochila
    const tapa = buscarTapa();
    if (!tapa) throw new Error('sin bloque para taparse');
    await bot.equip(tapa, 'hand');
    const pared = bot.blockAt(base.offset(1, -1, 0));
    await conLimite(bot.placeBlock(pared, new Vec3(-1, 0, 0)), 4_000);
    escondite = { base, techo: base.offset(0, -1, 0), desde: Date.now(), libreDesde: 0 };
    huyendoDe = null;
    animo.sentir('miedo', 0.4, 'estás escondida en un hoyo');
    registrarAccion('Se escondió en un hoyo de unos monstruos');
    decir(frase('escondite'), { recordar: true });
  } catch (err) {
    console.log(`[Hoyo] ${err.message}`);
    enCombate = false;
  } finally {
    escondiendose = false;
  }
}

/** Sale cuando amanece, cuando lleva 8 s sin monstruos cerca o si el jugador la llama. */
async function salirDelHoyo(forzar = false) {
  if (!escondite || escondiendose) return;
  const ahora = Date.now();
  if (hostilesCerca(12).length) escondite.libreDesde = 0;
  else escondite.libreDesde ||= ahora;
  const despejado = escondite.libreDesde && ahora - escondite.libreDesde > 8_000 && (!esDeNoche() || ahora - escondite.desde > 60_000);
  if (!forzar && !despejado) return;
  const { base, techo } = escondite;
  escondiendose = true;
  try {
    const bloque = bot.blockAt(techo);
    if (bloque?.boundingBox === 'block') await conLimite(bot.dig(bloque, true), 6_000, () => botListo && bot.targetDigBlock && bot.stopDigging());
    // Sale excavando escalones, como una persona: apilar bloques bajo los pies dentro de un pozo se atasca.
    const escalones = crearMovimientos({ colocaBloques: false });
    escalones.digCost = 1;
    bot.pathfinder.setMovements(escalones);
    await conLimite(bot.pathfinder.goto(new goals.GoalCompositeAll([new goals.GoalNear(base.x, base.y, base.z, 4), new goals.GoalY(base.y)])), 25_000, soltarRuta).catch((err) => console.log(`[Hoyo] Salida: ${err.message}`));
  } finally {
    escondite = null;
    escondiendose = false;
    enCombate = false;
    if (!forzar) decir(frase('salgo'));
  }
}

async function instintoCombate() {
  if (escondiendose) return;
  if (aventura.estado.enPuente || aventura.estado.volando) {
    // En un puente o volando no persigue a nadie: solo se defiende de lo que tenga encima.
    const encima = aventura.estado.enPuente && hostilesCerca(3.5)[0];
    if (encima) bot.attack(encima);
    return;
  }
  if (escondite) {
    if (bot.entity.position.distanceTo(escondite.base) > 6) escondite = null; // la sacaron o murió
    else return void salirDelHoyo().catch((err) => console.log('[Hoyo]', err.message));
  }
  if (cubriendose) return; // con el escudo arriba no se ataca ni se camina
  if (bot.vehicle) {
    terminarCombate(); // desde el barco no puede perseguir a nadie: el escudo sigue funcionando
    return;
  }
  const ahora = Date.now();
  for (const mapa of [agresores, ignorados]) {
    for (const [id, hasta] of mapa) if (hasta < ahora) mapa.delete(id);
  }

  if (andamios) return; // arriba de la torre está a salvo: bajar a pelear sería una caída
  if (huirSiConviene()) return;
  // Si la acaban de llamar, no se queda peleando con cualquiera: va. (Si le están pegando, sí se defiende.)
  if (ahora < llamadaHasta && agresores.size === 0 && (entidadJugador()?.position.distanceTo(bot.entity.position) ?? 0) > 6) {
    terminarCombate();
    return;
  }
  const enemigo = hostilesCerca(RADIO_COMBATE).find((e) => !debeHuir(e) && !ignorados.has(e.id) && (e === bot.pvp.target || puedeVer(e)));
  if (!enemigo) {
    terminarCombate();
    return;
  }
  if (enCombate && bot.pvp.target) {
    // Si en 20 s no acaba con él (otro lado de un barranco...), lo deja estar un rato.
    if (ahora - inicioCombate > 20_000) {
      ignorados.set(bot.pvp.target.id, ahora + 30_000);
      terminarCombate();
    }
    return;
  }

  enCombate = true;
  inicioCombate = ahora;
  ultimaActividad = ahora;
  actualizarEmocion();
  if (bot.targetDigBlock) bot.stopDigging();
  await equiparArma().catch((err) => console.log('[Combate]', err.message));
  if (!botListo || !enCombate || !bot.entities[enemigo.id]) return;
  await equiparEscudo().catch(() => {});
  bot.pvp.movements = movSeguir;
  await bot.pvp.attack(enemigo);

  if (ahora - ultimoAvisoPeligro > 15_000) {
    ultimoAvisoPeligro = ahora;
    const nombre = bicho(enemigo.name);
    animo.sentir('miedo', 0.35, `apareció ${nombre}`);
    decir(frase('peligro', { enemigo: nombre }));
    registrarAccion(`Peleó contra ${nombre}`);
  }
}

function alSerHerida(entidad, origen) {
  if (!botListo || entidad !== bot.entity) return;
  if (origen && origen !== bot.entity && origen.type !== 'player') agresores.set(origen.id, Date.now() + 20_000);

  const jugador = entidadJugador();
  if (!jugador || enCombate || hostilesCerca(RADIO_COMBATE).some(puedeVer)) return;
  // Desde 1.19.4 el servidor dice quién golpeó; antes se deduce por el movimiento del brazo.
  const fueJugador = bot.registry.version['>=']('1.19.4')
    ? origen === jugador
    : Date.now() - ultimoBrazoJugador < 600 && jugador.position.distanceTo(bot.entity.position) < 4.5;
  if (!fueJugador) return;

  alertaHasta = Date.now() + 2_500;
  actualizarEmocion();
  if (Date.now() - ultimoAvisoGolpe > 4_000) {
    ultimoAvisoGolpe = Date.now();
    animo.sentir('enojo', 0.45, `${JUGADOR} te pegó`);
    sumarConfianza(-1);
    decir(frase('golpe'));
    registrarAccion(`${JUGADOR} le pegó`);
  }
}

// ------------------------------------------------------- Lo que le llama la atención
// En vez de soltar una frase al azar cada rato, comenta lo que de verdad cambia a su alrededor. Cada cosa, una vez.
const notadas = new Map(); // clave -> cuándo la comentó
const OLVIDO_MS = 45 * 60_000;
let biomaVisto = '';
const ANIMALES_BONITOS = {
  cat: ['¡Un gato! ¿Nos lo quedamos?', 'Mira ese gatito. Necesito uno.'],
  wolf: ['Un lobo. Con un hueso sería nuestro perro.', '¿Y si adoptamos a ese lobo?'],
  fox: ['¡Un zorro! No hagas ruido.', 'Qué bonito ese zorrito.'],
  horse: ['Caballos. Imagínate ir a todos lados en uno.', 'Quiero un caballo. Tú también, admítelo.'],
  bee: ['Abejas. Las quiero, pero de lejos.', 'Si ves abejas, no molestes el panal. Por experiencia.']
};
const MENAS_BUENAS = { emerald: 'esmeraldas', gold: 'oro', iron: 'hierro' };

/** Cosas nuevas que comentaría una persona: { clave, tema (para la IA), frases (sin IA), urgente }. */
function loQueNota() {
  const hora = bot.time.timeOfDay;
  const y = bot.entity.position.y;
  const v = percibir();
  const bioma = obtenerBioma();
  const hayCasa = Boolean(memoria.lugares.casa);
  const cosas = [];
  const nota = (clave, tema, frases, urgente = false) => {
    if (Date.now() - (notadas.get(clave) || -Infinity) > OLVIDO_MS) cosas.push({ clave, tema, frases, urgente });
  };
  if (v.menas.diamond) nota('diamante', 'acabas de ver diamantes', ['¡Diamantes! ¡Ahí, ahí, mira!', 'No te muevas. Eso de ahí son diamantes.', '¡Dime que tú también ves esos diamantes!'], true);
  if (v.lava && !v.bajoTierra) nota('lava', 'hay lava muy cerca', ['Cuidado, que ahí hay lava.', 'Ojo con la lava. No quiero perderte por una tontería.'], true);
  if (v.aldea) nota('aldea', 'encontraron una aldea', ['¡Mira, una aldea!', '¿Eso es una aldea? Vamos a saludar.', 'Una aldea. Prometo no llevarme nada. Casi nada.'], true);
  if (!v.bajoTierra && hora > 11_400 && hora < 12_800) nota('atardecer', 'está atardeciendo', ['Mira ese cielo. Me encanta esta hora.', 'Se está haciendo tarde, ¿no?', 'Qué lindo atardecer. Lástima lo que viene después.'], true);
  if (!v.bajoTierra && hora > 13_200 && hora < 17_000) {
    nota('noche', hayCasa ? 'cayó la noche y están afuera' : 'cayó la noche y no tienen casa', hayCasa
      ? ['Se hizo de noche. ¿Y si volvemos a casa?', 'No me gusta estar afuera a esta hora.']
      : ['Se hizo de noche y no tenemos dónde meternos.', 'Deberíamos tener una casa. Lo digo por algo que acabo de oír.']);
  }
  if (hora > 23_000 || hora < 600) nota('amanecer', 'está amaneciendo', ['Sobrevivimos otra noche.', 'Mira, ahí sale el sol.', 'Buenos días. ¿Dormiste algo?']);
  if (bot.isRaining && !v.bajoTierra) nota('lluvia', 'empezó a llover', ['Está lloviendo. Me gusta cómo suena.', 'Genial, lluvia. Mi pelo te lo agradece.']);
  if (v.bajoTierra && y < 0) nota('profundo', 'están muy abajo, en lo profundo', ['Estamos muy abajo. No me sueltes.', '¿Oíste eso? Yo tampoco. Mejor.']);
  else if (v.bajoTierra) nota('cueva', 'entraron a una cueva', ['No me gustan las cuevas. Ve tú primero.', 'Está muy oscuro. ¿Traes antorchas?']);
  if (y > 115) nota('altura', 'están muy alto y hay buena vista', ['Desde aquí se ve todo.', 'Qué vista. Y qué caída.']);
  for (const [animal, frases] of Object.entries(ANIMALES_BONITOS)) {
    if (v.animales[animal]) nota(`animal_${animal}`, `viste ${bicho(animal)}`, frases);
  }
  if (biomaVisto && bioma !== biomaVisto && bioma !== 'bioma desconocido') {
    nota(`bioma_${bioma}`, `llegaron a otro lugar: ${bioma}`, [`Esto cambió. Parece ${bioma}.`, `Así que esto es ${bioma}. Me gusta.`]);
  }
  biomaVisto = bioma;
  if (bot.food < 9) nota('hambre', 'tienes hambre', ['¿No tendrás algo de comer por ahí?', 'Tengo tanta hambre que me comería el escudo.']);
  if (bot.inventory.emptySlotCount() < 4) nota('llena', 'tienes la mochila casi llena', ['No me cabe nada más en la mochila.', `Necesito un cofre, voy ${g('cargada', 'cargado')} como mula.`]);
  for (const [mena, nombre] of Object.entries(MENAS_BUENAS)) {
    if (v.menas[mena]) nota(`mena_${mena}`, `viste ${nombre} a la vista`, [`Ahí hay ${nombre}, por si te sirve.`, `Vi ${nombre}. ¿Lo sacamos?`]);
  }
  return cosas;
}

// Comentarios espontáneos: "ia" (con la IA y sacando tema), "frases" (sin IA, 0 peticiones) o "no".
const MODOS_COMENTARIOS = ['ia', 'frases', 'no'];
const leerModoComentarios = (texto) => (MODOS_COMENTARIOS.includes(normalizar(texto || '')) ? normalizar(texto) : 'ia');
let modoComentarios = leerModoComentarios(process.env.LUNA_COMENTARIOS);

async function instintoIniciativa() {
  if (modoComentarios === 'no' || tarea || enCombate || hablando || escuchando) return;
  const callada = Date.now() - ultimaActividad;
  if (callada < 20_000) return;
  const jugador = entidadJugador();
  if (!jugador || jugador.position.distanceTo(bot.entity.position) > 24) return;

  const cosas = loQueNota();
  const cosa = cosas.find((x) => x.urgente) || (callada > esperaIniciativa ? cosas[0] : null);
  // Sin nada nuevo que decir se queda callada: el silencio es más natural que repetirse. Con IA, y tras un buen rato, saca tema.
  const sacaTema = !cosa && modoComentarios === 'ia' && callada > esperaIniciativa * 3 && cuotaSana('iniciativa');
  if (!cosa && !sacaTema) return;
  esperaIniciativa = INICIATIVA_MS * (0.7 + Math.random() * 1.1);
  if (cosa) notadas.set(cosa.clave, Date.now());
  ultimaActividad = Date.now();
  if (!bot.pathfinder.isMoving()) await bot.lookAt(jugador.position.offset(0, 1.6, 0)).catch(() => {});

  if (cosa && (cosa.urgente || modoComentarios === 'frases' || !cuotaSana('iniciativa'))) {
    decir(alma.fresca(cosa.frases), { recordar: true });
    return;
  }
  await enCola(async () => {
    const inicio = ultimaActividad;
    const tema = cosa ? `Te llamó la atención que ${cosa.tema}. Coméntalo como se te ocurra.` : elegir([
      'Llevan un rato callados. Cuéntale algo que se te pasó por la cabeza sobre lo que han hecho juntos.',
      `Llevan un rato callados. Pregúntale algo que te dé curiosidad sobre ${JUGADOR}, de su vida, no del juego.`,
      'Llevan un rato callados. Suelta una idea un poco loca, pero posible, para hacer en este mundo.'
    ]);
    const respuesta = await consultarIA('iniciativa', sistemaCharla(),
      `AHORA\n${describirSituacion(false)}\n\nCHARLA\n${charlaReciente(6)}\n\n${tema} Una sola frase corta.${cosa ? notaPregunta() : ''}`);
    // Si mientras pensaba empezó otra cosa, se guarda el comentario.
    if (!botListo || enCombate || escuchando || ultimaActividad !== inicio) return;
    if (respuesta || cosa) decir(respuesta || alma.fresca(cosa.frases), { recordar: true });
  });
}

// ------------------------------------------------------- Lenguaje corporal
let proximaMirada = 0;
let gesticulando = false;
const libre = () => botListo && !tarea && !enCombate && !gesticulando && !bot.isSleeping && !bot.vehicle && !bot.autoEat.isEating &&
  !bot.currentWindow && !cubriendose && !estaEnAgua() && !bot.pathfinder.isMoving() && bot.health > 0;

/** Parada no se queda como una estatua: te mira al hablar y, si no, curiosea alrededor. */
async function instintoMirar() {
  if (aventura.dim() === 'the_end') return; // mirar a un enderman a los ojos es buscar pelea
  if (!libre() || Date.now() < proximaMirada) return;
  const jugador = entidadJugador();
  const cerquita = jugador && jugador.position.distanceTo(bot.entity.position) < 12;
  const conversan = escuchando || hablando || Date.now() < hablandoHasta;
  proximaMirada = Date.now() + (conversan ? 700 : 2_000 + Math.random() * 5_000);
  if (cerquita && (conversan || Math.random() < 0.45)) {
    await bot.lookAt(jugador.position.offset(0, jugador.crouching ? 1.2 : 1.6, 0));
    return;
  }
  const animal = Math.random() < 0.4 && bot.nearestEntity((e) => ANIMALES.has(e.name) && e.position.distanceTo(bot.entity.position) < 14);
  if (animal) await bot.lookAt(animal.position.offset(0, 0.6, 0));
  else await bot.look(bot.entity.yaw + (Math.random() - 0.5) * 2.4, (Math.random() - 0.6) * 0.7);
}

/** Un gesto corto que acompaña lo que siente. Solo si está quieta y sin nada entre manos. */
async function expresar(emocion) {
  if (!libre()) return;
  gesticulando = true;
  const pulsar = async (tecla, ms, pausa) => {
    if (!botListo) return;
    bot.setControlState(tecla, true);
    await dormir(ms);
    if (botListo) bot.setControlState(tecla, false);
    await dormir(pausa);
  };
  try {
    const jugador = entidadJugador();
    if (jugador && jugador.position.distanceTo(bot.entity.position) < 16) await bot.lookAt(jugador.position.offset(0, 1.6, 0));
    const { yaw, pitch } = bot.entity;
    if (emocion === 'alegria' || emocion === 'orgullo') {
      for (let i = 0; i < 2; i++) await pulsar('jump', 120, 380);
    } else if (emocion === 'carino') {
      for (let i = 0; i < 2; i++) await pulsar('sneak', 220, 180);
    } else if (emocion === 'enojo' || emocion === 'miedo') {
      // Enojada niega con la cabeza; asustada mira a los dos lados.
      const [giros, pausa] = emocion === 'enojo' ? [[0.45, -0.45, 0.45, 0], 130] : [[1.2, -1.2, 0], 260];
      for (const giro of giros) {
        await bot.look(yaw + giro, emocion === 'enojo' ? pitch : 0);
        await dormir(pausa);
      }
    } else if (emocion === 'tristeza' || emocion === 'cansancio') {
      await bot.look(yaw, -0.9); // mira al suelo
      await dormir(1_300);
    }
  } catch {
    // un gesto a medias no importa
  } finally {
    gesticulando = false;
  }
}

/** Agacharse varias veces es el saludo de Minecraft: si se lo haces cerca, te lo devuelve. */
let agachadas = [];
function saludoAgachado(entidad) {
  if (!botListo || entidad !== entidadJugador() || entidad.position.distanceTo(bot.entity.position) > 6) return;
  const ahora = Date.now();
  agachadas = [...agachadas.filter((h) => ahora - h < 2_500), ahora];
  if (agachadas.length < 3) return;
  agachadas = [];
  animo.sentir('carino', 0.35, `${JUGADOR} te saludó agachándose`);
  console.log('[Gesto] Te devuelvo el saludo.');
  expresar('carino');
}

/** El jugador le tira algo a los pies: lo agradece (una sola vez, aunque sean varias cosas). */
let regaloRecibido = null;
function alRecibirRegalo(quien, objeto) {
  const jugador = entidadJugador();
  if (botListo && quien === bot.entity && !tarea && Date.now() - ultimoBrazoJugador < 4_000 && objeto.getDroppedItem?.()) ultimoObjeto = objeto.getDroppedItem().name;
  if (!botListo || quien !== bot.entity || tarea || enCombate || !jugador || jugador.position.distanceTo(bot.entity.position) > 6) return;
  const item = objeto.getDroppedItem?.();
  if (!item || Date.now() - ultimoBrazoJugador > 4_000) return; // tirar algo también mueve el brazo
  if (regaloRecibido) {
    regaloRecibido.push(item.name);
    return;
  }
  regaloRecibido = [item.name];
  setTimeout(() => {
    const cosas = [...new Set(regaloRecibido)];
    regaloRecibido = null;
    if (!botListo || Date.now() - (notadas.get('regalo') || 0) < 60_000) return;
    notadas.set('regalo', Date.now());
    const que = cosas.length > 2 ? 'todo esto' : cosas.map(un).join(' y ');
    animo.sentir('alegria', 0.45, `${JUGADOR} te dio ${que}`);
    sumarConfianza(2);
    registrarAccion(`${JUGADOR} le dio ${que}`);
    decir(alma.fresca([`¿Esto es para mí? Gracias por ${que}.`, `¡Gracias por ${que}!`, `Mira, ${que}. Lo guardo bien.`]), { recordar: true });
    expresar('alegria');
  }, 1_500);
}

/** Al entrar por primera vez saluda según cuánto hace que no juegan; al reconectar, apenas un "ya regresé". */
let yaSaludo = false;
function saludarAlEntrar() {
  const horas = ultimaVez ? (Date.now() - ultimaVez) / 3_600_000 : Infinity;
  if (yaSaludo || horas < 1) {
    yaSaludo = true;
    decir(frase('regreso'));
    return;
  }
  yaSaludo = true;
  if (ultimaVez && horas > 20) animo.sentir('alegria', 0.5, `volviste a ver a ${JUGADOR}`);
  const evento = memoria.historial.length === 0
    ? `entras por primera vez al mundo de ${JUGADOR}; preséntate con tu nombre`
    : `vuelves a entrar al mundo${memoria.resumenes.length ? `; la última vez que jugaron fue ${haceCuanto(memoria.resumenes.at(-1).fecha)}` : ''}. Saluda a ${JUGADOR} y, si viene al caso, menciona algo que recuerdes`;
  setTimeout(() => botListo && reaccionarEvento(evento, 'saludo', { forzar: true }), 2_500);
}

// ------------------------------------------------------- Iniciativa propia
const INICIATIVA_TAREAS = process.env.LUNA_INICIATIVA !== '0';
const PAUSA_TAREAS_MS = 3 * 60_000;
let ultimaOrden = Date.now();
let ultimaTareaPropia = 0;

/**
 * Elige algo útil que haría una jugadora mientras nadie le pide nada. Son reglas, no IA:
 * no gasta cuota. Si sigue al jugador, solo hace cosas que no la alejen.
 */
function elegirTareaPropia() {
  const yo = bot.entity.position;
  const cercaDeMi = (pos, d) => Boolean(pos) && Math.hypot(pos.x - yo.x, pos.y - yo.y, pos.z - yo.z) <= d; // lo recordado son solo coordenadas
  const siguiendo = modo === 'SEGUIR';
  const radio = siguiendo ? 24 : 48;
  const horno = estacionConocida('furnace');
  const cofre = buscarCofre(radio)?.position || (memoria.lugares.cofre && new Vec3(memoria.lugares.cofre.x, memoria.lugares.cofre.y, memoria.lugares.cofre.z));
  const crudos = Object.entries(HORNO).filter(([, c]) => Object.values(ANIMALES_COMIDA).includes(c) && contar(c) > 0);
  const tiene = (re) => bot.inventory.items().some((i) => re.test(i.name));
  const pilasDeMaterial = bot.inventory.items().filter((i) => !debeConservar(i)).length;
  const madera = tiposDeTronco().reduce((n, x) => n + contar(x), 0) + bot.inventory.items().filter((i) => /_planks$/.test(i.name)).reduce((n, i) => n + i.count, 0) / 4;

  if (crudos.length && cercaDeMi(horno, radio)) {
    const [asado, crudo] = crudos[0];
    return { acciones: [['FUNDIR', asado, String(contar(crudo))]], frases: ['Voy a asar esta carne.', 'Se me antojó carne asada.', 'Prendo el horno un rato.'] };
  }
  if (bot.food <= 16 && puntosDeComida() < 6 && !siguiendo && hayComidaCerca()) return { acciones: [['COMIDA']], frases: ['Voy a buscar algo de comer.', 'Me está sonando la panza. Ahora vuelvo.'] };
  if (!tiene(/_(sword|axe)$/)) return { acciones: [['CRAFTEAR', tiene(/_pickaxe$/) ? 'stone_sword' : 'wooden_sword', '1']], frases: ['Me voy a hacer una espada, por si acaso.', `Sin arma no estoy ${g('tranquila', 'tranquilo')}. Me hago una.`] };
  if (!tiene(/_pickaxe$/)) return { acciones: [['CRAFTEAR', 'wooden_pickaxe', '1']], frases: ['Me hago un pico, siempre sirve.', 'Necesito un pico. Me armo uno.'] };
  if (pilasDeMaterial >= 8 && cercaDeMi(cofre, radio)) return { acciones: [['GUARDAR_COFRE']], frases: ['Voy a ordenar el cofre, que esto es un desastre.', 'Tengo demasiadas cosas encima. Voy a guardarlas.'] };
  if (madera < 6 && bot.findBlock({ matching: bot.registry.blocksArray.filter((b) => REGEX_TRONCO.test(b.name)).map((b) => b.id), maxDistance: siguiendo ? 16 : 32 })) {
    return { acciones: [['TALAR_ARBOL', '1']], frases: ['Nos falta madera, voy por un poco.', 'Aprovecho y traigo madera.', 'Voy a talar un rato, me relaja.'] };
  }
  if (contar('bucket') > 0 && bot.findBlock({ matching: idsDeBloques('water'), maxDistance: siguiendo ? 16 : 32 })) {
    return { acciones: [['CUBO_AGUA']], frases: ['Voy a llenar el cubo, nunca se sabe.', 'Lleno el cubo de agua, que siempre salva.'] };
  }
  if (!escudoEnMano() && contar('shield') === 0 && contar('iron_ingot') >= 1) return { acciones: [['CRAFTEAR', 'shield', '1']], frases: ['Con este hierro me hago un escudo.', 'Un escudo no me vendría mal.'] };
  return null;
}

async function instintoTareaPropia() {
  if (!INICIATIVA_TAREAS || aventura.enPeligro() || tarea || enCombate || bot.isSleeping || bot.vehicle || huyendoDe || bot.health < 10) return;
  const ahora = Date.now();
  // Sin arma no espera tres minutos: es lo primero que haría cualquiera al empezar (o tras morir).
  const pausa = tieneArma() ? PAUSA_TAREAS_MS : 25_000;
  if (ahora - ultimaOrden < pausa || ahora - ultimaTareaPropia < pausa || ordenesEnCurso) return;
  if (modo === 'SEGUIR' && !entidadJugador()) return;
  const eleccion = elegirTareaPropia();
  ultimaTareaPropia = ahora;
  if (!eleccion) return;
  decir(alma.fresca(eleccion.frases));
  registrarAccion(`Por iniciativa propia: ${eleccion.acciones.map((a) => a.join(':')).join(', ')}`);
  // Si no pudo (en una cueva no hay árboles), no lo repite cada medio minuto.
  ejecutarPlan(eleccion.acciones).then((res) => { if (!res.ok && !res.cancelada) ultimaTareaPropia = Date.now() + 4 * 60_000; }).catch((err) => console.error('[Plan]', err.message));
}

// ------------------------------------------------------------- Resúmenes
let historialResumido = 0;

/** Escribe su diario de la sesión: lo que vivieron, no una lista de materiales. */
async function resumirSesion(forzar = false) {
  // Se cuentan los mensajes de verdad: el historial se recorta a 20 y nunca llegaba al mínimo.
  const nuevos = mensajesSesion - historialResumido;
  if (nuevos < (forzar ? 3 : 20)) return; // entrar y salir no merece una página del diario
  const bruto = await consultarIA('iniciativa',
    `Eres ${NOMBRE} y escribes tu diario sobre las partidas de Minecraft con ${JUGADOR}. Responde SOLO con este JSON: {"diario":"..."}. ` +
      '"diario": 2 frases en primera persona sobre lo que vivieron y cómo te sentiste; momentos, no listas de materiales ni coordenadas. ' +
      'Cuenta solo lo que aparece en el texto: no inventes ni saques conclusiones.',
    `CHARLA\n${charlaReciente(20)}\n\nLO QUE HICISTE\n${memoria.bitacora.slice(-15).join('\n')}`, { json: true });
  const datos = leerJson(bruto?.slice(bruto.indexOf('{'), bruto.lastIndexOf('}') + 1) || '');
  if (!datos?.diario) return;
  guardarResumen(limpiarTexto(datos.diario).slice(0, 400));
  historialResumido = mensajesSesion;
  console.log('[Memoria] Resumen de la sesión guardado.');
}

// ------------------------------------------------------------------ Comida
const ANIMALES_COMIDA = { cow: 'beef', mooshroom: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken', rabbit: 'rabbit' };
// El pollo crudo puede envenenar: solo se come asado.
const COMIDA_PROHIBIDA = ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'suspicious_stew'];
/** ¿Hay de dónde sacar comida? Sin animales ni cofre a la vista, "voy a cazar algo" es hablar por hablar. */
const hayComidaCerca = () => !aventura.enPeligro() && Boolean(buscarCofre() || bot.nearestEntity((e) => ANIMALES_COMIDA[e.name] && !esCria(e) && e.position.distanceTo(bot.entity.position) < 48));
const esComida = (i) => Boolean(bot.registry.foodsByName[i.name]) && !COMIDA_PROHIBIDA.includes(i.name);
const puntosDeComida = () => bot.inventory.items().filter(esComida).reduce((n, i) => n + bot.registry.foodsByName[i.name].foodPoints * i.count, 0);

function esCria(entidad) {
  const indice = indiceMeta(entidad.name, 'baby');
  const valor = entidad.metadata?.[indice];
  return indice >= 0 && (valor === true || (typeof valor === 'number' && valor < 0)); // en la 1.8 es la edad (negativa = cría)
}

async function cazar(animal, t) {
  await equiparArma().catch(() => {});
  bot.pvp.movements = movTrabajo;
  await bot.pvp.attack(animal);
  const limite = Date.now() + 25_000;
  while (bot.entities[animal.id] && Date.now() < limite && bot.pvp.target === animal) {
    await dormir(250);
    verificar(t);
  }
  if (bot.pvp.target === animal) bot.pvp.forceStop();
  const cazado = !bot.entities[animal.id];
  if (cazado) {
    await dormir(600);
    await recogerItems(t, 8);
  }
  return cazado;
}

/** Busca comida: primero el cofre, luego caza y, si tiene con qué, la asa en el horno. */
async function conseguirComida(t) {
  if (buscarCofre()) await sacarDelCofre(esComida, 16, t).catch((err) => console.log('[Comida]', err.message));
  if (puntosDeComida() >= 12) return true;

  for (let presas = 0; presas < 4 && puntosDeComida() < 12; presas++) {
    await esperarCalma(t);
    const yo = bot.entity.position;
    const animal = bot.nearestEntity((e) => ANIMALES_COMIDA[e.name] && !esCria(e) && e.position.distanceTo(yo) < 48);
    if (!animal) break;
    if (presas === 0) decir(`Vi ${bicho(animal.name)}. Esa es la cena.`);
    await cazar(animal, t);
  }

  const crudos = Object.entries(HORNO).filter(([, crudo]) => Object.values(ANIMALES_COMIDA).includes(crudo) && contar(crudo) > 0);
  const hayHorno = bot.findBlock({ matching: idsDeBloques('furnace'), maxDistance: 24 }) || contar('furnace') > 0 || contar('cobblestone') >= 8;
  if (crudos.length > 0 && hayHorno) {
    for (const [asado, crudo] of crudos) await fundir(asado, contar(crudo), t).catch((err) => console.log('[Comida]', err.message));
  }
  return puntosDeComida() > 0;
}

// ------------------------------------------------------------------ Dormir
const esCama = (b) => Boolean(b) && /_bed$/.test(b.name);
const esDeNoche = () => bot.time.timeOfDay >= 12541 && bot.time.timeOfDay <= 23458;

const dormidos = new Set(); // ids de jugadores acostados (aviso entitySleep, versiones antiguas)

function jugadorDurmiendo() {
  const jugador = entidadJugador();
  if (!jugador) return false;
  if (dormidos.has(jugador.id)) return true; // antes de la 1.14 no hay "pose": se usa el aviso de que se acostó
  const indice = indiceMeta('player', 'pose');
  const pose = indice >= 0 ? jugador.metadata?.[indice] : undefined;
  return pose === 2 || pose === 'sleeping';
}

async function dormirEnCama(t) {
  if (aventura.enPeligro()) {
    decir('¿Una cama aquí? Explotaría. Ni loca.'.replace('loca', g('loca', 'loco')));
    return false;
  }
  if (!esDeNoche() && !(bot.isRaining && bot.thunderState > 0)) {
    decir('Todavía no es de noche, no tengo sueño.');
    return false;
  }
  const camas = bot
    .findBlocks({ matching: bot.registry.blocksArray.filter(esCama).map((b) => b.id), maxDistance: 40, count: 20 })
    .map((p) => bot.blockAt(p))
    .filter((b) => b.getProperties().occupied !== true && String(b.getProperties().occupied) !== 'true')
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
  if (camas.length === 0) {
    // Si lleva una cama en el inventario, la pone ella misma.
    const enMochila = bot.inventory.items().find((i) => /_bed$/.test(i.name));
    const puesta = enMochila && (await colocar(enMochila.name, t));
    if (puesta) {
      decir('Pongo mi cama aquí.');
      camas.push(puesta);
    } else {
      decir(enMochila ? 'Tengo una cama, pero no encuentro un sitio plano para ponerla.' : 'No veo ninguna cama libre por aquí. ¿Me haces una?');
      return false;
    }
  }

  for (const cama of camas.slice(0, 3)) {
    try {
      await irHasta(new GoalAlcanzar(cama.position, bot.world), t, { limiteMs: 40_000, intentos: 1 });
      await bot.sleep(bot.blockAt(cama.position));
      break;
    } catch (err) {
      verificar(t);
      console.log(`[Cama] ${cama.position}: ${err.message}`);
      if (/monsters/.test(err.message)) {
        decir('No puedo dormir, hay monstruos cerca.');
        return false;
      }
    }
  }
  if (!bot.isSleeping) {
    decir('No logré acostarme en ninguna cama.');
    return false;
  }
  decir(frase('dormir'));
  registrarAccion('Durmió en una cama');
  // Sigue acostada hasta que amanezca, la despierten o le den otra orden.
  while (bot.isSleeping) {
    if (t.cancelada) {
      await bot.wake().catch(() => {});
      verificar(t);
    }
    await dormir(500);
  }
  return true;
}

// ---------------------------------------------------- Recuperar al morir
let rescate = null; // la mochila que estaba yendo a buscar
let muerte = null; // { pos, hora, llevaba }
let causaMuerte = ''; // "LunaTest was slain by Zombie": la dice el servidor al morir

async function recuperarCosas(t) {
  const datos = muerte;
  muerte = null;
  if (!datos) return false;
  rescate = { ...datos, veces: (datos.veces || 0) + 1 }; // si muere por el camino, lo bueno sigue estando allí
  // Murió al otro lado de un portal que tiene aquí cerca (la cama junto al del End): cruza y va por ellas.
  const alOtroLado = { the_end: 'end_portal', the_nether: 'nether_portal' }[datos.dim];
  if (alOtroLado && aventura.dim() === 'overworld' && aventura.buscarPortal([alOtroLado], 48)) await aventura.cruzarPortal(datos.dim === 'the_end' ? 'end' : 'nether', t);
  if (datos.dim && datos.dim !== aventura.dim()) {
    decir(`Mis cosas se quedaron en ${datos.dim === 'the_end' ? 'el End' : datos.dim === 'the_nether' ? 'el Nether' : 'el otro mundo'}. Desde aquí no puedo ir por ellas.`, { recordar: true });
    return false;
  }
  if (datos.pos.distanceTo(bot.entity.position) > 600) {
    decir('Morí demasiado lejos, mis cosas ya no se pueden recuperar.');
    return false;
  }
  const antes = bot.inventory.items().reduce((n, i) => n + i.count, 0);
  if (datos.pos.distanceTo(bot.entity.position) > 32) await irDificil(new goals.GoalNearXZ(datos.pos.x, datos.pos.z, 16), t).catch(() => verificar(t));
  if (hondura(datos.pos.floored(), 6) > 4) {
    decir('Mis cosas quedaron en el fondo del agua. Las doy por perdidas, no me voy a ahogar otra vez.', { recordar: true });
    return false;
  }
  await irDificil(cerca(datos.pos, 2), t);
  // Los ítems se esparcen al morir: se recogen en un radio amplio, varias pasadas.
  for (let pasada = 0; pasada < 3; pasada++) await recogerItems(t, 12);
  const recuperados = bot.inventory.items().reduce((n, i) => n + i.count, 0) - antes;
  if (recuperados > 0) animo.sentir('alegria', 0.4, 'recuperaste tus cosas');
  rescate = null;
  decir(recuperados > 0 ? alma.fresca(['¡Recuperé mis cosas!', 'Todo de vuelta en mi mochila. Qué alivio.']) : 'No quedaba nada donde me morí. Qué pena.');
  if (recuperados > 0) registrarAccion(`Recuperó ${recuperados} objetos tras morir`);
  return recuperados > 0;
}

// --------------------------------------------- Instinto de necesidades
let proximaComida = 0;
let proximaCama = 0;

/** Lanza por su cuenta lo que necesita, por orden de urgencia. */
function instintoNecesidades() {
  if (enCombate || bot.health <= 0 || bot.isSleeping) return;
  const ahora = Date.now();

  // Los ítems de una muerte desaparecen a los 5 minutos: es lo más urgente.
  if (muerte && !tarea && ahora - muerte.hora > 3_000) {
    // En otra dimensión, sin nadie allí, el tiempo no corre para lo que quedó en el suelo.
    if (ahora - muerte.hora > (muerte.dim && muerte.dim !== aventura.dim() ? 15 : 4.5) * 60_000 || bot.inventory.items().length >= muerte.llevaba) {
      muerte = null; // demasiado tarde, o el mundo tiene keepInventory
      return;
    }
    decir(frase('mis_cosas'));
    ejecutarPlan([['RECUPERAR']]).catch((err) => console.error('[Plan]', err.message));
    return;
  }

  // En LAN la noche solo pasa si duermen todos: si el jugador se acuesta, ella también.
  if (ahora > proximaCama && esDeNoche() && jugadorDurmiendo() && tarea?.acciones?.[0]?.[0] !== 'DORMIR') {
    proximaCama = ahora + 60_000;
    decir(frase('dormir_juntos'));
    ejecutarPlan([['DORMIR']]).catch((err) => console.error('[Plan]', err.message));
    return;
  }

  if (hornoPendiente && !tarea && !ordenesEnCurso && ahora > hornoPendiente.listo && hornoPendiente.pos.distanceTo(bot.entity.position) < 40) {
    ejecutarPlan([['SACAR_HORNO']]).catch((err) => console.error('[Plan]', err.message));
    return;
  }

  if (!tarea && !bot.vehicle && ahora > proximaComida && bot.food <= 14 && puntosDeComida() === 0) {
    if (ahora < llamadaHasta || !hayComidaCerca()) { proximaComida = ahora + 15_000; return; }
    proximaComida = ahora + 3 * 60_000;
    decir(frase('hambre'));
    ejecutarPlan([['COMIDA']]).catch((err) => console.error('[Plan]', err.message));
  }
}

/** setInterval que no se solapa consigo mismo y se limpia al desconectar. */
function cadaCierto(ms, fn) {
  let ocupado = false;
  temporizadores.push(
    setInterval(async () => {
      if (ocupado || !botListo) return;
      ocupado = true;
      try {
        // Si algo se cuelga (un plugin que no responde), el instinto sigue funcionando igual.
        await conLimite(Promise.resolve().then(fn), 15_000);
      } catch (err) {
        console.error(`[Instinto] ${fn.name || 'anónimo'}: ${err.message}`);
      } finally {
        ocupado = false;
      }
    }, ms)
  );
}

function iniciarInstintos() {
  cadaCierto(400, instintoNatacion);
  cadaCierto(1_000, instintoCurarse);
  cadaCierto(600, async () => {
    if (bot.health <= 0) return;
    await instintoCombate();
    if (!botListo) return;
    actualizarEmocion();
    if (modo === 'SEGUIR' && !tarea && !ordenesEnCurso && !enCombate && !subiendo && !aventura.estado.esquivando) seguirJugador();
    else if (entidadJugador()) rastro = { x: entidadJugador().position.x, y: entidadJugador().position.y, z: entidadJugador().position.z, hora: Date.now() };
  });
  cadaCierto(5_000, instintoIniciativa);
  cadaCierto(400, instintoMirar);
  cadaCierto(150, aventura.instintoLava);
  cadaCierto(60, () => (aventura.dim() === 'the_end' ? aventura.reflejoAliento() : undefined)); // también si solo sigue al jugador
  cadaCierto(5_000, instintoObservar);
  cadaCierto(15_000, instintoTareaPropia);
  cadaCierto(30 * 60_000, () => resumirSesion(false));
  cadaCierto(2_000, instintoNecesidades);
  cadaCierto(500, instintoMontura);
  cadaCierto(1_000, ajustarCaidaPermitida);
  cadaCierto(1_000, instintoDesatasco);
  cadaCierto(20_000, async () => {
    if (tarea || enCombate || bot.autoEat.isEating) return;
    await ponerArmadura();
    await equiparEscudo();
  });
}

// ============================================================================
// 9. CONEXIÓN CON MINECRAFT
// ============================================================================
// ------------------------------------------------------- Puerto LAN automático
// El puerto de "Abrir en LAN" cambia en cada partida. Minecraft lo anuncia por multicast
// (224.0.2.60:4445) cada 1,5 s; es lo mismo que usa el menú Multijugador para listar partidas LAN.
const esLocal = (host) => ['localhost', '127.0.0.1', '::1'].includes(host);

function direccionesPropias() {
  return new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((i) => i.address).concat(['127.0.0.1']));
}

function escucharAnuncioLAN(ms = 4_000) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const propias = direccionesPropias();
    let terminado = false;
    const fin = (puerto) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(reloj);
      try { socket.close(); } catch {}
      resolve(puerto);
    };
    const reloj = setTimeout(() => fin(null), ms);
    socket.on('error', () => fin(null));
    socket.on('message', (datos, info) => {
      const puerto = Number(/\[AD\](\d+)\[\/AD\]/.exec(datos.toString())?.[1]);
      if (!puerto) return;
      // Con MC_HOST local solo valen las partidas de este PC; si no, las del host indicado.
      const valida = esLocal(CONFIG.mcHost) ? propias.has(info.address) : info.address === CONFIG.mcHost;
      if (valida) fin(puerto);
    });
    socket.bind(4445, () => {
      try {
        socket.addMembership('224.0.2.60');
      } catch {
        fin(null);
      }
    });
  });
}

/** Plan B (solo en este PC): pregunta a Windows en qué puerto escucha Minecraft. */
function puertoDeJava() {
  if (process.platform !== 'win32' || !esLocal(CONFIG.mcHost)) return Promise.resolve(null);
  const orden = "(Get-NetTCPConnection -State Listen | Where-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName -match '^javaw?$' }).LocalPort";
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-Command', orden], { timeout: 8_000 }, (err, salida) => {
      const puertos = String(salida || '').split(/\s+/).map(Number).filter((n) => n > 0);
      resolve(err || puertos.length === 0 ? null : puertos[0]);
    });
  });
}

async function elegirPuerto() {
  if (CONFIG.mcPuertoForzado) return CONFIG.mcPuertoForzado;
  if (SERVIDOR) return SERVIDOR.puerto || 25565; // con 25565 y un nombre, se consulta también el registro SRV
  const anunciado = await escucharAnuncioLAN();
  if (anunciado) {
    console.log(`[Minecraft] Partida LAN detectada en el puerto ${anunciado}.`);
    return anunciado;
  }
  const deJava = await puertoDeJava();
  if (deJava) {
    console.log(`[Minecraft] Minecraft escucha en el puerto ${deJava}.`);
    return deJava;
  }
  console.log(`[Minecraft] No detecté ninguna partida LAN; pruebo el puerto de .env (${CONFIG.mcPuerto}).`);
  return CONFIG.mcPuerto;
}

/**
 * Mundos con Fabric: si un mod registra contenido propio (p. ej. CreativeCore, que pide AmbientSounds),
 * Fabric API expulsa a los clientes vanilla con "This server requires Fabric Loader and Fabric API".
 * Luna se presenta como cliente capaz de sincronizar registros: anuncia el canal de Fabric y confirma la
 * sincronización. Los ids vanilla no cambian (lo modded va al final), así que mineflayer sigue funcionando.
 * Si el mod añade bloques, ítems o mobs, Luna entra pero no los reconocerá: se avisa en consola.
 */
const CANAL_SYNC_FABRIC = 'fabric:registry/sync';
const CANAL_SYNC_FABRIC_FIN = 'fabric:registry/sync/complete';

function leerSyncFabric(buf) {
  let i = 0;
  const varint = () => {
    let valor = 0, desplazamiento = 0, byte;
    do {
      byte = buf[i++];
      valor |= (byte & 0x7f) << desplazamiento;
      desplazamiento += 7;
    } while (byte & 0x80);
    return valor;
  };
  const texto = () => {
    const largo = varint();
    const t = buf.toString('utf8', i, i + largo);
    i += largo;
    return t;
  };
  const espacio = (t) => t || 'minecraft';
  const registros = {}; // registro -> espacios de nombres no vanilla que trae
  for (let a = varint(); a > 0; a--) {
    const espacioRegistro = espacio(texto());
    for (let b = varint(); b > 0; b--) {
      const registro = `${espacioRegistro}:${texto()}`;
      i++; // atributos
      const ajenos = new Set();
      for (let c = varint(); c > 0; c--) {
        const espacioId = espacio(texto());
        for (let d = varint(); d > 0; d--) {
          varint(); // salto de id
          for (let e = varint(); e > 0; e--) texto();
        }
        if (espacioId !== 'minecraft') ajenos.add(espacioId);
      }
      registros[registro] = [...ajenos];
    }
  }
  return registros;
}

function compatibilidadFabric(cliente) {
  cliente.on('custom_payload', (paquete) => {
    if (cliente.state !== 'configuration') return;
    if (paquete.channel === 'minecraft:register') {
      // El servidor anuncia sus canales: respondemos con los nuestros antes de su "ping".
      cliente.write('custom_payload', {
        channel: 'minecraft:register',
        data: Buffer.from([CANAL_SYNC_FABRIC].join('\0'), 'utf8')
      });
    } else if (paquete.channel === CANAL_SYNC_FABRIC) {
      cliente.write('custom_payload', { channel: CANAL_SYNC_FABRIC_FIN, data: Buffer.alloc(0) });
      try {
        const registros = leerSyncFabric(paquete.data);
        const mods = [...new Set(Object.values(registros).flat())];
        console.log(`[Minecraft] Mundo con mods de Fabric (${mods.join(', ') || 'sin nombre'}): sincronización aceptada.`);
        const delicados = ['minecraft:block', 'minecraft:item', 'minecraft:entity_type']
          .filter((r) => registros[r]?.length);
        if (delicados.length) {
          console.warn(`[Minecraft] Ojo: hay mods que añaden ${delicados.map((r) => r.split(':')[1]).join(', ')}. ` +
            `${NOMBRE} no los reconocerá y podría fallar con ellos.`);
        }
      } catch (error) {
        console.log(`[Minecraft] Mundo con mods de Fabric: sincronización aceptada (${error.message}).`);
      }
    }
  });
}

let sinReintentos = false;
const chatAtendido = new Map(); // "nick|mensaje" -> hora: el mismo mensaje puede llegar por dos eventos

/** Solo su dueño le da órdenes: en un servidor, el resto de jugadores no la controla. */
function puedeMandar(usuario) {
  return String(usuario || '').toLowerCase() === CONFIG.jugador.toLowerCase();
}

function atenderChat(usuario, mensaje, privado = false) {
  if (!usuario || usuario === bot.username || !puedeMandar(usuario)) return;
  if (/\]$/.test(mensaje) && !mensaje.includes('[')) return; // "[Luis: Teleported Luna to Luis]": lo dice un comando, no él
  const clave = `${usuario.toLowerCase()}|${mensaje}`;
  const ahora = Date.now();
  if (ahora - (chatAtendido.get(clave) || 0) < 3_000) return;
  chatAtendido.set(clave, ahora);
  if (chatAtendido.size > 50) chatAtendido.delete(chatAtendido.keys().next().value);
  const nombres = [NOMBRE, CONFIG.nombreBot, bot.username].map((n) => normalizar(n));
  const laNombra = nombres.some((n) => new RegExp(`\\b${n.replace(/[^a-z0-9_]/g, '')}\\b`).test(normalizar(mensaje)));
  if (privado || mensaje.startsWith('!') || laNombra) procesarOrden(mensaje.replace(/^!\s*/, ''));
}

/** Explica en palabras simples por qué un servidor no la deja entrar. Devuelve true si no vale la pena reintentar. */
function explicarExpulsion(motivo) {
  const texto = typeof motivo === 'string' ? motivo : JSON.stringify(motivo);
  const casos = [
    [/verify username|authentication|premium|not authenticated|invalid session/i, `Este servidor es premium: en el panel elige "Cuenta Microsoft" para ${NOMBRE}.`, true],
    [/whitelist|white-listed|not on the list|lista blanca/i, `${NOMBRE} no está en la whitelist: pide al dueño del servidor que ${g('la', 'lo')} agregue.`, true],
    [/banned|baneado|ban(ned)? from/i, `${NOMBRE} está ${g('baneada', 'baneado')} en este servidor.`, true],
    [/outdated|incompatible|version|versi[oó]n/i, 'La versión no coincide: elige la versión del servidor en el panel o déjala en automática.', true],
    [/Fabric|Forge|NeoForge|mods? (are )?required|requires .* installed/i, `El servidor exige mods que ${NOMBRE} no puede tener.`, true],
    [/spam/i, 'El servidor la echó por escribir muy rápido.', false],
    [/full|lleno/i, 'El servidor está lleno.', false]
  ];
  const caso = casos.find(([patron]) => patron.test(texto));
  if (caso) console.log(`[Minecraft] ${caso[1]}`);
  return Boolean(caso?.[2]);
}

/**
 * Desde la 1.21.6 "correr" y "planear" tienen otros números, y mineflayer sigue mandando los antiguos: el servidor
 * entendía otra cosa al correr y expulsaba al abrir los élitros. Se mandan por su nombre, que sirve en todas.
 */
function corregirAcciones(b) {
  const original = b._client.write.bind(b._client);
  let nombres = null;
  b._client.write = (paquete, datos) => {
    if (paquete === 'entity_action' && typeof datos?.actionId === 'number') {
      nombres ??= Object.values(b.registry?.protocol?.play?.toServer?.types?.packet_entity_action?.[1]?.find((x) => x.name === 'actionId')?.type?.[1]?.mappings || {});
      const nombre = { 3: 'start_sprinting', 4: 'stop_sprinting', 8: nombres.find((n) => /fall_flying|elytra/.test(n)) }[datos.actionId];
      if (nombre && nombres.includes(nombre)) return original(paquete, { ...datos, actionId: nombre });
    }
    return original(paquete, datos);
  };
}

/**
 * Dos manías del pathfinder que la dejaban cavando sin avanzar:
 *  - Mientras piensa ya ejecuta el borrador de la ruta: picaba aquí, ponía un bloque allá y volvía a empezar. Con un
 *    borrador solo camina; pica y coloca cuando la ruta está decidida.
 *  - Cualquier cambio de bloque cercano le borra el plan y corta el picado: también el bloque que ella misma acaba de
 *    picar (ya contaba con eso) o la hierba que se vuelve tierra.
 */
function afinarPathfinder() {
  bot.prependListener('path_update', (r) => {
    if (r.status !== 'partial') return;
    const hasta = r.path.findIndex((n) => n.toBreak?.length || n.toPlace?.length);
    if (hasta < 0) return;
    r.path = r.path.slice(0, hasta);
    // Nunca vacía: goto() entiende "ruta vacía" como "ya llegó". Un paso en el sitio donde está = esperar pensando.
    if (!hasta) r.path.push(Object.assign(bot.entity.position.clone(), { toBreak: [], toPlace: [] }));
  });
  let picando = null; // bloque que está quitando la propia ruta
  const cavar = bot.dig.bind(bot);
  bot.dig = async (bloque, ...resto) => {
    const mia = bot.pathfinder.isMining() ? bloque?.position?.clone() : null;
    if (mia) picando = mia;
    try {
      return await cavar(bloque, ...resto);
    } finally {
      if (mia) setTimeout(() => { if (picando === mia) picando = null; }, 250);
    }
  };
  const original = bot.listeners('blockUpdate').find((f) => /isPositionNearPath/.test(String(f)));
  if (!original) return;
  bot.removeListener('blockUpdate', original);
  bot.on('blockUpdate', (antes, ahora) => {
    if (!antes || !ahora) return;
    // Solo a mitad de un camino largo. Con el último bloque, o si la meta es mirar un bloque, hay que volver a comprobar si ya llegó.
    const sigueCamino = ruta.length > 1 && !(bot.pathfinder.goal instanceof goals.GoalLookAtBlock);
    if (sigueCamino && picando && ahora.boundingBox === 'empty' && ahora.position.equals(picando) && !/water|lava/.test(ahora.name)) return;
    const igualDeSolido = antes.boundingBox === 'block' && ahora.boundingBox === 'block' && String(antes.shapes) === String(ahora.shapes);
    if (igualDeSolido) return;
    original(antes, ahora);
  });
}

/**
 * findBlocks de mineflayer crea un objeto por cada bloque que mira, y se llama a cada rato (menas, agua, portales, cofres...).
 * Para buscar por id basta con comparar números. Va de las secciones cercanas a las lejanas y para cuando ya no puede haber
 * nada más cerca. Las búsquedas con función o con datos extra siguen por el camino de siempre.
 */
function acelerarBusquedas() {
  const original = bot.findBlocks;
  const estadosDe = new Map(); // id de bloque -> sus estados
  const estados = (id) => {
    if (!estadosDe.has(id)) {
      const b = bot.registry.blocks[id];
      estadosDe.set(id, b ? Array.from({ length: b.maxStateId - b.minStateId + 1 }, (_, i) => b.minStateId + i) : []);
    }
    return estadosDe.get(id);
  };
  const hueco = (c, desde) => Math.max(desde - c, c - (desde + 15), 0); // distancia en un eje hasta una sección

  bot.findBlocks = (opciones) => {
    const { matching, useExtraInfo, maxDistance = 16, count = 1 } = opciones;
    if (useExtraInfo || ![].concat(matching).every(Number.isInteger)) return original(opciones);
    const buscados = new Set([].concat(matching).flatMap(estados));
    if (!buscados.size) return [];
    const centro = (opciones.point || bot.entity.position).floored();
    const minY = bot.game.minY ?? 0;
    const tope = maxDistance ** 2;

    const secciones = [];
    for (let cx = (centro.x - maxDistance) >> 4; cx <= (centro.x + maxDistance) >> 4; cx++) {
      for (let cz = (centro.z - maxDistance) >> 4; cz <= (centro.z + maxDistance) >> 4; cz++) {
        const columna = bot.world.getColumn(cx, cz);
        if (!columna) continue;
        const plano = hueco(centro.x, cx * 16) ** 2 + hueco(centro.z, cz * 16) ** 2;
        columna.sections.forEach((seccion, i) => {
          const y = minY + i * 16;
          const d2 = plano + hueco(centro.y, y) ** 2;
          if (!seccion || d2 > tope) return;
          const paleta = seccion.palette ?? (seccion.data?.value === undefined ? null : [seccion.data.value]); // toda de un solo bloque
          if (paleta && !paleta.some((estado) => buscados.has(estado))) return;
          secciones.push({ columna, x: cx * 16, y, z: cz * 16, d2 });
        });
      }
    }
    secciones.sort((a, b) => a.d2 - b.d2);

    let hallados = [];
    const p = { x: 0, y: 0, z: 0 };
    for (const s of secciones) {
      if (hallados.length >= count) {
        hallados.sort((a, b) => a.d2 - b.d2);
        hallados.length = count;
        if (hallados[count - 1].d2 <= s.d2) break;
      }
      for (p.y = s.y; p.y < s.y + 16; p.y++) {
        for (p.z = 0; p.z < 16; p.z++) {
          for (p.x = 0; p.x < 16; p.x++) {
            const d2 = (s.x + p.x - centro.x) ** 2 + (p.y - centro.y) ** 2 + (s.z + p.z - centro.z) ** 2;
            if (d2 <= tope && buscados.has(s.columna.getBlockStateId(p))) hallados.push({ x: s.x + p.x, y: p.y, z: s.z + p.z, d2 });
          }
        }
      }
    }
    return hallados.sort((a, b) => a.d2 - b.d2).slice(0, count).map((h) => new Vec3(h.x, h.y, h.z));
  };
}

/**
 * En las versiones nuevas prismarine-item devuelve los encantamientos envueltos en un objeto y mineflayer espera una lista:
 * con cualquier pieza encantada, picar fallaba siempre ("enchantments.concat is not a function").
 */
function corregirEncantos() {
  const hechos = new WeakSet();
  const corregir = (item) => {
    const proto = item && Object.getPrototypeOf(item);
    const original = proto && !hechos.has(proto) && Object.getOwnPropertyDescriptor(proto, 'enchants');
    if (!original?.get) return;
    hechos.add(proto);
    Object.defineProperty(proto, 'enchants', { ...original, get() {
      const crudo = original.get.call(this);
      const lista = Array.isArray(crudo) ? crudo : crudo?.enchantments || [];
      return lista.map((x) => ({ name: x.name ?? bot.registry.enchantments?.[x.id]?.name ?? null, lvl: x.lvl ?? x.level ?? 1 }));
    } });
  };
  bot.inventory.items().forEach(corregir);
  bot.inventory.on('updateSlot', (_hueco, _antes, item) => corregir(item));
}

/**
 * Mirar a los ojos a un enderman es provocarlo, y al caminar mira al frente, justo a esa altura. Si hay uno en la mirada,
 * baja la vista. No al apuntar con el arco ni si ya la está atacando.
 */
function provocaEnderman(giro, cabeceo) {
  if (!botListo || bot.usingHeldItem || Math.abs(cabeceo) > 0.6) return false;
  const ojos = bot.entity.position.offset(0, 1.62, 0);
  const hacia = new Vec3(-Math.sin(giro) * Math.cos(cabeceo), Math.sin(cabeceo), -Math.cos(giro) * Math.cos(cabeceo));
  return Object.values(bot.entities).some((e) => {
    if (e.name !== 'enderman' || agresores.has(e.id)) return false;
    const d = e.position.offset(0, 2.55, 0).minus(ojos);
    const lejos = d.norm();
    return lejos < 64 && d.scaled(1 / lejos).dot(hacia) > 1 - 0.3 / Math.max(lejos, 2);
  });
}

function bajarLaVista() {
  const mirar = bot.look.bind(bot);
  // Forzado: girando poco a poco, la mirada pasaría justo por sus ojos.
  bot.look = (giro, cabeceo, forzar) => (provocaEnderman(giro, cabeceo) ? mirar(giro, -0.9, true) : mirar(giro, cabeceo, forzar));
  // Y quieta: puede aparecer uno justo delante.
  bot.on('physicsTick', () => { if (provocaEnderman(bot.entity.yaw, bot.entity.pitch)) mirar(bot.entity.yaw, -0.9, true); });
}

async function conectarMinecraft() {
  const puerto = await elegirPuerto();
  console.log(`[Minecraft] Conectando a ${CONFIG.mcHost}:${puerto}...`);
  bot = mineflayer.createBot({
    host: CONFIG.mcHost,
    port: puerto,
    username: CONFIG.nombreBot,
    version: CONFIG.mcVersion,
    // 8 chunks alrededor: le sobra para buscar (como mucho a 80 bloques) y carga menos mapa en memoria que 'far' (12).
    viewDistance: 'normal',
    ...(CONFIG.mcCuenta === 'microsoft'
      ? {
          auth: 'microsoft',
          // Aquí se guarda la sesión de la cuenta de Luna: solo hay que iniciar sesión la primera vez.
          profilesFolder: path.join(__dirname, 'cuenta_microsoft'),
          onMsaCode: (datos) => {
            console.log(`[Cuenta] Para conectar la cuenta de ${NOMBRE} abre ${datos.verification_uri} y escribe el código ${datos.user_code}`);
            broadcast(`CUENTA:${datos.verification_uri} ${datos.user_code}`);
          }
        }
      : { auth: 'offline' })
  });
  bot.setMaxListeners(40); // cada instinto escucha los ticks: no es una fuga
  compatibilidadFabric(bot._client);
  corregirAcciones(bot);
  for (const plugin of [pathfinder, collectBlock, pluginCombate, armorManager, autoEat]) bot.loadPlugin(plugin);

  bot.once('spawn', () => {
    botListo = true;
    intentosConexion = 0;
    ultimaActividad = Date.now();
    acelerarBusquedas();
    corregirEncantos();
    bajarLaVista();
    afinarPathfinder();
    vigilarColocacion();
    vigilarPasajeros();
    movSeguir = crearMovimientos({ colocaBloques: false });
    movTrabajo = crearMovimientos({ colocaBloques: true });
    bot.pathfinder.thinkTimeout = 8_000;
    // minHealth 0: solo come por hambre (con la barra llena comer falla en bucle).
    bot.autoEat.setOpts({ minHunger: 15, minHealth: 0, returnToLastItem: true, bannedFood: COMIDA_PROHIBIDA });
    bot.autoEat.enableAuto();
    console.log(`[Minecraft] ${NOMBRE} está en el mundo (versión ${bot.version}).`);
    console.log(`[Personalidad] ${nombresPersonalidad()} (intensidad ${personalidad.intensidad}/10)`);
    if (bot.registry.version['<']('1.13')) {
      // Antes de la 1.13 los bloques tenían otros nombres ("log" en vez de "oak_log"): talar, fabricar y casi todo falla.
      console.log(`[Minecraft] Ojo: la ${bot.version} es anterior a la 1.13 y ${NOMBRE} no la soporta. Podrá moverse y charlar, pero no talar ni fabricar.`);
    }
    saludarAlEntrar();
    iniciarInstintos();
  });

  bot.on('path_update', corregirRuta);
  let dimensionAnterior = aventura.dim();
  bot.on('game', () => { // también al morir y reaparecer en otra dimensión
    if (!botListo || aventura.dim() === dimensionAnterior) return;
    dimensionAnterior = aventura.dim();
    setTimeout(() => botListo && !tarea && (movSeguir = crearMovimientos({ colocaBloques: aventura.enPeligro() }), movTrabajo = crearMovimientos({ colocaBloques: true })), 1_500);
  });
  bot.on('path_update', ({ status }) => {
    if (status === 'noPath' || status === 'timeout') setImmediate(() => botListo && escalarHaciaJugador());
  });
  for (const evento of ['path_reset', 'path_stop', 'goal_reached']) bot.on(evento, () => { ruta = []; });
  bot.on('physicsTick', instintoPuertas);
  bot.on('physicsTick', instintoCaida);
  bot.on('physicsTick', brazadas);
  bot.on('physicsTick', dejarseCaer);
  bot.on('physicsTick', reflejoEscudo);
  bot.on('entityHurt', alSerHerida);
  bot._client.on('tracked_waypoint', seguirBarraLocalizadora);
  bot._client.on('game_state_change', (datos) => {
    if ((datos.reason === 4 || datos.reason === 'win_game') && datos.gameMode !== 1) bot._client.write('client_command', bot.supportFeature('respawnIsPayload') ? { payload: 0 } : { actionId: 0 });
  });
  bot.on('entitySwingArm', (e) => {
    if (e === entidadJugador()) ultimoBrazoJugador = Date.now();
  });
  bot.on('entityCrouch', saludoAgachado);
  bot.on('playerCollect', alRecibirRegalo);

  bot.on('death', () => {
    if (!botListo) return;
    if (tarea) tarea.cancelada = true;
    enCombate = false;
    huyendoDe = null;
    escondite = null;
    bot.pvp.forceStop();
    bot.pathfinder.setGoal(null);
    const lleva = bot.inventory.items().length;
    if (rescate && lleva < rescate.llevaba) muerte = rescate.veces < 3 ? rescate : null; // murió yendo por sus cosas: siguen donde estaban, pero no lo intenta sin fin
    else muerte = { pos: bot.entity.position.clone(), hora: Date.now(), llevaba: lleva, dim: aventura.dim() };
    rescate = null;
    if (muerte && !muerte.veces) guardarLugar('muerte', muerte.pos);
    // El mensaje de muerte del servidor (con la causa) llega justo después: se espera un momento.
    setTimeout(() => {
      const causa = causaMuerte;
      causaMuerte = '';
      animo.sentir('tristeza', 0.6, 'te moriste');
      reaccionarEvento(`te mataron a TI, ${NOMBRE}${causa ? ` ("${causa}")` : ''}; ${JUGADOR} sigue vivo. Reapareces lejos y sin tus cosas${encargoActual ? `, y se quedó a medias lo que te pidió ("${encargoActual.slice(0, 60)}")` : ''}. Habla de ti`, 'muerte_propia', { forzar: true });
    }, 700);
  });

  // Lo que anuncia el servidor: muertes (con su causa) y logros. Se reacciona con la personalidad activa.
  bot.on('message', (mensaje) => {
    const clave = mensaje?.translate || '';
    const quien = mensaje?.with?.[0]?.toString?.() || '';
    const esJugador = quien.toLowerCase() === CONFIG.jugador.toLowerCase();
    if (clave.startsWith('death.')) {
      if (quien === bot.username) causaMuerte = mensaje.toString();
      else if (esJugador) {
        animo.sentir('tristeza', 0.35, `${JUGADOR} se murió`);
        reaccionarEvento(`${JUGADOR} se murió ("${mensaje.toString()}"); tú sigues viva. Háblale a él`, 'muerte_jugador', { forzar: true });
      }
    } else if (clave.startsWith('chat.type.advancement') && esJugador) {
      animo.sentir('alegria', 0.35, `${JUGADOR} consiguió un logro`);
      reaccionarEvento(`${JUGADOR} consiguió el logro "${(mensaje.with?.[1]?.toString?.() || '').replace(/[[\]]/g, '')}"`, 'logro');
    }
  });
  // Cuando al jugador le pegan, a veces comenta (no siempre: sería cansino).
  bot.on('entityHurt', (entidad) => {
    if (!botListo || entidad !== entidadJugador() || Math.random() > 0.3) return;
    const monstruo = hostilesCerca(20).find((e) => e.position.distanceTo(entidad.position) < 5);
    reaccionarEvento(`${JUGADOR} recibió un golpe${monstruo ? ` de ${bicho(monstruo.name)}` : ''}`, 'dano_jugador', { conIA: false });
  });
  bot.on('entitySleep', (e) => dormidos.add(e.id));
  bot.on('entityWake', (e) => dormidos.delete(e.id));
  bot.on('chat', (usuario, mensaje) => atenderChat(usuario, mensaje));
  // Por mensaje privado (/msg Luna ...) no hace falta nombrarla.
  bot.on('whisper', (usuario, mensaje) => atenderChat(usuario, mensaje, true));
  // Muchos servidores con plugins cambian el formato del chat ("[VIP] Nick » hola") y mineflayer no lo
  // reconoce como chat: se busca a mano el nick de quien puede mandar.
  bot.on('messagestr', (texto, posicion) => {
    if (posicion === 'game_info') return;
    for (const nombre of [CONFIG.jugador]) {
      const escapado = nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`(?:^|[\\s\\]>)|])<?${escapado}>?\\s*(?::|»|>|›|->|\\|)\\s*(.+)$`, 'i').exec(texto);
      if (m && !texto.startsWith(bot.username)) return atenderChat(nombre, m[1].trim());
    }
  });

  bot.on('kicked', (motivo) => {
    console.log('[Minecraft] Expulsada:', typeof motivo === 'string' ? motivo : JSON.stringify(motivo));
    // En un servidor ajeno, insistir tras un baneo o una whitelist solo empeora las cosas.
    if (explicarExpulsion(motivo) && SERVIDOR) sinReintentos = true;
  });
  bot.on('error', (err) => {
    console.log('[Minecraft]', err.code === 'ECONNREFUSED' ? 'No hay ningún mundo abierto en ese puerto (¿está abierto en LAN?).' : err.message || err.code);
  });

  bot.once('end', () => {
    botListo = false;
    if (tarea) tarea.cancelada = true;
    enCombate = false;
    nadando = false;
    enAguaDesde = 0;
    buscandoOrilla = false;
    ruta = [];
    puertasUsadas.clear();
    huyendoDe = null;
    escondite = null;
    escondiendose = false;
    cubriendose = false;
    andamios = null;
    agresores.clear();
    ignorados.clear();
    temporizadores.forEach(clearInterval);
    temporizadores = [];
    actualizarEmocion();
    if (cerrando) return;
    if (sinReintentos) {
      console.log(`[Minecraft] No vuelvo a intentarlo hasta que cambies la configuración y ${g('la', 'lo')} reinicies.`);
      return;
    }
    const espera = Math.min(5_000 * 2 ** intentosConexion++, 60_000);
    console.log(`[Minecraft] Desconectada. Reintento en ${espera / 1000} s` +
      (SERVIDOR ? ` (${CONFIG.mcHost}).` : ' (buscaré de nuevo la partida LAN).'));
    setTimeout(() => conectarMinecraft().catch((err) => console.error('[Minecraft]', err.message)), espera);
  });
}

// ============================================================================
// 10. ARRANQUE Y CIERRE
// ============================================================================
function validarConfig() {
  if (!CONFIG.jugador) {
    console.error('Falta MC_JUGADOR (tu nick exacto) en el archivo .env');
    process.exit(1);
  }
  if (!CONFIG.geminiKey) console.warn('[Config] Sin GEMINI_API_KEY: las acciones complejas dependerán de Groq.');
  if (!CONFIG.groqKey) console.warn('[Config] Sin GROQ_API_KEY: la conversación gastará la cuota de Gemini.');
}

async function cerrar() {
  if (cerrando) process.exit(0);
  cerrando = true;
  console.log('\n[Luna] Guardando memoria y saliendo...');
  await conLimite(resumirSesion(true), 8_000).catch(() => {});
  guardarMemoria();
  try { db?.close(); } catch {}
  db = null; // cerrada: lo que intente guardar después (al salir del mundo) ya no debe tocarla
  if (botListo) {
    const fin = once(bot, 'end');
    bot.quit();
    await Promise.race([fin, dormir(1_500)]);
  }
  process.exit(0);
}

process.on('SIGINT', cerrar);
// El panel de control pide un cierre ordenado (con resumen de la sesión) escribiendo "salir".
if (!process.stdin.isTTY) {
  require('node:readline').createInterface({ input: process.stdin }).on('line', (linea) => {
    if (linea.trim() === 'salir') cerrar();
  });
}
process.on('SIGTERM', cerrar);
// Un fallo aislado de un plugin no debe tumbar un directo de 4 horas.
process.on('unhandledRejection', (err) => console.error('[Promesa]', err?.message || err));

validarConfig();
cargarMemoria();
iniciarServidor();
conectarMinecraft().catch((err) => console.error('[Minecraft]', err.message));

'use strict';

/**
 * Entiende en local (sin IA, sin internet, en menos de un milisegundo) lo que más se le pide jugando:
 * "sígueme, no te quedes", "busca una flor y conviértela en tinte", "hazme un pico y una espada de madera"...
 *
 * Solo texto: no sabe nada de Mineflayer. Si algo no lo entiende ENTERO devuelve null y decide la IA:
 * es mejor preguntar que hacer otra cosa.
 */

const normalizar = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

// ============================================================================ Nombres de las cosas
const COLORES = { blanco: 'white', naranja: 'orange', magenta: 'magenta', celeste: 'light_blue', amarillo: 'yellow', lima: 'lime', rosado: 'pink',
  rosa: 'pink', gris: 'gray', cian: 'cyan', turquesa: 'cyan', morado: 'purple', violeta: 'purple', azul: 'blue', marron: 'brown', cafe: 'brown', verde: 'green',
  rojo: 'red', negro: 'black' };
const MADERAS = { roble: 'oak', abedul: 'birch', abeto: 'spruce', pino: 'spruce', jungla: 'jungle', acacia: 'acacia', 'roble oscuro': 'dark_oak', cerezo: 'cherry', mangle: 'mangrove' };
const MATERIALES = { madera: 'wooden', piedra: 'stone', hierro: 'iron', oro: 'golden', diamante: 'diamond', netherita: 'netherite', cobre: 'copper' };
const HERRAMIENTAS = { pico: 'pickaxe', espada: 'sword', hacha: 'axe', pala: 'shovel', azada: 'hoe' };
const ARMADURA = { casco: 'helmet', peto: 'chestplate', pechera: 'chestplate', pantalon: 'leggings', greba: 'leggings', bota: 'boots' };
// Cosas que existen en cada madera: "puerta" (la que salga) o "puerta de abedul".
const DE_MADERA = { tronco: 'log', madera: 'log', lena: 'log', tablon: 'planks', tabla: 'planks', puerta: 'door', valla: 'fence', cerca: 'fence', losa: 'slab', escalon: 'stairs',
  trampilla: 'trapdoor', cartel: 'sign', letrero: 'sign', barco: 'boat', bote: 'boat', balsa: 'boat', boton: 'button', brote: 'sapling' };
// Cosas que existen en cada color.
const DE_COLOR = { lana: 'wool', cama: 'bed', tinte: 'dye', tinta: 'dye', colorante: 'dye', alfombra: 'carpet', vela: 'candle', concreto: 'concrete', flor: 'flower' };

const FLOR_A_TINTE = {
  dandelion: 'yellow', poppy: 'red', blue_orchid: 'light_blue', allium: 'magenta', azure_bluet: 'light_gray', red_tulip: 'red', orange_tulip: 'orange',
  white_tulip: 'light_gray', pink_tulip: 'pink', oxeye_daisy: 'light_gray', cornflower: 'blue', lily_of_the_valley: 'white', sunflower: 'yellow', lilac: 'magenta',
  rose_bush: 'red', peony: 'pink', pink_petals: 'pink', wildflowers: 'yellow', cactus_flower: 'pink', open_eyeblossom: 'orange', closed_eyeblossom: 'gray',
  golden_dandelion: 'yellow'
};
const FLORES = Object.keys(FLOR_A_TINTE);

// Español -> ID. Los plurales se entienden solos. El primer nombre de cada ID es el que ella usa al hablar.
const NATURALES = {
  piedra: 'stone', roca: 'stone', 'adoquín': 'cobblestone', tierra: 'dirt', arena: 'sand', grava: 'gravel', arcilla: 'clay_ball', obsidiana: 'obsidian', 'carbón': 'coal', hierro: 'iron_ore', oro: 'gold_ore',
  cobre: 'copper_ore', diamante: 'diamond', redstone: 'redstone', lapislazuli: 'lapis_lazuli', lapis: 'lapis_lazuli', esmeralda: 'emerald', cactus: 'cactus', cacto: 'cactus',
  'caña de azúcar': 'sugar_cane', cana: 'sugar_cane', calabaza: 'pumpkin', 'sandía': 'melon', heno: 'hay_block', 'paca de heno': 'hay_block', bambu: 'bamboo', hongo: 'mushroom', champinon: 'mushroom', seta: 'mushroom',
  'diente de leon': 'dandelion', amapola: 'poppy', 'orquidea azul': 'blue_orchid', orquidea: 'blue_orchid', alium: 'allium', 'tulipan rojo': 'red_tulip', 'tulipan naranja': 'orange_tulip',
  'tulipan blanco': 'white_tulip', 'tulipan rosado': 'pink_tulip', tulipan: 'tulip', margarita: 'oxeye_daisy', aciano: 'cornflower', 'lirio de los valles': 'lily_of_the_valley', lirio: 'lily_of_the_valley',
  andesita: 'andesite', diorita: 'diorite', granito: 'granite', 'mineral de hierro': 'iron_ore', girasol: 'sunflower', lila: 'lilac', rosal: 'rose_bush', rosa: 'rose_bush', peonia: 'peony', 'petalos rosados': 'pink_petals'
};
const OBJETOS = {
  'mesa de crafteo': 'crafting_table', mesa: 'crafting_table', cofre: 'chest', baul: 'chest', horno: 'furnace', ahumador: 'smoker', 'alto horno': 'blast_furnace', antorcha: 'torch', palo: 'stick', palito: 'stick',
  escalera: 'ladder', 'escalera de mano': 'ladder', cubo: 'bucket', balde: 'bucket', cubeta: 'bucket', tijeras: 'shears', escudo: 'shield', arco: 'bow', ballesta: 'crossbow', flecha: 'arrow',
  'cana de pescar': 'fishing_rod', mechero: 'flint_and_steel', encendedor: 'flint_and_steel', pedernal: 'flint', brujula: 'compass', reloj: 'clock', mapa: 'map', libro: 'book', papel: 'paper', estanteria: 'bookshelf',
  libreria: 'bookshelf', linterna: 'lantern', farol: 'lantern', marco: 'item_frame', cuadro: 'painting', maceta: 'flower_pot', barril: 'barrel', yunque: 'anvil', vagoneta: 'minecart', riel: 'rail', tnt: 'tnt',
  dinamita: 'tnt', piston: 'piston', tolva: 'hopper', palanca: 'lever', fogata: 'campfire', compostador: 'composter', pan: 'bread', galleta: 'cookie', pastel: 'cake', torta: 'cake', manzana: 'apple', 'manzana dorada': 'golden_apple', 'manzana de oro': 'golden_apple',
  azucar: 'sugar', tazon: 'bowl', vidrio: 'glass', cristal: 'glass', 'panel de vidrio': 'glass_pane', 'lingote de hierro': 'iron_ingot', 'lingote de oro': 'gold_ingot', 'lingote de cobre': 'copper_ingot',
  'pepita de hierro': 'iron_nugget', 'bloque de hierro': 'iron_block', 'carbón vegetal': 'charcoal', cuero: 'leather', pluma: 'feather', hilo: 'string', cuerda: 'string', hueso: 'bone', 'polvo de hueso': 'bone_meal',
  'hierro crudo': 'raw_iron', 'oro crudo': 'raw_gold', 'cobre crudo': 'raw_copper', carne: 'beef', 'carne cruda': 'beef', chuleta: 'porkchop', pollo: 'chicken', 'pollo crudo': 'chicken', cordero: 'mutton', trigo: 'wheat', semilla: 'wheat_seeds', 'semilla de trigo': 'wheat_seeds', zanahoria: 'carrot', papa: 'potato', patata: 'potato', huevo: 'egg',
  'bolsa de tinta': 'ink_sac', 'saco de tinta': 'ink_sac', 'tinta de calamar': 'ink_sac'
};
const SOLO_DAR = new Set(['wheat', 'wheat_seeds', 'carrot', 'potato', 'egg', 'apple', 'sapling']); // no los sabe conseguir picando ni fabricando
const NATURAL = new Set([...Object.values(NATURALES), ...FLORES, 'log', 'flower']);
const esNatural = (id) => NATURAL.has(id) || /^flower_|_log$/.test(id);
const A_GRANEL = new Set(['log', 'stone', 'cobblestone', 'dirt', 'sand', 'gravel', 'coal', 'iron_ore', 'gold_ore', 'copper_ore', 'clay_ball', 'planks', 'stick', 'torch', 'arrow']);

const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'un', 'una']);
/** "troncos" -> "tronc", "cofres" -> "cofr", "roja" -> "roj": singular, plural, masculino y femenino quedan igual. */
const raiz = (p) => (p.length <= 3 ? p : p.replace(/(?:es|[aeo]s|s|[aeo])$/, ''));
const claveDe = (texto) => normalizar(texto).split(/\s+/).filter((p) => p && !VACIAS.has(p)).map(raiz).join(' ');
const indexar = (tabla) => new Map(Object.entries(tabla).map(([es, id]) => [claveDe(es), id]));
const I = { fijos: indexar({ ...NATURALES, ...OBJETOS }), colores: indexar(COLORES), maderas: indexar(MADERAS), materiales: indexar(MATERIALES), herramientas: indexar(HERRAMIENTAS),
  armadura: indexar(ARMADURA), deMadera: indexar(DE_MADERA), deColor: indexar(DE_COLOR) };
// "cana" y "cano", "pala" y "palo", "tabla"... comparten raíz: estos se miran por la palabra exacta.
const EXACTOS = { palo: 'stick', palos: 'stick', pala: 'shovel', palas: 'shovel', rosa: 'rose_bush', rosas: 'rose_bush', lila: 'lilac', lilas: 'lilac', lima: null, cerca: null, cerdo: null };

/** ID de Minecraft (o grupo: log, planks, flower, dye, pickaxe...) de algo dicho en español. null = no lo conoce. */
function objeto(texto) {
  const limpio = normalizar(texto).replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ')
    .replace(/^(mesas?)( de)? (craft\w*|trabajo|carpintero|crafeo|crafte\w*)$/, 'mesa')
    .replace(/\b(bonit|nuev|buen|lind|grande|pequen|cualquier)[oae]?s?\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!limpio) return null;
  if (limpio in EXACTOS) return EXACTOS[limpio];
  if (/^tint[ae]s? de calamar$/.test(limpio)) return 'ink_sac';
  const clave = claveDe(limpio);
  const piezas = clave.split(' ');
  const primera = limpio.split(' ')[0];
  const resto = piezas.slice(1).join(' ');
  if (I.fijos.has(clave) && !(piezas.length === 1 && /^pal[ao]s?$/.test(limpio))) return I.fijos.get(clave);
  const herramienta = /^palas?$/.test(primera) ? 'shovel' : /^palos?$/.test(primera) ? null : I.herramientas.get(piezas[0]);
  if (herramienta) return !resto ? herramienta : I.materiales.has(resto) ? `${I.materiales.get(resto)}_${herramienta}` : null;
  if (I.armadura.has(piezas[0])) {
    const pieza = I.armadura.get(piezas[0]);
    if (!resto) return pieza;
    if (resto === raiz('cuero')) return `leather_${pieza}`;
    return I.materiales.has(resto) && !/wooden|stone/.test(I.materiales.get(resto)) ? `${I.materiales.get(resto)}_${pieza}` : null;
  }
  if (I.deMadera.has(piezas[0])) {
    const tipo = I.deMadera.get(piezas[0]);
    if (!resto || resto === raiz('madera')) return tipo;
    if (I.maderas.has(resto)) return `${I.maderas.get(resto)}_${tipo}`;
    return null;
  }
  if (I.deColor.has(piezas[0])) {
    const tipo = I.deColor.get(piezas[0]);
    if (!resto) return tipo;
    const color = resto === `${raiz('gris')} clar` ? 'light_gray' : I.colores.get(resto.replace(/^color /, ''));
    if (!color) return null;
    return tipo === 'flower' ? `flower_${color}` : `${color}_${tipo}`;
  }
  return null;
}

// Lo contrario: ID -> español, para que nunca diga "No llevo flower" ni "Gracias por peony".
const A_ESPANOL = new Map([['flower', 'flor'], ['dye', 'tinte'], ['wool', 'lana'], ['tulip', 'tulipán'], ['ink_sac', 'saco de tinta'], ['lapis_lazuli', 'lapislázuli'], ['peony', 'peonía'], ['lily_of_the_valley', 'lirio de los valles'],
  ['mushroom', 'hongo'], ['brown_mushroom', 'hongo marrón'], ['red_mushroom', 'hongo rojo'], ['sugar', 'azúcar'], ['blue_orchid', 'orquídea azul'], ['azure_bluet', 'flor blanquita'], ['dandelion', 'diente de león'],
  ['wildflowers', 'flores silvestres'], ['pink_petals', 'pétalos rosados'], ['fishing_rod', 'caña de pescar'], ['compass', 'brújula'], ['bamboo', 'bambú'], ['emerald', 'esmeralda'],
  ['red_tulip', 'tulipán rojo'], ['orange_tulip', 'tulipán naranja'], ['white_tulip', 'tulipán blanco'], ['pink_tulip', 'tulipán rosado']]);
for (const [es, id] of Object.entries({ ...NATURALES, ...OBJETOS })) if (!A_ESPANOL.has(id)) A_ESPANOL.set(id, es);
const inverso = (tabla) => Object.fromEntries(Object.entries(tabla).reverse().map(([es, id]) => [id, es]));
const COLOR_ES = { ...inverso(COLORES), pink: 'rosado', cyan: 'cian', light_gray: 'gris claro', brown: 'marrón' };
const MADERA_ES = { ...inverso(MADERAS), spruce: 'abeto' };
const COSA_COLOR = { wool: 'lana', bed: 'cama', dye: 'tinte', carpet: 'alfombra', candle: 'vela', concrete: 'concreto', flower: 'flor' };
const COSA_MADERA = { door: 'puerta', fence: 'valla', slab: 'losa', stairs: 'escalones', trapdoor: 'trampilla', sign: 'cartel', button: 'botón', sapling: 'brote' };
const COSA_ARMADURA = { helmet: 'casco', chestplate: 'peto', leggings: 'pantalones', boots: 'botas' };
const HERRAMIENTA_ES = inverso(HERRAMIENTAS);
const FEMENINAS = /^(flor|lana|cama|alfombra|vela|puerta|valla|losa|trampilla|amapola|margarita|peonía|lila|orquídea|escalera|estantería|brújula|linterna|antorcha|galleta|calabaza|sandía|manzana|maceta|palanca|tolva|fogata|flecha|caña|ballesta|vagoneta|espada|hacha|pala|azada|mesa|pluma|esmeralda)$/;
const SIN_ARTICULO = /^(piedra|tierra|arena|grava|arcilla|obsidiana|carbón|hierro|oro|cobre|redstone|lapislázuli|bambú|heno|cuero|hilo|azúcar|papel|vidrio|trigo|carne|flores|pétalos|escalones|pantalones|botas|tijeras|adoquín|tnt)$/;

function nombreEs(id) {
  if (A_ESPANOL.has(id)) return A_ESPANOL.get(id);
  if (HERRAMIENTA_ES[id]) return HERRAMIENTA_ES[id];
  if (COSA_ARMADURA[id]) return COSA_ARMADURA[id];
  if (COSA_MADERA[id]) return COSA_MADERA[id];
  const m = /^(flower)_(.+)$/.exec(id) || /^(.+)_([a-z]+)$/.exec(id);
  if (!m) return null;
  const [cosa, adjetivo] = m[1] === 'flower' ? [m[1], m[2]] : [m[2], m[1]];
  if (COSA_COLOR[cosa] && COLOR_ES[adjetivo]) {
    const es = COSA_COLOR[cosa];
    return `${es} ${FEMENINAS.test(es) ? COLOR_ES[adjetivo].replace(/o$/, 'a') : COLOR_ES[adjetivo]}`;
  }
  if (COSA_MADERA[cosa] && MADERA_ES[adjetivo]) return `${COSA_MADERA[cosa]} de ${MADERA_ES[adjetivo]}`;
  const material = { leather: 'cuero', iron: 'hierro', golden: 'oro', diamond: 'diamante', chainmail: 'malla', netherite: 'netherita', copper: 'cobre' }[adjetivo];
  return COSA_ARMADURA[cosa] && material ? `${COSA_ARMADURA[cosa]} de ${material}` : null;
}

/** "flor" -> "una flor", "tinte rojo" -> "un tinte rojo", "piedra" -> "piedra". */
function conArticulo(texto) {
  const primera = texto.split(' ')[0];
  if (SIN_ARTICULO.test(primera) || /s$/.test(primera)) return texto;
  return `${FEMENINAS.test(primera) ? 'una' : 'un'} ${texto}`;
}

/** La IA a veces suelta el ID en inglés al hablar: "te traigo una sunflower" -> "te traigo un girasol". */
const EN_INGLES = new RegExp(`\\b(?:(una?|el|la) )?(${FLORES.join('|')}|[a-z]+_[a-z_]+)\\b`, 'g');
function sinIngles(texto) {
  return String(texto || '').replace(EN_INGLES, (todo, articulo, id) => {
    const es = nombreEs(id);
    if (!es) return todo;
    if (!articulo) return es;
    const conUno = conArticulo(es);
    return /^una?$/.test(articulo) ? conUno : conUno === es ? es : `${conUno.startsWith('una ') ? 'la' : 'el'} ${es}`;
  });
}

/** Plural de un nombre compuesto: "diente de león" -> "dientes de león", "tinte rojo" -> "tintes rojos". */
function plural(texto) {
  const uno = (p) => (/[aeiouáéó]$/.test(p) ? `${p}s` : /s$/.test(p) ? p : `${p.replace(/án$/, 'an').replace(/ón$/, 'on').replace(/z$/, 'c')}es`);
  const [cosa, ...resto] = texto.split(' de ');
  return [cosa.split(' ').map((p) => (p === 'claro' ? p : uno(p))).join(' '), ...resto].join(' de ');
}

// ============================================================================ Cantidades
const NUMEROS = { dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, veinte: 20, treinta: 30 };

/** "unas tres flores" -> { id: 'flower', n: 3 }. n = null si no dijo cuántas. */
function cosa(texto) {
  let t = ` ${texto} `.replace(/\s+/g, ' ').trimStart();
  let n = null;
  const quitar = (patron, valor) => {
    const m = patron.exec(t);
    if (!m) return false;
    if (valor !== undefined) n = typeof valor === 'function' ? valor(m) : valor;
    t = t.slice(m[0].length);
    return true;
  };
  for (let i = 0; i < 6; i++) {
    const algo = quitar(/^(?:un )?(?:stack|estac|estak) (?:de )?/, 64) || quitar(/^medio (?:stack|estac|estak) (?:de )?/, 32) || quitar(/^(?:un )?par de /, 2) || quitar(/^(?:una )?docena de /, 12) ||
      quitar(/^(?:unos |unas |como )?(\d{1,2}) (?:de |mas (?:de )?)?(?:(?:bloques?|pedazos?|trozos?|unidades) de )?/, (m) => Number(m[1])) ||
      quitar(/^(?:un poco|algo|un poquito|mas|bastante) (?:mas )?(?:de )?/, n ?? 5) || quitar(/^(?:algun[oa]s|unos|unas|vari[oa]s|much[oa]s) (?:cuant[oa]s )?/, n ?? 3) ||
      quitar(/^tod[oa]s? (?:(?:es[ea]|est[ea]|l[oa]|el)s? )?/, 'todo') || quitar(/^(?:un|una|uno|algun|alguna|otr[oa]) (?:de (?:tus|esas|esos|las|los) )?/, n ?? 1) || quitar(/^otr[oa]s /, n ?? 3) ||
      quitar(/^(?:est|es|aquell)[oa]s /, n ?? 'todo') || quitar(/^(?:el|la|los|las|mi|mis|tu|tus|este|esta|ese|esa|aquel|aquella|bloques? de) /);
    if (!algo) break;
  }
  const id = objeto(t.trim());
  return id ? { id, n } : null;
}

/** "un pico y una espada de madera" -> los dos de madera. null si algo de la lista no lo conoce. */
function lista(texto) {
  const partes = texto.split(/\s*,\s*|\s+(?:y|e|con)\s+/).map((p) => p.trim()).filter(Boolean);
  const material = / de (madera|piedra|hierro|oro|diamante|netherita)$/.exec(partes.at(-1) || '')?.[1];
  const cosas = partes.map((p) => {
    const armadura = /^(?:una |la )?armadura(?: completa)?(?: de (hierro|oro|diamante|cuero))$/.exec(p);
    if (armadura) return ['casco', 'peto', 'pantalon', 'botas'].map((x) => ({ id: objeto(`${x} de ${armadura[1]}`), n: 1 }));
    const c = cosa(p);
    return c && material && Object.values(HERRAMIENTAS).includes(c.id) ? { ...c, id: `${MATERIALES[material]}_${c.id}` } : c;
  }).flat();
  return cosas.length && cosas.every((c) => c?.id) ? cosas : null;
}

// ============================================================================ Verbos
// Cada verbo en las formas en que se dice (y en que Whisper lo escribe): orden, "me lo", infinitivo, "hagamos", "que me traigas"...
const formas = (...raices) => `(?:${raices.join('|')})`;
const PRON = '(?:me|te|se|nos|lte|rte)?(?:l[oae]s?)?'; // "recogelte": Whisper oye así "recógetela"
const V = {
  traer: formas('tra(?:e|er|es|iga|igas|igamos)'),
  conseguir: formas('consig(?:ue|a|as|ues|amos)', 'conseguir', 'busc(?:a|ar|as|amos)', 'busqu(?:e|es|emos)', 'junt(?:a|ar|e|es|emos)', 'reun(?:e|ir)', 'recolect(?:a|ar|e|es|emos)'),
  picar: formas('pic(?:a|ar)', 'piqu(?:e|es|emos)', 'min(?:a|ar|e|es|emos)', 'extra(?:e|er)', 'cav(?:a|ar)', 'cort(?:a|ar|e|emos)', 'arranc(?:a|ar)', 'tal(?:a|ar|e|emos)', 'sac(?:a|ar)', 'saqu(?:e|es|emos)', 'quit(?:a|ar|e|es)', 'romp(?:e|er)', 'destru(?:ye|ir)'),
  recoger: formas('recog(?:e|er)', 'recoj(?:a|as|amos)', 'cog(?:e|er)', 'agarr(?:a|ar)', 'levant(?:a|ar)'),
  dar: formas('da', 'dar', 'des', 'pas(?:a|ar|es)', 'prest(?:a|ar|es)', 'entreg(?:a|ar)', 'regal(?:a|ar)', 'tir(?:a|ar)', 'lanz(?:a|ar)', 'devuelv(?:e|as)', 'devolver', 'dej(?:a|ar)', 'invit(?:a|ar)'),
  hacer: formas('haz', 'hac(?:er|es)', 'hag(?:a|as|amos)', 'craft(?:ea|ear|ee|eemos)', 'cre(?:a|ar|e|es|emos)', 'fabric(?:a|ar)', 'fabriqu(?:e|es|emos)', 'prepar(?:a|ar)', 'arm(?:a|ar)', 'elabor(?:a|ar)'),
  convertir: formas('convi(?:erte|erta|ertas)', 'convertir', 'transform(?:a|ar)', 'volv(?:er)', 'vuelve'),
  poner: formas('pon', 'poner', 'pong(?:a|as|amos)', 'coloc(?:a|ar)', 'coloqu(?:e|es|emos)'),
  asar: formas('coc(?:in(?:a|ar|es|e)|er)', 'as(?:a|ar|es)', 'fund(?:e|ir|as)', 'derrit(?:e|a|as)', 'derretir', 'horne(?:a|ar)', 'quem(?:a|ar|es)'),
  meter: formas('met(?:e|er|as|amos)', 'ech(?:a|ar|es)', 'llev(?:a|ar|es)', 'pon', 'poner', 'pong(?:a|as|amos)', 'coloc(?:a|ar)', 'coloqu(?:e|es|emos)'),
  botar: formas('bot(?:a|ar|es)', 'abot(?:a|ar)', 'tir(?:a|ar|es)', 'desech(?:a|ar)'),
  mejorar: formas('mejor(?:a|ar|es|emos)')
};
const PATRON = Object.fromEntries(Object.entries(V).map(([k, v]) => [k, new RegExp(`^(me |te |se |nos )?${v}(${PRON})(?: (.+))?$`)]));
const EMPIEZA_VERBO = new RegExp(`^(?:me |te |se )?(?:${Object.values(V).join('|')}|sigue|ven|vamos|equipa|ponte|caza|mata|guarda|siembra|planta|cosecha|duerme|come|sube|baja|quedate|espera|abona|entra|entrar|cruza|cruzar|crucemos|mata|matar|matemos|pelear|derrotar|volar|vuela|volvamos)${PRON}\\b`);

const RELLENO = /^(?:(?:oye|oe|ey|hey|ya|si|no pues|porfa|porfavor|por favor|ahora|de ahora|ahorita|bueno|bien|ok|okey|dale|listo|a ver|mira|te estoy diciendo que|te dije que|entonces|luego|despues|primero|tambien|causa|mano|amiga|amigo|pero|y|ah|ay|oh|uy|eh|este|mejor|rapido|anda|te toca|nomas|solo)\s+)+/;
const COLA = /(?:\s+(?:pe|pues|porfa|porfavor|por favor|causa|mano|ya|ahora|ahorita|rapido|al toque|entonces|nomas|tambien|primero|de una vez|por aqui|por ahi|por aca|por alla|de por ahi|de por aqui|cerca|aqui|ahi|alla|amiga|amigo|si|asi|que (?:tienes?|tengas|llevas|llevas ahi|tienes ahi|te sobre)|en (?:el|tu|mi) (?:suelo|piso|inventario|mochila)))+$/;
const SOLO_RELLENO = /^(?:oye|oe|ey|hey|ya|si|no|porfa|por favor|ahora|ahora si|bueno|bien|ok|dale|listo|a ver|mira|entonces|luego|causa|mano|pero|y|ah|ay|oh|uy|eh|gracias|rapido|apurate|perfecto|hola|genial|muy bien|ah no|ay no|toma|ten|toma esto|que mas|vamos vamos)$/;
const PEDIR = /^(?:(?:me |nos |te )?(?:puedes|podrias|puede|quieres|ayudas a|ayudame a)|quiero que|quisiera que|necesito que|tienes que|hay que|debes|deberias|vas a|ve a|anda a|anda|ve|vete a|vamos a|vayamos a|toca)\s+(?:a )?/;

// Ir con el jugador.
const PALABRAS_IR = /^(?:(?:ven|vente|venga|vengan|vamos|vamonos|vayamos|sigueme|siguenme|sigame|siganme|acompaname|acercate|regresa|regresate|regrese|vuelve|vuelvete|vuelva|devuelvete|[bv]olvia|[bv]olve|buelve|lo|corre|apurate|muevete|avanza|camina|sigue|aqui|aca|para aca|pa aca|hacia aca|conmigo|juntos|detras|de mi|detras de mi|a mi lado|rapido|ya|pues|pe|nomas|anda|otra vez|de nuevo|tras de mi|caminando|hacia adelante|adelante|a|mi)\s*)+$/;
const LLAMA = /\b(?:ven|vente|venga|vamos|vamonos|vayamos|sigueme|siguenme|sigame|siganme|acompaname|acercate|regresa|regresate|regrese|vuelve|vuelvete|vuelva|devuelvete|[bv]olvia|[bv]olve|buelve|muevete|avanza|camina|corre)\b/;
const DONDE_ESTOY = /^(?:ven|vente|vuelve|vuelvete|regresa|regresate|acercate|corre|anda|ve|sube|baja|vienes|venir)\s+(?:rapido |ya )?(?:a |para |hacia |hasta |pa |aqui |aca |aqui a |para aca )?(?:a )?(?:donde (?:estoy|ando|me encuentro|voy)(?: yo)?|mi (?:lado|posicion|ubicacion)|mi|conmigo)$/;
const NO_TE_QUEDES = /^no te (?:me )?(?!vayas a (?:mor|ca|perd|lastim|ahog|quem|equivoc))(?:quedes|vayas|alejes|separes|pares|demores|detengas|pierdas|atrases|escondas)\b.*$/;
const AVENTURA = /^(?:vamos|vamonos|vayamos|ven|acompaname|sigueme) (?:(?:a|para|hacia|por|pa|al) )?(?:(?:explorar|pasear|caminar|viajar|recorrer|aventurarnos|investigar|seguir|continuar|jugar|dar una vuelta|una aventura|la aventura|aventura|viaje|ahi|alla|aca|ese lado|este lado|otro lado|la cueva|una cueva|las cuevas|la montana|el rio|el mar|la playa|el bosque|el desierto|la aldea|una aldea)|(?:buscar|ver|encontrar|visitar|conocer|explorar) (?:un|una|el|la|alguna|algun|otra|mas|las|los|unas|unos)? ?(?:aldeas?|pueblos?|cuevas?|templos?|minas?|montanas?|rios?|mar|playas?|desiertos?|biomas?|barcos?|naufragios?|mansion|fortalezas?|lugar(?:es)?|sitios?|mundo|casa|aventuras?))\b.{0,24}$/;
const EXPLORAR = /^(?:exploremos|explora conmigo|a explorar|a la aventura|a caminar|avancemos|sigamos|continuemos)$/;
const PARAR = /^(?:quedate(?: (?:aqui|ahi|quiet[oa]|alli|en tu sitio))*|quiet[oa]|quieta ahi|esperame(?: (?:aqui|ahi|un rato|un momento|tantito))*|espera(?: (?:aqui|ahi|un rato|un momento))*|detente|para|parate|frena|alto|stop|basta|deja|dejate|cancela(?: eso)?|olvidalo|dejalo|deja eso|no te muevas|ya no me sigas|no me sigas(?: mas)?|deja de seguirme|no vengas)$/;
const RUIDO_AL_LLAMAR = /^(?:donde (?:estas|andas|te metiste|te quedaste)|por donde (?:estas|andas|vas)|que esperas|que haces|que paso|me escuchas|estas ahi|te perdiste|te quedaste|te estas quedando|que te quedas|te espero|aqui estoy|estoy aqui|ya vamonos|mas rapido|ahora si)$/;

const LUGAR_ES = /^(?:ve|vete|anda|regresa|regresate|vuelve|vamos|volvamos|regresemos|vamonos|vayamos|llevame) (?:a |al |a la |a el |para |para la |para el |pa la |hacia la |hasta la |a mi |a nuestra |a tu )?(\w+)$/;
const ANIMALES = { cerdo: 'pig', cerdito: 'pig', chancho: 'pig', chanchito: 'pig', puerco: 'pig', vaca: 'cow', toro: 'cow', oveja: 'sheep', gallina: 'chicken', pollo: 'chicken', conejo: 'rabbit',
  zombi: 'zombie', zombie: 'zombie', esqueleto: 'skeleton', arana: 'spider', calamar: 'squid', creeper: 'creeper', bruja: 'witch' };
const animalDe = (palabra) => ANIMALES[palabra] || ANIMALES[palabra.replace(/s$/, '')] || ANIMALES[palabra.replace(/es$/, '')];
const TINTE = /\b(?:tint[ae]s?|tintes|lentit[ao]s?|colorantes?)\b/;

// Los cristales del End, dichos de mil maneras: "hay que reventar los cristales", "a romper los cristales de las torres".
const REVENTAR = '(?:revient[ae]s?|revent(?:ar|emos)|romp(?:e|er|as|amos)|destru(?:ye|ir|yas|yamos)|dispar(?:a|ar|ale|ales|emos)|quit(?:a|ar)|elimin(?:a|ar))(?:l[oa]s?)?';
const A_CRISTALES = new RegExp(`\\b${REVENTAR}\\b.*\\bcristal(?:es)?\\b`);
const A_REVENTAR = new RegExp(`^(?:(?:sube|suba|subete|trepa|ve|anda) y |a )?${REVENTAR}(?: tod[oa]s)?$`);

const texto_ = (n) => (n === null || n === undefined ? undefined : String(n));
const accion = (...partes) => partes.filter((p, i) => i === 0 || p !== undefined);

/** Una frase suelta ("trae 3 flores"). Devuelve acciones, 'nada' (relleno) o null (no la entiende). */
function clausula(original, ctx, previas) {
  let t = original.replace(/\s+/g, ' ').trim();
  for (const n of ctx.nombres) t = t.replace(new RegExp(`(^|\\s)${n}(?=\\s|$)`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  if (!t || SOLO_RELLENO.test(t)) return 'nada';
  if (PARAR.test(t)) return [['QUIETO']];
  if (NO_TE_QUEDES.test(t)) return [['SEGUIR']];
  t = t.replace(RELLENO, '');
  if (PARAR.test(t)) return [['QUIETO']];
  if (NO_TE_QUEDES.test(t)) return [['SEGUIR']];
  if (RUIDO_AL_LLAMAR.test(t)) return 'ruido';
  // "¿por qué no entras?", "¿por qué no me sigues?": es la misma orden, dicha con impaciencia.
  if (/^por ?que no (?:vienes|vengas|me sigues|avanzas|te mueves|regresas|vuelves)\b/.test(t)) return [['SEGUIR']];
  if (/^por ?que no estas? \w+ndo\b/.test(t)) return 'nada';
  t = t.replace(/^por ?que no (?=entr[ae]s?\b|cruzas?\b)/, '').replace(/^un (?=[bv]olvia\b)/, '');
  if ((PALABRAS_IR.test(t) && LLAMA.test(t)) || DONDE_ESTOY.test(t) || EXPLORAR.test(t)) return [['SEGUIR']];
  const lugar = LUGAR_ES.exec(t.replace(COLA, ''));
  if (lugar && (ctx.lugares.includes(lugar[1]) || ['casa', 'base'].includes(lugar[1]))) return [['IR_A', lugar[1]]];
  if (AVENTURA.test(t) && !/\b(?:end ?city|del (?:end|en|fin)|dra[n]?gon|el[iy]tr)/.test(t)) return [['SEGUIR']];
  if (/\b(?:no|nunca|ni|sin|ningun\w*)\b/.test(t)) return null; // "no rompas la mesa": que lo entienda la IA

  // Para quién es, y lo que sobra: "así para sacar piedra", "que tienes", "porfa".
  const paraMi = / para mi\b/.test(` ${t}`);
  t = t.replace(/ para (?:mi|ti)\b/, '').replace(/ (?:asi )?para (?:que )?(?:\w+(?:ar|er|ir|arlo|arla|emos|amos)|poder|la|el|una|un|mi|los|las)\b.*$/, '').replace(COLA, '').trim();
  // "¿puedes traerme...?", "vamos a talar", "quiero que me traigas".
  const pedido = PEDIR.exec(t);
  if (pedido && EMPIEZA_VERBO.test(t.slice(pedido[0].length))) t = t.slice(pedido[0].length);
  t = t.replace(/^(?:vamos|vayamos|ve|anda|vete|corre) (?:por|a por|en busca de) /, 'consigue ');

  let m;
  const ultimo = ctx.ultimoObjeto;
  // ---------------------------------------------------------------- Cama de reaparición y cofre
  if (/\b(?:re)?(?:spawn|spaun|espawn|spon)\b|\breapar\w+/.test(t) && /\bcama\b|\baqui\b|\bpunto\b/.test(t) && !/^(?:cual|donde|que|como|cuando)\b/.test(t)) return [['FIJAR_CAMA']];
  if (/^(?:preparate|alistate|equipate|toma(?: todo)? lo (?:necesario|que necesites|que haya|que hay|que deje|que te deje))(?: (?:con |todo )?lo (?:necesario|que hay|que te deje|que deje))?(?: (?:para|en|del|de|con) .*)?$/.test(t) && (/cofre|necesari|necesites|deje/.test(t) || /^(?:prep|alis)/.test(t))) return [['COFRE_EQUIPO', 'viaje']];
  const tomar = /^(?:tom|sac|sa(?:qu)|agarr|cog|coj|us|ponte|equip|tra|recog|recoj)\w* /;
  if (tomar.test(t) && /\barmaduras?\b/.test(t) && (/\bcofres?\b/.test(t) || /^tom/.test(t))) return [['COFRE_EQUIPO', /\b(?:comidas?|comer)\b/.test(t) ? 'todo' : 'armadura']];
  if (tomar.test(t) && /\bcomidas?\b.*\bcofres?\b/.test(t)) return [['COFRE_EQUIPO', 'comida']];
  const delCofre = /^(?:toma|saca|agarra|coge)(?:te)? (.+?) (?:del?|en) (?:el |los |ese |este )?cofres?$/.exec(t);
  if (delCofre) {
    const cosas = lista(delCofre[1]);
    if (cosas) return cosas.map(({ id, n }) => accion('SACAR_COFRE', id, n === 'todo' ? undefined : texto_(n)));
  }
  // ---------------------------------------------------------------- Portales, End y élitros
  // Con un portal al lado, "entra" a secas solo puede ser eso.
  if (ctx.portal && /^(?:entr(?:a|as|e|es|en|emos)|metete|cruza|cruzas|cruzalo|pasa|al portal|el portal|por el portal|entra ahi)$/.test(t)) return [['CRUZAR_PORTAL']];
  if (A_CRISTALES.test(t) && !/^(?:cuant|como|donde|quien|cuando)/.test(t) && (ctx.dim === 'the_end' || /\b(?:torres?|dragon|end)\b/.test(t))) return [['DRAGON', 'cristales']];
  if (ctx.dim === 'the_end' && A_REVENTAR.test(t)) return [['DRAGON', 'cristales']];
  const viaja = /^(?:entra|entras|entre|entres|entren|ingresa|entrar|entremos|entramos|metete|meterte|metamonos|metemonos|cruza|cruzar|crucemos|cruzamos|pasa|pasar|pasemos|atraviesa|ve|vete|anda|ir|vamos|vamonos|vayamos|volvamos|vuelve|regresa|regresemos|sal|salgamos|salir|usa|sube|consigue)\b/;
  if (viaja.test(t)) {
    if (/\bportal(?:ito|cito)\b|\bportal (?:chiquit[oa]|chico|pequen[oa]|de (?:un bloque|la perla|las islas))|\b(?:otras|demas) islas\b|\bislas (?:de fuera|del end|exteriores)\b/.test(t)) return [['PORTALITO']];
    const aNether = /\b(?:nether|neder|neter|infierno|inframundo)\b/.test(t);
    const aEnd = /\b(?:el|al|del) (?:end|en|fin)\b(?! city)/.test(t) && !/\bciudad|city\b/.test(t);
    if (/\bportal(?:es)?\b/.test(t) || ((aNether || aEnd) && t.split(' ').length <= 5) || /\b(?:mundo normal|overworld|superficie del mundo)\b/.test(t)) {
      const saliendo = /^(?:sal|salgamos|salir)\b/.test(t);
      return [accion('CRUZAR_PORTAL', !saliendo && aNether ? 'nether' : !saliendo && aEnd ? 'end' : undefined)];
    }
  }
  if (/\bdra[n]?gon(?:a|es)?\b/.test(t) && /^(?:mata|matar|matemos|ataca|atacar|ataquemos|pelea|pelear|peleemos|derrota|derrotar|derrotemos|vence|vencer|venzamos|ve|vamos|anda|caza|acaba)\b/.test(t)) return [['DRAGON']];
  if (/^(?:haz|has|hazme|hagamos|construye|constru[iy]\w*|pon|arma|crea)(?: me)? (?:un |el |otro )?puente(?: (?:de )?(\d{1,2})(?: bloques)?)?(?: (?:hacia|hasta|a|para|al)\b.*)?$/.test(t)) return [accion('PUENTE', /\b(\d{1,2})\b/.exec(t)?.[1])];
  const alas = /\b(?:el[iy]tr[ao]s?|elites|litras|alas)\b/;
  if ((m = /^(?:vuela|volar|volemos|vuele)(?: (?:con (?:los |las |tus )?\w+|ya))?(?: (?:hacia|hasta|a|al|a la|donde|para|conmigo)(?: (?:la|el))?(?: (\w+))?.*)?$/.exec(t)) || (alas.test(t) && /^(?:usa|ponte|abre|despega con)\b/.test(t))) {
    const sitio = m && m[1] && ctx.lugares.includes(m[1]) ? m[1] : 'jugador';
    return [['VOLAR', sitio]];
  }
  if (/^(?:busca|busquemos|buscar|encuentra|encontremos|consigue|consigamos|ve por|vamos por|vamos a por|toma|agarra|coge)\b/.test(t) && (alas.test(t) || /\b(?:end ?city|ciudad(?:es)? del (?:end|en|fin)|fortalezas? del (?:end|en|fin))\b/.test(t))) return [['CIUDAD_END']];

  // ---------------------------------------------------------------- Frases fijas
  if (/^(?:duerm\w*|a dormir|dormir|acuestate|vamos a dormir|a la cama|a mimir|vete a dormir|durmamos)\b/.test(t)) return [['DORMIR']];
  if (/^(?:come|comete|come algo|comete algo|alimentate|cura(?:te)?)$/.test(t) || (/\b(?:comida|de comer)$/.test(t) && EMPIEZA_VERBO.test(t))) return [['COMIDA']];
  if (/^(?:recupera|ve por|anda por|trae|recoge|busca) (?:mis|tus|las|nuestras) cosas$/.test(t)) return [['RECUPERAR']];
  if ((m = /^(?:(?:esta|este|aqui|esto) es (?:nuestr[ao]|mi|la|el|tu) |recuerda (?:esta|este|la|el|este lugar como) |guarda este lugar como (?:la |el )?)(\w+)$/.exec(t))) return [['GUARDAR_LUGAR', m[1]]];
  if (/^(?:llena (?:el|un|tu) (?:cubo|balde)|(?:trae|consigue|busca)(?:me)? (?:un (?:cubo|balde) de )?agua)$/.test(t)) return [['CUBO_AGUA']];
  if (/^(?:abona(?:lo|la|los|las)?|echa(?:le|les)? (?:el )?(?:polvo de hueso|abono)|usa (?:el )?polvo de hueso|pon(?:le|les)? (?:polvo de hueso|abono))$/.test(t)) return [['ABONAR']];
  if ((m = /^(?:planta|siembra|plantemos) (?:un |unos |otro |(\d{1,2}) |)arbol(?:es|itos?)?(?: de (\w+))?$/.exec(t))) return [accion('PLANTAR_ARBOL', m[2] || '', m[1])];
  if ((m = /^(?:siembra|planta|sembremos)(?: (?:el|la|las|los|unas|mas))? (trigo|semillas|zanahorias?|papas?|patatas?|remolachas?)$/.exec(t))) return [['SEMBRAR', m[1]]];
  if (/^(?:cosecha(?:lo|la)?(?: (?:todo|el trigo|las zanahorias|las papas|la cosecha|el huerto))?|cosechemos)$/.test(t)) return [['COSECHAR']];
  if ((m = /^(?:tala|corta|talemos|talar|cortar|tumba)(?:te)? (?:(\d{1,2}) |un |el |ese |este |otro |unos |esos |)(?:arbol(?:es)?)$/.exec(t))) return [['TALAR_ARBOL', m[1] || '1']];
  if (/^(?:guarda|deja|mete)(?:lo|la)?(?: (?:todo|las cosas|tus cosas|eso))?(?: en (?:el|un|tu) cofre)?$/.test(t) && !/^dejal[oa]$/.test(t)) return [['GUARDAR_COFRE']];
  if (/^(?:baja(?:te)?|bajate de(?:l| la)? (?:barco|bote|caballo|vagoneta))$/.test(t)) return [['BAJAR']];
  if ((m = /^(?:sube(?:te)?|monta(?:te)?)(?: (?:al|a la|a un|a una|en el|en la|el|la))? (barco|bote|balsa|vagoneta|caballo)$/.exec(t))) return [['MONTAR', m[1]]];
  if ((m = /^(?:caza(?:me)?|mata|pega(?:le)?|ataca|elimina|cacemos|matemos)(?: a)?(?: (?:un|una|el|la|ese|esa|los|las|este|esta|unos|unas))?(?: (\d{1,2}))? (\w+)$/.exec(t))) {
    return animalDe(m[2]) ? [['CAZAR', animalDe(m[2]), m[1] || '1']] : null;
  }
  if ((m = /^(?:equipa(?:te|tela|telo)?|ponte|empuna|usa|agarra(?:te)?|saca|coge)(?: con)? (.+?)(?: en la mano)?$/.exec(t))) {
    const cosas = lista(m[1]);
    const seEquipa = ({ id, n }) => (n === null || n === 1) && (/(?:pickaxe|sword|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(id) || ['shield', 'bow', 'crossbow', 'torch', 'shears'].includes(id));
    if (cosas?.every(seEquipa)) return cosas.map(({ id }) => ['EQUIPAR', id]);
  }
  // Le lanzó una armadura: "equípate", "ponte eso" (y Whisper oye "equípate conejos").
  if (/^(?:equipa(?:te|telo|tela|telos|telas)|pontel[oae]s?|(?:equipate|ponte)(?: con)? (?:eso|esto|es[oa]s|est[oa]s|ell[oa]s|todo|conejos|lo mejor|(?:la |tu |esa )?armadura|lo que te (?:di|pase|lance)))$/.test(t)) return [['EQUIPAR', 'mejor']];
  // "mejora tu pico" = el siguiente material; "mejora tu pico a hierro" = ese.
  if (PATRON.mejorar.test(t) && (m = /^\S+ (?:(?:la|el|tu|mi) )?(pico|espada|hacha|pala|azada)(?:(?: a| de| por uno de)? (madera|piedra|hierro|oro|diamante))?$/.exec(t))) {
    return [m[2] && m[2] !== 'madera' ? ['CRAFTEAR', `${MATERIALES[m[2]]}_${HERRAMIENTAS[m[1]]}`, '1'] : ['MEJORAR', HERRAMIENTAS[m[1]]]];
  }

  // ---------------------------------------------------------------- Tintes ("tinta" casi siempre es "tinte")
  if (TINTE.test(t) && !/calamar|saco|bolsa/.test(t) && (PATRON.convertir.test(t) || PATRON.hacer.test(t) || PATRON.conseguir.test(t) || PATRON.traer.test(t) || PATRON.dar.test(t))) {
    const color = t.split(' ').map((p) => I.colores.get(raiz(p))).find(Boolean) || '';
    const cuantas = /\b(\d{1,2})\b/.exec(t)?.[1] || (/\b(?:un|una)\b/.test(t) ? '1' : undefined);
    const paraEl = paraMi || /^(?:me |nos )|^\w+me(?:l[oae]s?)?\b/.test(t) || PATRON.traer.test(t);
    if (PATRON.dar.test(t)) return [accion('TRAER', color ? `${color}_dye` : 'dye', cuantas)];
    return [accion('TINTE', color, cuantas), ...(paraEl ? [['DAR', color ? `${color}_dye` : 'dye']] : [])];
  }

  // ---------------------------------------------------------------- Verbo + cosas
  const conVerbo = (clave) => {
    const r = PATRON[clave].exec(t);
    if (!r) return null;
    return { mio: paraMi || /^(?:me|nos)/.test(`${r[1] || ''}`) || /^(?:me|nos)/.test(r[2] || ''), pronombre: /l[oae]s?$/.test(r[2] || ''), resto: (r[3] || '').replace(/^me /, '') };
  };
  const esEso = (r) => (r.pronombre && !r.resto) || (r.mio && !r.resto && previas.length > 0) || /^(?:eso|esas?|esos?|ese|estos?|estas?|la que (?:tienes|recogiste)|lo que (?:recogiste|hiciste|conseguiste))$/.test(r.resto);
  let r;

  // ---------------------------------------------------------------- Horno: "pon el hierro en el horno", "ponlo a cocinar"
  const alHorno = / (?:en|al|a|dentro del?) (?:(?:el|un|tu|mi) )?(?:horno|cocinar(?:l[oae]s?)?|fundir(?:l[oae]s?)?|asar(?:l[oae]s?)?|quemar(?:l[oae]s?)?|derretir(?:l[oae]s?)?|coccion)(?: (?:en|al) (?:el )?horno)?\b/;
  const cocinar = conVerbo('asar') || ((alHorno.test(t) || /^(?:pon|poner|mete|meter|echa|coloca) a (?:cocinar|fundir|asar|quemar|derretir) /.test(t)) && conVerbo('meter'));
  if (cocinar) {
    const que = ` ${cocinar.resto}`.replace(alHorno, ' ').replace(/ (?:en|con) (?:lingotes?|barras?)\b.*$/, '').replace(/\s+/g, ' ').trim();
    if (!que || esEso({ ...cocinar, resto: que })) return cocinar.pronombre || que ? [accion('FUNDIR', objetoDe(previas) || ultimo || '')] : null;
    if (/^(?:la |esa |tu )?(?:carne|comida)$/.test(que)) return [['FUNDIR', 'carne']];
    const cosas = lista(que);
    return cosas && !cosas.some(({ id }) => ['furnace', 'crafting_table'].includes(id)) ? cosas.map(({ id, n }) => accion('FUNDIR', id, typeof n === 'number' ? String(n) : undefined)) : null;
  }

  if ((r = conVerbo('botar')) && !r.mio) {
    if (esEso(r)) return ultimo ? [['TIRAR', ultimo]] : null;
    if (/^(?:todas? )?(?:las |tus |esas )?(?:cosas|herramientas) de madera$/.test(r.resto)) return [['TIRAR', 'wooden']];
    const cosas = r.resto && lista(r.resto);
    return cosas ? cosas.map(({ id, n }) => accion('TIRAR', id, typeof n === 'number' ? String(n) : undefined)) : null;
  }

  if ((r = conVerbo('dar'))) {
    if (/^(?:todo|todas? tus cosas|tus cosas|todo lo que (?:tienes|llevas)|lo que (?:tienes|llevas))$/.test(r.resto)) return [['DAR']];
    if (!r.mio && !/^(?:da|pasa|entrega|devuelve)/.test(t)) return null; // "tira", "deja": podría ser cualquier cosa
    if (esEso(r)) return previas.length ? [['DAR', objetoDe(previas) || ultimo]].filter((a) => a[1]) : ultimo ? [['DAR', ultimo]] : null;
    const cosas = r.resto && lista(r.resto);
    if (!cosas) return null;
    return cosas.map(({ id, n }) => (n === 'todo' || SOLO_DAR.has(id) ? accion('DAR', id, n === 'todo' ? undefined : texto_(n)) : accion('TRAER', id, texto_(n))));
  }

  if ((r = conVerbo('convertir'))) {
    const crudo = /^(?:(.+) )?en (?:lingotes?|barras?)(?: de \w+)?$/.exec(r.resto); // "convierte el hierro en lingotes"
    const c = crudo && crudo[1] && cosa(crudo[1]);
    if (crudo && (c || ultimo)) return [['FUNDIR', c ? c.id : ultimo]];
    return null; // convertir en otra cosa: la IA
  }

  if ((r = conVerbo('hacer'))) {
    const cosas = r.resto && lista(r.resto);
    if (!cosas || cosas.some(({ id }) => esNatural(id) || SOLO_DAR.has(id))) return null;
    return cosas.flatMap(({ id, n }) => {
      const cuantos = n === 'todo' ? '1' : String(n ?? (id === 'torch' ? 4 : 1));
      return r.mio ? [['CRAFTEAR', id, cuantos], ['DAR', id, cuantos]] : [['CRAFTEAR', id, cuantos]];
    });
  }

  if ((r = conVerbo('poner'))) {
    const cosas = r.resto && lista(r.resto);
    if (!cosas || cosas.some(({ id }) => /_(?:sword|pickaxe|axe|helmet|boots)$/.test(id) || id === 'flower')) return null;
    return cosas.map(({ id }) => ['COLOCAR', id]);
  }

  const traer = conVerbo('traer');
  const coger = !traer && (conVerbo('recoger') || (/^recogi /.test(t) && { resto: t.slice(7), dudoso: true }));
  const picar = !traer && !coger && conVerbo('picar');
  if ((r = traer || coger || picar || conVerbo('conseguir'))) {
    const paraEl = Boolean(traer) || r.mio;
    if (coger && (!r.resto || /^(?:eso|esas|todo|lo del suelo|las cosas|las cosas del suelo|lo que (?:hay|esta|dejo)\b.*)$/.test(r.resto))) return previas.some(([a]) => a === 'PICAR' || a === 'RECOGER') ? 'nada' : [['RECOGER']];
    if (esEso(r)) return ultimo ? [paraEl ? ['TRAER', ultimo] : ['CONSEGUIR', ultimo, '1']] : null;
    const cosas = r.resto && lista(r.resto);
    if (!cosas) return null;
    const plan = cosas.map(({ id, n }) => {
      const cantidad = n === 'todo' ? 'todo' : String(n ?? (A_GRANEL.has(id) ? 5 : /s$/.test(r.resto) ? 3 : 1));
      if (picar) {
        // "quita esta mesa", "rompe el cofre", "pica 4 de piedra": se pica. Una espada no se pica.
        if (/(?:sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|dye|wool|ingot|stick|planks|bucket|shears)$/.test(id)) return null;
        return [accion('PICAR', id, cantidad), ...(r.mio && n !== 'todo' ? [['DAR', id, cantidad]] : [])];
      }
      if (SOLO_DAR.has(id)) return null;
      if (coger) return [accion('RECOGER', id, cantidad), ...(paraEl && n !== 'todo' ? [['DAR', id, cantidad]] : [])];
      if (n === 'todo') return [accion('PICAR', id, 'todo'), ...(paraEl ? [['DAR', id]] : [])];
      return [paraEl ? ['TRAER', id, cantidad] : esNatural(id) ? ['PICAR', id, cantidad] : ['CONSEGUIR', id, cantidad]];
    });
    if (plan.some((x) => !x)) return null;
    const acciones = plan.flat();
    if (r.dudoso) acciones.dudoso = true;
    return acciones;
  }

  if ((m = /^(?:quiero|necesito|quisiera|me falta|me faltan) (.+)$/.exec(t))) {
    const cosas = lista(m[1]);
    return cosas && cosas.every(({ id }) => !SOLO_DAR.has(id)) ? cosas.map(({ id, n }) => accion('TRAER', id, texto_(n === 'todo' ? null : n))) : null;
  }
  return null;
}

/** De qué cosa van esas acciones: "busca una flor y pásamela" -> flower. */
function objetoDe(acciones) {
  for (const [tipo, dato, ] of [...acciones].reverse()) {
    if (tipo === 'TINTE') return dato ? `${dato}_dye` : 'dye';
    if (dato && ['PICAR', 'RECOGER', 'TRAER', 'CONSEGUIR', 'CRAFTEAR', 'FUNDIR', 'DAR', 'SACAR_COFRE'].includes(tipo)) return dato;
  }
  return null;
}

const frases = (texto) => normalizar(texto).replace(/\b(dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|treinta)\b/g, (n) => NUMEROS[n])
  .replace(/ (?=no te (?:me )?(?:quedes|vayas|alejes|separes|pares|demores|detengas)\b)/g, ' . ');

/**
 * Lo que pide un mensaje, sin IA. Devuelve { acciones, charlar } o null.
 * `charlar` = además de la orden dijo algo más: conviene que la IA le conteste, pero ya puede ir moviéndose.
 */
function entender(textoOriginal, { nombres = [], lugares = [], ultimoObjeto = null, dim = '', portal = false } = {}) {
  const ctx = { nombres: nombres.map(normalizar).filter(Boolean), lugares, ultimoObjeto, dim, portal };
  const trozos = frases(textoOriginal).split(/[.;:!?¿¡\n]+|,/).map((x) => x.trim()).filter(Boolean)
    .flatMap((x) => {
      // " y " separa órdenes solo si detrás viene un verbo; si no, es una lista ("un pico y una espada").
      const partes = [];
      for (const p of x.split(/ (?:y|luego|despues|y luego|y despues|entonces) /)) {
        if (partes.length && !EMPIEZA_VERBO.test(p.replace(RELLENO, '')) && !NO_TE_QUEDES.test(p)) partes[partes.length - 1] += ` y ${p}`;
        else partes.push(p);
      }
      return partes;
    });
  if (trozos.length === 0 || trozos.length > 8) return null;
  let acciones = [];
  let sinEntender = 0;
  let ruido = false;
  let dudoso = false;
  let condicion = false; // "cuando termines...", "si puedes...": no es para hacerlo ya
  for (const trozo of trozos) {
    // "unas tres flores", suelto detrás de "recoge flores": corrige la cantidad de antes.
    const suelto = acciones.length && cosa(trozo.replace(RELLENO, ''));
    const mismo = suelto && typeof suelto.n === 'number' && acciones.filter(([, dato]) => dato === suelto.id);
    if (mismo?.length) {
      for (const a of mismo) a[2] = String(suelto.n);
      continue;
    }
    const res = clausula(trozo, ctx, acciones);
    if (res === 'nada') continue;
    if (res === 'ruido') ruido = true;
    else if (!res) {
      sinEntender += trozo.split(' ').length;
      condicion ||= /^(?:cuando|si|antes|despues|hasta|primero|en cuanto)\b|\b(?:no|nunca)\b/.test(trozo);
    }
    else {
      dudoso ||= Boolean(res.dudoso);
      acciones.push(...res.filter((a) => a.join(':') !== acciones.at(-1)?.join(':'))); // "entra, ¿por qué no entras?": una vez
    }
  }
  if (acciones.length === 0) return null;
  if (dudoso && acciones.every(([tipo]) => tipo === 'RECOGER')) return null; // "recogí unas flores": lo está contando, no pidiendo
  const mover = acciones.every(([tipo]) => tipo === 'SEGUIR' || tipo === 'QUIETO');
  if (mover) acciones = [acciones.at(-1)]; // "ven, sígueme, no te quedes" = una sola orden
  // El portal y los cristales no se confunden con otra cosa: va aunque el resto de la frase no se entienda.
  const inconfundible = !condicion && acciones.every(([tipo]) => ['CRUZAR_PORTAL', 'DRAGON', 'SEGUIR'].includes(tipo));
  if (sinEntender) return mover ? { acciones, charlar: sinEntender > 3 } : inconfundible ? { acciones, charlar: false } : null;
  if (ruido && !mover) return null;
  return { acciones: acciones.slice(0, 12), charlar: false };
}

// ============================================================================ Preguntas que se contestan mirando
/** "¿dónde estás?", "¿tienes madera?", "¿qué llevas?": { tipo, dato } o null. */
function pregunta(textoOriginal, { nombres = [], lugares = [] } = {}) {
  let t = normalizar(textoOriginal).replace(/[¿?¡!.,;:]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const n of nombres.map(normalizar).filter(Boolean)) t = t.replace(new RegExp(`(^|\\s)${n}(?=\\s|$)`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(RELLENO, '').replace(/ (?:ahora|ahorita|ya|pues|pe|entonces)$/, '');
  let m;
  if (/^(?:(?:en |por )?donde (?:estas|andas|te encuentras|te metiste|te quedaste)(?: tu)?)$/.test(t)) return { tipo: 'donde' };
  if (/^que (?:tienes|llevas|cargas|hay)(?: (?:en (?:el|tu) (?:inventario|mochila)|encima|ahi))?$/.test(t)) return { tipo: 'inventario' };
  if (/^(?:cuanta vida (?:tienes|te queda)|como (?:estas|andas|vas) de (?:vida|salud|hambre)|tienes hambre)$/.test(t)) return { tipo: 'vida' };
  if (/^(?:que estas haciendo|en que andas|que andas haciendo|ya (?:terminaste|acabaste)|como vas con eso)$/.test(t)) return { tipo: 'haciendo' };
  if (/^cuant[oa]s (?:cristal(?:es)?|torres)\b/.test(t)) return { tipo: 'cristales' };
  if (/^(?:me (?:escuchas|oyes)|estas ahi|sigues ahi)$/.test(t)) return { tipo: 'presente' };
  if (/^(?:que hora es|es de (?:noche|dia)|falta mucho para (?:la noche|el dia|que amanezca|que anochezca)|ya (?:es de noche|va a anochecer|amanecio))$/.test(t)) return { tipo: 'hora' };
  if ((m = /^(?:donde (?:esta|queda|quedo|dejaste)|a cuanto (?:esta|queda)) (?:la |el |mi |nuestra |tu )?(\w+)$/.exec(t)) && lugares.includes(m[1])) return { tipo: 'lugar', dato: m[1] };
  if ((m = /^(?:tienes|llevas|te quedan?|cuant[oa]s? (.+) (?:tienes|llevas|te quedan?)|hay)(?: (.+))?$/.exec(t))) {
    const c = cosa(m[1] || m[2] || '');
    if (c && !/^hay/.test(t)) return { tipo: 'tienes', dato: c.id };
  }
  return null;
}

module.exports = { entender, pregunta, objetoDe, nombreEs, conArticulo, plural, sinIngles, FLORES, FLOR_A_TINTE, NATURAL, esNatural };

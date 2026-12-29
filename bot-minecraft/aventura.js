'use strict';

/**
 * Viajes peligrosos: portales, puentes sobre el vacío o la lava, torres, élitros con cohetes, el dragón y las islas del End.
 *
 * Regla de la casa: primero no morir. Con poca vida se aparta y se cura; sin bloques no se asoma; si no puede, lo dice.
 * bot.js le presta sus funciones (caminar, picar, hablar...) en `L`; aquí solo vive lo propio de estos sitios.
 */
module.exports = function crearAventura(L) {
  const { Vec3, goals, dormir, verificar, decir, contar } = L;
  const estado = { enPuente: false, volando: false, luchandoDragon: false, cristalesRotos: 0, get esquivando() { return corriendo; } };

  // ========================================================================== Básicos
  const dim = () => String(L.bot.game?.dimension || 'overworld').replace('minecraft:', '');
  const enPeligro = () => dim() !== 'overworld';
  const nombreDe = (e) => L.bot.blockAt(e)?.name || '';
  const solido = (p) => L.bot.blockAt(p)?.boundingBox === 'block';
  const celda = () => L.bot.entity.position.offset(0, 0.2, 0).floored();
  const llano = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const giroHacia = (p) => { const yo = L.bot.entity.position; return Math.atan2(-(p.x - yo.x), -(p.z - yo.z)); };
  const LADOS = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const soltar = () => { if (L.listo()) for (const c of ['forward', 'back', 'jump', 'sneak', 'sprint']) L.bot.setControlState(c, false); };

  /** Cuántos bloques de aire hay debajo (0 = pisa firme). La lava cuenta como caída sin fondo. */
  function caidaEn(pos, tope = 5) {
    for (let n = 0; n < tope; n++) {
      const b = L.bot.blockAt(pos.offset(0, -1 - n, 0));
      if (!b) return tope;
      if (b.name === 'lava' || b.name === 'fire') return tope;
      if (b.boundingBox === 'block') return n;
    }
    return tope;
  }

  // Coste extra para el pathfinder en el Nether y el End: rodear la lava y no caminar por el borde del vacío.
  let nubesVistas = { hora: 0, lista: [] };
  const cuidado = (b) => {
    if (!b?.position || !enPeligro()) return 0;
    let extra = 0;
    if (dim() === 'the_end') { // rodear el aliento: si la ruta lo cruza, el reflejo la saca y no avanza nunca
      if (Date.now() - nubesVistas.hora > 200) nubesVistas = { hora: Date.now(), lista: nubes().map((n) => ({ x: n.position.x, y: n.position.y, z: n.position.z, r: radioNube(n) + 1 })) };
      if (nubesVistas.lista.some((n) => Math.abs(n.y - b.position.y) < 4 && llano(n, b.position) < n.r)) extra += 25;
    }
    for (const l of LADOS) {
      const lado = b.position.plus(l);
      const aqui = nombreDe(lado);
      if (aqui === 'lava' || nombreDe(lado.offset(0, -1, 0)) === 'lava') return 40;
      if (aqui === 'fire' || nombreDe(b.position.offset(0, -1, 0)) === 'magma_block') extra += 8;
      if (caidaEn(lado, 4) >= 4) extra += 3;
    }
    return extra;
  };

  /** Ajusta los movimientos a la dimensión: fuera del mundo normal, sin saltos largos, sin correr y sin tirarse. */
  function prudencia(mov) {
    mov.exclusionAreasStep.push(cuidado);
    if (!enPeligro()) return mov;
    mov.allowParkour = false;
    mov.allowSprinting = false;
    mov.maxDropDown = 3;
    mov.infiniteLiquidDropdownDistance = false;
    return mov;
  }

  // ========================================================================== Bloques para construir
  const PARA_CONSTRUIR = /^(cobblestone|cobbled_deepslate|end_stone|netherrack|dirt|stone|deepslate|andesite|diorite|granite|tuff|basalt|blackstone|end_stone_bricks|purpur_block|\w+_planks|\w+_log)$/;
  const pilasDeBloques = () => L.bot.inventory.items().filter((i) => PARA_CONSTRUIR.test(i.name)).sort((a, b) => b.count - a.count);
  const cuantosBloques = () => pilasDeBloques().reduce((n, i) => n + i.count, 0);

  /** Junta bloques de lo que haya en esa dimensión hasta tener `n`. */
  async function juntarBloques(n, t) {
    if (cuantosBloques() >= n) return true;
    const material = { the_end: 'end_stone', the_nether: 'netherrack' }[dim()] || 'dirt';
    // Allí no hay madera para hacerse un pico: sin él no saca nada, y salir a buscar es perderse.
    if (enPeligro() && !L.bot.inventory.items().some((i) => /_pickaxe$/.test(i.name))) return cuantosBloques() >= Math.min(n, 8);
    decir(L.fresca([`Necesito más bloques para cruzar. Junto ${n - cuantosBloques()}.`, 'No me asomo sin bloques de sobra. Dame un momento.']));
    await L.picar(material, Math.min(64, n - cuantosBloques()), t);
    return cuantosBloques() >= Math.min(n, 8);
  }

  async function ponerEn(destino) {
    const bot = L.bot;
    if (solido(destino)) return true;
    for (const cara of [new Vec3(0, -1, 0), ...LADOS, new Vec3(0, 1, 0)]) {
      const apoyo = bot.blockAt(destino.plus(cara));
      if (apoyo?.boundingBox !== 'block') continue;
      const pila = pilasDeBloques()[0];
      if (!pila) throw new Error('me quedé sin bloques');
      if (bot.heldItem?.name !== pila.name) await bot.equip(pila, 'hand');
      await bot.lookAt(apoyo.position.offset(0.5, 0.5, 0.5).minus(cara.scaled(0.5)), true);
      await L.conLimite(bot._placeBlockWithOptions(apoyo, cara.scaled(-1), { swingArm: 'right', forceLook: 'ignore' }), 2_500).catch(() => {});
      if (solido(destino)) return true;
    }
    return false;
  }

  async function quitar(pos) {
    const b = L.bot.blockAt(pos);
    if (!b || b.boundingBox !== 'block') return true;
    if (/^(bedrock|obsidian|end_portal_frame|barrier)$/.test(b.name)) return false;
    // Si detrás hay lava, picarlo la soltaría encima.
    if ([...LADOS, new Vec3(0, 1, 0)].some((l) => nombreDe(pos.plus(l)) === 'lava')) return false;
    await L.bot.tool.equipForBlock(b, {}).catch(() => {});
    await L.conLimite(L.bot.dig(b, true), 12_000, () => L.listo() && L.bot.targetDigBlock && L.bot.stopDigging());
    return !solido(pos);
  }

  /** Camina en línea recta hasta el centro de una celda. Con `sigilo` no se puede caer del borde. */
  async function pisar(destino, t, { sigilo = false, saltar = false, limiteMs = 4_000, margen = 0.22 } = {}) {
    const bot = L.bot;
    const meta = destino.offset(0.5, 0, 0.5);
    const fin = Date.now() + limiteMs;
    bot.setControlState('sneak', sigilo);
    try {
      while (llano(bot.entity.position, meta) > margen) {
        verificar(t);
        if (Date.now() > fin) return false;
        if (corriendo && !subiendoTorre) { await esquivar(t); return false; }
        await bot.look(giroHacia(meta), 0, true);
        bot.setControlState('forward', true);
        bot.setControlState('jump', saltar && bot.entity.onGround);
        await bot.waitForTicks(1);
        if (bot.entity.position.y < destino.y - 3.5) throw new Error('me caí');
      }
      return true;
    } finally {
      bot.setControlState('forward', false);
      bot.setControlState('jump', false);
      bot.setControlState('sneak', false);
    }
  }

  /**
   * Avanza en línea recta haga falta lo que haga falta: pone bloques si no hay suelo, pica si hay pared, sube y baja escalones.
   * Siempre agachada sobre el vacío. `parar()` permite terminar antes (por ejemplo, al ver la otra isla).
   */
  async function caminoRecto(destino, t, { parar = null, alto = null } = {}) {
    const bot = L.bot;
    let aqui = celda();
    let bloqueada = 0;
    let construido = false; // ¿el suelo que pisa lo puso ella?
    estado.enPuente = true;
    bot.pathfinder.setGoal(null);
    try {
      await pisar(aqui, t, { sigilo: true });
      for (let paso = 0; paso < 400; paso++) {
        verificar(t);
        if (await esquivar(t) || celda().distanceTo(aqui) > 2) aqui = celda(); // se apartó del aliento del dragón: sigue desde donde quedó
        if (parar?.(aqui, construido)) return true;
        const dx = Math.floor(destino.x) - aqui.x;
        const dz = Math.floor(destino.z) - aqui.z;
        if (!dx && !dz) return true;
        if (bot.health < 9) await curarse(t, 14);
        const porX = new Vec3(Math.sign(dx), 0, 0);
        const porZ = new Vec3(0, 0, Math.sign(dz));
        const opciones = (Math.abs(dx) >= Math.abs(dz) ? [porX, porZ] : [porZ, porX]).filter((d) => d.x || d.z);
        let avanzo = false;
        for (const d of opciones) {
          let sig = aqui.plus(d);
          if (nombreDe(sig) === 'lava' || nombreDe(sig.offset(0, 1, 0)) === 'lava') { // lava a la altura del cuerpo: la tapa
            if (!(await ponerEn(sig))) continue;
          }
          // Un escalón de subida, salvo que tenga que mantener la altura.
          if (alto === null && solido(sig) && !solido(sig.offset(0, 1, 0)) && !solido(sig.offset(0, 2, 0)) && !solido(aqui.offset(0, 2, 0))) {
            if (await pisar(sig.offset(0, 1, 0), t, { saltar: true })) { construido = false; aqui = sig.offset(0, 1, 0); avanzo = true; break; }
          }
          if (!(await quitar(sig.offset(0, 1, 0))) || !(await quitar(sig))) continue;
          const caida = caidaEn(sig, 4);
          if (caida > 0 && caida < 3 && alto === null) { // escalón de bajada sin peligro
            await pisar(sig, t);
            await dormir(250);
            aqui = celda();
            construido = false;
            avanzo = true;
            break;
          }
          if (caida > 0 && !(await ponerEn(sig.offset(0, -1, 0)))) continue;
          construido = caida > 0;
          if (!(await pisar(sig, t, { sigilo: true, limiteMs: 5_000 }))) continue;
          aqui = sig;
          avanzo = true;
          break;
        }
        bloqueada = avanzo ? 0 : bloqueada + 1;
        if (bloqueada >= 3) throw new Error('no encuentro paso');
      }
      return false;
    } finally {
      estado.enPuente = false;
      if (L.listo()) soltar();
    }
  }

  let subiendoTorre = false;
  /** Sube en vertical saltando y poniendo un bloque debajo, hasta que los pies estén en `y`. */
  async function subirTorre(y, t) {
    const bot = L.bot;
    estado.enPuente = true;
    subiendoTorre = true;
    bot.pathfinder.setGoal(null);
    try {
      for (let i = 0, fallos = 0; celda().y < y && fallos < 5; i++) {
        verificar(t);
        const base = celda();
        await pisar(base, t, { sigilo: true });
        if (!(await quitar(base.offset(0, 2, 0)))) return false;
        const pila = pilasDeBloques()[0];
        if (!pila) throw new Error('me quedé sin bloques');
        if (bot.heldItem?.name !== pila.name) await bot.equip(pila, 'hand');
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        bot.setControlState('jump', true);
        for (let k = 0; k < 14 && bot.entity.position.y < base.y + 1.02; k++) await bot.waitForTicks(1);
        bot.setControlState('jump', false);
        const apoyo = bot.blockAt(base.offset(0, -1, 0));
        if (apoyo?.boundingBox === 'block') await L.conLimite(bot._placeBlockWithOptions(apoyo, new Vec3(0, 1, 0), { swingArm: 'right', forceLook: 'ignore' }), 2_000).catch(() => {});
        for (let k = 0; k < 20 && !bot.entity.onGround; k++) await bot.waitForTicks(1);
        fallos = celda().y > base.y ? 0 : fallos + 1;
      }
      return celda().y >= y;
    } finally {
      subiendoTorre = false;
      estado.enPuente = false;
      if (L.listo()) soltar();
    }
  }

  /** Primero andando con cuidado; si no hay camino, en línea recta construyendo. */
  async function llegarComoSea(destino, rango, t) {
    const meta = destino.y === undefined ? new goals.GoalNearXZ(destino.x, destino.z, rango) : L.cerca(destino, rango);
    if (meta.isEnd(L.bot.entity.position.floored())) return;
    try {
      for (let vez = 0; ; vez++) {
        try {
          await L.irHasta(meta, t, { limiteMs: 60_000, intentos: 1 });
          return;
        } catch (err) { // la interrumpió el aliento del dragón: eso no es que falte camino
          verificar(t);
          const apartada = await esquivar(t);
          if (vez >= 4 || !(apartada || /goal was changed/.test(err.message))) throw err;
        }
      }
    } catch (err) {
      verificar(t);
      console.log(`[Aventura] Andando no llego (${err.message}): construyo camino.`);
      await juntarBloques(Math.min(64, Math.round(llano(L.bot.entity.position, destino)) + 6), t);
      await caminoRecto(destino, t, { parar: (p) => llano(p, destino) <= rango });
    }
  }

  // ========================================================================== Curarse
  const NOCIVO = /^(rotten_flesh|spider_eye|poisonous_potato|pufferfish|suspicious_stew|chorus_fruit)$/;
  const comida = () => L.bot.inventory.items().filter((i) => L.bot.registry.foodsByName[i.name] && !NOCIVO.test(i.name));

  /** Come y espera hasta recuperar `meta` de vida. Devuelve false si no tiene con qué. */
  async function curarse(t, meta = 16, { apartarse = null } = {}) {
    const bot = L.bot;
    const fin = Date.now() + 45_000;
    let avisado = false;
    while (bot.health < meta && Date.now() < fin) {
      verificar(t);
      if (apartarse && (await apartarse())) continue;
      const dorada = comida().find((i) => /golden_apple$/.test(i.name));
      const normal = comida().find((i) => !/golden_apple$/.test(i.name));
      const comer = bot.health < 12 && dorada ? dorada : bot.food < 20 ? normal || dorada : null;
      if (comer) {
        if (!avisado) decir(L.fresca(['Espera, primero me curo.', 'Voy mal de vida. Como algo y sigo.', 'Así no puedo pelear, déjame curarme.']));
        avisado = true;
        await bot.autoEat.eat({ food: comer }).catch(() => dormir(500));
      } else if (bot.food < 18) return false; // sin comida la vida no vuelve sola
      else await dormir(500);
    }
    return bot.health >= Math.min(meta, 14);
  }

  // ========================================================================== Portales
  const PORTALES = { overworld: ['nether_portal', 'end_portal'], the_nether: ['nether_portal'], the_end: ['end_portal'] };
  const portalConocido = {}; // dimensión -> dónde vio el último portal
  const idsPortal = (nombres) => nombres.map((n) => L.bot.registry.blocksByName[n]?.id).filter((x) => x !== undefined);

  /** El trozo más bajo del portal más cercano. */
  function buscarPortal(tipos = PORTALES[dim()] || [], distancia = 64) {
    const yo = L.bot.entity.position;
    const trozos = L.bot.findBlocks({ matching: idsPortal(tipos), maxDistance: distancia, count: 64 });
    if (!trozos.length) return null;
    const cercano = trozos.reduce((a, b) => (b.distanceTo(yo) < a.distanceTo(yo) ? b : a));
    const mio = trozos.filter((p) => p.distanceTo(cercano) < 6).sort((a, b) => a.y - b.y || a.distanceTo(yo) - b.distanceTo(yo))[0];
    portalConocido[dim()] = mio;
    return mio;
  }

  /** Celda libre justo delante de un portal del Nether: de canto se choca con el marco de obsidiana. */
  function frenteA(trozo, n = 1) {
    const b = L.bot.blockAt(trozo);
    if (b?.name !== 'nether_portal') return null;
    const normal = b.getProperties().axis === 'x' ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0);
    const yo = L.bot.entity.position;
    return [normal, normal.scaled(-1)].map((v) => trozo.plus(v.scaled(n)))
      .filter((p) => !solido(p) && !solido(p.offset(0, 1, 0)) && caidaEn(p, 2) < 2)
      .sort((a, b2) => a.distanceTo(yo) - b2.distanceTo(yo))[0] || null;
  }

  /** Junto al portal del End, pero a su altura: desde el suelo de al lado el marco queda a casi dos bloques y no se puede subir. */
  class GoalBorde extends goals.Goal {
    constructor(p) { super(); this.p = p; }
    heuristic(n) { return Math.hypot(n.x - this.p.x, n.z - this.p.z) + Math.abs(n.y - this.p.y); }
    isEnd(n) { return n.y >= this.p.y && n.y <= this.p.y + 2 && Math.hypot(n.x - this.p.x, n.z - this.p.z) <= 2.5; }
  }

  const A_DONDE = { overworld: 'el mundo normal', the_nether: 'el Nether', the_end: 'el End' };

  /** Camina hasta un portal y lo cruza. `hacia`: 'nether', 'end' o vacío (el que haya). */
  async function cruzarPortal(hacia, t) {
    const bot = L.bot;
    const antes = dim();
    const tipos = hacia === 'nether' && antes === 'overworld' ? ['nether_portal'] : hacia === 'end' && antes === 'overworld' ? ['end_portal'] : PORTALES[antes] || [];
    let portal = buscarPortal(tipos);
    if (!portal && portalConocido[antes]) {
      await llegarComoSea(portalConocido[antes], 8, t);
      portal = buscarPortal(tipos);
    }
    if (!portal) {
      const apagado = antes === 'overworld' && hacia === 'end' && bot.findBlock({ matching: idsPortal(['end_portal_frame']), maxDistance: 48 });
      decir(apagado ? 'Este portal está apagado: le faltan ojos de ender.' : antes === 'the_end' ? 'No veo la salida. El portal del End solo se abre al vencer al dragón.' : 'No veo ningún portal encendido por aquí. Llévame a uno y lo cruzo.');
      return false;
    }
    if (enPeligro() || nombreDe(portal) === 'end_portal') await curarse(t, 14);
    console.log(`[Portal] Voy al ${nombreDe(portal)} en ${portal}.`);
    const alLado = (p) => (nombreDe(p) === 'end_portal' ? new GoalBorde(p) : L.cerca(p, 1.5));
    if (antes === 'overworld' && nombreDe(portal) === 'nether_portal') await L.prepararNether(t).catch((err) => { verificar(t); console.log(`[Oro] ${err.message}`); });
    // El del End está rodeado por su marco (o por la fuente): basta con llegar al borde y dar el paso.
    try {
      await L.irHasta(alLado(portal), t, { limiteMs: 60_000, intentos: 2 });
    } catch {
      verificar(t);
      try {
        // En alto y sin escalera: sube apilando bloques. En línea recta acabaría cavando por debajo del portal.
        if (portal.y > celda().y) {
          await juntarBloques(12, t);
          await L.irHasta(alLado(portal), t, { limiteMs: 90_000, intentos: 2, movimientos: L.movimientosEscalada() });
        } else await llegarComoSea(portal, 3, t);
      } catch (err) {
        verificar(t);
        console.log(`[Portal] No llego: ${err.message}`);
        decir('Veo el portal, pero no encuentro cómo llegar hasta él. ¿Me abres paso?', { recordar: true });
        return false;
      }
    }
    let dentro = false; // ¿llegó a pisar el portal de verdad?
    const pisaPortal = () => [0, -1].some((y) => tipos.includes(nombreDe(celda().offset(0, y, 0))));
    for (let intento = 0; intento < 4 && dim() === antes; intento++) {
      verificar(t);
      const trozo = buscarPortal(tipos) || portal;
      const frente = !pisaPortal() && frenteA(trozo);
      if (nombreDe(trozo) === 'end_portal' && !alLado(trozo).isEnd(celda())) await L.irHasta(alLado(trozo), t, { limiteMs: 20_000, intentos: 1 }).catch(() => verificar(t));
      if (frente) await L.irHasta(L.cerca(frente, 0.8), t, { limiteMs: 10_000, intentos: 1 }).catch(() => verificar(t));
      estado.enPuente = true; // que ningún instinto la saque del portal
      try {
        bot.pathfinder.setGoal(null);
        await pisar(trozo, t, { saltar: nombreDe(trozo) === 'end_portal' || trozo.y > celda().y, limiteMs: 5_000, margen: 0.3 }).catch((err) => { if (dim() === antes) throw err; });
        for (let i = 0; i < 40 && dim() === antes; i++) { // el del Nether tarda 4 s en llevarte
          if (pisaPortal()) dentro = true;
          else if (i > 12) break; // no está dentro: esperar aquí no sirve
          // El portal mide un bloque de grosor: con el impulso se pasaba al otro lado. Vuelve al centro y se queda.
          if (nombreDe(trozo) === 'nether_portal' && llano(bot.entity.position, trozo.offset(0.5, 0, 0.5)) > 0.3) await pisar(trozo, t, { sigilo: true, limiteMs: 1_500, margen: 0.15 }).catch((err) => { if (dim() === antes) throw err; });
          await dormir(250);
          verificar(t);
        }
      } finally {
        estado.enPuente = false;
        soltar();
      }
      if (dim() === antes) { // recién llegada, el portal no vuelve a funcionar hasta salir y entrar
        console.log(`[Portal] Intento ${intento + 1} sin cruzar: estoy en ${bot.entity.position}, el portal en ${trozo}${dentro ? ' (lo pisé)' : ''}.`);
        const salida = frenteA(trozo, 2) || LADOS.map((l) => trozo.plus(l.scaled(2))).find((p) => !solido(p) && caidaEn(p, 3) < 3 && !/portal/.test(nombreDe(p)));
        if (salida) await L.irHasta(L.cerca(salida, 0.8), t, { limiteMs: 8_000, intentos: 1 }).catch(() => verificar(t));
        await dormir(600);
      }
    }
    if (dim() === antes) {
      decir(dentro ? 'Me metí al portal, pero no me llevó a ningún lado.' : 'Tengo el portal al lado, pero no consigo entrar. Algo me estorba.');
      return false;
    }
    await L.conLimite(bot.waitForChunksToLoad(), 12_000).catch(() => {});
    L.alCambiarDimension();
    portalConocido[dim()] ||= bot.entity.position.floored();
    console.log(`[Portal] Llegué a ${A_DONDE[dim()] || dim()}.`);
    L.registrarAccion(`Cruzó un portal hacia ${A_DONDE[dim()] || dim()}`);
    // Se aparta del portal para no volver sin querer.
    const borde = [2, 3].flatMap((n) => LADOS.map((l) => celda().plus(l.scaled(n)))).find((p) => !solido(p) && !solido(p.offset(0, 1, 0)) && caidaEn(p, 2) === 0);
    if (borde && dim() !== 'the_end') await L.irHasta(L.cerca(borde, 0.8), t, { limiteMs: 8_000, intentos: 1 }).catch(() => verificar(t));
    decir(L.fresca({
      the_nether: ['Ya estamos en el Nether. Despacio, que aquí todo quema.', 'Qué calor. Voy con cuidado, no te acerques a la lava.'],
      the_end: ['Esto es el End... Lejos del borde, por favor.', 'Llegamos al End. No mires a los endermans.'],
      overworld: ['Por fin, cielo de verdad.', 'De vuelta en casa. Extrañaba el pasto.']
    }[dim()] || ['Ya crucé.']), { recordar: true });
    return true;
  }

  // ========================================================================== Lava
  /** Si cae en lava o se quema: sale por el lado más corto, sin esperar a nada. */
  let saliendoDeLava = false;
  async function instintoLava() {
    const bot = L.bot;
    const yo = bot.entity;
    if (!yo.isInLava || saliendoDeLava) return;
    saliendoDeLava = true;
    console.log('[Lava] ¡Cayó en lava! Sale por la orilla más cercana.');
    try {
      bot.pathfinder.setGoal(null);
      const pocion = bot.inventory.items().find((i) => i.name === 'potion' && /fire_resistance/.test(JSON.stringify(i.components || i.nbt || '')));
      const aqui = celda();
      let orilla = null;
      for (let r = 1; r <= 7 && !orilla; r++) {
        for (let x = -r; x <= r && !orilla; x++) for (let z = -r; z <= r && !orilla; z++) {
          if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
          for (const y of [0, 1, 2, -1]) {
            const p = aqui.offset(x, y, z);
            if (solido(p.offset(0, -1, 0)) && !solido(p) && !solido(p.offset(0, 1, 0)) && nombreDe(p) !== 'lava') { orilla = p; break; }
          }
        }
      }
      if (pocion && !orilla) await bot.equip(pocion, 'hand').then(() => bot.consume()).catch(() => {});
      const fin = Date.now() + 6_000;
      while (L.listo() && bot.health > 0 && Date.now() < fin && (yo.isInLava || !bot.entity.onGround)) {
        if (orilla) await bot.look(giroHacia(orilla.offset(0.5, 0, 0.5)), 0, true);
        bot.setControlState('jump', true);
        bot.setControlState('forward', true);
        await bot.waitForTicks(1);
      }
    } finally {
      saliendoDeLava = false;
      soltar();
    }
  }

  // ========================================================================== Puentes
  /** Puente en línea recta: hacia un punto o, sin él, hacia donde mira el jugador, hasta volver a pisar tierra firme. */
  async function puente(destino, t, largo = 60) {
    const bot = L.bot;
    const jugador = L.jugador();
    const yaw = jugador ? jugador.yaw : bot.entity.yaw;
    const frente = Math.abs(Math.sin(yaw)) > Math.abs(Math.cos(yaw)) ? new Vec3(-Math.sign(Math.sin(yaw)), 0, 0) : new Vec3(0, 0, -Math.sign(Math.cos(yaw)));
    const meta = destino || celda().plus(frente.scaled(largo));
    const hacen = destino ? Math.min(48, Math.max(12, Math.round(llano(celda(), meta)))) : 16;
    if (cuantosBloques() < hacen && !(await juntarBloques(Math.max(hacen, 32), t))) {
      decir('No tengo bloques suficientes para un puente, y sin bloques no me asomo.');
      return false;
    }
    let sobreVacio = 0;
    let firme = 0;
    const antes = cuantosBloques();
    const llego = await caminoRecto(meta, t, {
      parar: (_p, puesto) => {
        if (destino) return false;
        sobreVacio += puesto ? 1 : 0;
        firme = puesto ? 0 : firme + 1;
        return sobreVacio >= 2 && firme >= 3; // ya cruzó y lleva tres pasos en tierra
      }
    }).catch((err) => {
      verificar(t);
      console.log(`[Puente] ${err.message}`);
      return false;
    });
    const usados = antes - cuantosBloques();
    if (llego) decir(L.fresca([`Puente listo, usé ${Math.max(usados, 0)} bloques. Pasa agachado.`, 'Ya se puede cruzar. No corras, que es angosto.']), { resultado: true });
    else decir(cuantosBloques() === 0 ? 'Me quedé sin bloques a mitad del puente.' : 'No pude terminar el puente por ahí.');
    return llego;
  }

  /** "Ven" cuando entre los dos hay vacío o lava: se construye su propio paso, recto y agachada. */
  async function alcanzar(t) {
    const jugador = L.jugador();
    if (!jugador) return false;
    const falta = Math.round(llano(L.bot.entity.position, jugador.position));
    if (cuantosBloques() < Math.min(falta, 20) && !(await juntarBloques(Math.min(48, falta + 4), t))) {
      // Sin bloques: por si hay un rodeo, lo piensa con calma antes de pedir ayuda.
      L.bot.pathfinder.thinkTimeout = 20_000;
      const rodeo = await L.irHasta(L.cerca(jugador.position, 3), t, { limiteMs: 60_000, intentos: 1 }).then(() => true, () => { verificar(t); return false; });
      if (rodeo) return true;
      decir(L.fresca(['Hay un vacío entre los dos y no tengo bloques para cruzar. ¿Me pasas algunos?', 'Sin bloques no cruzo eso, me puedo caer. ¿Me lanzas unos?']), { recordar: true });
      return false;
    }
    return caminoRecto(jugador.position.clone(), t, { parar: (p, puesto) => !puesto && llano(p, (L.jugador() || jugador).position) < 4 }).catch((err) => {
      verificar(t);
      console.log(`[Aventura] ${err.message}`);
      return false;
    });
  }

  // ========================================================================== Arco
  /** Ángulo para que una flecha a tope caiga a `d` bloques y `dy` de altura. null = fuera de alcance. */
  function anguloFlecha(d, dy, radioTorre = 0) {
    // Con `radioTorre`, el blanco está sobre una torre: la flecha tiene que pasar por encima del borde, no chocar con él.
    let mejor = null;
    for (let g = -80; g <= 86; g += 0.25) {
      const a = (g * Math.PI) / 180;
      let x = 0, y = 0, vx = 3 * Math.cos(a), vy = 3 * Math.sin(a), n = 0;
      let choca = false;
      while (x < d && n < 140) {
        x += vx; y += vy;
        if (radioTorre && x > d - radioTorre - 0.5 && y < dy - 0.8) { choca = true; break; }
        if (x >= d) y -= vy * ((x - d) / Math.max(vx, 1e-6));
        vx *= 0.99; vy = vy * 0.99 - 0.05;
        n++;
      }
      if (choca || x < d) continue;
      const error = Math.abs(y - dy);
      if (!mejor || error < mejor.error - 0.01) mejor = { a, error, ticks: n };
    }
    return mejor && mejor.error < 1.2 ? mejor : null;
  }

  const tieneArco = () => contar('bow') > 0 && ['arrow', 'spectral_arrow', 'tipped_arrow'].some((f) => contar(f) > 0);

  /** Tensa y dispara a un punto (`objetivo()` se vuelve a mirar al soltar, para adelantarse si se mueve). */
  async function flechazo(objetivo, t, radioTorre = 0) {
    const bot = L.bot;
    const arco = bot.inventory.items().find((i) => i.name === 'bow');
    if (!arco) return false;
    if (bot.heldItem?.name !== 'bow') await bot.equip(arco, 'hand');
    const primero = objetivo(0);
    if (!primero) return false;
    await bot.lookAt(primero, true);
    bot.activateItem();
    for (let i = 0; i < 22; i++) {
      await bot.waitForTicks(1);
      if (corriendo) return true; // el disparo puede esperar
      const p = objetivo(0);
      if (p) await bot.lookAt(p, true);
    }
    verificar(t);
    const ojos = () => bot.entity.position.offset(0, 1.52, 0);
    let p = objetivo(0);
    let tiro = p && anguloFlecha(llano(ojos(), p), p.y - ojos().y, radioTorre);
    if (tiro) { p = objetivo(tiro.ticks) || p; tiro = anguloFlecha(llano(ojos(), p), p.y - ojos().y, radioTorre) || tiro; }
    if (tiro) await bot.look(giroHacia(p), tiro.a, true);
    await bot.waitForTicks(1);
    bot.deactivateItem();
    return Boolean(tiro);
  }

  // ========================================================================== El dragón
  const dragon = () => Object.values(L.bot.entities).find((e) => e.name === 'ender_dragon');
  const cristales = () => Object.values(L.bot.entities).filter((e) => e.name === 'end_crystal' && Math.hypot(e.position.x, e.position.z) < 80);
  const nubes = () => Object.values(L.bot.entities).filter((e) => e.name === 'area_effect_cloud' || e.name === 'dragon_fireball');
  const POSADO = new Set([5, 6, 7]);
  const fase = (d) => Number(d.metadata?.[L.indiceMeta('ender_dragon', 'phase')] ?? 0);
  const posado = (d) => POSADO.has(fase(d));
  // El dragón "mira" al revés que los demás: la cabeza va hacia (sen, cos) de su giro, y la cola al otro lado.
  const cabeza = (d) => d.position.offset(Math.sin(d.yaw) * 7, 0, Math.cos(d.yaw) * 7);
  const cola = (d) => d.position.offset(-Math.sin(d.yaw) * 4, 0, -Math.cos(d.yaw) * 4);

  /** Altura del suelo de la isla en ese punto (sin contar las torres), o null si es vacío. */
  function suelo(x, z) {
    for (let y = 85; y > 40; y--) {
      const b = L.bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z)));
      if (b?.boundingBox === 'block') return /obsidian|iron_bars/.test(b.name) ? null : y + 1;
    }
    return null;
  }

  const colgada = () => { const raso = Math.min(...CLAROS.map(([a, b]) => suelo(a, b) ?? 999)) + 4; return raso < 200 && celda().y > raso + 4 ? raso : null; };
  /** true = está en el suelo (o consiguió bajar). Arriba no se junta material: picaría el puente que la sostiene. */
  async function bajarSiColgada(t) {
    for (let i = 0; i < 3; i++) {
      await esquivar(t);
      const raso = colgada();
      if (raso === null) return true;
      await bajarTorre(raso, t).catch((err) => { verificar(t); console.log(`[Dragón] Al bajar: ${err.message}`); });
    }
    return colgada() === null;
  }

  /** Va a ese punto por la superficie: con solo x y z se conformaba con llegar por debajo, cavando túneles. */
  async function irPorArriba(x, z, rango, t, limiteMs = 25_000) {
    await dejarPilar(t);
    // ¿Colgada en lo alto de algo que construyó? Primero abajo: desde ahí el buscador de rutas no encuentra nada.
    await bajarSiColgada(t);
    let y = suelo(x, z);
    for (let k = 0.9; y === null && k > 0.3; k -= 0.15) { y = suelo(x * k, z * k); if (y !== null) { x *= k; z *= k; } }
    const meta = y === null ? new goals.GoalNearXZ(x, z, rango) : new goals.GoalNear(x, y, z, rango);
    return L.irHasta(meta, t, { limiteMs, intentos: 1 }).then(() => true, async (err) => {
      verificar(t);
      if (corriendo) await esquivar(t);
      else await dormir(250);
      if (!/goal was changed/.test(err.message)) console.log(`[Dragón] No llegué a (${Math.round(x)}, ${y}, ${Math.round(z)}) desde ${L.bot.entity.position.floored()}: ${err.message}`);
      return false;
    });
  }

  const enterrada = () => Boolean(L.bot.world.raycast(L.bot.entity.position.offset(0, 1.9, 0), new Vec3(0, 1, 0), 30));

  // ¿Cuánto se extiende la nube? Las de las bolas del dragón crecen hasta unos 7 bloques.
  const radioNube = (n) => Math.min(8, Number(n.metadata?.[L.indiceMeta('area_effect_cloud', 'radius')]) || 5) + 0.7;
  // La nube mide medio bloque de alto: a dos bloques por encima ya no toca. La bola, en cambio, viene cayendo.
  const encimaDe = (p) => nubes().some((n) => {
    const alto = p.y - n.position.y;
    return llano(n.position, p) < radioNube(n) && (n.name === 'dragon_fireball' ? Math.abs(alto) < 6 : alto < 1.3 && alto > -2.5);
  });
  /** Suelo a la altura de sus pies, del bloque que sea (la plataforma de llegada es de obsidiana). null = no se puede pisar. */
  function pisable(x, z, y) {
    for (let h = Math.floor(y) + 2; h >= Math.floor(y) - 3; h--) {
      const p = new Vec3(Math.floor(x), h, Math.floor(z));
      if (solido(p)) return !solido(p.offset(0, 1, 0)) && !solido(p.offset(0, 2, 0)) ? h + 1 : null;
    }
    return null;
  }

  /** Reflejo contra el aliento: quita 4 de vida cada segundo, así que corre ya, aunque esté comiendo o tensando el arco. */
  let corriendo = false;
  async function reflejoAliento() {
    const bot = L.bot;
    if (corriendo || !L.listo() || bot.health <= 0 || !encimaDe(bot.entity.position)) return;
    corriendo = true;
    try {
      if (bot.targetDigBlock) bot.stopDigging();
      if (bot.pathfinder.goal) bot.pathfinder.setGoal(null);
      if (bot.usingHeldItem && !bot.autoEat.isEating) bot.deactivateItem();
      const fin = Date.now() + 3_000;
      while (L.listo() && bot.health > 0 && Date.now() < fin && encimaDe(bot.entity.position)) {
        const yo = bot.entity.position;
        const d = dragon();
        const malos = nubes().map((n) => n.position).concat(d && posado(d) ? [cabeza(d)] : []);
        let mejor = null;
        for (let k = 0; k < 16; k++) {
          const a = (k * Math.PI) / 8;
          // Camino llano y con suelo, hasta donde llegue: ni al vacío, ni contra la fuente o una torre.
          let fin = null;
          for (let r = 1; r <= 9; r++) {
            const q = { x: yo.x + Math.cos(a) * r, z: yo.z + Math.sin(a) * r };
            const s = pisable(q.x, q.z, yo.y);
            if (s === null || Math.abs(s - yo.y) > 1.6) break;
            fin = { ...q, y: s };
          }
          if (!fin || encimaDe(fin)) continue; // ese lado no la saca de la nube
          const puntos = Math.min(...malos.map((m) => llano(m, fin)));
          if (!mejor || puntos > mejor.puntos) mejor = { ...fin, puntos };
        }
        if (!mejor) { // rodeada (la plataforma es de 5x5): se sube a dos bloques, por encima de la nube
          if (cuantosBloques() < 2) break;
          console.log('[Dragón] Sin salida del aliento: me subo.');
          bot.autoEat.cancelEat?.();
          if (!pilar || llano(pilar, bot.entity.position) > 1.5) pilar = { x: bot.entity.position.x, z: bot.entity.position.z, base: celda().y };
          await subirTorre(celda().y + 2, { cancelada: false }).catch((err) => console.log(`[Dragón] ${err.message}`));
          break;
        }
        const giro = giroHacia(mejor);
        for (let k = 0; k < 12 && encimaDe(bot.entity.position); k++) {
          await bot.look(giro, 0, true);
          bot.setControlState('forward', true);
          bot.setControlState('sprint', true);
          bot.setControlState('jump', bot.entity.isCollidedHorizontally);
          await bot.waitForTicks(1);
        }
      }
    } finally {
      corriendo = false;
      soltar();
    }
  }
  let pilar = null; // el que apiló para librarse del aliento: { x, z, base }
  /** Pasado el aliento, baja de su pilar: desde arriba no hay camino a ningún sitio y se quedaba ahí. */
  async function dejarPilar(t) {
    const p = pilar;
    if (!p || corriendo) return;
    if (llano(p, L.bot.entity.position) > 1.5 || celda().y <= p.base) { pilar = null; return; }
    for (const fin = Date.now() + 15_000; encimaDe({ x: p.x, y: p.base, z: p.z }) && Date.now() < fin && !corriendo;) { await dormir(300); verificar(t); }
    if (corriendo) return;
    pilar = null;
    await bajarTorre(p.base, t).catch((err) => { verificar(t); console.log(`[Dragón] Al bajar del pilar: ${err.message}`); });
  }

  /** Espera a terminar de correr. true = tuvo que apartarse. */
  async function esquivar(t) {
    if (!corriendo) return false;
    while (corriendo) { await dormir(80); verificar(t); }
    return true;
  }

  // Cristales a los que ha disparado: se cuentan al desaparecer, aunque la flecha llegue tarde y ya esté con otra cosa.
  const apuntados = new Set();
  function contarRotos() {
    for (const id of apuntados) if (!L.bot.entities[id]) { apuntados.delete(id); estado.cristalesRotos++; }
  }

  let avisoJaula = false;
  const jaulaDe = (c) => {
    const centro = c.position.floored();
    const barrotes = [];
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let y = -1; y <= 3; y++) if (nombreDe(centro.offset(x, y, z)) === 'iron_bars') barrotes.push(centro.offset(x, y, z));
    return barrotes;
  };

  /** Camino por lo que ella misma construyó (a su altura) hasta una columna por la que se pueda bajar. null = no hay. */
  function haciaColumna() {
    const inicio = celda();
    const vistos = new Set([String(inicio)]);
    const cola = [[inicio, []]];
    while (cola.length && vistos.size < 80) {
      const [aqui, camino] = cola.shift();
      if (camino.length && [-1, -2, -3, -4].every((y) => solido(aqui.offset(0, y, 0)))) return camino;
      for (const l of LADOS) {
        const p = aqui.plus(l);
        if (vistos.has(String(p)) || !solido(p.offset(0, -1, 0)) || solido(p) || solido(p.offset(0, 1, 0))) continue;
        vistos.add(String(p));
        cola.push([p, [...camino, p]]);
      }
    }
    return null;
  }

  /** Baja quitando el bloque que pisa, de uno en uno. */
  async function bajarTorre(y, t) {
    const bot = L.bot;
    for (let i = 0; i < 60 && celda().y > y; i++) {
      verificar(t);
      if (await esquivar(t)) continue;
      let debajo = celda().offset(0, -1, 0);
      if (caidaEn(debajo, 4) > 2) { // está en el puente, no en la columna: vuelve andando por encima hasta ella
        const camino = haciaColumna();
        if (!camino) { console.log(`[Dragón] No veo por dónde bajar desde ${celda()}.`); return false; }
        for (const paso of camino) if (!(await pisar(paso, t, { sigilo: true, limiteMs: 3_000 }))) break;
        debajo = celda().offset(0, -1, 0);
        if (caidaEn(debajo, 4) > 2) continue;
      }
      if (!(await quitar(debajo))) { console.log(`[Dragón] No pude quitar ${nombreDe(debajo)} en ${debajo}.`); return false; }
      for (let k = 0; k < 20 && !bot.entity.onGround; k++) await bot.waitForTicks(1);
    }
    return true;
  }

  /**
   * Cristal enjaulado: torre a 15 bloques, puente hasta la jaula, quita barrotes, vuelve a la torre y le dispara de frente.
   * Desde ahí no falla, y queda fuera de la explosión (llega a 12 bloques). Después baja quitando su propia torre.
   */
  async function abrirJaula(cristal, t, vez = 1) {
    const bot = L.bot;
    const c = cristal.position;
    const r = Math.hypot(c.x, c.z) || 1;
    const punto = (d) => new Vec3(Math.floor(c.x * (1 - d / r)), 0, Math.floor(c.z * (1 - d / r)));
    if (!avisoJaula) decir(L.fresca(['Ese cristal está enjaulado. Subo a abrirla.', 'Tiene barrotes. Voy a abrir un hueco.']));
    avisoJaula = true;
    // Cada intento sube por otro sitio: el primero puede tener un hueco o algo construido encima.
    const lado = [0, 4, -4, 7, -7, 0][(vez - 1) % 6];
    const recto = punto([15, 15, 15, 14, 14, 18][(vez - 1) % 6]);
    const pie = new Vec3(Math.floor(recto.x - (c.z / r) * lado), 0, Math.floor(recto.z + (c.x / r) * lado));
    const y = suelo(pie.x, pie.z);
    if (y === null) return false;
    // Lo que pide esta torre: la subida, el puente hasta la jaula y unos de sobra. Las más altas pasan de 45.
    const hacen = Math.max(0, Math.floor(c.y) - y) + 14;
    if (cuantosBloques() < hacen && !(await bajarSiColgada(t))) return false;
    for (let i = 0; i < 2 && cuantosBloques() < hacen; i++) await juntarBloques(hacen + 8, t);
    if (cuantosBloques() < hacen) return false;
    let llego = false;
    for (let i = 0; i < 2 && !llego; i++) {
      while (corriendo || encimaDe({ x: pie.x, y, z: pie.z })) { await dormir(300); verificar(t); if (bot.health < 13) return false; }
      llego = await irPorArriba(pie.x + 0.5, pie.z + 0.5, 1, t);
    }
    if (!llego) return false;
    const base = celda().y;
    const torre = celda();
    const alto = Math.floor(c.y);
    let abiertos = 0;
    try {
      if (!(await subirTorre(alto, t))) return false;
      await caminoRecto(punto(4.6), t, { alto });
      const ojos = () => bot.entity.position.offset(0, 1.6, 0);
      for (const b of jaulaDe(cristal).filter((q) => q.y >= alto && q.y <= alto + 2).sort((a, q) => a.distanceTo(ojos()) - q.distanceTo(ojos())).slice(0, 12)) {
        verificar(t);
        if (b.offset(0.5, 0.5, 0.5).distanceTo(ojos()) > 4.8) continue;
        if (await quitar(b).catch(() => false)) abiertos++;
      }
      await caminoRecto(torre, t, { alto });
      console.log(`[Dragón] Jaula abierta (${abiertos} barrotes). Disparo desde ${llano(bot.entity.position, c).toFixed(0)} bloques.`);
      for (let i = 0; i < 6 && bot.entities[cristal.id] && flechas() > 0; i++) {
        apuntados.add(cristal.id);
        await flechazo(() => c.offset(0, 1, 0), t);
        await dormir(700);
      }
      if (!bot.entities[cristal.id]) console.log(`[Dragón] Cristal enjaulado roto. Quedan ${cristales().length}.`);
    } finally {
      if (L.listo() && bot.health > 0) await bajarTorre(base, t).catch((err) => console.log(`[Dragón] Al bajar: ${err.message}`));
    }
    return true;
  }

  const ALTO_TORRE = 12; // si un golpe del dragón la tira desde ahí, sobrevive
  /**
   * Estrategia de Luis: una torre en el centro de la isla y, desde arriba, todos los cristales sin barrotes. No camina entre
   * disparos ni cruza el aliento. Arriba se rodea de un murete para que el dragón no la tire. Los enjaulados, después, uno por uno.
   */
  async function torreCentral(t, imposibles) {
    const bot = L.bot;
    const abiertos = () => cristales().filter((c) => jaulaDe(c).length === 0 && (imposibles.get(c.id) || 0) < 8);
    if (cuantosBloques() < ALTO_TORRE + 14 && !(await juntarBloques(ALTO_TORRE + 24, t))) return false;
    let llego = false;
    for (const [x, z] of claros().slice(0, 4)) {
      llego = await irPorArriba(x + 0.5, z + 0.5, 1, t);
      if (llego) break;
    }
    if (!llego) return false;
    const base = celda().y;
    decir(L.fresca(['Hago una torre en el centro y les disparo desde arriba.', 'Desde el centro los tengo a todos a tiro. Subo.']));
    try {
      if (!(await subirTorre(base + ALTO_TORRE, t))) return false;
      const pies = celda();
      for (const l of LADOS) { // murete: primero el apoyo y encima el borde
        verificar(t);
        if (cuantosBloques() < 6) break;
        if (await ponerEn(pies.plus(l).offset(0, -1, 0)).catch(() => false)) await ponerEn(pies.plus(l)).catch(() => false);
      }
      console.log(`[Dragón] Torre central lista en ${pies}: ${abiertos().length} cristales a tiro.`);
      for (let vuelta = 0; vuelta < 5 && abiertos().length && flechas() > 0; vuelta++) {
        for (const c of abiertos()) {
          verificar(t);
          if (bot.health <= 0 || celda().y < base + ALTO_TORRE - 4) return false; // la tiraron
          await esquivar(t);
          if (bot.health < 12) await curarse(t, 16, { apartarse: () => esquivar(t) });
          if (!bot.entities[c.id]) continue;
          apuntados.add(c.id);
          const salio = await flechazo(() => c.position.offset(0, 1, 0), t, 4);
          for (let i = 0; i < 15 && bot.entities[c.id] && !corriendo; i++) await dormir(150);
          contarRotos();
          if (!bot.entities[c.id]) console.log(`[Dragón] Cristal roto desde el centro. Quedan ${cristales().length}.`);
          else imposibles.set(c.id, (imposibles.get(c.id) || 0) + (salio ? 1 : 2));
        }
      }
      return true;
    } finally {
      if (L.listo() && bot.health > 0 && celda().y > base + 1) await bajarTorre(base, t).catch((err) => console.log(`[Dragón] Al bajar: ${err.message}`));
    }
  }

  /** Dónde esperar: cerca de la fuente, en un lado sin nubes. */
  const CLAROS = [[9, 7], [-9, 7], [-9, -7], [9, -7], [14, 0], [-14, 0], [0, 14], [0, -14]];
  /** Los claros sin aliento, a ras de suelo (no encima de una torre vieja), del más cercano al más lejano. */
  function claros() {
    const con = CLAROS.map(([x, z]) => ({ x, z, y: suelo(x, z) })).filter((p) => p.y !== null);
    const raso = Math.min(...con.map((p) => p.y)) + 4;
    const yo = L.bot.entity.position;
    return con.filter((p) => p.y <= raso && !encimaDe(p)).sort((a, b) => llano(a, yo) - llano(b, yo)).map((p) => [p.x, p.z]);
  }
  const refugio = () => claros()[0] || [16, 12];
  const flechas = () => ['arrow', 'spectral_arrow', 'tipped_arrow'].reduce((n, f) => n + contar(f), 0);

  async function pelearDragon(t, { soloCristales = false } = {}) {
    const bot = L.bot;
    if (dim() !== 'the_end') {
      decir(`${soloCristales ? 'Los cristales están' : 'El dragón está'} en el End. Primero hay que cruzar ese portal.`);
      return false;
    }
    if (soloCristales && !tieneArco()) {
      decir(contar('bow') ? 'Tengo el arco, pero no flechas. ¿Me pasas unas cuantas?' : 'Para reventarlos necesito un arco y flechas. ¿Me los pasas?', { recordar: true });
      return false;
    }
    const arma = () => L.bot.inventory.items().concat(bot.heldItem || []).some((i) => i && /_(sword|axe)$/.test(i.name));
    if (!soloCristales && !arma()) {
      decir('¿Contra el dragón sin espada? No. Consígueme una y voy.');
      return false;
    }
    if (!tieneArco()) decir('No llevo arco con flechas: los cristales de las torres te tocan a ti. Yo le pego cuando se pose.');
    if (comida().length === 0) decir('No tengo comida para curarme. Si me pasas algo, mejor.');
    await curarse(t, 18);
    estado.luchandoDragon = true;
    const imposibles = new Map(); // cristal -> flechas falladas
    const intentosJaula = new Map(); // cristal -> { veces, hasta }: si una bola del dragón la espanta, lo reintenta
    const inicio = Date.now();
    const rotosAntes = estado.cristalesRotos;
    let torresHechas = 0;
    let ignorarTecho = 0;
    let sinVerlo = 0;
    let visto = Boolean(dragon());
    let golpes = 0;
    try {
      while (Date.now() - inicio < 25 * 60_000) {
        await dormir(50); // siempre cede el paso: una vuelta sin esperas congela a Luna entera (ni oye ni se mueve)
        verificar(t);
        contarRotos();
        if (dim() !== 'the_end' || bot.health <= 0) return false;
        const d = dragon();
        visto ||= Boolean(d);
        // Lo primero, seguir viva.
        if (await esquivar(t)) continue;
        if (bot.health < 13) {
          const curada = await curarse(t, 18, { apartarse: () => esquivar(t) });
          if (!curada && bot.health < 8) {
            decir('No me queda comida y voy muy mal de vida. Me aparto, no quiero morir aquí.');
            await L.irHasta(new goals.GoalNearXZ(30, 30, 6), t, { limiteMs: 20_000, intentos: 1 }).catch(() => verificar(t));
            return false;
          }
          continue;
        }
        const yo = bot.entity.position;
        // La isla empieza en el borde, y a veces bajo tierra: primero a la superficie, cerca del centro.
        const bajoTecho = Date.now() > ignorarTecho && enterrada();
        if (bajoTecho && Math.hypot(yo.x, yo.z) <= 55) { // bajo un saliente o su propia torre: sale a un claro; si no puede, sigue peleando
          const [cx, cz] = refugio();
          await irPorArriba(cx, cz, 2, t);
          if (enterrada()) ignorarTecho = Date.now() + 20_000;
          continue;
        }
        if (Math.hypot(yo.x, yo.z) > 55) {
          if (!(await irPorArriba(yo.x * (Math.hypot(yo.x, yo.z) > 55 ? 0.35 : 0.8), yo.z * (Math.hypot(yo.x, yo.z) > 55 ? 0.35 : 0.8) + 4, 4, t, 90_000)) && Math.hypot(yo.x, yo.z) > 70) {
            await llegarComoSea(new Vec3(0, undefined, 0), 40, t).catch((err) => { verificar(t); console.log(`[Dragón] ${err.message}`); });
          }
          continue;
        }
        if (soloCristales) {
          const quedan = cristales().length;
          const porRomper = cristales().filter((c) => (imposibles.get(c.id) || 0) < 8 || (jaulaDe(c).length > 0 && (intentosJaula.get(c.id)?.veces || 0) < 6));
          if (!quedan && Date.now() - inicio < 4_000) { await dormir(400); continue; } // recién llegada tardan en verse
          if (!quedan && estado.cristalesRotos === rotosAntes) { // no rompió ninguno: no se lo apunta
            decir('No veo ningún cristal en las torres. Parece que ya estaban rotos.', { recordar: true });
            return true;
          }
          if (!quedan) {
            decir(L.fresca(['Ya no queda ningún cristal. Ahora sí, a por el dragón.', 'Todos los cristales rotos. El dragón ya no se cura.']), { resultado: true });
            return true;
          }
          if (!porRomper.length || !tieneArco()) {
            decir(`${tieneArco() ? 'A los que faltan no les llego' : 'Me quedé sin flechas'}. Quedan ${quedan}.`, { recordar: true });
            return false;
          }
        }
        if (!d && !soloCristales) {
          sinVerlo++;
          const salida = bot.findBlock({ matching: idsPortal(['end_portal']), maxDistance: 64 });
          if (salida && (visto || sinVerlo > 6)) {
            portalConocido.the_end = salida.position;
            if (visto) {
              decir(L.fresca(['¡Cayó! ¡El dragón cayó! No lo puedo creer.', '¡Lo logramos! ¡Vencimos al dragón!']), { resultado: true });
              L.registrarAccion('Venció al dragón del End');
            } else decir('Aquí ya no hay dragón: la salida está abierta.', { resultado: true });
            return true;
          }
          if (sinVerlo > 40) {
            decir('No veo al dragón por ningún lado.');
            return false;
          }
          await dormir(500);
          continue;
        }
        sinVerlo = 0;

        // Posado: es el momento de pegarle, por el costado (el aliento sale por la cabeza).
        if (d && posado(d) && arma()) {
          const sitio = cola(d);
          if (bot.health < 15 || encimaDe(sitio)) { await curarse(t, 18, { apartarse: () => esquivar(t) }); if (encimaDe(sitio)) await dormir(300); continue; }
          if (llano(bot.entity.position, sitio) > 2.5) await irPorArriba(sitio.x, sitio.z, 1.5, t, 6_000);
          const blanco = dragon();
          if (blanco && bot.entity.position.distanceTo(blanco.position) < 8) {
            await L.equiparArma().catch(() => {});
            await bot.lookAt(blanco.position.offset(0, 1.5, 0), true);
            bot.attack(blanco);
            golpes++;
            await dormir(650);
          }
          continue;
        }

        // Volando: primero los cristales que lo curan. Desde una torre en el centro; los que queden, de uno en uno y desde lejos (explotan).
        for (const c of cristales()) if (jaulaDe(c).length && (imposibles.get(c.id) || 0) < 3) imposibles.set(c.id, 3); // con barrotes no vale la pena gastar flechas
        if (tieneArco() && torresHechas < 2 && bot.health >= 16 && cristales().filter((c) => (imposibles.get(c.id) || 0) < 3).length >= 2) {
          torresHechas++;
          await torreCentral(t, imposibles).catch((err) => { verificar(t); console.log(`[Dragón] Torre: ${err.message}`); });
          continue;
        }
        const enjaulado = tieneArco() && cristales().find((c) => (imposibles.get(c.id) || 0) >= 3 && (intentosJaula.get(c.id)?.veces || 0) < 6 && Date.now() > (intentosJaula.get(c.id)?.hasta || 0) && jaulaDe(c).length > 0);
        if (enjaulado && bot.health >= 16 && (!d || d.position.distanceTo(yo) > 25)) {
          intentosJaula.set(enjaulado.id, { veces: (intentosJaula.get(enjaulado.id)?.veces || 0) + 1, hasta: Date.now() + 8_000 });
          await abrirJaula(enjaulado, t, intentosJaula.get(enjaulado.id).veces).catch((err) => { verificar(t); console.log(`[Dragón] Jaula: ${err.message}`); });
          continue;
        }
        const cristal = tieneArco() && cristales().filter((c) => (imposibles.get(c.id) || 0) < 8 && !(jaulaDe(c).length && (intentosJaula.get(c.id)?.veces || 0) < 6)).sort((a, b) => a.position.distanceTo(yo) - b.position.distanceTo(yo))[0];
        if (cristal) {
          const lejos = llano(yo, cristal.position);
          if (lejos > 60 || lejos < 45) { // desde el otro lado del centro: por encima del borde de la torre y con el camino libre
            const k = 51 / (Math.hypot(cristal.position.x, cristal.position.z) || 1);
            await irPorArriba(cristal.position.x * (1 - k), cristal.position.z * (1 - k), 3, t);
          }
          if (llano(bot.entity.position, cristal.position) < 10) { imposibles.set(cristal.id, 9); continue; }
          apuntados.add(cristal.id);
          const salio = await flechazo(() => cristal.position.offset(0, 1, 0), t, 4);
          if (!salio) imposibles.set(cristal.id, (imposibles.get(cristal.id) || 0) + 2); // desde aquí no hay ángulo
          for (let i = 0; i < 15 && bot.entities[cristal.id] && !corriendo; i++) await dormir(150); // lo que tarda la flecha
          if (corriendo) continue;
          if (bot.entities[cristal.id]) imposibles.set(cristal.id, (imposibles.get(cristal.id) || 0) + 1);
          else {
            console.log(`[Dragón] Cristal roto. Quedan ${cristales().length}.`);
            if (Math.random() < 0.4) decir(L.fresca(['¡Uno menos!', 'Cristal roto. Siguiente.', '¡Le di!']));
          }
          continue;
        }
        if (!d) { await dormir(400); continue; }
        const distancia = d.position.distanceTo(yo);
        if (flechas() > 24 && distancia < 34 && distancia > 8) {
          let antes = d.position.clone();
          let vel = new Vec3(0, 0, 0);
          await flechazo((ticks) => {
            const x = dragon();
            if (!x) return null;
            if (ticks === 0) { vel = vel.scaled(0.7).plus(x.position.minus(antes).scaled(0.3)); antes = x.position.clone(); }
            return x.position.offset(0, 2, 0).plus(vel.scaled(ticks));
          }, t);
          await dormir(200);
          continue;
        }
        // Sin flechas: espera cerca de la fuente, donde se posa.
        const [rx, rz] = refugio();
        if (Math.hypot(yo.x, yo.z) > 18 || Math.hypot(yo.x, yo.z) < 6 || encimaDe(yo)) await irPorArriba(rx, rz, 2.5, t);
        else await dormir(400);
      }
      decir('Llevo un buen rato con el dragón y no cae. Necesito un respiro.');
      return false;
    } finally {
      contarRotos();
      apuntados.clear();
      estado.luchandoDragon = false;
      console.log(`[Dragón] Fin: ${golpes} golpes de cerca, ${Math.round((Date.now() - inicio) / 1000)} s.`);
    }
  }

  // ========================================================================== Portal pequeño (hacia las islas de fuera)
  /** El hueco de un bloque que flota tras vencer al dragón: caminando no se cabe, se cruza lanzándole una perla de ender. */
  async function cruzarPortalito(t) {
    const bot = L.bot;
    if (dim() !== 'the_end') {
      decir('Ese portalito está en el End, y no estamos ahí.');
      return false;
    }
    if (contar('ender_pearl') === 0) {
      decir('Para ese portal necesito una perla de ender: es tan chiquito que hay que lanzársela. ¿Tienes una?');
      return false;
    }
    const portalito = () => bot.findBlock({ matching: idsPortal(['end_gateway']), maxDistance: 128 })?.position;
    let p = portalito();
    if (!p) { // desde el centro se ven todos: están en círculo a 96 bloques
      await llegarComoSea(new Vec3(0, undefined, 0), 20, t).catch(() => verificar(t));
      p = portalito();
    }
    if (!p) {
      decir('No veo ese portal. Aparece en el borde de la isla cuando cae el dragón.');
      return false;
    }
    console.log(`[Portal] Portalito en ${p}.`);
    await juntarBloques(40, t);
    // Se acerca por el lado de la isla y sube hasta quedar a su altura, a unos pasos.
    const k = 1 - 4 / (Math.hypot(p.x, p.z) || 1);
    const sitio = new Vec3(Math.round(p.x * k), undefined, Math.round(p.z * k));
    await llegarComoSea(sitio, 1, t);
    for (let intento = 0; intento < 3; intento++) {
      if (celda().y < p.y) await subirTorre(p.y, t);
      if (llano(bot.entity.position, p) > 6) await caminoRecto(sitio, t, { alto: p.y });
      if (contar('ender_pearl') === 0) break;
      const desde = bot.entity.position.clone();
      await bot.equip(bot.inventory.items().find((i) => i.name === 'ender_pearl'), 'hand');
      await bot.lookAt(p.offset(0.5, 0.6, 0.5), true);
      await dormir(200);
      bot.activateItem();
      for (let i = 0; i < 40; i++) {
        await dormir(200);
        verificar(t);
        if (llano(bot.entity.position, desde) > 300) {
          await L.conLimite(bot.waitForChunksToLoad(), 12_000).catch(() => {});
          await dormir(800);
          portalConocido.islas = bot.entity.position.floored();
          L.guardarLugar('portalito', bot.entity.position);
          decir(L.fresca(['¡Funcionó! Estamos en las islas de fuera. Ojo con el borde.', 'Llegamos lejísimos. Aquí todo son islas flotando, voy despacio.']), { resultado: true });
          return true;
        }
      }
    }
    decir('No le atiné al portal con la perla.');
    return false;
  }

  // ========================================================================== Élitros
  const llevaElitros = () => L.bot.inventory.slots[L.bot.getEquipmentDestSlot('torso')]?.name === 'elytra';

  /** ¿Hay algo delante, en la dirección en que vuela? */
  function paredDelante(distancia) {
    const v = L.bot.entity.velocity;
    const rapidez = v.norm();
    if (rapidez < 0.05) return false;
    const golpe = L.bot.world.raycast(L.bot.entity.position.offset(0, 0.4, 0), v.scaled(1 / rapidez), distancia);
    return Boolean(golpe);
  }

  /** Suelo bajo un punto, o null si es vacío (o lava). */
  function sueloBajo(pos, tope = 120) {
    for (let y = Math.floor(pos.y); y > Math.floor(pos.y) - tope; y--) {
      const b = L.bot.blockAt(new Vec3(Math.floor(pos.x), y, Math.floor(pos.z)));
      if (b?.name === 'lava') return null;
      if (b?.boundingBox === 'block') return y + 1;
    }
    return null;
  }

  /**
   * Vuela con élitros hasta un sitio ({x, z, y?} o función, para seguir a alguien). Despega con un cohete, mantiene altura
   * de crucero, frena en espiral sobre el destino y aterriza suave. Reserva un cohete por si se queda sobre el vacío.
   */
  async function volar(destino, t) {
    const bot = L.bot;
    const meta = typeof destino === 'function' ? destino : () => destino;
    if (!llevaElitros() && contar('elytra') === 0) {
      decir('No tengo élitros. Están en los barcos de las ciudades del End.');
      return false;
    }
    if (contar('firework_rocket') === 0) {
      decir('Tengo las alas, pero sin cohetes no despego. ¿Me das algunos?');
      return false;
    }
    const techo = bot.world.raycast(bot.entity.position.offset(0, 1.9, 0), new Vec3(0, 1, 0), 24);
    if (techo) {
      decir('Aquí hay techo, no puedo despegar. Vamos a un sitio abierto.');
      return false;
    }
    if (bot.health < 14) await curarse(t, 16);
    if (!llevaElitros()) await bot.equip(bot.inventory.items().find((i) => i.name === 'elytra'), 'torso');
    const cohete = async () => {
      const c = bot.inventory.items().find((i) => i.name === 'firework_rocket');
      if (!c) return false;
      if (bot.heldItem?.name !== 'firework_rocket') await bot.equip(c, 'hand');
      bot.activateItem();
      return true;
    };
    estado.volando = true;
    bot.pathfinder.setGoal(null);
    soltar();
    const salida = bot.entity.position.clone();
    let ultimoCohete = 0;
    const fin = Date.now() + 4 * 60_000;
    try {
      await bot.equip(bot.inventory.items().find((i) => i.name === 'firework_rocket'), 'hand');
      let volando = false;
      for (let intento = 0; intento < 4 && !volando; intento++) {
        verificar(t);
        await bot.look(giroHacia(meta()), 0.4, true);
        bot.setControlState('jump', true);
        await bot.waitForTicks(2);
        bot.setControlState('jump', false);
        for (let i = 0; i < 12 && bot.entity.velocity.y > 0; i++) await bot.waitForTicks(1);
        await bot.elytraFly().catch((err) => console.log(`[Élitros] ${err.message}`));
        for (let i = 0; i < 8 && !bot.entity.elytraFlying; i++) await bot.waitForTicks(1);
        volando = bot.entity.elytraFlying;
        if (!volando) await dormir(700);
      }
      if (!volando) {
        decir('No conseguí despegar.');
        return false;
      }
      console.log(`[Élitros] Despegué hacia ${Math.round(meta().x)}, ${Math.round(meta().z)}.`);
      await bot.look(giroHacia(meta()), 0.9, true);
      await cohete();
      ultimoCohete = Date.now();
      let planeando = false;
      while (Date.now() < fin) {
        await bot.waitForTicks(1);
        verificar(t);
        const yo = bot.entity;
        if (yo.onGround || yo.isInWater) break;
        if (!yo.elytraFlying) { // chocó o se le cerraron: las vuelve a abrir
          if (yo.velocity.y < -0.1) await bot.elytraFly().catch(() => {});
          continue;
        }
        const m = meta();
        const lejos = llano(yo.position, m);
        const suelo = m.y ?? sueloBajo(new Vec3(m.x, yo.position.y, m.z)) ?? salida.y;
        const altura = yo.position.y - suelo;
        const rapidez = yo.velocity.norm();
        const hayCohete = contar('firework_rocket') > 0;
        const pausa = Date.now() - ultimoCohete;
        const crucero = Math.max(salida.y, suelo) + Math.min(45, 14 + lejos / 4) - suelo;
        let cabeceo;
        // Baja cuando el ángulo de planeo ya le alcanza para llegar (unos 5 bloques de avance por cada uno que baja).
        planeando = lejos < altura * 5 || (planeando && lejos < 60);
        if (paredDelante(14)) {
          cabeceo = 0.9;
          if (hayCohete && pausa > 1_300 && rapidez < 1.2) { await bot.look(yo.yaw, 0.9, true); await cohete(); ultimoCohete = Date.now(); }
        } else if (!planeando || (altura < 4 && lejos > 14)) {
          cabeceo = altura < crucero - 6 ? 0.55 : altura > crucero + 8 ? -0.12 : 0.05;
          if (hayCohete && pausa > 1_400 && (rapidez < 0.75 || altura < crucero - 14)) {
            await bot.look(giroHacia(m), Math.max(cabeceo, 0.35), true);
            await cohete();
            ultimoCohete = Date.now();
          }
        } else {
          // Aterrizaje: baja en espiral, y cerca del suelo casi horizontal para que no duela.
          cabeceo = altura > 14 ? -Math.min(altura > 28 ? 1 : 0.6, Math.atan2(altura, Math.max(lejos, 6))) : altura > 5 ? -0.16 : 0.08;
          if (rapidez > 1.1 && altura < 25) cabeceo = 0.12; // va muy rápido: levanta la nariz para frenar
          // Sobre el vacío y bajando de más: gasta un cohete antes que caerse.
          if (hayCohete && pausa > 1_500 && lejos > 12 && altura < 8 && sueloBajo(yo.position, 40) === null) { await bot.look(giroHacia(m), 0.5, true); await cohete(); ultimoCohete = Date.now(); }
        }
        await bot.look(giroHacia(m), cabeceo, true);
      }
      for (let i = 0; i < 60 && !bot.entity.onGround; i++) await bot.waitForTicks(1);
      const queda = llano(bot.entity.position, meta());
      console.log(`[Élitros] Aterricé a ${Math.round(queda)} bloques del destino, con ${Math.round(bot.health)} de vida.`);
      L.registrarAccion(`Voló ${Math.round(llano(salida, bot.entity.position))} bloques con élitros`);
      if (queda > 40) {
        decir('Aterricé, pero me quedé corta.'.replace('corta', L.g('corta', 'corto')), { resultado: true, parcial: true });
        return true;
      }
      decir(L.fresca(['Aterrizaje perfecto. Bueno, casi.', '¡Volé! ¿Me viste?', 'Ya estoy en tierra. Qué vista.']), { resultado: true });
      return true;
    } finally {
      estado.volando = false;
      if (L.listo()) soltar();
    }
  }

  // ========================================================================== Ciudad del End y sus élitros
  /** Marco con unos élitros dentro (en la popa del barco). */
  function marcoConElitros() {
    const id = L.bot.registry.itemsByName.elytra?.id;
    return Object.values(L.bot.entities).find((e) => /item_frame$/.test(e.name || '') && (e.metadata || []).some((m) => m && typeof m === 'object' && (m.itemId === id || m.blockId === id || m.type === id)));
  }

  async function tomarElitros(t) {
    const bot = L.bot;
    const marco = marcoConElitros();
    if (!marco) return false;
    const sitio = marco.position.floored();
    console.log(`[End] Élitros en un marco en ${sitio}.`);
    decir('¡Ahí están los élitros! Voy por ellos, despacito.');
    if (bot.entity.position.distanceTo(marco.position) > 3.5) {
      try {
        await L.irHasta(L.cerca(sitio, 2), t, { limiteMs: 90_000, intentos: 1, movimientos: L.movimientosEscalada() });
      } catch {
        verificar(t);
        // Sin camino: torre al lado y puente a su altura.
        await llegarComoSea(new Vec3(sitio.x, undefined, sitio.z), 5, t).catch(() => verificar(t));
        await juntarBloques(Math.min(64, sitio.y - celda().y + 10), t);
        await subirTorre(sitio.y - 1, t);
        await caminoRecto(sitio, t, { alto: sitio.y - 1, parar: (p) => p.distanceTo(sitio) < 3 });
      }
    }
    const antes = contar('elytra');
    for (let i = 0; i < 5 && contar('elytra') <= antes; i++) {
      verificar(t);
      const m = marcoConElitros();
      if (m) {
        await bot.lookAt(m.position, true);
        bot.attack(m);
      }
      await dormir(700);
      await L.recogerItems(t, 8);
    }
    if (contar('elytra') <= antes) {
      decir('Vi los élitros, pero no pude agarrarlos.');
      return false;
    }
    L.registrarAccion('Consiguió unos élitros');
    decir(L.fresca(['¡Tengo los élitros! ¡Voy a volar!', '¡Los conseguí! Ahora solo faltan cohetes.']), { resultado: true });
    return true;
  }

  const bloqueDeCiudad = () => L.bot.findBlock({ matching: idsPortal(['purpur_block', 'purpur_pillar', 'end_stone_bricks', 'purpur_stairs']), maxDistance: 128 })?.position;

  /** Explora las islas de fuera, siempre construyendo entre una y otra, hasta ver una ciudad. Luego busca los élitros. */
  async function buscarCiudad(t) {
    const bot = L.bot;
    if (dim() !== 'the_end' || Math.hypot(bot.entity.position.x, bot.entity.position.z) < 500) {
      if (dim() !== 'the_end') {
        decir('Las ciudades esas están en el End, y no estamos ahí.');
        return false;
      }
      if (!(await cruzarPortalito(t))) return false;
    }
    let ciudad = bloqueDeCiudad();
    const inicio = Date.now();
    const rumbo = Math.atan2(bot.entity.position.z, bot.entity.position.x); // hacia fuera: hay más islas grandes
    for (let tramo = 0; !ciudad && tramo < 24 && Date.now() - inicio < 20 * 60_000; tramo++) {
      verificar(t);
      if (tramo % 5 === 0) decir(L.fresca(['Busco una ciudad por estas islas. Voy poniendo bloques para no caerme.', 'Todavía no veo torres moradas. Sigo.', 'Otra isla más. Paciencia, que abajo no hay nada.']));
      const giro = rumbo + [0, 0.5, -0.5, 1, -1][tramo % 5] * 0.6;
      const yo = bot.entity.position;
      const meta = new Vec3(yo.x + Math.cos(giro) * 48, undefined, yo.z + Math.sin(giro) * 48);
      await curarse(t, 14);
      try {
        await llegarComoSea(meta, 6, t);
      } catch (err) {
        verificar(t);
        console.log(`[End] ${err.message}`);
        if (cuantosBloques() < 8 && !(await juntarBloques(32, t))) {
          decir('Me quedé sin bloques y no me arriesgo a saltar entre islas.');
          return false;
        }
      }
      ciudad = bloqueDeCiudad();
    }
    if (!ciudad) {
      decir('Recorrí un montón de islas y no encontré ninguna ciudad.');
      return false;
    }
    L.guardarLugar('ciudad', ciudad);
    decir('¡Una ciudad del End! Mira esas torres.', { recordar: true });
    await llegarComoSea(new Vec3(ciudad.x, undefined, ciudad.z), 12, t).catch(() => verificar(t));
    for (const [x, z] of [[0, 0], [40, 0], [0, 40], [-40, 0], [0, -40]]) {
      if (marcoConElitros()) break;
      await L.irHasta(new goals.GoalNearXZ(ciudad.x + x, ciudad.z + z, 8), t, { limiteMs: 40_000, intentos: 1 }).catch(() => verificar(t));
      await dormir(800);
    }
    if (marcoConElitros()) return tomarElitros(t);
    decir('Aquí no veo el barco con los élitros. No todas las ciudades tienen.', { resultado: true, parcial: true });
    return true;
  }

  return { estado, reflejoAliento, cristales, dim, enPeligro, prudencia, caidaEn, buscarPortal, cruzarPortal, instintoLava, puente, alcanzar,
    pelearDragon, cruzarPortalito, volar, tomarElitros, buscarCiudad, marcoConElitros };
};

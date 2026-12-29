# Luna AI

Compañera autónoma para **Minecraft Java 26.1 (LAN)**: juega, conversa por voz, recuerda lugares y responde al chat de TikTok Live.

**Gratis y de código abierto (GPL-3.0).** Si te gusta, puedes apoyar el proyecto con PayPal ([paypal.me/luiskinndc](https://paypal.me/luiskinndc)) o desde el botón **Apoyar** del panel: es voluntario y no desbloquea nada.

> Proyecto no oficial: no tiene relación con Mojang, Microsoft ni TikTok. La voz (edge-tts) y la conexión con TikTok (TikTokLive) usan servicios que no son oficiales y pueden dejar de funcionar si cambian.

```
 TikTok Live ──► tiktok_luna.py ─┐
 Micrófono  ───► sentidos.py ────┤                   ┌─► Groq    (acciones y charla)
 Altavoces  ◄─── sentidos.py ◄───┼─► bot.js (:8080) ─┼─► Gemini  (TikTok y respaldo)
 Pantalla   ◄─── voice_orb.py ◄──┤        │          └─► Gemma   (respaldo)
 ESP-32S    ◄──► BotMinecraft ───┘        └─► Minecraft (LAN)
```

| Archivo | Función |
|---|---|
| `bot-minecraft/bot.js` | Cerebro: WebSocket, IA, memoria y control de la jugadora |
| `bot-minecraft/alma.js` | Cómo es: carácter, estado de ánimo, forma de hablar, frases sin IA y prompts |
| `bot-minecraft/entender.js` | Lo que entiende sin IA: órdenes, objetos en español, cantidades y preguntas rápidas |
| `bot-minecraft/aventura.js` | Viajes peligrosos: portales, Nether, dragón, islas del End y élitros |
| `sentidos-voz/sentidos.py` | Oído (tecla `V`) y voz |
| `sentidos-voz/voice_orb.py` | Orbe propio (luna con anillo de estrellas) con los subtítulos debajo (ventana capturable) |
| `sentidos-voz/tiktok_luna.py` | Comentarios `!ia` y regalos |
| `BotMinecraft/BotMinecraft.ino` | Opcional: carita OLED y botón del ESP-32S |
| `panel_luna.py` | Panel de control: configuración, arranque, conversación y consumo |
| `skin_luna.py` | Skin de Luna: la obtiene (PNG, URL o jugador) y crea el paquete de recursos |
| `.env` | Toda la configuración de la PC y las claves |

## 1. Instalación

Necesitas **Node.js 22.12 o superior**, **pnpm**, **Python 3.13** y Windows 10/11.

```powershell
cd bot-minecraft
pnpm install

cd ..\sentidos-voz
py -3.13 -m pip install -r requirements.txt
```

La primera vez, `sentidos.py` descarga el modelo `small` de Whisper (unos 500 MB).

## 2. Configuración

Edita `.env` en la raíz (`.env.example` es la plantilla):

| Variable | Valor |
|---|---|
| `ASISTENTE_NOMBRE`, `ASISTENTE_GENERO`, `ASISTENTE_VOZ` | Nombre, `chica`/`chico` y voz del asistente (pestaña **Identidad y memoria**) |
| `ASISTENTE_PERSONALIDAD`, `ASISTENTE_INTENSIDAD` | `natural`, `toxica`, `renegona`, `sarcastica`, `tierna` o `caotica` (o varias con comas: `toxica,caotica`), e intensidad 1-10 (se cambian en vivo desde el panel) |
| `MC_JUGADOR` | Tu nick exacto (solo tú le das órdenes) |
| `MC_SERVIDOR`, `MC_CUENTA`, `MC_CHAT` | Dónde juega (vacío = tu LAN), tipo de cuenta y chat (pestaña **Dónde jugar**) |
| `MC_PUERTO` | Solo de reserva: el puerto LAN se detecta solo |
| `MC_VERSION` | Vacío = automática (recomendado) |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey |
| `GROQ_API_KEY` | https://console.groq.com/keys |
| `TIKTOK_USUARIO` | Tu usuario, sin `@` |

No compartas `.env` ni lo muestres en directo.

### ESP-32S (opcional)

**No hace falta para usar Luna.** Solo sirve si quieres una **carita física**: una pantallita OLED que muestra sus emociones y un botón para hablarle. Si no lo tienes, sáltate esta parte.

1. Conecta el OLED: `VCC→3V3`, `GND→GND`, `SDA→GPIO 21`, `SCL→GPIO 22`.
2. En Arduino IDE instala **Adafruit GFX**, **Adafruit SSD1306** y **WebSockets** (Markus Sattler).
3. Copia `BotMinecraft/secretos.example.h` como `secretos.h` y pon tu `WIFI_SSID`, `WIFI_CLAVE` e `IP_PC` (la IPv4 que muestra `ipconfig`). `secretos.h` no se sube a GitHub.
4. Placa **ESP32 Dev Module** → Subir.
5. Si no conecta, permite Node.js en el Firewall de Windows para redes privadas.

## 3. Arranque

1. Abre tu mundo en Minecraft 26.1 → `Esc` → **Abrir en LAN**. No hace falta anotar el puerto.
2. Doble clic en **`Luna AI.exe`** (o en `iniciar_luna.bat`, que además instala lo que falte la primera vez). Se abre el **panel de control**. Con `Luna AI.exe --iniciar` arranca a Luna sin pulsar nada, útil para un acceso directo.
3. En el panel, comprueba tu nick y tus claves, marca lo que quieras usar y pulsa **▶ Iniciar**:
   - **Jugar normal:** deja TikTok desmarcado.
   - **Directo:** marca *Conectar TikTok Live* y escribe tu usuario.
4. Para terminar, pulsa **■ Detener**: Luna guarda el resumen de la sesión y se cierra todo. Si cierras el panel con Luna en marcha, te pregunta si la detiene.

| Zona del panel | Qué hay |
|---|---|
| Configuración | Nick, claves de Groq y Gemini (ocultas, con 👁 para verlas; en *Segundas claves* caben otras dos, opcionales), voz y micrófono y TikTok. *Guardar configuración* lo escribe en `.env` |
| Estado | Un punto por parte: gris apagado, amarillo arrancando o esperando, verde listo, rojo error. Incluye el puerto LAN en que entró y, abajo, qué IA respondió la última vez y cuántas peticiones le quedan hoy |
| Conversación | Lo que dices tú (por voz o escrito), lo que responde Luna, los comentarios de TikTok y sus acciones. Abajo puedes **escribirle a Luna** sin usar la voz |
| Dónde jugar | Tu mundo LAN (con el puerto automático o a mano) o un servidor, versión de Minecraft y chat del juego |
| Identidad y memoria | Quién es, su voz, su **personalidad** (con intensidad) y lo que ha aprendido |
| Orbe | Si se abre al iniciar y los subtítulos (los dos vienen desactivados: actívalos para el directo), **fondo** (oscuro, verde o transparente), posición, tamaño y cómo capturarlo |
| TikTok | Espectadores, comentarios y regalos, con filtros |
| Registro | Todo lo que pasa por dentro (juego, pensamiento, acciones, voz y errores), con filtros. Si algo falla, mira aquí. Se guarda en `registro.log` (solo en tu PC) para revisarlo después |

El panel usa las fuentes y los iconos de `recursos/fuentes` (licencias libres, ver `LICENCIAS.txt`); si faltan, usa las de Windows.

### Directo con TikTok LIVE Studio

Luna lee el chat y los regalos de tu directo a partir de tu **usuario de TikTok**, emitas con lo que emitas (LIVE Studio, OBS o el móvil).

**Antes del directo (ensayo):** en la pestaña *Conversación* del panel marca **"Como espectador de TikTok"**, escribe un comentario y envíalo; llega exactamente como un `!ia` del chat (con su cola y sus disculpas). El botón **🎁 Simular regalo** prueba el agradecimiento.

**El día del directo:**
1. Abre Minecraft, abre el mundo en LAN y abre `Luna AI.exe`.
2. En el panel marca **Conectar TikTok Live (directo)**, comprueba tu usuario y pulsa **▶ Iniciar**. Puedes hacerlo antes de empezar a emitir: hasta que no estés en directo verás *"esperando el directo"* y reintenta cada 30 s.
3. En TikTok LIVE Studio:
   - **Minecraft:** fuente *Captura de juego* o *Captura de ventana*.
   - **Orbe y subtítulos de Luna:** añade *Captura de ventana* y elige **«Luna Orbe»** (o el nombre de tu asistente). Es una sola ventana con la esfera arriba y lo que dice escrito debajo. En tu pantalla su fondo es transparente; en la captura sale negro: quítalo con el filtro *Color key* (negro) o déjalo como tarjeta oscura. También puedes elegir fondo **Oscuro** o **Verde** (para *Chroma key*) en la pestaña **Orbe** del panel o con clic derecho sobre el orbe. La ventana tiene que seguir abierta: muévela a un rincón o a otro monitor. Nunca le quita el foco a Minecraft.
   - **Voz de Luna:** sale por el audio de Windows, así que entra con el *audio del sistema/escritorio* de LIVE Studio. Tu micrófono, como siempre.
4. Empieza el directo. En el panel, TikTok pasa a **"en directo"** y los comentarios aparecen en la conversación.
5. Tus espectadores escriben **`!ia` + su mensaje** (vale `!ia`, `!IA` o `!Ia`). Solo conversa con ellos: nunca ejecuta acciones en tu mundo por un comentario.

Limitaciones: la conexión con TikTok usa una librería no oficial (TikTokLive), que puede fallar si TikTok cambia algo o si se reconecta muchas veces en poco tiempo (espera 60 s entre intentos). Los comentarios llegan con unos segundos de retraso.

### Memoria e identidad de Luna

En la pestaña **Identidad y memoria** del panel está **quién es Luna**: nombre, creador, fecha de creación y propósito. Lo sabe siempre (va en cada respuesta de la IA), así que si alguien le pregunta en el directo quién es o quién la creó, contesta con esos datos. Cada persona es la creadora de su asistente: por defecto, el creador es tu nick de Minecraft y la fecha es el día en que la abriste por primera vez; cámbialos y pulsa *Guardar identidad*. Al cambiar el nombre, en la charla se aplica al momento; su nombre dentro de Minecraft también se actualiza, y el panel ofrece reiniciarse (deteniendo a Luna si está encendida) para que el nombre nuevo salga en todas partes: panel, juego, voz y orbe.

Además sabe que el programa **Luna AI lo desarrolló LuisKinnDC**: lo dice solo si le preguntan quién hizo el programa o el sistema, sin confundirlo con quien la creó a ella.

Debajo se ve cuánto ha aprendido (mensajes, datos, resúmenes, lugares) y el botón **Borrar memoria de Luna**: olvida todo lo aprendido y conserva solo su identidad. Funciona con Luna encendida o apagada y no se puede deshacer.

### Personalidad

En **Identidad y memoria → Personalidad** eliges cómo habla y reacciona. Siempre obedece tus órdenes, pero con su actitud:

| Personalidad | Cómo es |
|---|---|
| Natural | Alegre y con cariño (la de siempre) |
| Tóxica / Criticona | Tryhard: critica cómo construyes, peleas o minas, se burla si mueres y presume que te "carrea" |
| Renegona / Resentida | Siempre cansada y de mal humor, siente que la explotas; suspira, reclama y guarda rencor |
| Sarcástica / Ácida | Ironía fina y humor negro; aplaude tus errores y trata al chat de TikTok como un circo |
| Tierna / Tsundere | Se preocupa por ti y celebra todo, pero se pone celosa si le haces más caso al chat |
| Caótica / Impredecible | Exagera todo como una película: pánico por un zombi, o pelear contra el dragón a puños |

Puedes **marcar varias** (o todas con el botón *Todas*): las mezcla según el momento, en una misma frase o alternándolas. *Natural* va sola: si eliges otra, se desmarca.

En **Forma de hablar** eliges de dónde es: Perú, México, Argentina, Colombia, Chile, España o latino neutro. Habla normal; la jerga es un condimento: como mucho una muletilla por frase, y la misma no vuelve a salir hasta varias frases después. Para que también *suene* de ahí, elige arriba una voz de ese país (por ejemplo, *Camila · Perú*).

La **intensidad** (1-10) decide cuánto se nota. Se aplica al momento, también en pleno directo. Aunque esté en 10 nunca insulta de verdad (físico, origen, género…) ni dice groserías fuertes, para que TikTok no penalice el directo.

Además **reacciona a lo que pasa** con su personalidad: cuando mueres (y de qué), cuando consigues un logro, cuando te golpean, cuando muere ella, cuando le pegas tú, cuando ve un monstruo y cuando llega un regalo.

### Lo que entiende sin IA

Las órdenes claras no gastan peticiones y empiezan al instante, también si la IA está ocupada o sin cuota:

- **Ir contigo:** «ven», «vamos», «sígueme, no te quedes», «ven a donde estoy», «vamos a buscar una aldea». Si te alejaste tanto que ya no te ve, va hacia donde indica la barra localizadora (Minecraft 1.21.6 o posterior) o al último sitio donde te vio. Si no hay camino andando, escala o excava. Si en 30 segundos no consigue acercarse, te pide ayuda y descansa; lo vuelve a intentar si te mueves, si la llamas o al minuto.
- **Conseguir y dar:** «trae 4 troncos», «recoge una flor», «préstame un pico de madera», «pásamela». Si no lo lleva, primero lo consigue.
- **Fabricar:** «hazme un pico y una espada de madera», «busca una flor y hazla tinte», «hazme un tinte rojo».
- **Horno y mochila:** «pon el hierro en el horno», «cocina la carne», «mejora tu pico», «bota las cosas de madera». Si la llamas mientras algo se cocina, va contigo y luego vuelve a recogerlo.
- **Preguntas:** «¿dónde estás?», «¿qué llevas?», «¿tienes madera?», «¿es de noche?».

Lo que no entiende entero va a la IA, como siempre.

### Nether, End y élitros

- **Prepararse:** «prepárate» (toma de los cofres una armadura, comida, pico, espada, arco, flechas, bloques y algo de oro), «toma del cofre una armadura y comida», «equípate», «toma la cama como punto de respawn».
- **Oro en el Nether:** antes de cruzar se pone una pieza de oro, si tiene o hay en un cofre cercano, para que los piglins no la ataquen.
- **Portales:** «entra al portal», «volvamos al mundo normal». Si la llevas detrás y cruzas, te sigue. El portal tiene que estar encendido: no lo construye ella.
- **Vacío y lava:** «haz un puente». Construye recto y agachada; sin bloques suficientes no se asoma y te los pide.
- **Cristales:** «revienta los cristales». Con arco y flechas, levanta una torre en el centro y dispara desde arriba; a los que tienen barrotes sube uno por uno.
- **Dragón:** «mata al dragón». Necesita espada; con arco, flechas, comida y bloques rompe también los cristales. Si va mal de vida, se aparta y se cura antes de seguir.
- **Islas de fuera:** «entra al portal chiquito» (necesita una perla de ender) y «busca los élitros».
- **Volar:** «vuela hacia mí», con élitros y cohetes.

Está probado en partidas reales con equipo de diamante: cristales, dragón, y Nether de ida y vuelta. Con ghasts y shulkers todavía no. Si muere al otro lado de un portal que tiene cerca, vuelve a cruzar por sus cosas (hasta 3 veces).

### Lo que siente

Tiene un **estado de ánimo** que cambia con lo que pasa y se apaga solo: un susto se le va en un par de minutos, una pena le dura más. Siempre tiene una causa ("te persiguió un creeper", "Luis te dio pan"), y se nota en:

- **Lo que dice:** la IA sabe cómo se siente y por qué.
- **La voz:** más aguda y rápida con miedo, más lenta y grave si está triste o cansada.
- **El cuerpo:** salta de alegría, niega con la cabeza si se enoja, mira a los lados con miedo. Parada, curiosea alrededor y te mira cuando hablan. Si te **agachas tres veces** delante de ella, te devuelve el saludo; si le tiras algo, te lo agradece.

La **confianza** contigo crece jugando y se guarda entre sesiones. Lo que le cuentas de ti lo recuerda **con tus palabras**, y al cerrar escribe una página de su diario. Te llama por la primera parte de tu nick ("LuisKinnDC" → "Luis"); para otro nombre, pon `MC_JUGADOR_NOMBRE` en `.env`.

Solo comenta por su cuenta lo que es **nuevo** (atardece, llueve, ve diamantes, un gato, llegan a otro bioma). Si no hay nada que decir, se queda callada.

**De noche y sin arma**, si estás cerca corre hacia ti; si está sola, cava un hoyo, se tapa y espera a que amanezca.

### Comentarios de TikTok mientras habla

Si llega un `!ia` mientras Luna habla, te escucha o te está respondiendo, el comentario espera su turno, sin interrumpirla. Al terminar, se disculpa con naturalidad ("perdona la tardanza, estaba hablando de…") y responde. Si se juntaron varios, responde hasta 3 en una sola intervención, nombrando a cada uno. La cola guarda como mucho 8 comentarios; si llegan más, se descartan los más antiguos.

### Skin de Luna

En la tarjeta **Skin de Luna** del panel puedes ponerle cualquier skin: elige un **PNG** de tu PC, pega la **URL directa** de un PNG (también vale el enlace de una skin de NameMC) o escribe el **nombre de un jugador premium** para copiar la suya. Pulsa **Aplicar skin**.

Cómo funciona: Luna entra en LAN sin cuenta, así que el juego le pone una skin por defecto según su nombre. El panel crea el paquete de recursos **`LunaAI_Skin`** en tu carpeta de Minecraft, que sustituye las skins por defecto por la de Luna. La ves tú y, por tanto, tu directo. Tu skin no cambia, porque tienes cuenta oficial (otros jugadores sin cuenta también se verían con la skin de Luna).

- **Con Minecraft cerrado**, el panel activa el paquete solo.
- **Con Minecraft abierto**, actívalo una vez: *Opciones → Paquetes de recursos →* pasa **LunaAI_Skin** a la derecha *→ Hecho*. Si ya estaba activo y cambias de skin, pulsa **F3+T** en el juego.
- Con el nombre **Luna**, el juego usa el modelo de **brazos finos** (Alex). El panel avisa si la skin elegida es de brazos anchos.
- Acepta skins de 64×64, las antiguas de 64×32 (las convierte) y las HD cuadradas (las reduce).

**¿Quién ve la skin?** Tú y, por tanto, tu directo de TikTok. Otros jugadores en tu LAN o servidor la ven con la skin por defecto, salvo que instalen también el paquete **LunaAI_Skin** (puedes pasárselo: está en la carpeta `resourcepacks` de tu Minecraft). Para que todos la vean sin instalar nada, Luna tendría que entrar con una cuenta de Microsoft propia que tenga esa skin, o el servidor usar un plugin como SkinsRestorer.

`detener_luna.bat` sigue sirviendo para cerrar a la fuerza cualquier parte que se quede abierta.

**Sobre `Luna AI.exe`:** solo empaqueta el panel. El cerebro, la voz, el orbe y TikTok los sigue leyendo de sus carpetas con tu Node y tu Python 3.13, así que el `.exe` debe estar en la raíz del proyecto y no hay que recompilarlo al cambiar `bot.js` ni los `.py` de `sentidos-voz`. Si cambias `panel_luna.py`, ejecuta `crear_exe.bat`. Al ser un programa sin firma digital, Windows SmartScreen o el antivirus pueden avisar la primera vez: *Más información → Ejecutar de todas formas*.

**El puerto LAN se detecta solo** en cada partida: Luna escucha el anuncio que Minecraft envía por la red local (el mismo del menú Multijugador) y, si no lo oye, pregunta a Windows en qué puerto escucha el juego. Si reabres la partida, lo vuelve a buscar al reconectar. Para forzar uno, desmarca *Automático* en la pestaña *Dónde jugar* y escríbelo.

### Consumo medido (Ryzen 5 5600G, 12 hilos, 31 GB)

| Parte | CPU (del procesador entero) | RAM |
|---|---|---|
| Cerebro `bot.js` | ~1 % | ~310 MB |
| Voz `sentidos.py` en espera | ~0,1 % | ~395 MB (modelo Whisper cargado) |
| Voz al transcribir lo que dices (~2 s) | 15 % de media, picos del 33 % | ~520 MB |
| Orbe `voice_orb.py` | ~0,8 % | ~55 MB |
| TikTok `tiktok_luna.py` | ~0 % | ~77 MB |
| **Luna completa** | **~2 % (picos ~35 % mientras transcribe)** | **~840 MB (2,7 %)** |
| *Minecraft, para comparar* | *~7 %* | *~4,5 GB* |

**En PCs básicos** (menos de 12 GB de RAM o menos de 6 núcleos), Luna se ajusta sola: el oído usa el modelo `base` de Whisper (en una prueba entendió la frase igual que `small`, 3 veces más rápido y con ~220 MB menos de RAM) y deja al menos un núcleo libre para Minecraft. Se puede forzar con `LUNA_WHISPER=tiny|base|small` en `.env`. El orbe dibuja 20 cuadros por segundo en calma y 30 al hablar o escuchar, y el bot carga 8 chunks a su alrededor en vez de 12. Para ahorrar más, si no los usas: desmarca «Abrir el orbe al pulsar Iniciar» (pestaña *Orbe*) o «Voz y micrófono» (*Configuración*).

No usa la tarjeta gráfica. Si alguna vez va justa, Whisper puede ir en la RTX con `DISPOSITIVO_WHISPER = "cuda"` en `sentidos.py` (requiere las librerías CUDA de NVIDIA).

## 4. Uso

**Voz:** mantén `V`, habla y suelta. Si Luna está hablando, `V` la interrumpe. Funciona tenga el foco la ventana que tenga (se le pregunta a Windows por la tecla, sin ganchos de teclado), así que también se detecta mientras escribes en el chat del juego.

**Chat del juego:** cualquier mensaje que contenga "Luna" o empiece por `!`.

| Di algo como… | Luna… |
|---|---|
| "Pica 5 troncos" | Tala exactamente 5, de cualquier madera, empezando por la base |
| "Tala este árbol" / "Tala 2 árboles" | Tala árboles completos, sin dejar troncos flotando |
| "Hazme una espada de piedra" | Consigue madera, mesa, palos, pico y piedra, la fabrica y te la da |
| "Funde 5 de hierro" / "Hazme un pico de hierro" | Consigue horno, combustible y mineral, espera y recoge los lingotes |
| "Saca 10 de carbón del cofre" | Lo toma del cofre más cercano |
| "Esta es nuestra casa" / "Ve a casa" | Recuerda el sitio / camina hasta allí y espera |
| "Consigue comida" | Busca en el cofre, caza animales y, si hay horno, asa la carne |
| "Hazte un escudo" / "Hazte una cubeta de agua" | Los fabrica sola (mina y funde el hierro si hace falta) |
| "Ve a dormir" | Se acuesta en una cama libre cercana (solo de noche) |
| "Ve por tus cosas" | Vuelve a donde murió a recoger lo que se le cayó |
| "Guarda todo en el cofre" | Deposita los materiales; conserva herramientas, armas, armadura y comida |
| "Dame la madera" / "Dame la paca de heno" | Te la entrega (entiende nombres aproximados) |
| "Pica todas las pacas de heno" | Recoge todas las que hay cerca, no solo 3 |
| "Recoge tu cama" | Quita la cama que puso (u otro bloque colocado) y se la guarda |
| "Equípate la espada" / "Ponte el pico" | Se pone en la mano la mejor que lleve; la armadura y el escudo van a su sitio |
| "Súbete al barco" / "Bájate" | Sube a tu barco (o vagoneta, caballo…) y se baja cuando tú te bajas |
| "Siembra trigo" / "Siembra zanahorias" | Se hace una azada si no tiene, ara la tierra junto al agua y siembra (si no lleva semillas de trigo, las saca del cofre o de la hierba) |
| "Cosecha el trigo" | Recoge todo lo maduro de alrededor y lo vuelve a sembrar |
| "Pega a ese chanchito, quiero chuleta" / "Mata 2 vacas" | Caza esa criatura (no las crías) y recoge lo que suelte. No ataca a jugadores, aldeanos, gólems ni mascotas |
| "Busca diamantes en los cofres" | Revisa todos los cofres y barriles cercanos hasta encontrarlo (entiende nombres aproximados) |
| "Planta un árbol y échale polvo de hueso" | Planta un brote con sitio para crecer y le echa polvo de hueso (lo fabrica con huesos si tiene). Si no lleva brotes, los saca de las hojas |
| "Sígueme" / "Quédate quieta" | Cambia de modo |

Las órdenes cortas y claras ("sígueme", "vamos a explorar", "quédate", "duerme"/"a dormir", "come algo", "vamos a casa", "esta es nuestra casa", "pica 10 de tierra", "trae madera", "tala 3 árboles", "caza un chancho", "siembra trigo", "planta un árbol", "abona", "cosecha", "hazme un pico de piedra", "craftea una mesa", "súbete al barco", "equípate la espada", "dame la tierra", "recupera mis cosas", "guarda todo") se entienden **sin IA**: no gastan cuota y responde al instante con una frase de su personalidad. Lo que es charla o un encargo con matices sí va a la IA. Lo mismo con la charla corta ("hola", "gracias", "jaja", "chau", "bien hecho"): contesta con su personalidad sin IA, y a un "ok" o "dale" suelto no contesta. Si le dices varias cosas seguidas mientras piensa, van juntas en una sola petición, y las frases fantasma que Whisper oye con ruido ("subtítulos por…", "gracias por ver") se descartan.

Cada proveedor tiene su tarea para no robarse la cuota: las **acciones** van a Groq (`gpt-oss-120b`) y los comentarios de **TikTok** a Gemini, que con TikTok apagado también lleva tu **charla** y es el respaldo cuando se acaba Groq. Solo si uno se agota pasa al de otra tarea (detalles en la sección de cuotas).

Una orden nueva con acciones cancela la anterior. Puedes conversar mientras trabaja. Cuando le das un encargo de trabajo (picar, talar, sembrar, cazar…) lo termina y **se queda allí**, aunque te vayas: no te sigue sola. Dile «sígueme» o «ven» para que vuelva contigo.

**Sola:** nada, come con hambre menor de 15, se pone armadura, pelea con monstruos que ve cerca y, tras unos 60 s de silencio, comenta algo. Si tiene hambre y no lleva comida, sale a buscarla. Si te acuestas de noche, se acuesta también en una cama libre: en LAN la noche solo pasa si duermen todos. Si muere, vuelve a por sus cosas antes de que desaparezcan. Si se atasca, salta, pica lo que le estorba o escala. Con escudo levanta la guardia cuando un creeper se enciende o un esqueleto le apunta. Con un cubo de agua se salva de las caídas echando agua justo antes del suelo, y luego la recoge. Herida, come aunque no tenga mucha hambre; en el agua nada como un jugador (bajo la superficie, con sprint), sube si le falta aire y vuelve a la orilla o al último sitio donde pisó tierra. Recuerda dónde están sus mesas y hornos y vuelve a ellos en vez de fabricar otros.

**Cerebro:** la IA recibe lo que Luna ve (animales, minerales, agua, lava, aldeas y qué haces tú) y sus recuerdos: datos que le cuentas y un resumen de cada sesión, guardados en `memoria_luna.db` (SQLite, incluido en Node: no hay que instalar nada). Guarda todo sin límite y, cuando le hablas, busca en todas las sesiones lo relacionado con lo que dices. Para mirar la memoria a mano sirve [DB Browser for SQLite](https://sqlitebrowser.org/). Si un paso de una orden falla, le cuenta a la IA qué pasó y esta busca otra forma (hasta 2 veces). Si pasan unos minutos sin órdenes, hace sola algo útil: asar carne, guardar en el cofre, hacerse armas, talar o llenar el cubo. Se desactiva con `LUNA_INICIATIVA=0` en `.env`. No provoca a endermans ni piglins. Huye de los creepers y, si no lleva espada ni hacha o le quedan menos de 4 corazones, de cualquier monstruo. Abre las puertas de madera y las cierra al alejarse. En árboles altos sube con una torre de tierra y después la quita.

**Orbe:** una luna con cráteres y un anillo de polvo de estrellas, con lo que dice Luna escrito debajo. Diseño y código propios (no usa librerías de orbes). Arrástrala con click izquierdo (con fondo transparente, pinchando sobre la luna, el anillo o los subtítulos); el click derecho abre el menú (subtítulos, tamaño, fondo, cerrar). Minecraft debe estar en ventana o pantalla completa sin bordes. Para el directo, captura su ventana (ver arriba).

| Orbe | Estado |
|---|---|
| La luna brilla tranquila y el anillo gira despacio | Normal |
| Brillo cian; el anillo se acerca y se ondula | Escuchando |
| La luna se ilumina con la voz y suelta ondas que se expanden | Hablando |
| Roja y temblando | Alerta |
| Luna oscura que va pasando por sus fases | Conectando con `bot.js` |

Los colores se cambian al principio de `voice_orb.py` (`LUNA_CLARA`, `LAVANDA`, `CIAN`...).

**Botón BOOT (solo con el ESP-32S):** toque corto alterna seguir/quieta; mantenerlo más de medio segundo equivale a `V`.

**TikTok:** `!ia <mensaje>` (también `!IA` o `!Ia`). Cola de 5, una petición cada 10 s y prioridad para los regalos. El público solo conversa: sus mensajes nunca producen acciones en tu mundo.

## 5. Cuotas en directos largos

Luna funciona con **2 claves de Groq y 2 de Gemini** (cada una de otra cuenta, todas gratis; la segunda de cada una es opcional). Groq se encarga de lo del juego y Gemini del chat de TikTok:

| Uso | Va primero a | Si se agota |
|---|---|---|
| Acciones complejas | Groq `openai/gpt-oss-120b` (clave 1 → clave 2) | `qwen` → `gpt-oss-20b` → **Gemini (respaldo)** → Gemma → reglas locales |
| Tu voz y el chat del juego (charla) | Con TikTok apagado, **Gemini**, que habla más natural. Con el directo en marcha, Groq `gpt-oss-120b` | `qwen` → `gpt-oss-120b` → `gpt-oss-20b` → Gemma |
| Comentarios de TikTok | **Gemini** `gemini-3.1-flash-lite` (clave 1 → clave 2) | Groq `qwen` → `gpt-oss-20b` → Gemma (nunca el 120b de las acciones) |
| TikTok que pregunta cómo funciona Minecraft | **Gemini** (clave 1 → clave 2) | Groq `gpt-oss-120b` → `qwen` → Gemma |
| Comentarios espontáneos y diario | Groq `qwen` → `gpt-oss-20b` | frases locales (no gasta la cuota de los demás) |

Cada cosa que le dices es **una sola petición**: en ella decide qué contesta, qué siente, qué hace y cómo lo rematará al terminar (antes, un encargo podía costar dos). La reserva de Gemini para TikTok se activa sola con el primer comentario del directo y dura 15 minutos desde el último.

**Lo que no gasta nada:** las órdenes cortas y claras, la charla corta ("hola", "gracias", "jaja", "chau"), el "ok" suelto, el resumen al terminar una orden y las frases fantasma del micrófono (ver la sección de órdenes).

En el plan gratuito de Groq cada modelo da **100 peticiones al día por clave** (y 8000 tokens/min): con dos claves y tres modelos son unas 600 al día. Luna lee en cada respuesta cuánto queda y salta sola al siguiente modelo o clave antes de que se acabe; en el panel (*Estado*) verás «quedan N». Google no dice cuántas quedan: el registro muestra «N usadas hoy» y tus límites están en https://aistudio.google.com. Si queda poca cuota, los comentarios espontáneos y las reacciones usan frases sin IA para guardar la cuota para tus órdenes y la charla. Tus límites de Groq están en https://console.groq.com/settings/limits.

Ante un `429`, el proveedor queda en pausa el tiempo que indique la API (o hasta que se renueve la cuota del día) y se usa el siguiente. **Para que dure más:** en el panel, pestaña *TikTok*, sube «Tiempo entre respuestas a «!ia»» a 20-30 s si tu chat escribe mucho (`TIKTOK_COOLDOWN_S`), y en *Identidad* pon «Comentarios espontáneos» en «Solo frases (sin IA)» o «Apagados» (`LUNA_COMENTARIOS`) en sesiones largas. Los modelos se pueden cambiar en `.env` con `LUNA_MODELO_GROQ`, `LUNA_MODELO_GROQ_ACCIONES`, `LUNA_MODELO_GEMINI` y `LUNA_MODELO_GEMMA`.

## 6. Protocolo WebSocket (puerto 8080)

| Mensaje | Origen → destino |
|---|---|
| `EMOCION:NORMAL` / `EMOCION:ALERTA`, `MODO:SEGUIR` / `MODO:QUIETO`, `ANIMO:<emoción>`, `DECIR:<texto>` | bot → todos |
| `HABLANDO:1/0`, `ESCUCHANDO:1/0` | sentidos → resto |
| `PTT:1/0`, `SEGUIR`, `QUIETO` | ESP-32S (opcional) → bot |
| `VOZ:<texto>` | sentidos → bot |
| `TIKTOK:{"usuario","texto"}`, `REGALO:{"usuario","regalo","cantidad"}` | TikTok → bot |
| `PERSONALIDAD:<modo>:<1-10>`, `RECARGAR_IDENTIDAD`, `BORRAR_MEMORIA` | panel → bot |

El puerto no tiene contraseña: úsalo solo en tu red doméstica y no lo abras en el router.

## 7. Jugar en servidores (con amigos)

En el panel, pestaña **Dónde jugar**, elige **En un servidor** y escribe la dirección (`play.amigos.net` o `123.45.67.89:25570`).

| Ajuste | Para qué |
|---|---|
| **Cuenta de Luna** | *Sin cuenta*: servidores no premium (`online-mode=false`) y tu LAN. *Cuenta Microsoft*: servidores premium; Luna necesita **su propia** cuenta de Minecraft comprada (no la tuya: no se puede entrar dos veces). La primera vez el panel muestra un código para iniciar sesión en microsoft.com/link; la sesión se guarda en `bot-minecraft/cuenta_microsoft/` (no lo compartas). |
| **Versión** | Déjala en *Automática*: Luna pregunta al servidor qué versión usa. |
| **Chat del juego** | Escribir en el chat de todos, solo por `/msg` a ti, o no escribir (solo voz y orbe). Escribe de a un mensaje cada 1,2 s para que el servidor no la eche por spam. |

**Solo tú (tu nick de Minecraft) puedes darle órdenes**; el resto de jugadores del servidor no la controla. Cómo dárselas: escribe en el chat su nombre o `!` (`luna ven`, `!pica madera`), o mándale un privado (`/msg Luna ven`), que no necesita nombrarla. Entiende también los chats con formato de plugins (`[VIP] TuNick » luna ven`).

Si el servidor la rechaza, la consola explica el motivo (premium, whitelist, baneo, versión, mods). Tras un baneo o una whitelist no vuelve a intentarlo, para no empeorar las cosas.

**Ojo:** los servidores públicos grandes (Hypixel, minijuegos…) prohíben los bots y su anticheat los detecta: pueden banear a Luna e incluso tu IP. Úsala en servidores propios o de amigos que lo permitan. Tampoco podrá picar ni construir en zonas protegidas.

## 8. Versiones de Minecraft

Luna detecta sola la versión del mundo o del servidor. Probado el 12-dic-2026 en servidores vanilla de cada versión (talar un árbol entero, tablones, palos, mesa, pico de madera, picar piedra, horno y pico de piedra; leer ovejas, crías, creepers encendidos y el aire bajo el agua):

| Versión | Estado |
|---|---|
| 26.1, 1.21.x, 1.20.x, 1.19.4 | ✅ Todo funciona |
| 1.18.2, 1.17.1, 1.16.5, 1.14.4, 1.13.2 | ✅ Todo funciona |
| 1.12.2 y anteriores | ❌ Antes de la 1.13 los bloques tenían otros nombres (`log` en vez de `oak_log`): se mueve y charla, pero no tala ni fabrica |

## 9. Jugar con mods (Fabric)

Luna funciona en mundos con Fabric. Con mods solo visuales o de sonido (Sodium, Iris y shaders, LambDynamicLights, Sound Physics Remastered, Presence Footsteps, paquetes de recursos 3D) no cambia nada.

Si un mod registra contenido propio (por ejemplo CreativeCore, que pide AmbientSounds), Fabric expulsa a los clientes sin mods con *"This server requires Fabric Loader and Fabric API"*. Luna responde a la sincronización de Fabric para poder entrar igual, y en la consola verás `Mundo con mods de Fabric (...): sincronización aceptada`.

**Evita los mods que añaden bloques, ítems o mobs nuevos, o que cambian el combate (Better Combat).** Luna entraría, pero no los reconocería. Si hay alguno, la consola lo avisa.

Mantén Minecraft en **26.1**: algunos mods (como Sodium 0.9 o Iris 1.11) exigen 26.1.2, y Luna está probada en 26.1. Con 26.1 usa Iris 1.10.9 y Sodium 0.8.9.

## 10. Compartir con otras personas (instalador)

`py -3.13 crear_instalador.py` crea `%LOCALAPPDATA%\LunaAI-build\LunaAI-Setup-1.2.7.exe` (necesita [NSIS](https://nsis.sourceforge.io) 3: `winget install NSIS.NSIS`; licencia zlib, libre también para uso comercial). El instalador:

- Lleva todo dentro: el panel, `bot.js` y sus librerías, la voz, el orbe y TikTok, **Node.js y Python portátiles** con sus librerías. Quien lo instale no necesita instalar nada más.
- **No lleva tus datos**: ni `.env` (tus claves), ni la memoria, ni la sesión de Microsoft, ni tu skin.
- Se instala en la carpeta del usuario (sin permisos de administrador). Al desinstalar se borra también lo que se creó al usarlo.
- La primera vez, el panel pide el **nombre del asistente, si es chica o chico, su voz** (con botón para probarla), el nick de Minecraft y una clave gratis de Groq.
- El modelo de voz (Whisper) se descarga solo la primera vez que alguien usa el micrófono: ~145 MB (`base`) en PCs modestos o ~460 MB (`small`) en los potentes.
- Es ligero: el panel se abre con el Python incluido (sin un `.exe` que descomprimir en cada arranque) y se quita todo lo que no se usa al ejecutar (datos de Minecraft Bedrock y de versiones anteriores a la 1.13, tipos de TypeScript, documentación, tests, herramientas de conversión de modelos).

Windows SmartScreen puede avisar de que el programa no es conocido (no tiene firma digital de pago): hay que pulsar *Más información → Ejecutar de todas formas*.

## 11. Problemas frecuentes

| Síntoma | Solución |
|---|---|
| "No hay ningún mundo abierto en ese puerto" | Abre el mundo en LAN; Luna lo busca sola al reconectar. Si no lo encuentra, escribe el puerto en el panel |
| Expulsada por versión | El mundo debe ser 26.1; mineflayer 4.39 todavía no soporta 26.3 |
| Luna no te sigue | `MC_JUGADOR` debe coincidir exactamente con tu nick |
| No detecta `V` con Minecraft en primer plano | Si ejecutas Minecraft como administrador, abre también así la terminal |
| `[IA] ... falló (401/403)` | Clave incorrecta en `.env`; corrígela y reinicia `bot.js` |
| `[IA] gemini falló (503)` o `aborted` | Google está saturado. Luna usa Groq y deja a Gemini en pausa (30 s, 60 s, 120 s…); la primera orden puede tardar unos 15 s más |
| TikTok no conecta | Debes estar ya en directo. TikTokLive no es oficial y limita las conexiones por hora |

**Limitaciones:**

- No abre puertas de hierro (necesitan botón o palanca).
- Si baja mucho buscando materiales, puede no encontrar el camino de vuelta a un lugar mucho más alto. Pídele que te siga o búscala.
- Si cancelas una orden mientras está subida a una torre, los bloques de esa torre se quedan puestos.
- No usa un horno que ya tenga algo dentro, para no estropear lo tuyo.

## 12. Licencia y apoyo

Al instalarlo o usarlo aceptas los **[términos y condiciones](TERMINOS.txt)** (el instalador los muestra y hay que aceptarlos para seguir): sin garantía, proyecto no oficial, uso responsable, qué datos salen de tu PC y qué se queda en ella, y donaciones voluntarias.

Luna AI es software libre: puedes usarlo, estudiarlo, modificarlo y compartirlo según la **GNU GPL-3.0** (archivo [`LICENSE`](LICENSE)). Si repartes una versión modificada, también tiene que ser GPL-3.0 con su código.

Usa librerías de terceros con sus propias licencias (MIT, Apache-2.0, LGPL-3.0, la AGPL-3.0 modificada de TikTokLive, que permite expresamente bots de directo…). El instalador incluye la lista completa con sus textos en `LICENCIAS_TERCEROS.txt`, que genera `crear_instalador.py`.

**Apoyar:** botón **Apoyar** del panel o directamente en [paypal.me/luiskinndc](https://paypal.me/luiskinndc). Donar es voluntario y no desbloquea nada: todos tienen Luna completa.

# Luna AI: mejoras pendientes

## Prioridad alta (autonomía en directos largos)
- [x] 1. Conseguir comida sola: sacar del cofre, cazar animales y asarlos si hay horno *(probado: cazó un cerdo, 5 chuletas en 30 s)*
- [~] 2. Dormir en una cama, también cuando el jugador se acuesta (si no, la noche no pasa en LAN) *(hecho; falta probarlo de noche con una cama)*
- [x] 3. Recuperar sus cosas al morir (antes de que desaparezcan, a los 5 minutos) *(probado: 56 de 56 objetos en 4 s)*
- [x] 4. Desatascarse sola y poder volver a lugares mucho más altos *(el vigilante actuó en pruebas reales: salto, recalcular, escalar)*

## Añadido después
- [x] Escudo contra creepers *(probado: explotó un creeper a su lado y no recibió daño)*
- [~] Escudo contra flechas de esqueleto *(hecho; falta verlo de noche)*
- [x] Cubo de agua para caídas *(probado: salto de 9 bloques, 0 de daño, recuperó el agua)*
- [x] Nadar de verdad y volver a tierra *(probado: nadó 122 bloques hasta la playa en 55 s; falta confirmar a ojo la postura de natación)*
- [x] Comer cuando la vida está baja *(probado: herida a 7,7 comió filete al instante)*
- [x] Recordar mesas y hornos en vez de fabricar otros *(probado: los reutiliza y los guarda en la memoria)*
- [x] Protección contra cuelgues: instintos con tiempo límite y fin del "combate fantasma"

## Cerebro (IA)
- [x] Exploración inteligente: elige direcciones con tierra firme y recuerda dónde vio animales
- [x] Percepción: la IA sabe qué animales, minerales, agua, lava o aldeas hay cerca y qué hace el jugador
- [x] Memoria larga: datos duraderos (RECORDAR) y resumen de cada sesión *(probado: guardó "color favorito morado")*
- [x] Bucle de agente: si un paso falla, la IA replanifica (hasta 2 veces) *(probado con Groq: tras fallar la cama, consigue lana y madera y reintenta)*
- [x] Iniciativa propia: tareas útiles sin órdenes (asar, guardar, armas, madera, agua) *(probado: sin arma, decide hacerse una espada)*
- [x] Respuestas en JSON estructurado: la IA ya no "promete" sin actuar
- [ ] Construir (casas, refugios, granjas)

## Prioridad media (experiencia del stream)
- [x] 5. Arrancar todo con un clic (`iniciar_luna.bat` / `detener_luna.bat`, con detección automática del puerto LAN)
- [ ] 6. Orbe que reacciona al volumen real de la voz y del micrófono
- [x] Panel de control: configuración, arranque, conversación en directo y consumo de recursos
- [x] `Luna AI.exe` con icono
- [x] Identidad fija de Luna (creador, fecha, propósito) y botón "Borrar memoria" que la conserva
- [x] Cola de comentarios de TikTok mientras habla, con disculpa por la demora
- [x] Skin de Luna desde el panel (PNG, URL o jugador premium) con paquete de recursos *(falta verla en el juego)*
- [ ] 7. Contador de cuotas de Groq y Gemini (el panel ya muestra qué IA respondió y cuánto tardó)

## Por probar en real
- [x] 8a. Pelea con espada de noche *(sobrevivió una noche: peleó con una araña y huyó de los creepers)*
- [ ] 8b. Micrófono con la tecla `V`
- [ ] 8c. TikTok en un directo real
- [ ] 8d. ESP-32 en la placa

## Más adelante
- [ ] Construir cosas simples (refugio, granja)
- [x] Memoria larga en SQLite: guarda todo y busca recuerdos relacionados con lo que dices

## Detectado en las pruebas
- [x] Un creeper que la persigue la tiene huyendo mucho tiempo *(con escudo y espada ya no huye: lo enfrenta)*

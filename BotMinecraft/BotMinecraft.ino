/*
 * Luna AI - Carita física para ESP-32S + OLED SSD1306 128x32 (I2C, 0x3C)
 *
 * Conexiones:  VCC -> 3V3   GND -> GND   SDA -> GPIO 21   SCL -> GPIO 22
 * Botón BOOT (GPIO 0):
 *   - Toque corto      : alterna SEGUIR / QUIETO
 *   - Mantener > 0.5 s : hablarle a Luna (igual que la tecla V)
 *
 * Librerías: Adafruit GFX, Adafruit SSD1306, WebSockets (Markus Sattler)
 */

#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <WebSocketsClient.h>
#include <WiFi.h>
#include <Wire.h>

// ------------------------------------------------------------- Configuración
// Tu WiFi y la IP de tu PC van en secretos.h (no se sube a GitHub).
// La primera vez: copia secretos.example.h como secretos.h y pon tus datos.
#if __has_include("secretos.h")
#include "secretos.h"
#else
#include "secretos.example.h"
#endif
const uint16_t PUERTO = 8080;

const int PIN_LED = 2;
const int PIN_BOOT = 0;

const unsigned long REBOTE_MS = 30;
const unsigned long MANTENER_MS = 500;
const unsigned long CUADRO_MS = 50;  // 20 cuadros por segundo

// -------------------------------------------------------------------- Estado
Adafruit_SSD1306 pantalla(128, 32, &Wire, -1);
WebSocketsClient webSocket;

bool hayPantalla = false;
bool conectado = false;
bool hablando = false;
bool escuchando = false;
bool alerta = false;
bool siguiendo = true;

bool lecturaPrevia = HIGH;
bool botonEstable = HIGH;
unsigned long cambioBoton = 0;
unsigned long inicioPulsacion = 0;
bool pttActivo = false;

unsigned long ultimoCuadro = 0;
unsigned long proximoParpadeo = 3000;

// Centros de los ojos
const int OJO_IZQ = 41;
const int OJO_DER = 87;

// --------------------------------------------------------------- Expresiones
void ojoAbierto(int x, int ancho, int alto, int brilloDx) {
  pantalla.fillRoundRect(x - ancho / 2, 15 - alto / 2, ancho, alto, 6, SSD1306_WHITE);
  pantalla.fillCircle(x + brilloDx, 10, 3, SSD1306_BLACK);
}

void ojoCerrado(int x) {
  pantalla.fillRoundRect(x - 13, 14, 26, 4, 2, SSD1306_WHITE);
}

void caraNormal(unsigned long ahora) {
  if (ahora >= proximoParpadeo) {
    ojoCerrado(OJO_IZQ);
    ojoCerrado(OJO_DER);
    if (ahora - proximoParpadeo > 150) proximoParpadeo = ahora + random(2500, 5500);
  } else {
    ojoAbierto(OJO_IZQ, 26, 24, -6);
    ojoAbierto(OJO_DER, 26, 24, -6);
  }
  pantalla.drawLine(60, 26, 64, 28, SSD1306_WHITE);
  pantalla.drawLine(64, 28, 68, 26, SSD1306_WHITE);
}

void caraHablando(unsigned long ahora) {
  // Ojitos felices en arco y boca que cambia de apertura
  const int ojos[] = {OJO_IZQ, OJO_DER};
  for (int x : ojos) {
    pantalla.fillCircle(x, 15, 12, SSD1306_WHITE);
    pantalla.fillCircle(x, 20, 12, SSD1306_BLACK);
  }
  static const uint8_t aperturas[] = {3, 8, 5, 10, 2, 7, 11, 4};
  const int alto = aperturas[(ahora / 90) % 8];
  pantalla.fillRoundRect(57, 24 - alto / 2, 14, alto, alto / 2, SSD1306_WHITE);
}

void caraEscuchando(unsigned long ahora) {
  // Ojos muy abiertos y atentos, con ondas de sonido a los lados
  ojoAbierto(OJO_IZQ, 28, 28, -5);
  ojoAbierto(OJO_DER, 28, 28, -5);
  const int fase = (ahora / 140) % 3;
  for (int i = 0; i <= fase; i++) {
    const int alto = 8 + i * 6;
    pantalla.drawFastVLine(18 - i * 6, 16 - alto / 2, alto, SSD1306_WHITE);
    pantalla.drawFastVLine(109 + i * 6, 16 - alto / 2, alto, SSD1306_WHITE);
  }
}

void caraAlerta(unsigned long ahora) {
  // Cejas en guardia: el párpado baja hacia el centro de la cara
  const int temblor = (ahora / 80) % 2;
  pantalla.fillRoundRect(28 + temblor, 6, 26, 21, 4, SSD1306_WHITE);
  pantalla.fillRoundRect(74 + temblor, 6, 26, 21, 4, SSD1306_WHITE);
  pantalla.fillTriangle(26, 4, 57, 4, 57, 15, SSD1306_BLACK);
  pantalla.fillTriangle(72, 4, 103, 4, 72, 15, SSD1306_BLACK);
}

void caraDormida(unsigned long ahora) {
  ojoCerrado(OJO_IZQ);
  ojoCerrado(OJO_DER);
  pantalla.setTextColor(SSD1306_WHITE);
  pantalla.setTextSize(1);
  const int letras = (ahora / 700) % 4;
  for (int i = 0; i < letras; i++) {
    pantalla.setCursor(104 + i * 7, 14 - i * 6);
    pantalla.print('z');
  }
}

void caraConectando(unsigned long ahora) {
  // Mira a un lado y a otro buscando la conexión
  const int mirada = ((ahora / 600) % 2) ? 5 : -5;
  const int ojos[] = {OJO_IZQ, OJO_DER};
  for (int x : ojos) {
    pantalla.fillRoundRect(x - 11, 6, 22, 16, 4, SSD1306_WHITE);
    pantalla.fillCircle(x + mirada, 14, 4, SSD1306_BLACK);
  }
  const int puntos = (ahora / 300) % 4;
  for (int i = 0; i < puntos; i++) pantalla.fillCircle(56 + i * 8, 28, 1, SSD1306_WHITE);
}

void dibujar(unsigned long ahora) {
  if (!hayPantalla) return;
  pantalla.clearDisplay();
  if (!conectado) caraConectando(ahora);
  else if (escuchando) caraEscuchando(ahora);
  else if (hablando) caraHablando(ahora);
  else if (alerta) caraAlerta(ahora);
  else if (!siguiendo) caraDormida(ahora);
  else caraNormal(ahora);
  pantalla.display();
}

// ----------------------------------------------------------------- WebSocket
void eventoWebSocket(WStype_t tipo, uint8_t* datos, size_t largo) {
  switch (tipo) {
    case WStype_CONNECTED:
      conectado = true;
      Serial.println("Conectado con Luna");
      break;

    case WStype_DISCONNECTED:
      conectado = false;
      hablando = escuchando = alerta = false;
      break;

    case WStype_TEXT: {
      // Los DECIR: pueden ser largos y aquí no se usan
      if (largo > 20) break;
      const char* msg = (const char*)datos;
      if (!strcmp(msg, "HABLANDO:1")) hablando = true;
      else if (!strcmp(msg, "HABLANDO:0")) hablando = false;
      else if (!strcmp(msg, "ESCUCHANDO:1")) escuchando = true;
      else if (!strcmp(msg, "ESCUCHANDO:0")) escuchando = false;
      else if (!strcmp(msg, "EMOCION:ALERTA")) alerta = true;
      else if (!strcmp(msg, "EMOCION:NORMAL")) alerta = false;
      else if (!strcmp(msg, "MODO:SEGUIR")) siguiendo = true;
      else if (!strcmp(msg, "MODO:QUIETO")) siguiendo = false;
      break;
    }

    default:
      break;
  }
}

// --------------------------------------------------------------------- Botón
void leerBoton(unsigned long ahora) {
  const bool lectura = digitalRead(PIN_BOOT);
  if (lectura != lecturaPrevia) {
    lecturaPrevia = lectura;
    cambioBoton = ahora;
  }

  if (lectura != botonEstable && ahora - cambioBoton >= REBOTE_MS) {
    botonEstable = lectura;
    if (botonEstable == LOW) {
      inicioPulsacion = ahora;
    } else if (pttActivo) {
      pttActivo = false;
      webSocket.sendTXT("PTT:0");
    } else if (conectado) {
      // bot.js confirma el cambio con MODO:..., que actualiza "siguiendo"
      webSocket.sendTXT(siguiendo ? "QUIETO" : "SEGUIR");
    }
  }

  if (botonEstable == LOW && !pttActivo && conectado && ahora - inicioPulsacion >= MANTENER_MS) {
    pttActivo = true;
    webSocket.sendTXT("PTT:1");
  }
}

// ------------------------------------------------------------------ Programa
void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_BOOT, INPUT_PULLUP);

  hayPantalla = pantalla.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  if (!hayPantalla) Serial.println("No se encontro la pantalla OLED en 0x3C");

  // Sin esperas: la animación sigue mientras conecta, y reconecta sola si se cae
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_CLAVE);

  webSocket.begin(IP_PC, PUERTO, "/");
  webSocket.onEvent(eventoWebSocket);
  webSocket.setReconnectInterval(3000);
  webSocket.enableHeartbeat(15000, 3000, 2);
}

void loop() {
  const unsigned long ahora = millis();

  if (WiFi.status() == WL_CONNECTED || conectado) webSocket.loop();
  leerBoton(ahora);
  digitalWrite(PIN_LED, hablando || escuchando);

  if (ahora - ultimoCuadro >= CUADRO_MS) {
    ultimoCuadro = ahora;
    dibujar(ahora);
  }
  delay(1);
}

# Clientela — CRM de WhatsApp para pequeñas empresas

El dueño sigue usando **WhatsApp Business en su celular, como siempre**. Clientela se conecta a ese mismo número
(coexistencia de Meta), **trae sus contactos y los últimos 6 meses de chats**, y la IA arma la ficha de cada cliente
y lo ordena en **carpetas**. Él lo ve todo en una app muy simple en el celular.

- **Multiempresa**: una instalación, muchas empresas (técnicos, consultorios, comercios), cada una con sus carpetas y datos aislados.
- **Importación del historial**: agenda (`smb_app_state_sync`) + 6 meses de chats (`history`) al conectar; luego, en vivo,
  lo que le escriben (`messages`) y lo que él responde desde su celular (`smb_message_echoes`). Chats más antiguos: importando la exportación de WhatsApp (.txt/.zip).
- **IA (OpenAI, salida estructurada)**: tipo de contacto, nombre real, empresa, dirección, trabajos con monto y estado,
  resumen, carpeta y recordatorio. Respeta lo que se editó a mano.
- **App del celular (PWA)**: inicio con "Para hoy", "Te escribieron" y carpetas grandes; ficha con botón a WhatsApp,
  llamar y recordar; revisar sugerencias de la IA con un toque; búsqueda por lo conversado ("tablero", "amasadora").
- **Botón para la web** de cada empresa y marca de origen "llegó por la web".
- **Conexión con Embedded Signup** (botón "Conectar con Facebook") y **panel de administración** (`/admin.html`)
  para dar de alta empresas, sacar enlaces, cambiar PIN, crear la demo y cargar los datos de Meta.
- Sin Redis ni servicios extra: Node 22 + Express + Postgres (la cola de trabajos usa `SKIP LOCKED`).
- **Corre en Vercel sin configurar variables**: tablas y claves internas se crean solas; IA por Vercel AI Gateway (OIDC);
  la cola avanza con `waitUntil` tras cada aviso/uso, se autollama si queda trabajo y tiene un cron diario.
  También corre en Docker (`docker compose up -d --build`).

En producción: **https://clientela-omega.vercel.app** · panel: `/admin.html` · guía paso a paso: [GUIA.md](GUIA.md).

## Estructura
```
src/server.js              servidor: webhooks, API, botón web, app
src/api.js                 API de la app (sesión por teléfono + PIN, todo filtrado por empresa)
src/whatsapp/webhook.js    recibe y valida webhooks (firma), guarda y encola; reenvío opcional al asistente
src/whatsapp/procesar.js   messages / echoes / history / agenda → contactos y mensajes
src/whatsapp/onboarding.js Embedded Signup con coexistencia, sincronización de contactos e historial
src/whatsapp/importar_txt.js  importar chats exportados (Android/iPhone)
src/ia/analizar.js         ficha del cliente con IA
src/cola.js                cola de trabajos en Postgres
public/                    app del celular (index.html, app.js, estilos.css) y conectar.html
scripts/                   migrar, crear-empresa, conectar-manual, demo
sql/schema.sql             esquema
tests/                     unidad + punta a punta (Postgres real, Meta y OpenAI simulados)
```

## Comandos
```
npm install && npm run migrar
npm run demo                       # empresa de demostración: 51900000000 / PIN 1234
npm run crear-empresa -- --nombre "…" --rubro tecnico --dueno "…" --telefono 51… --pin 1234
npm start
npm test                           # unidad (+ punta a punta si defines E2E_DB=postgres://usuario:clave@host:puerto)
```
Instalación completa con Docker y Meta: **[GUIA.md](GUIA.md)**.

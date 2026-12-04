# Guía — Clientela (CRM de WhatsApp multiempresa)

```
Celular del cliente (WhatsApp Business, como siempre)
        │  coexistencia: mismo número en la app y en la API
        ▼
Meta Cloud API ──webhooks──► Clientela (tu PC, Docker + Cloudflare Tunnel)
  · history: 6 meses de chats      ├─ Postgres: empresas, contactos, mensajes, carpetas
  · smb_app_state_sync: su agenda  ├─ IA: ficha + carpeta + recordatorio por cliente
  · smb_message_echoes: lo que     └─ App del celular (PWA): carpetas, ficha, buscar, recordatorios
    él responde desde su celular
  · messages: lo que le escriben
```

Una sola instalación sirve a todas las empresas: cada una tiene sus carpetas, sus contactos y su número,
y nadie ve los datos de otra.

---

## 1. Instalar en tu PC
Igual que el asistente de la clínica:
1. Copia `.env.example` como `.env` y llénalo (los pasos 2 y 3 te dan los datos de Meta).
2. Cloudflare → Zero Trust → Tunnels → crea un túnel `clientela` (Docker) → copia el token → `CLOUDFLARE_TUNNEL_TOKEN`.
   *Public hostname*: `app.tudominio.com` → Service **HTTP** `app:3000`. Ese es tu `BASE_URL`.
3. `docker compose up -d --build`
4. Prueba con datos de ejemplo, sin conectar nada:
   `docker compose exec app node scripts/demo.js` → abre `BASE_URL` en el celular y entra con **51900000000 / PIN 1234**.
   Es la demo que le puedes enseñar a tu tío hoy mismo.

## 2. Tu app en Meta (una vez)
1. **developers.facebook.com → Crear app → tipo Empresa** (una app nueva solo para Clientela). Agrega el producto **WhatsApp**.
2. **Webhooks** (WhatsApp → Configuración):
   - URL: `https://BASE_URL/webhooks/whatsapp` · Token de verificación: tu `META_VERIFY_TOKEN`
   - Suscribe los campos: **messages, smb_message_echoes, history, smb_app_state_sync, account_update**.
   - Configúralo **antes** de conectar al primer cliente: Meta borra el historial que no pudo entregar.
3. **Facebook Login for Business → Configuraciones → Crear**: variación **WhatsApp Embedded Signup** (versión 4),
   permisos `whatsapp_business_management` y `whatsapp_business_messaging`. Copia el **ID de configuración** → `META_CONFIG_ID`.
4. **Configuración → Básica**: copia el ID de la app → `META_APP_ID` y la clave secreta → `META_APP_SECRET`.
   En *Dominios de la app* y en *Dominios permitidos para el SDK de JavaScript* agrega tu dominio (`app.tudominio.com`).
5. `docker compose up -d` otra vez para que tome el `.env`.

## 3. Hacerte Tech Provider (para vender a cualquier empresa)
Mientras la app está en **modo desarrollo**, el botón de conexión solo funciona con personas que tienen un rol en tu app.
Para el piloto: en *Roles de la app* agrega a tu tío como **Tester** (con su Facebook) y él acepta la invitación.

Para abrirlo a todos:
1. **Verificación del negocio** en Business Settings → Centro de seguridad (necesitas RUC y documentos del negocio).
2. **Revisión de la app** pidiendo acceso avanzado a `whatsapp_business_management` y `whatsapp_business_messaging`:
   graba un video de 1–2 minutos mostrando el botón "Conectar mi WhatsApp" y la app recibiendo mensajes.
3. Con eso, cualquier empresa se conecta sola con el enlace que le mandes.

## 4. Dar de alta a una empresa
```
docker compose exec app node scripts/crear-empresa.js --nombre "Reparaciones G&R" --rubro tecnico --dueno "Nombre de tu tío" --telefono 51XXXXXXXXX --pin 123456 --descripcion "Reparaciones eléctricas industriales: tableros, motores, pozos a tierra"
```
- `--rubro`: `tecnico` (servicio técnico/reparaciones), `salud` (consultorios) o `general`. Define las carpetas iniciales;
  luego él las cambia desde Ajustes.
- `--descripcion`: lo que hace el negocio, en sus palabras. Ayuda mucho a la IA.
- El comando imprime el **enlace para conectar WhatsApp** (vale 7 días) y el código del **botón para su web**.
  Si el enlace vence, el dueño puede sacar otro desde la app: Ajustes → Conectar mi WhatsApp.

## 5. Lo que tiene que hacer tu tío (mándale esto)
**A. Pasar a WhatsApp Business sin perder chats** (si hoy usa WhatsApp normal)
1. En WhatsApp: *Ajustes → Chats → Copia de seguridad → Guardar*.
2. Instala **WhatsApp Business** desde Play Store / App Store y regístralo con **su mismo número**.
3. Cuando pregunte por sus chats, toca **Continuar → Permitir**: ese paso trae sus conversaciones. (Su número deja de
   funcionar en el WhatsApp normal; ahora todo está en WhatsApp Business.)

**B. Conectar Clientela** (con el celular a la mano)
1. Abre el enlace que le mandaste → **Conectar con Facebook**.
2. Elige **conectar la app de WhatsApp Business existente** y escanea el código con su celular.
3. Cuando WhatsApp pregunte, toca **Compartir chats** (trae los últimos 6 meses).
4. Deja WhatsApp Business abierto unos minutos. En la app verás "Trayendo tus chats… %" y luego "Ordenando…".

**C. Instalar la app**
Abre `BASE_URL` en Chrome → menú ⋮ → **Agregar a pantalla principal**. Entra con su número y PIN.

**A tener en cuenta**
- Que abra WhatsApp Business al menos una vez cada 13–14 días, o la conexión se corta.
- Las listas de difusión de WhatsApp quedan solo para leer.
- WhatsApp para Windows no se sincroniza con Clientela: que responda desde el celular (o WhatsApp Web).
- Solo se importan chats individuales (no grupos). Para historial de más de 6 meses: en WhatsApp, abrir el chat →
  ⋮ → Más → **Exportar chat** (sin archivos) → en Clientela, en la ficha del cliente, **Importar chat exportado**.

## 6. Cómo trabaja la IA
- Al terminar el historial analiza cada contacto con conversación: tipo (cliente, proveedor, personal…), nombre real,
  empresa, dirección, **trabajos con montos y estado**, resumen, **carpeta** y, si hay algo pendiente, un **recordatorio**.
- Con mensajes nuevos vuelve a analizar ese contacto (como máximo cada `IA_ESPERA_MIN` minutos) y puede moverlo de
  carpeta (por ejemplo de *Cotización enviada* a *Trabajo en curso*); ese cambio aparece en **Revisar**.
- Lo que el dueño edita a mano (nombre, dirección, notas…) la IA no lo vuelve a tocar.
- Costo con `gpt-5-mini`: unos décimos de centavo de dólar por contacto analizado; importar 300 clientes cuesta del
  orden de US$ 1.

## 7. Usarlo con el asistente de la clínica
Clientela puede reenviar cada mensaje al asistente de n8n de esa empresa (misma firma de Meta):
```
docker compose exec postgres psql -U clientela -c \
 "UPDATE empresas SET config = config || '{\"reenviar_webhooks\":[\"https://n8n.tudominio.com/webhook/whatsapp-fisioguzman\"]}' WHERE slug='fisioterapia-guzman';"
```
Como el webhook ahora lo recibe la app de Clientela, en el `.env` del asistente pon `WHATSAPP_APP_SECRET` = el de
la app de Clientela.

## 8. Operación
| Necesito… | Cómo |
|---|---|
| Ver errores | `docker compose logs -f app` · `docker compose exec postgres psql -U clientela -c "SELECT tipo, error, intentos FROM cola WHERE estado='error' ORDER BY id DESC LIMIT 20;"` |
| Reprocesar webhooks | Están guardados tal cual en la tabla `webhooks` |
| Respaldo | `docker compose exec -T postgres pg_dump -U clientela clientela > respaldo.sql` (guárdalo fuera de la PC) |
| Cambiar el PIN de alguien | `docker compose exec app node scripts/cambiar-pin.js 51XXXXXXXXX 123456` |

## 9. Lo que sigue (fase 2)
- Responder y enviar plantillas desde la app (recordatorios de mantenimiento masivos).
- Varios usuarios por empresa (técnicos, secretaria) y panel de administración para ti (altas, planes, cobros).
- Resumen diario por WhatsApp: "hoy tienes 3 recordatorios y 2 clientes esperando respuesta".

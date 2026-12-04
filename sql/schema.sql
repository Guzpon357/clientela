-- Clientela · esquema multiempresa. Idempotente: se puede correr varias veces (npm run migrar).
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- unaccent() no es IMMUTABLE; este envoltorio permite usarlo en índices de búsqueda
CREATE OR REPLACE FUNCTION f_norm(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT lower(public.unaccent('public.unaccent', coalesce(t, ''))) $$;

CREATE TABLE IF NOT EXISTS empresas (
  id          SERIAL PRIMARY KEY,
  nombre      TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  rubro       TEXT NOT NULL DEFAULT 'general',     -- tecnico | salud | general …
  descripcion TEXT,                                -- qué hace la empresa (ayuda a la IA)
  config      JSONB NOT NULL DEFAULT '{}'::jsonb,  -- widget web, reenvío de webhooks, etc.
  activa      BOOLEAN NOT NULL DEFAULT true,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS usuarios (
  id         SERIAL PRIMARY KEY,
  empresa_id INT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  nombre     TEXT NOT NULL,
  telefono   TEXT NOT NULL UNIQUE,                 -- se entra con teléfono + PIN
  pin_hash   TEXT NOT NULL,
  rol        TEXT NOT NULL DEFAULT 'dueno',        -- dueno | equipo
  creado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cuentas_whatsapp (
  id                 SERIAL PRIMARY KEY,
  empresa_id         INT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  waba_id            TEXT,
  phone_number_id    TEXT NOT NULL UNIQUE,
  telefono           TEXT,                          -- solo dígitos, ej. 51987654321
  nombre_visible     TEXT,
  token_cifrado      TEXT,
  coexistencia       BOOLEAN NOT NULL DEFAULT false,
  estado             TEXT NOT NULL DEFAULT 'conectada',  -- conectada | desconectada
  contactos_sync     TEXT NOT NULL DEFAULT 'no',         -- no | pedido | recibido | error
  historial_sync     TEXT NOT NULL DEFAULT 'no',         -- no | pedido | recibiendo | completo | rechazado | error
  historial_progreso INT NOT NULL DEFAULT 0,
  conectado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS carpetas (
  id          SERIAL PRIMARY KEY,
  empresa_id  INT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  nombre      TEXT NOT NULL,
  emoji       TEXT NOT NULL DEFAULT '📁',
  color       TEXT NOT NULL DEFAULT '#64748b',
  descripcion TEXT,                                  -- qué va aquí (la IA lo usa para ordenar)
  orden       INT NOT NULL DEFAULT 0,
  UNIQUE (empresa_id, nombre)
);

CREATE TABLE IF NOT EXISTS contactos (
  id                  SERIAL PRIMARY KEY,
  empresa_id          INT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  wa_id               TEXT NOT NULL,                 -- número de WhatsApp (solo dígitos)
  nombre_agenda       TEXT,                          -- como lo tiene guardado en su celular
  nombre_perfil       TEXT,                          -- nombre de perfil de WhatsApp del cliente
  nombre              TEXT,                          -- nombre real (IA o editado)
  empresa_cliente     TEXT,
  tipo                TEXT,                          -- cliente | posible_cliente | proveedor | personal | otro
  direccion           TEXT,
  email               TEXT,
  notas               TEXT,
  resumen             TEXT,
  datos               JSONB NOT NULL DEFAULT '{}'::jsonb,   -- trabajos, distrito, etc.
  campos_manuales     TEXT[] NOT NULL DEFAULT '{}',          -- lo que editó una persona: la IA no lo toca
  carpeta_id          INT REFERENCES carpetas(id) ON DELETE SET NULL,
  carpeta_sugerida_id INT REFERENCES carpetas(id) ON DELETE SET NULL,
  carpeta_confirmada  BOOLEAN NOT NULL DEFAULT false,
  origen              TEXT NOT NULL DEFAULT 'whatsapp',      -- whatsapp | agenda | historial | web | importado
  mensajes_total      INT NOT NULL DEFAULT 0,
  primer_mensaje_en   TIMESTAMPTZ,
  ultimo_mensaje_en   TIMESTAMPTZ,
  ultimo_mensaje_dir  TEXT,                          -- entrante | saliente
  ultimo_mensaje_txt  TEXT,
  ia_estado           TEXT NOT NULL DEFAULT 'pendiente',     -- pendiente | listo | error
  ia_mensajes_vistos  INT NOT NULL DEFAULT 0,
  ia_actualizado_en   TIMESTAMPTZ,
  archivado           BOOLEAN NOT NULL DEFAULT false,
  creado_en           TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, wa_id)
);
CREATE INDEX IF NOT EXISTS contactos_carpeta ON contactos (empresa_id, carpeta_id, ultimo_mensaje_en DESC);
CREATE INDEX IF NOT EXISTS contactos_busqueda ON contactos
  USING gin ((f_norm(coalesce(nombre,'') || ' ' || coalesce(nombre_agenda,'') || ' ' || coalesce(nombre_perfil,'') || ' ' ||
              coalesce(empresa_cliente,'') || ' ' || coalesce(notas,'') || ' ' || coalesce(resumen,''))) gin_trgm_ops);

CREATE TABLE IF NOT EXISTS mensajes (
  id          BIGSERIAL PRIMARY KEY,
  empresa_id  INT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  contacto_id INT NOT NULL REFERENCES contactos(id) ON DELETE CASCADE,
  wamid       TEXT NOT NULL,
  direccion   TEXT NOT NULL,                         -- entrante | saliente
  via         TEXT NOT NULL,                         -- cliente | app | api | historial | importado
  tipo        TEXT NOT NULL,
  texto       TEXT,
  media       JSONB,
  enviado_en  TIMESTAMPTZ NOT NULL,
  estado      TEXT,
  UNIQUE (empresa_id, wamid)
);
CREATE INDEX IF NOT EXISTS mensajes_contacto ON mensajes (contacto_id, enviado_en DESC);
CREATE INDEX IF NOT EXISTS mensajes_texto ON mensajes USING gin (f_norm(texto) gin_trgm_ops);

CREATE TABLE IF NOT EXISTS seguimientos (
  id          SERIAL PRIMARY KEY,
  empresa_id  INT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  contacto_id INT NOT NULL REFERENCES contactos(id) ON DELETE CASCADE,
  fecha       DATE NOT NULL,
  nota        TEXT NOT NULL,
  hecho       BOOLEAN NOT NULL DEFAULT false,
  origen      TEXT NOT NULL DEFAULT 'manual',        -- manual | ia
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seguimientos_fecha ON seguimientos (empresa_id, hecho, fecha);

-- Todo lo que manda Meta, tal cual (para depurar y reprocesar)
CREATE TABLE IF NOT EXISTS webhooks (
  id              BIGSERIAL PRIMARY KEY,
  recibido_en     TIMESTAMPTZ NOT NULL DEFAULT now(),
  phone_number_id TEXT,
  campos          TEXT,
  cuerpo          JSONB NOT NULL,
  procesado_en    TIMESTAMPTZ,
  error           TEXT
);

-- Cola de trabajos (sin Redis): FOR UPDATE SKIP LOCKED
CREATE TABLE IF NOT EXISTS cola (
  id          BIGSERIAL PRIMARY KEY,
  tipo        TEXT NOT NULL,
  empresa_id  INT,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  clave       TEXT,                                  -- evita duplicar trabajos pendientes
  estado      TEXT NOT NULL DEFAULT 'pendiente',     -- pendiente | procesando | hecho | error
  intentos    INT NOT NULL DEFAULT 0,
  ejecutar_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  tomado_en   TIMESTAMPTZ,
  error       TEXT,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cola_clave_pendiente ON cola (clave) WHERE estado = 'pendiente';
CREATE INDEX IF NOT EXISTS cola_siguiente ON cola (estado, ejecutar_en);

-- Intentos fallidos de inicio de sesión (compartido entre instancias del servidor)
CREATE TABLE IF NOT EXISTS intentos_login (
  clave  text PRIMARY KEY,
  n      int NOT NULL DEFAULT 0,
  desde  timestamptz NOT NULL DEFAULT now()
);

-- Ajustes de la instalación (claves generadas y conexión con Meta cargada desde el panel)
CREATE TABLE IF NOT EXISTS ajustes (
  clave          text PRIMARY KEY,
  valor          text NOT NULL,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

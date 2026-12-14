# Snake Soccer ⚽ - de Colo Champre

Un juego multijugador que combina la mecánica clásica de Snake con el fútbol. Los jugadores controlan serpientes en un campo de juego, con el objetivo de empujar la pelota hacia la portería del oponente para marcar goles.

## Características
- Juego multijugador en tiempo real
- Mecánica clásica de Snake
- Para web y mobile
- Modos de juego 1v1 2v2 y 3v3
- Chat rápido
- Sin registro: entrás con un apodo y jugás, no se guarda nada
- Resumen y ganador al finalizar cada partida
- Personalización de serpiente y pelota

## Tecnologías utilizadas
- Frontend: HTML, CSS, JavaScript
- Backend: Cloudflare Workers + Durable Objects (TypeScript)
- Vistas: HTML estático
- Comunicación en tiempo real: WebSocket nativo para la sala y señalización, WebRTC para la partida (P2P)

## Instalación

Requiere Node.js 22.19 o superior.

```bash
# Clonar el repositorio
git clone https://github.com/colochampre/snake-soccer.git
cd snake-soccer

# Instalar dependencias
npm install
```

## Uso

### Desarrollo

```bash
# Levanta el Worker y el cliente estático en http://localhost:8787
npm run dev

# Chequeo de tipos y tests
npm run typecheck
npm test
```

Para acceder desde dispositivos móviles en tu red local, corré `npm run dev -- --ip 0.0.0.0` y entrá desde el móvil a `http://<tu-ip-local>:8787` (ambos dispositivos en la misma red WiFi).

### Deploy

```bash
# Una sola vez: iniciar sesión en Cloudflare
npx wrangler login

# Publicar el Worker y los archivos estáticos
npm run deploy
```

Notas del plan gratuito de Cloudflare:
- Los Durable Objects con SQLite entran en el plan gratuito (las migraciones ya los declaran así).
- Si se superan los límites gratuitos, las peticiones fallan: no se cobra nada.
- Se limita por IP la creación de salas (10 por minuto) y las conexiones WebSocket (300 por minuto); al pasarse, responde 429.

### Configuración

No hace falta ninguna variable para correr el juego. Opcionalmente, `ALLOWED_ORIGINS` (orígenes permitidos para el WebSocket, separados por comas) se define como variable del Worker en Cloudflare o en un archivo `.dev.vars` local. Sin definir, solo se acepta el propio host, así que un dominio propio apuntado al Worker funciona sin tocar nada. Solo hace falta si otro sitio (por ejemplo un front separado) se conecta a tus salas: `ALLOWED_ORIGINS=https://snake.ejemplo.com,https://www.ejemplo.com`.

Todas las respuestas llevan cabeceras de seguridad (CSP, HSTS, etc.) desde `worker/src/security.ts`. Si agregás un script o una fuente externa, sumá su dominio a la CSP ahí y en `public/_headers` (un test verifica que coincidan).
Los archivos estáticos no pasan por el Worker (para no gastar la cuota gratuita de peticiones), por eso sus cabeceras salen de `public/_headers` y no de `security.ts`.

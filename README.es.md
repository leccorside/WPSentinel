<div align="center">

# 🛡️ WP Sentinel

### Monitoreo externo de seguridad, integridad y limpieza asistida para WordPress

**Protege varios sitios sin instalar plugins ni agentes en los servidores monitoreados.**

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/Dashboard-React-149ECA?style=for-the-badge&logo=react&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white)
![WordPress](https://img.shields.io/badge/WordPress-Security-21759B?style=for-the-badge&logo=wordpress&logoColor=white)

![Architecture](https://img.shields.io/badge/Architecture-Agentless-374151?style=flat-square)
![Scans](https://img.shields.io/badge/Scans-Read--only-15803D?style=flat-square)
![Reports](https://img.shields.io/badge/Reports-TXT-64748B?style=flat-square)
![Language](https://img.shields.io/badge/Documentación-Español-es-64748B?style=flat-square)

**[Português](README.md) · [English](README.en.md) · [Español](README.es.md)**

</div>

> [!IMPORTANT]
> **Los análisis son de solo lectura.** La limpieza asistida es una operación independiente que puede modificar archivos y registros de la base de datos **únicamente después de una confirmación explícita**. Revisa el plan y conserva copias de seguridad confiables antes de aplicar correcciones.

## 📚 Contenido

- [Funciones principales](#section-1)
- [Cómo funciona](#section-2)
- [Inicio rápido](#section-3)
- [Descripción general](#section-4)
- [Instalación y configuración](#section-5)
- [Frecuencia y hashes completos](#section-6)
- [Panel web con Docker](#section-7)
- [Despliegue en VPS (producción)](#section-8)
- [Limpieza asistida](#section-9)
- [Informes y auditoría](#section-10)
- [Códigos de salida](#section-11)
- [Buenas prácticas de seguridad](#section-12)

<a id="section-1"></a>

## 🌟 Funciones principales

| Función | Qué hace WP Sentinel |
|:--|:--|
| 🧬 **Integridad de archivos** | Compara archivos con una línea base, incluyendo hashes SHA-256 periódicos. |
| 🦠 **Detección de malware** | Busca webshells, PHP en ubicaciones sospechosas, marcadores de malware y drop-ins maliciosos. |
| 👤 **Cuentas y sesiones** | Detecta usuarios nuevos, cambios de privilegios, sesiones sospechosas y Application Passwords cuando hay acceso a la base de datos. |
| 🔎 **Spam SEO** | Localiza enlaces externos ocultos en el HTML público y en WordPress/Elementor. |
| 🌐 **Monitoreo HTTP** | Comprueba disponibilidad, redirecciones y cabeceras de seguridad. |
| 🧹 **Limpieza guiada** | Genera un plan, exige confirmación, crea copias de seguridad e identifica tareas para revisión humana. |
| 📁 **Auditoría** | Guarda alertas JSONL e informes técnicos diarios en texto plano. |
| 🖥️ **Panel React** | Interfaz web en Docker que comparte motor y datos con la CLI. |
| 🏢 **Múltiples sitios** | Configura sitios de diferentes proveedores a través de `.env`. |

<a id="section-2"></a>

## 🧭 Cómo funciona

```mermaid
flowchart LR
    A[WP Sentinel] --> B[SFTP]
    A --> C[HTTP]
    A --> D[(Optional MySQL)]
    B --> E["Integridad y malware"]
    C --> F["Disponibilidad y spam SEO"]
    D --> G["Usuarios, sesiones y contenido"]
    E --> H["Alertas e informes"]
    F --> H
    G --> H
    H --> I["Plan de limpieza"]
    I --> J{"¿Confirmación humana?"}
    J -->|Yes / Sí| K["Copias y correcciones"]
    J -->|No| L["Sin cambios"]
```

**Flujo:** `Configurar sitios` → `Ejecutar análisis` → `Revisar alertas` → `Inspeccionar plan` → `Confirmar limpieza si corresponde` → `Volver a analizar`.

<a id="section-3"></a>

## ⚡ Inicio rápido

**Requisitos:** Node.js 20+ para ejecución local; Docker y Docker Compose para el panel en contenedor.

```bash
# 1. Prepare a configuração (Windows PowerShell)
Copy-Item .env.example .env

# 2. Edite o .env com os sites, credenciais e caminhos corretos

# 3. Instale as dependências (execução local)
npm install

# 4. Execute uma verificação inicial
npm run scan:full

# 5. Opcional: inicie o painel em Docker
docker compose up -d --build
```

> [!TIP]
> El primer análisis registra el estado actual como línea base; **esto no implica que sea confiable**. Revisa las alertas y valida el entorno antes de ejecutar `npm run reset-baseline`.

---

<a id="section-4"></a>

## ✨ Descripción general

WP Sentinel es un **monitor externo, sin agentes y de solo lectura durante los análisis** para sitios WordPress. Los sitios, rutas, credenciales SFTP y conexiones opcionales a bases de datos se definen en `.env`, sin valores fijos en el código. Comprueba:

- Archivos ejecutables nuevos, modificados o eliminados mediante SFTP, y **todos** los cambios en `wp-content/mu-plugins`, incluso archivos sin extensión.
- Marcadores de malware en la raíz de WordPress, `wp-content` y `mu-plugins`: `sc_XXXXXX`, `scgXXXXXX`, `z`, `.sc_*`, `.kk_*`, `.gk_*`, `.gt_*`, `.grd_*`, `.sd_*`, `.bt_*`, `.swm_*`, `.rd_*` (hasta 64 bytes). Generan alertas críticas por directorio. La regla está en `src/malware-markers.mjs` y se reutiliza en la limpieza.
- PHP en `uploads`, archivos PHP ocultos, nombres peligrosos y firmas de webshell.
- Carpetas con el `.htaccess` del kit de malware (bloquea PHP en todas las combinaciones de mayúsculas y la extensión `suspected`, y a veces permite solo el `index.php`/`cache.php` del kit). Genera una alerta crítica en cada ciclo mientras quede alguno. La regla está en `src/kit-dirs.mjs` y la limpieza también la usa.
- Drop-ins (`wp-content/db.php`, `advanced-cache.php`, `object-cache.php`) y PHP suelto en `wp-content/cache/` (se excluyen los subdirectorios de plugins de caché). `src/dropins.mjs` reconoce plugins conocidos (W3 Total Cache, WP Super Cache, LiteSpeed, Redis Object Cache, Query Monitor, etc.), orígenes desconocidos y firmas maliciosas u ofuscación. Los archivos maliciosos generan alertas críticas en cada ciclo; los de origen desconocido generan alertas altas al aparecer o cambiar; los drop-ins legítimos conocidos no generan alertas.
- PHP en `wp-content/mu-plugins` (se carga en cada petición, sin activación), clasificado por `src/mu-plugins.mjs`. Un archivo es malicioso si tiene un timestamp Unix en el nombre, texto antes de `<?php`, ofuscación XOR con nombres de función armados con `chr()`, ofuscación con `goto` (10 o más saltos junto con nombres armados con escapes como `"\162" . "\141"`, o variables variables con índice calculado como `${$a[19 + 12] . ...}`) o una firma de malware. Los maliciosos generan alertas críticas en cada ciclo. La regla del `goto` vale también para PHP nuevo o modificado en cualquier carpeta (alerta "código ofuscado com goto", que la limpieza borra sola) y para el PHP de más en el núcleo. La home también se revisa cuando responde HTTP 200: una página en blanco o incompleta, o un comentario aleatorio inyectado antes del HTML, genera una alerta crítica.
- Núcleo de WordPress (`src/core.mjs`). Cada archivo monitoreado fuera de `wp-content` se compara por MD5 con los checksums oficiales de la versión instalada (`api.wordpress.org/core/checksums`, guardados en `.monitor-data/core-checksums/`). Un cambio que coincide con el archivo oficial (por ejemplo, una actualización automática) no genera alerta ni revisión manual. Un archivo distinto del oficial genera la alerta crítica "Arquivo do núcleo difere do oficial". Un PHP de más en `wp-admin`, `wp-includes` o la raíz genera "PHP malicioso no núcleo do WordPress" (crítica) o "PHP fora do pacote oficial no núcleo" (alta).
- PHP de los temas (`src/themes.mjs`). Los temas de wordpress.org se comparan por SHA-256 con el paquete oficial de la misma versión (el `Version` de `style.css`). El paquete se descarga una vez y se guarda en `.monitor-data/official-themes/`. Un archivo modificado o de más genera la alerta "Tema difere do pacote oficial". En los temas fuera del repositorio, cada PHP se clasifica por su contenido y genera "PHP malicioso em tema" o "PHP suspeito em tema".
- Sesiones de acceso (`session_tokens`): cada sesión nueva genera una alerta alta; si procede de la IP del propio servidor o tiene un navegador `WordPress/...` o vacío, genera una crítica. Las IP del servidor se obtienen de los dominios, `SFTP_HOST`, `DB_HOST` y la variable opcional `SERVER_IPS`.
- **Spam SEO oculto:** enlaces a otros dominios dentro de bloques `position: fixed/absolute` con coordenadas de −100 px o menores. Comprueba el HTML de inicio como navegador y como Googlebot, y `_elementor_data` y `post_content` de páginas, entradas y plantillas en la base de datos. Las alertas críticas indican páginas, widgets y dominios. Regla en `src/hidden-links.mjs`.
- Disponibilidad HTTP, redirecciones entre dominios, cabeceras de seguridad y bloqueo de `xmlrpc.php` y PHP ejecutable en `uploads`.
- Usuarios y privilegios, Application Passwords, sesiones, entradas nuevas, plugins activos, dominios configurados y WP-Cron cuando se permite la conexión MySQL remota.

El monitoreo no modifica archivos ni bases de datos. Las alertas se guardan en `.monitor-data/alerts.jsonl`; **solo la limpieza asistida confirmada por separado puede efectuar cambios**.

> [!NOTE]
> Los archivos volátiles `wp-content/uploads/sucuri/sucuri-*.php` se excluyen de la comparación de hashes. Cualquier otro PHP en `uploads` sigue siendo crítico y la ejecución web en esa carpeta se comprueba en cada ciclo.

<a id="section-5"></a>

## 🚀 Instalación y configuración

1. Instala **Node.js 20 o superior**.
2. Copia `.env.example` a `.env`.
3. En `SITES`, enumera los prefijos, por ejemplo `SITES=TIENDA,BLOG`. Configura `<PREFIX>_NAME`, `<PREFIX>_URL` y `<PREFIX>_REMOTE_ROOT` (carpeta del WordPress que contiene `wp-config.php`) para cada uno. Consulta el ejemplo completo en `.env.example`.
4. Configura las credenciales SFTP predeterminadas (`SFTP_*`); los sitios en otro alojamiento pueden usar `<PREFIX>_SFTP_*`. Utiliza acceso de solo lectura cuando sea posible.
5. Opcionalmente, configura `<PREFIX>_DB_*`. En HostGator/cPanel podría ser necesario autorizar la IP en **MySQL remoto**. Escribe entre comillas simples las contraseñas que contengan `$` o `#`.
6. Ejecuta `run-scan.cmd` para un análisis único o `run-monitor.cmd` para monitoreo continuo.

Para agregar o quitar sitios, actualiza su bloque y la lista `SITES`. El primer análisis guarda el estado actual. **No cambies `<PREFIX>_KEY` de un sitio con historial**: conecta el sitio con sus datos en `.monitor-data`.

<a id="section-6"></a>

## ⏱️ Frecuencia y hashes completos

| Ajuste / comando | Funcionamiento |
|:--|:--|
| `INTERVAL_SECONDS` (predeterminado `300`) | Tiempo entre el final de un ciclo de monitoreo y el inicio del siguiente. |
| `FULL_HASH_EVERY` (predeterminado `24`) | Cada N ciclos vuelve a descargar y calcular SHA-256 de todos los archivos monitoreados, detectando cambios que conservan tamaño y fecha. En otros ciclos solo descarga los nuevos o modificados según sus metadatos. Con 300 segundos, aproximadamente cada 4 horas. |
| `npm run scan:full` | Fuerza un análisis completo único fuera de la programación normal. |
| `MAX_DOWNLOAD_BYTES` (predeterminado `8 MiB`) | No descarga archivos mayores para cálculo de hash o inspección. |

El contador también incluye las ejecuciones de `run-scan.cmd`. Los ciclos completos (incluido el primero de cada sitio) pueden tardar más del doble; las pausas prolongadas mientras se inventarían archivos son normales. La consola señala cuando está ejecutando el hash completo.

<a id="section-7"></a>

## 🖥️ Panel web con Docker

El panel **React SPA** utiliza una compilación Docker multi-stage (Node.js 22 y archivos estáticos optimizados) y comparte el mismo motor CLI y los directorios de datos locales.

### Comandos del contenedor

```bash
# Compilar e arrancar el panel en segundo plano
docker compose up -d --build

# Seguir registros del servidor, análisis y daemon
docker compose logs -f

# Comprobar el estado del contenedor
docker compose ps

# Detener el panel conservando volúmenes e historial
docker compose down
```

Dirección del panel: **<http://127.0.0.1:8787>** (o el puerto indicado en `PANEL_PORT`).

### Volúmenes y persistencia

`docker-compose.yml` monta tres ubicaciones del host:

| Montaje | Función |
|:--|:--|
| `./.env:/app/.env` | Configuración de sitios y credenciales; debe existir antes de iniciar el contenedor. |
| `${DATA_DIR:-./.monitor-data}:/app/.monitor-data` | Historial, `trusted-baseline.json`, `state.json`, `alerts.jsonl`, copias en `backups/` y `panel-notifications.json`. |
| `${REPORTS_DIR:-./reports}:/app/reports` | Informes técnicos diarios TXT y resúmenes ejecutivos. |

> [!NOTE]
> Los scripts CLI (`run-scan.cmd`, `run-monitor.cmd`, `run-cleanup.cmd`) y el panel comparten los datos. **No ejecutes simultáneamente el monitor continuo local y el monitor del panel.**

### 🔐 Seguridad del panel

- **Acceso local (loopback):** `PANEL_HOST=127.0.0.1` por defecto; solo se aceptan conexiones locales y no se exige contraseña.
- **Acceso por red / VPS:** con `PANEL_HOST` fuera del loopback (por ejemplo, `0.0.0.0`), el servidor no arranca sin `PANEL_PASSWORD`. La autenticación usa HMAC firmado, cookies seguras HTTP-only y limitación de intentos contra fuerza bruta.

---

<a id="section-8"></a>

## ☁️ Despliegue en VPS (producción)

WP Sentinel puede ejecutarse localmente o en una VPS/servidor Linux (Ubuntu 22.04/24.04 LTS o Debian 12, arquitecturas `amd64` y `arm64`). Para monitoreo 24/7, utiliza un host permanentemente encendido.

### 1. Preparar la VPS Linux

Instala Docker Engine y el complemento oficial Docker Compose (los comandos siguientes son para Ubuntu):

```bash
# Actualizar repositorios e instalar dependencias
sudo apt-get update && sudo apt-get install -y ca-certificates curl gnupg ufw

# Agregar el repositorio oficial de Docker
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

# Instalar Docker Engine y Compose
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
```

### 2. Copiar el proyecto y los datos

Clona el repositorio o copia sus archivos a `/opt/wp-sentinel`:

```bash
# Ejemplo con Git o rsync
mkdir -p /opt/wp-sentinel
cd /opt/wp-sentinel
git clone <URL_DEL_REPOSITORIO> .
```

Copia de forma segura el `.env` de producción y el historial `.monitor-data/`, y restringe los permisos:

```bash
# Restringir permisos
chmod 600 .env
chmod -R 700 .monitor-data
```

### 3. Configurar `.env` de producción

```env
# Puerto Docker para el proxy inverso
PANEL_HOST=0.0.0.0
PANEL_PORT=8787

# OBLIGATORIO fuera del loopback: contraseña segura del panel
PANEL_PASSWORD=REEMPLAZAR_CON_CONTRASENA_SEGURA_Y_UNICA

# Iniciar monitoreo continuo al arrancar el contenedor
MONITOR_AUTOSTART=true
```

### 4. Proxy inverso HTTPS (Caddy)

Sitúa **Caddy** delante de WP Sentinel para obtener certificados TLS automáticos y compatibilidad con WebSocket y Server-Sent Events (SSE). Instálalo con `sudo apt install -y caddy` y edita `/etc/caddy/Caddyfile`:

```caddy
sentinel.example.com {
    # Redirigir el tráfico al puerto 8787 del contenedor
    reverse_proxy 127.0.0.1:8787 {
        # Streaming SSE sin búfer
        flush_interval -1
    }

    # Cabeceras HTTP de seguridad recomendadas
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Referrer-Policy "strict-origin-when-cross-origin"
    }
}
```

Recarga Caddy:

```bash
sudo systemctl reload caddy
```

### 5. Configurar firewall (UFW)

Permite únicamente los puertos necesarios. Confirma el acceso SSH antes de activar UFW:

```bash
# Permitir SSH, HTTP y HTTPS
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow 80/tcp comment 'HTTP (Caddy LetEncrypt)'
sudo ufw allow 443/tcp comment 'HTTPS (Caddy)'

# Activar firewall (puerto 8787 protegido por Caddy/localhost)
sudo ufw enable
```

### 6. Autorizar la IP de la VPS en MySQL remoto (cPanel)

Si se consultan bases de datos WordPress a través del puerto 3306:
1. Abre **cPanel** para cada alojamiento.
2. Ve a **Bases de datos → MySQL remoto**.
3. Autoriza la dirección IPv4 pública fija de tu VPS.
4. Sin autorización, puede producirse el error `ER_ACCESS_DENIED_ERROR` (1045).

### 7. Actualizaciones y respaldos

Para actualizar WP Sentinel:

```bash
cd /opt/wp-sentinel
git pull
docker compose up -d --build
```

Copia de seguridad diaria recomendada en crontab para `.monitor-data` y `reports`:

```bash
# Copia diaria de .monitor-data y reports
0 3 * * * tar -czf /var/backups/sentinel-backup-$(date +\%F).tar.gz -C /opt/wp-sentinel .monitor-data reports
```

---

<a id="section-9"></a>

## 🧹 Limpieza asistida

Ejecuta `run-cleanup.cmd` después de revisar las alertas. La herramienta:

1. Crea `.monitor-data/last-cleanup-plan.json`.
2. Separa las correcciones automáticas de las que requieren revisión humana.
3. Exige la frase de confirmación única `LIMPAR-ID-DO-PLANO` antes de aplicar cambios.
4. Ejecuta las modificaciones de la base de datos dentro de transacciones.

Usa `npm run plan` para crear y revisar el plan **sin ejecutar la limpieza**.

Puede eliminar drop-ins, PHP suelto en `wp-content/cache/` y mu-plugins cuando se clasifican como maliciosos; los de origen desconocido (y los mu-plugins de más de 1 MB) se revisan manualmente. En los temas de wordpress.org:

- un archivo modificado con señal de malware se restaura con la copia oficial, con revisión de la home y reversión si se rompe;
- uno modificado sin señal (puede ser una personalización) se revisa manualmente;
- un PHP de más se elimina si es malicioso; si no, se revisa manualmente.

En el núcleo de WordPress:

- un archivo distinto del oficial se restaura desde `core.svn.wordpress.org`, verificado por MD5, con la misma revisión de la home y reversión;
- un PHP de más se elimina si es malicioso; si no, se revisa manualmente;
- las alertas de cambio de archivos del núcleo que hoy coinciden con los checksums oficiales salen de la revisión manual.

En los temas fuera del repositorio, lo malicioso o sospechoso se revisa manualmente. Las carpetas de tema cuyo nombre termina con el timestamp del kit (`*_17781NNNNN`) se eliminan enteras, nunca el tema activo. Cada archivo eliminado se respalda en `.monitor-data/backups/`.

Las carpetas de plugins y temas maliciosos conocidos (lista `MALICIOUS_PLUGIN` y temas `category_template_17781NNNNN` en `src/clean.mjs`) se eliminan completas, porque desactivarlas no basta: los webshells que contienen responden por URL directa. Antes de borrar, la carpeta se descarga al respaldo y se compara el número de archivos; si no coincide, no se borra nada. Un tema nunca se borra si es el tema activo (`template`/`stylesheet`). `code-snippets` y `fileorganizer` también se eliminan (legítimos en el repositorio, pero usados por el atacante), igual que `wp-file-manager` (da acceso total a los archivos desde el panel y tiene historial de fallas explotadas en masa). Mientras un plugin de la lista esté instalado, el escaneo genera la alerta crítica "Plugin proibido ou malicioso instalado". También entran los plugins **parecidos** aún desconocidos: por un nombre con el patrón del kit (sufijo hexadecimal, número de fecha `17781NNNNN`, `cloudflare-vN-NN`) o, en plugins pequeños (hasta 5 elementos, sin subcarpetas) y `.php` sueltos en `plugins/`, por el contenido (código ofuscado controlado por la petición, o que se oculta de la lista de plugins).

**Enlaces ocultos en la portada.** El plan pide la portada en el momento, como navegador y como Googlebot, en lugar de confiar en alertas antiguas: una portada limpia no genera ítem. Con enlaces ocultos, el origen se trata automáticamente: plugins y temas maliciosos, snippet, contenido de páginas y **opciones de la base de datos** (widgets de texto/HTML, `theme_mods`, HTML de cabecera/pie). En las opciones solo se quita el bloque oculto, con respaldo; una opción serializada solo se edita si leerla y regrabarla sin cambios reproduce exactamente el mismo texto. Tras la ejecución la portada se comprueba de nuevo y el resultado va al informe. Si ninguna acción automática puede ser el origen, el ítem pasa a revisión manual con los dominios vistos.

**Bloqueo de PHP en uploads.** El plan prueba en el momento la sonda del monitor (`/wp-content/uploads/wp-monitor-probe.php`). Sin 403, la limpieza crea el `wp-content/uploads/.htaccess` estándar (`Options -Indexes` + `FilesMatch` `(?i)\.(php[0-9]*|phtml|phar|phps)$` con `Require all denied`) o, si ya existe un `.htaccess` sin el bloqueo, añade el bloque al final, sin borrar reglas de otros plugins y con respaldo del original. Tras grabar, la sonda se prueba de nuevo. Si el bloqueo ya está en el archivo y aun así la sonda no devuelve 403, el servidor ignora `.htaccess` (p. ej. Nginx) y el ítem pasa a revisión manual.

**Estándar de los archivos de la raíz** (`src/hardening.mjs`). El escaneo los comprueba en cada ciclo y la limpieza los corrige:

- **El `.htaccess` de la raíz es idéntico a `templates/root.htaccess`.** Si difiere, la limpieza lo borra entero y graba la plantilla. Solo el destino de `RewriteRule . /index.php [L]` y el `RewriteBase` siguen al original, cuando el sitio está en una subcarpeta, y solo si el destino es un `index.php`. El bloque de cPanel con la versión de PHP se conserva si solo tiene el `AddHandler`. Las reglas de caché de otros plugins (LiteSpeed, Newfold...) se eliminan.
  - **Excepción por sitio:** los bloques que graba el hosting se pueden aceptar con `"htaccessHostBlocks": ["newfold"]` en el sitio dentro de `.monitor-data/sites.json`. Este campo no aparece en el formulario del panel, pero guardar el sitio desde el panel no lo borra. Hoy solo lo usa mauriciosarmento.
    - `newfold` acepta el `# NFD PATCH <nombre>` dentro del bloque de WordPress y el `# BEGIN/END NFD Htaccess` (caché del navegador y 404 de estáticos de Bluehost), que el plugin del hosting repone incluso en 0444.
    - Un bloque solo se acepta si todas sus líneas son directivas de caché (`Expires*`, `Header` de `Cache-Control`, `Expires` y `Pragma`) o de "no reescribir" (`RewriteCond` y `RewriteRule .* - [L]`). Con una redirección o cualquier otra cosa, el archivo se trata como modificado y se graba de nuevo con la plantilla.
    - Al grabarlo de nuevo, los bloques aceptados vuelven al mismo lugar.
  - Un cambio del `.htaccess` de la raíz que sigue dentro del estándar no genera "Arquivo monitorado foi alterado" ni revisión manual.
- **El `.htaccess` de la raíz es de solo lectura (0444).** La limpieza permite escribir solo durante su propia grabación.
- **`wp-content/.htaccess` tiene el contenido estándar** (`<Files .htaccess>` con `Order Allow,Deny` / `Deny from all`). La limpieza lo crea si no existe.
- **`wp-config.php` tiene las constantes obligatorias:** `DISALLOW_FILE_EDIT` true, `AUTOMATIC_UPDATER_DISABLED` false, `WP_AUTO_UPDATE_CORE` `'minor'` (true también se acepta), `FORCE_SSL_ADMIN` true, `DISALLOW_FILE_MODS` true, `AUTOSAVE_INTERVAL` 180, `WP_POST_REVISIONS` 10, `EMPTY_TRASH_DAYS` 15 y `WP_CRON_LOCK_TIMEOUT` 120.
  - Las que faltan se insertan antes del comentario "stop editing" (o del `require` de `wp-settings.php`).
  - Las que tienen otro valor se cambian en su propia línea.
  - Sin un punto seguro de inserción, el ítem pasa a revisión manual.

Cada grabación respalda el original y comprueba la portada (o `wp-content/index.php`) antes y después. Si el sitio empieza a dar 5xx o deja de responder, el archivo anterior se restaura al momento y el ítem pasa a revisión manual. El hash del archivo grabado entra en `state.json` y en la línea base, para que el siguiente escaneo no avise "Arquivo monitorado foi alterado" por un cambio hecho por la propia limpieza. Esto vale también para el `.htaccess` de uploads.

**Usuarios permitidos por sitio** (Configuración › Conexiones › editar sitio): con la lista completada, la limpieza elimina cualquier otro login de WordPress sin revisión manual. El contenido del usuario eliminado pasa al primer usuario permitido y los usuarios quedan en el respaldo. Si ningún login de la lista existe en la base de datos, no se elimina nada.

En la Central de Limpieza del panel, cada ítem de revisión manual muestra el motivo real y el nombre y la ruta del archivo o carpeta. Los ítems que apuntan a un archivo o carpeta tienen el botón **Eliminar**: el panel lo borra y lo registra en el informe del día después de que el operador escribe el código `EXCLUIR-<código>` que aparece en pantalla. Solo acepta rutas presentes en un ítem del último plan, rechaza `wp-config.php` y otros archivos centrales, y nunca se ejecuta durante un escaneo o limpieza. El botón **Eliminar todos**, en el encabezado de la revisión manual, hace lo mismo con todos los ítems pendientes que tienen archivo o carpeta, con un solo código (`EXCLUIR-TODOS-<inicio del ID del plan>`). Los ítems se envían por lotes con el progreso en pantalla; un fallo no detiene a los demás y el resumen final lista lo que no se borró. Los ítems ya marcados como revisados quedan fuera. El botón **Marcar todos como revisados**, al lado, marca de una vez todos los ítems pendientes del plan (un segundo clic confirma) y no borra nada en el sitio; sirve, por ejemplo, después de reinstalar un sitio limpio, cuando la revisión se llena de "Novo arquivo monitorado".

**Plan sin acciones.** Cuando el plan no tiene nada que cambiar, el botón principal pasa a ser **Encerrar alertas resolvidos** (cerrar alertas resueltas). No toca el sitio: cierra las alertas pendientes (altas y críticas) de cada sitio cuyo último escaneo confirmó que el problema desapareció. El escaneo debe haber terminado después de esas alertas, no debe haberlas repetido (los ítems marcados como revisados no cuentan) y no debe quedar ítem del sitio en la revisión manual sin revisar. Los sitios que no cumplen siguen pendientes, con el motivo en la terminal, en el informe y debajo del botón.

**Lo que se borra del sitio no se copia a esta computadora.** El contenido es malware y el antivirus local marcaría la copia y la pondría en cuarentena. Vale para archivos y carpetas borrados por la limpieza, la eliminación manual y Eliminar todos, y para el original infectado reemplazado por la copia oficial del núcleo o del tema. En su lugar, `.monitor-data/backups/<plan>-<sitio>-removidos.json` registra ruta, motivo, tamaño y SHA-256 (calculado en memoria) de cada archivo, y la lista de archivos de cada carpeta. Lo borrado no se puede restaurar desde esta computadora. Los `.htaccess` reescritos, el `wp-config.php` y los datos de la base siguen con respaldo local.

**Carpetas del kit** (`src/kit-dirs.mjs`). El kit crea carpetas propias y reparte su `.htaccess` por carpetas legítimas. El plan lee los `.htaccess` del inventario del último escaneo, los comprueba uno a uno y separa los dos casos. **Se borra la carpeta entera** cuando es una carpeta desconocida en la raíz sin otro WordPress dentro (p. ej. `br`, `images`, `.tmb`), una carpeta dentro de `.well-known/acme-challenge`, una carpeta de `wp-admin`/`wp-includes` que no existe en el paquete oficial de la versión instalada (desde la primera carpeta fuera del paquete), una carpeta "eco" (mismo nombre que la carpeta madre, como `images/images`) o el inicio de una cadena eco sin PHP aparte del `index.php`/`cache.php` del kit, o una carpeta solo con el `.htaccess` y el `index.php`/`cache.php` del kit (de más de 200 bytes). **Solo se borra el `.htaccess`** en las carpetas legítimas: raíz, carpetas oficiales del núcleo, `wp-content` y sus carpetas estándar, raíz de cada plugin y tema, `uploads/AAAA(/MM)`, `cgi-bin` y `.well-known`. En la ejecución cada carpeta se comprueba de nuevo y su lista de archivos va al registro de eliminados. El `.htaccess` del kit en uploads se reemplaza por el estándar.

**Alcance por sitio.** Al iniciar un escaneo, un escaneo con hash completo o un plan de limpieza desde el panel, se puede elegir **todos los sitios** o **solo uno** (el sitio del filtro del encabezado viene preseleccionado). En la línea de comandos se usa `--site=<clave>` (p. ej. `node src/monitor.mjs --once --site=drlui614`, `node src/clean.mjs --plan --site=drlui614`). El escaneo de un sitio actualiza solo su estado; el plan de un sitio solo mira sus alertas, archivos y base de datos, y la ejecución del plan usa el mismo alcance (mostrado en la Central de Limpieza). Una alerta deja de estar pendiente cuando una limpieza cubrió su sitio (la limpieza registra los sitios que limpió). Redefinir la línea base sigue siendo solo para todos los sitios.

**Cancelar.** Con un escaneo o la generación de un plan en curso, el botón "Disparar Varredura" del encabezado se convierte en **Cancelar** (también en el terminal en vivo). El proceso termina en ~2 s y nada queda a medias: `state.json`, la línea base y el plan solo se graban al final, de forma atómica (archivo temporal + renombrar). Una limpieza solo puede cancelarse mientras espera el código de confirmación; aplicando cambios no se interrumpe. Si el servidor del panel se reinicia (p. ej. `docker compose up -d --build`), la pestaña abierta muestra un aviso para recargar antes de iniciar trabajos.

En la base de datos puede eliminar opciones de malware (`sc_*`, copias con nombres hexadecimales y `wpeditor_*`), plugins maliciosos que sigan en la lista de activos y el snippet **Site Optimizer Bridge** de Code Snippets. Todas las operaciones generan copias en `.monitor-data/backups/`. Solo se eliminan usuarios automáticamente cuando existen usuarios en la línea base confiable; en caso contrario se requiere revisión humana, salvo los logins confirmados como del atacante (`MALICIOUS_LOGINS` en `src/clean.mjs`, p. ej. `default_john_from_usa`).

Se admiten fechas de corte por sitio `<PREFIX>_SPAM_SINCE_POST` y `<PREFIX>_SPAM_SINCE_PAGE` para borrar entradas y páginas creadas a partir de ellas como spam. **Defínelas únicamente tras comprobar que no hay contenido legítimo en ese período.**

Las acciones automáticas se limitan a indicadores de alta confianza: archivos maliciosos nuevos fuera de la línea base, usuarios nuevos, Application Passwords, registro público, `wpse_user_id`, hooks de cron maliciosos conocidos, dominios alterados y archivos marcadores de malware (hasta 64 bytes) en la raíz, `wp-content` y `mu-plugins`. La limpieza también cierra **todas las sesiones** (`session_tokens`) de los sitios afectados, incluidas las legítimas; será necesario volver a iniciar sesión. Los archivos que ya existían en la línea base, entradas nuevas y hooks de cron desconocidos nunca se eliminan automáticamente porque podrían ser legítimos.

### Spam SEO: enlaces externos ocultos

Cuando se detectan enlaces externos ocultos, la limpieza:

1. Guarda `_elementor_data`, `post_content`, caché de Elementor y revisiones afectadas en `.monitor-data/backups/<plan>-<site>-*.json`.
2. Elimina únicamente los bloques ocultos sin volver a codificar innecesariamente el resto del contenido; quita los widgets HTML completamente vacíos creados por el atacante.
3. Borra `_elementor_element_cache` de las páginas afectadas (Elementor lo reconstruye).
4. Elimina revisiones que aún contienen enlaces ocultos para evitar su restauración accidental.
5. Verifica el HTML publicado como navegador y como Googlebot.

Si no es seguro editar una página, no la modifica y la envía a revisión manual. Después de limpiar, ejecuta `run-scan.cmd`.

La primera línea base refleja el estado inicial del servidor; las firmas maliciosas siguen detectándose. **Utiliza `npm run reset-baseline` solamente tras verificar que el estado remoto es confiable**; también sustituye la línea base usada por la limpieza. La redefinición marca como resueltas las alertas anteriores (el estado actual pasa a ser el confiable) y solo se graba si todos los sitios se verifican con éxito; si alguno falla, se mantiene la línea base anterior.

Para un solo sitio, después de la limpieza, usa el botón **"Salvar como padrão limpo"** en la tarjeta del sitio (Visión general), o `node src/monitor.mjs --once --save-clean-baseline --site=<clave>`. El sitio se vuelve a analizar y solo se reemplaza su entrada en la línea base; la tarjeta muestra cuántos archivos cambiaron desde ese estado limpio. Si el sitio aún tiene una alerta crítica pendiente, no se guarda (código 3), salvo que marques "guardar de todos modos" en el panel (`--force`).

<a id="section-10"></a>

## 📄 Informes y auditoría

Cada análisis único y limpieza agrega una sección en `reports/REPORT-DD.MM.AA.txt`, con **fecha de Brasilia**. Los siguientes eventos del día añaden secciones numeradas (por ejemplo `reports/REPORT-23.10.26.txt`).

- `run-scan.cmd`: siempre registra archivos, HTTP, base de datos y alertas por sitio.
- `run-monitor.cmd`: solo registra ciclos con alertas altas o críticas, evitando informes innecesarios cada cinco minutos.
- `run-cleanup.cmd`: siempre registra, incluso si no hay acciones, se cancela la confirmación o hay un error; incluye acciones por sitio, comprobaciones, revisiones manuales y copias. `npm run plan` no genera un informe.

Los informes pueden contener nombres de usuario, direcciones IP y rutas del servidor. Consérvalos de forma privada. La carpeta `reports/` está ignorada por Git.

<a id="section-11"></a>

## 🔢 Códigos de salida

| Código | Significado |
|:--|:--|
| `0` | Sin alertas altas ni críticas. |
| `1` | Alerta de gravedad alta. |
| `2` | Alerta crítica o fallo general del análisis. |


<a id="section-12"></a>

## 🔐 Buenas prácticas de seguridad

- **Protege las credenciales:** no publiques `.env`; concede los mínimos privilegios SFTP/MySQL y restringe el acceso a archivos de configuración.
- **Evita exponer el panel directamente:** usa autenticación y HTTPS mediante proxy inverso y comprueba que el puerto Docker está restringido.
- **Protege los datos de auditoría:** `.monitor-data/` y `reports/` pueden contener IP, rutas y datos de usuarios.
- **Valida las alertas:** los cambios legítimos pueden parecer sospechosos; revisa el plan y los respaldos antes de borrar.
- **Evita la concurrencia:** no ejecutes dos monitores continuos sobre los mismos directorios de datos.
- **Verifica la línea base:** el estado inicial puede estar comprometido; no lo consideres confiable sin validación.

<details>
<summary><strong>📌 Referencia rápida de archivos y directorios</strong></summary>

| Ruta | Función |
|:--|:--|
| `.env` | Credenciales y configuración secreta. |
| `.env.example` | Plantilla de configuración. |
| `.monitor-data/alerts.jsonl` | Registro estructurado de alertas. |
| `.monitor-data/trusted-baseline.json` | Línea base confiable para análisis y limpieza. |
| `.monitor-data/state.json` | Estado operativo persistido. |
| `.monitor-data/last-cleanup-plan.json` | Último plan de limpieza. |
| `.monitor-data/backups/` | Copias de seguridad de limpieza. |
| `reports/REPORT-DD.MM.AA.txt` | Informes diarios (hora de Brasilia). |
| `src/malware-markers.mjs` | Reglas de marcadores de malware. |
| `src/kit-dirs.mjs` | Firma del `.htaccess` del kit y la decisión entre borrar la carpeta entera o solo el `.htaccess`. |
| `src/dropins.mjs` | Clasificación de drop-ins. |
| `src/mu-plugins.mjs` | Clasificación de los PHP en `wp-content/mu-plugins`. |
| `src/alert-log.mjs` | Escritura en `alerts.jsonl` con bloqueo entre procesos (la carpeta `alerts.jsonl.lock`) y por lotes. El mismo bloqueo protege los informes diarios, que se escriben de forma atómica (`src/report.mjs`). |
| `src/themes.mjs` | Análisis de los PHP de los temas y comparación con el paquete oficial de wordpress.org. |
| `src/core.mjs` | Verificación del núcleo de WordPress con los checksums oficiales. |
| `src/hidden-links.mjs` | Detección de enlaces ocultos. |

</details>

---

<div align="center">

**WP Sentinel** · Monitoreo externo · Integridad · Auditoría · Limpieza asistida

<sub>Documentación operativa — mantén privadas las credenciales y los informes.</sub>

</div>

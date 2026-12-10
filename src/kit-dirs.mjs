// Pastas do kit de malware que grava o próprio .htaccess (visto no vilavet em 10/12/2026: 283 cópias, em br/, images/,
// .tmb/, cgi-bin/original_files_*, .well-known/acme-challenge/dist, wp-content/uploads/sps-data e em quase todas as
// pastas do núcleo). O .htaccess bloqueia PHP com todas as variações de maiúsculas e a extensão "suspected", e às
// vezes libera só o index.php/cache.php do kit. Nenhum software legítimo grava esse bloco.
// Usado pela varredura (alerta) e pela limpeza (plano e execução).
//
// O kit faz duas coisas, tratadas de formas diferentes:
// - cria pastas próprias → a pasta inteira é apagada (com backup);
// - espalha o .htaccess em pastas legítimas → só o .htaccess sai.

export const KIT_HTACCESS = /<FilesMatch\s+["']\.\((?:py\|exe\|)[^"'>]*\|suspected\)\$["']\s*>/i;
export const KIT_HTACCESS_MAX_BYTES = 8 * 1024;
// Os PHP que o kit deixa nas pastas dele (carregam o código de um ZIP com zip://).
export const KIT_PHP_NAMES = new Set(['index.php', 'cache.php']);

export const isKitHtaccess = (text) => KIT_HTACCESS.test(String(text));

// .htaccess que a limpeza já regrava inteiros com o padrão (restore_root_htaccess, ensure_wp_content_htaccess,
// ensure_uploads_htaccess): não entram na lista de remoção.
export const MANAGED_HTACCESS = new Set(['.htaccess', 'wp-content/.htaccess', 'wp-content/uploads/.htaccess']);

// Pastas que nunca são apagadas inteiras, mesmo com o .htaccess do kit dentro.
const FIXED_PROTECTED = new Set([
  '', 'wp-admin', 'wp-includes', 'wp-content',
  'wp-content/plugins', 'wp-content/themes', 'wp-content/uploads', 'wp-content/mu-plugins', 'wp-content/languages',
  'wp-content/upgrade', 'wp-content/cache',
  'cgi-bin', '.well-known', '.well-known/acme-challenge', '.well-known/pki-validation',
]);
// Pastas da raiz que existem em qualquer WordPress/cPanel; as demais pastas da raiz com o .htaccess do kit são dele.
const ROOT_KNOWN = new Set(['wp-admin', 'wp-includes', 'wp-content', 'cgi-bin', '.well-known']);

export const dirOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
export const isInside = (rel, dir) => rel === dir || rel.startsWith(`${dir}/`);

// Pastas do pacote oficial do WordPress (todas as que têm algum arquivo oficial), a partir dos checksums.
export function coreDirsFrom(files) {
  if (!files) return null;
  const dirs = new Set();
  for (const rel of files.keys()) {
    for (let dir = dirOf(rel); dir && !dirs.has(dir); dir = dirOf(dir)) dirs.add(dir);
  }
  return dirs;
}

export function isProtectedDir(dir, coreDirs = null) {
  return FIXED_PROTECTED.has(dir)
    || Boolean(coreDirs?.has(dir))
    || /^wp-content\/(?:plugins|themes|languages)\/[^/]+$/.test(dir)
    || /^wp-content\/uploads\/\d{4}(?:\/\d{2})?$/.test(dir);
}

// Pasta "eco": mesmo nome da pasta-mãe (images/images, js/js, includes/includes), padrão do kit.
export const isEchoDir = (dir) => dir.includes('/') && baseOf(dir) === baseOf(dirOf(dir));

// Decide, sem olhar o conteúdo, se a pasta (com o .htaccess do kit) é do kit. Devolve o motivo, 'listar' quando a
// decisão depende do conteúdo (classifyByListing) ou null para pasta legítima (só o .htaccess sai).
export function classifyByPath(dir, coreDirs = null) {
  if (isProtectedDir(dir, coreDirs)) return null;
  if (!dir.includes('/') && !ROOT_KNOWN.has(dir)) return 'listar-raiz';
  if (/^\.well-known\/acme-challenge\//.test(dir)) return 'pasta dentro de .well-known/acme-challenge (que só guarda arquivos de validação)';
  if (coreDirs && /^(?:wp-admin|wp-includes)\//.test(dir)) return 'pasta que não existe no pacote oficial do WordPress';
  return 'listar';
}

// Decisão que depende do conteúdo direto da pasta (lista do SFTP: { name, type }).
// - Pasta desconhecida na raiz: é do kit, salvo se tiver outro WordPress dentro (wp-config.php ou wp-load.php).
// - Demais: pasta eco, ou início de uma cadeia eco (tem uma subpasta com o mesmo nome), e sem PHP além do
//   index.php/cache.php do kit. Uma biblioteca legítima com nome repetido (ex.: phpseclib/phpseclib/phpseclib) tem
//   outros PHP e fica.
export function classifyByListing(dir, entries, pathDecision) {
  if (pathDecision === 'listar-raiz') {
    return entries.some((e) => e.type === '-' && /^(?:wp-config|wp-load)\.php$/i.test(e.name)) ? null : 'pasta fora do WordPress na raiz do site';
  }
  const echo = isEchoDir(dir);
  const startsChain = entries.some((e) => e.type === 'd' && e.name === baseOf(dir));
  const otherPhp = entries.some((e) => e.type === '-' && /\.(?:php\d*|phtml|phar)$/i.test(e.name) && !KIT_PHP_NAMES.has(e.name.toLowerCase()));
  if (otherPhp) return null;
  if (echo) return 'pasta "eco" (mesmo nome da pasta-mãe) do kit';
  if (startsChain) return 'início de uma cadeia de pastas "eco" do kit';
  // Só o .htaccess e o index.php/cache.php do kit (ex.: hello-elementor/assets/widgets, com um index.php de 64 KB).
  // O index.php "silence is golden" de plugins tem menos de 100 bytes e não conta.
  const onlyKitFiles = entries.every((e) => e.type === '-' && (e.name === '.htaccess' || KIT_PHP_NAMES.has(e.name.toLowerCase())));
  const kitPhp = entries.some((e) => e.type === '-' && KIT_PHP_NAMES.has(e.name.toLowerCase()) && e.size > KIT_PHP_MIN_BYTES);
  return onlyKitFiles && kitPhp ? 'pasta só com o .htaccess e o index.php/cache.php do kit' : null;
}

const KIT_PHP_MIN_BYTES = 200;

// Plano a partir das pastas cujo .htaccess é do kit. listDir(dir) → entradas diretas da pasta. Devolve as pastas a
// apagar inteiras ({ path, reason }) e os .htaccess a apagar sozinhos (fora das pastas apagadas e dos gerenciados).
export async function planKitDirectories(kitDirs, { coreDirs = null, listDir }) {
  const sorted = [...new Set(kitDirs)].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const deleteDirs = [];
  const htaccessOnly = [];
  for (const dir of sorted) {
    if (deleteDirs.some((chosen) => isInside(dir, chosen.path))) continue;
    let reason = classifyByPath(dir, coreDirs);
    let target = dir;
    if (reason === 'listar' || reason === 'listar-raiz') reason = classifyByListing(dir, await listDir(dir), reason);
    // Dentro do núcleo, apaga a partir da primeira pasta fora do pacote oficial (ex.: wp-includes/sitemaps/providers/
    // .tmb, e não só .tmb/php-compat, que é onde estava o .htaccess).
    if (reason && coreDirs && /^(?:wp-admin|wp-includes)\//.test(dir)) {
      while (dirOf(target) && !isProtectedDir(dirOf(target), coreDirs)) target = dirOf(target);
    }
    if (reason) {
      if (!deleteDirs.some((chosen) => isInside(target, chosen.path))) {
        for (let i = deleteDirs.length - 1; i >= 0; i -= 1) if (isInside(deleteDirs[i].path, target)) deleteDirs.splice(i, 1);
        deleteDirs.push({ path: target, reason });
      }
    } else {
      htaccessOnly.push(dir ? `${dir}/.htaccess` : '.htaccess');
    }
  }
  const files = htaccessOnly.filter((rel) => !MANAGED_HTACCESS.has(rel) && !deleteDirs.some((chosen) => isInside(rel, chosen.path)));
  return { deleteDirs, htaccess: files };
}

// Pastas no topo de um conjunto (tira as que estão dentro de outra da lista), para resumir alertas.
export function topDirs(dirs) {
  const sorted = [...new Set(dirs)].sort((a, b) => a.length - b.length);
  const tops = [];
  for (const dir of sorted) if (!tops.some((top) => top !== '' && isInside(dir, top))) tops.push(dir);
  return tops;
}

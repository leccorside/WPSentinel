#!/usr/bin/env node

import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import SftpClient from 'ssh2-sftp-client';
import mysql from 'mysql2/promise';
import { serialize, unserialize } from 'php-serialize';
import { cleanElementorRaw, findHiddenBlocks, scanElementorData, stripHiddenBlocks } from './hidden-links.mjs';
import { MARKER_DIRS, isMalwareMarker } from './malware-markers.mjs';
import { assertSftp, connectSftpWithRetry, dataPaths, describeDbError, loadSites, sftpKey, writeFileAtomic } from './config.mjs';
import { DROPIN_FILES, classifyPhp, isCacheRootPhp, isDropin } from './dropins.mjs';
import { MU_PLUGINS_DIR, MU_PLUGIN_MAX_BYTES, classifyMuPlugin, gotoObfuscation, isMuPluginPhp, phpMalwareSignal } from './mu-plugins.mjs';
import { analyzeThemes, isThemePhp, listThemePhp, officialThemePackage } from './themes.mjs';
import { MALICIOUS_PLUGIN, pluginSlugOf } from './plugins.mjs';
import { KIT_HTACCESS_MAX_BYTES, MANAGED_HTACCESS, coreDirsFrom, isInside, isKitHtaccess, isProtectedDir, planKitDirectories } from './kit-dirs.mjs';
import { appendAlertEvents } from './alert-log.mjs';
import { compareCore, coreChecksums, isCoreAreaPhp, isCorePath, listCoreFiles, mapLimit as coreMapLimit, md5 as coreMd5, officialCoreFile, readCoreVersion } from './core.mjs';import { appendSection, bullet, dateBR, timeBR } from './report.mjs';
import { RESOLVING_EVENTS, lastCleanupFinder, selectSites, siteArg } from './scope.mjs';
import { makeItemKey } from './review-key.mjs';
import {
  READ_ONLY_MODE, ROOT_HTACCESS, WP_CONFIG, WP_CONTENT_HTACCESS, WP_CONTENT_HTACCESS_CONTENT,
  checkRootHtaccess, checkWpConfig, checkWpContentHtaccess, expectedRootHtaccess, fixWpConfig, formatMode, isReadOnly, loadHtaccessTemplate,
} from './hardening.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { dataDir: DATA_DIR, reportsDir: REPORTS_DIR } = dataPaths(ROOT_DIR);
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BASELINE_FILE = path.join(DATA_DIR, 'trusted-baseline.json');
const ALERT_FILE = path.join(DATA_DIR, 'alerts.jsonl');
const PLAN_FILE = path.join(DATA_DIR, 'last-cleanup-plan.json');
// Itens de revisão manual que o operador marcou como revisados no painel (chave em src/review-key.mjs).
const REVIEWED_FILE = path.join(DATA_DIR, 'reviewed-items.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const OFFICIAL_THEMES_DIR = path.join(DATA_DIR, 'official-themes');
const CORE_CHECKSUMS_DIR = path.join(DATA_DIR, 'core-checksums');
// MALICIOUS_PLUGIN (src/plugins.mjs): todos são apagados na limpeza, inclusive code-snippets, fileorganizer e
// wp-file-manager (legítimos no repositório, mas proibidos por decisão do responsável), sem revisão manual.
// Plugins "parecidos" ainda desconhecidos: nome no padrão do kit (sufixo hexadecimal de 8 dígitos, timestamp
// 17781NNNNN, cloudflare-vN-NN) ou plugin pequeno cujo código é ofuscado e controlado pela requisição / se esconde.
const SUSPICIOUS_PLUGIN_NAME = /[-_][0-9a-f]{8}(?:-[0-9a-f]{8})?$|[-_]1[5-9]\d{8}$|^cloudflare-v\d+-\d+$/i;
const SMALL_PLUGIN_ENTRIES = 5;
const MAX_INSPECTED_PHP = 300 * 1024;
// Limite por arquivo na conferência do núcleo (o maior PHP do WordPress tem menos de 1 MB; imagens e fontes ficam
// abaixo disso também).
const MAX_INSPECTED_CORE = 8 * 1024 * 1024;
// Temas falsos do mesmo kit (ex.: category_template_1778142327 e post_1778142377, com webshells archlve.php e
// *_obfuscated_*.php): qualquer pasta de tema com o timestamp do kit no fim do nome.
const MALICIOUS_THEME = /^[a-z]+(?:[_-][a-z]+)*[_-]17781\d{5}$/i;
// Logins criados pelo invasor, confirmados pelo responsável (09/11/2026: ninguém conhece "default_john_from_usa").
const MALICIOUS_LOGINS = /^default_john_from_usa$/i;
const REMOVABLE_DIRECTORY = /^wp-content\/(?:plugins|themes)\/[^/]+$/;
// Bloqueio de PHP em uploads: mesmo conteúdo usado nos sites (padrão adotado em 09/11/2026). A sonda é a mesma do
// monitor; 403 = bloqueado.
const UPLOADS_HTACCESS = 'wp-content/uploads/.htaccess';
const UPLOADS_PHP_BLOCK = [
  '# Arquivos enviados nunca devem executar PHP.',
  '<FilesMatch "(?i)\\.(php[0-9]*|phtml|phar|phps)$">',
  '    Require all denied',
  '</FilesMatch>',
].join('\n');
const UPLOADS_HTACCESS_CONTENT = `Options -Indexes\n\n${UPLOADS_PHP_BLOCK}\n`;
const UPLOADS_PROBE = 'wp-content/uploads/wp-monitor-probe.php';
// Como a home é pedida na conferência de links ocultos. Fica aqui em cima: o plano roda em top-level await e usaria a
// constante antes da declaração se ela ficasse junto das funções (mesmo erro já visto com serverIpCache no monitor).
const HOME_AGENTS = [
  ['navegador', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36'],
  ['Googlebot', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'],
];
const PLAN_ONLY = process.argv.includes('--plan');

// Sites, caminhos, bancos e acessos vêm do .env (ver src/config.mjs).
// --site=<chave> limita o plano (e a execução) a um site; o painel passa o mesmo escopo nas duas etapas.
const SITE_KEY = siteArg();
const sites = selectSites(loadSites(), SITE_KEY);
loadHtaccessTemplate();

const automaticFileMessages = new Set([
  'Arquivo PHP encontrado dentro de uploads',
  'Arquivo PHP oculto encontrado',
  'Arquivo PHP com extensão dupla',
  'webshell conhecido',
  'execução de carga codificada',
  'comando do sistema vindo da requisição',
  'assert controlado pela requisição',
  'include controlado pela requisição',
  'código ofuscado com goto',
  'Arquivo conhecido de persistência maliciosa',
]);

await fs.mkdir(DATA_DIR, { recursive: true });
const state = await readJson(STATE_FILE);
let baseline = await readJson(BASELINE_FILE, null);
if (!baseline) {
  baseline = structuredClone(state);
  baseline.trustedAt = new Date().toISOString();
  await writeFileAtomic(BASELINE_FILE, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log('Baseline confiável criada a partir da última varredura validada.');
}

const alerts = await readJsonLines(ALERT_FILE);
// Pendente = depois da última limpeza que cobriu o site do alerta. Com --site, alertas de outros sites (e os gerais
// do monitor) ficam fora deste plano.
const lastCleanupOf = lastCleanupFinder(alerts);
const pendingAlerts = alerts.filter((event, index) => !RESOLVING_EVENTS.has(event.message)
  && index > lastCleanupOf(event.site)
  && (!SITE_KEY || event.site === SITE_KEY));
// Plugins marcados na busca por arquivos (lista conhecida ou parecidos), por site: também saem da lista de ativos.
const flaggedPlugins = new Map();
// Arquivos do núcleo iguais ao checksum oficial, por site (preenchido na conferência do núcleo, src/core.mjs).
const coreVerified = new Map();
// Sites cujo .htaccess da raiz está no padrão agora (com os blocos da hospedagem aceitos): o alerta genérico de
// alteração dele sai da revisão manual.
const rootHtaccessStandard = new Set();
const plan = {
  createdAt: new Date().toISOString(), scope: SITE_KEY ? [SITE_KEY] : null,
  fileActions: [], databaseActions: [], manualReview: [],
};

// Alertas de infraestrutura e conectividade não são artefatos maliciosos para limpeza de arquivos.
const ignoredInPlanMessages = new Set([
  'Arquivo monitorado foi removido',
  'Falha ao verificar o site',
  'Falha geral da varredura',
  // A home é conferida ao vivo na montagem do plano (homeSpam): alerta antigo de uma home que já está limpa não vira
  // item de revisão.
  'Links externos ocultos na home',
  // Também conferido ao vivo (sonda HTTP em uploads) e corrigido por ensure_uploads_htaccess.
  'Bloqueio de PHP em uploads não está ativo',
  // Padrão da raiz: conferido ao vivo na montagem do plano e corrigido por restore_root_htaccess e
  // ensure_wp_config_constants. A alteração desses dois arquivos (alerta genérico) continua indo para revisão manual.
  'O .htaccess da raiz difere do padrão',
  'O .htaccess da raiz não existe',
  'wp-config.php sem os parâmetros obrigatórios',
  'wp-config.php não encontrado na raiz',
  'O .htaccess da raiz não está somente leitura',
  'O .htaccess de wp-content difere do padrão',
  'O .htaccess de wp-content não existe',
  // mu-plugins são classificados ao vivo na montagem do plano (src/mu-plugins.mjs) e os maliciosos viram delete_file.
  'mu-plugin malicioso',
  // Temas: analisados ao vivo na montagem do plano (src/themes.mjs).
  'Tema difere do pacote oficial',
  'PHP malicioso em tema',
  'PHP suspeito em tema',
  'Temas não analisados',
  // Conferido ao vivo na montagem do plano (pasta em wp-content/plugins com nome em MALICIOUS_PLUGIN → delete_directory).
  'Plugin proibido ou malicioso instalado',
  // Núcleo: conferido ao vivo com os checksums oficiais (src/core.mjs).
  'Arquivo do núcleo difere do oficial',
  'PHP fora do pacote oficial no núcleo',
  'PHP malicioso no núcleo do WordPress',
  // Pastas e .htaccess do kit: conferidos ao vivo na montagem do plano (src/kit-dirs.mjs).
  'Pastas com o .htaccess do kit de malware',
  // Falha de uma limpeza anterior: as ações dela são refeitas ao vivo neste plano se o problema continuar.
  'Limpeza: ação de arquivo falhou (as demais seguiram)',
]);

for (const alert of pendingAlerts) {
  const site = sites.find((candidate) => candidate.key === alert.site);
  const relativePath = alert.details?.path;
  if (ignoredInPlanMessages.has(alert.message)) continue;
  const knownMaliciousPath = (
    /^(?:wp-content\/mu-plugins|wp-content\/plugins\/vapor-curator-tap)\/vapor-curator-tap\.php$/i.test(relativePath || '') ||
    /^(?:wp-content\/mu-plugins|wp-content\/plugins\/pulse-beacon-ops)\/pulse-beacon-ops\.php$/i.test(relativePath || '')
  );
  if (!site || !relativePath || (!automaticFileMessages.has(alert.message) && !knownMaliciousPath)) {
    if (alert.severity === 'high' || alert.severity === 'critical') plan.manualReview.push(alert);
    continue;
  }

  const trustedFile = baseline.sites?.[site.key]?.files?.[relativePath];
  if (trustedFile) {
    plan.manualReview.push({
      ...alert,
      reason: 'O caminho existia na baseline. É necessário restaurar uma cópia oficial, não apagar automaticamente.',
    });
    continue;
  }

  if (isSafeRemoteRelativePath(relativePath)) {
    plan.fileActions.push({ type: 'delete_file', site: site.key, path: relativePath, reason: alert.message });
  }
}

plan.fileActions.push(...await inspectMalwareMarkers());
// Pasta do kit apagada inteira cobre o que está dentro dela: as outras ações e os itens de revisão desses caminhos saem.
const kitDirectories = plan.fileActions.filter((a) => a.type === 'delete_kit_directory');
const kitHtaccess = new Set(plan.fileActions.filter((a) => a.type === 'delete_kit_htaccess').flatMap((a) => a.paths.map((rel) => `${a.site}|${rel}`)));
const insideKitDir = (site, rel) => typeof rel === 'string' && (kitHtaccess.has(`${site}|${rel}`)
  || kitDirectories.some((dir) => dir.site === site && rel !== dir.path && isInside(rel, dir.path)));
if (kitDirectories.length || kitHtaccess.size) {
  const actionsBefore = plan.fileActions.length;
  const reviewBefore = plan.manualReview.length;
  plan.fileActions = plan.fileActions.filter((a) => !insideKitDir(a.site, a.path));
  plan.manualReview = plan.manualReview.filter((item) => !insideKitDir(item.site, item.details?.path));
  const dropped = actionsBefore - plan.fileActions.length + reviewBefore - plan.manualReview.length;
  if (dropped) console.log(`${dropped} ação(ões)/item(ns) de revisão dentro de pastas do kit saíram do plano (a pasta inteira é apagada).`);
}
// Arquivo de tema ou do núcleo que será restaurado da cópia oficial não é apagado por um alerta antigo do mesmo caminho,
// e o alerta antigo dele sai da revisão manual (a restauração cobre).
const restoredPaths = new Set(plan.fileActions.filter((a) => a.type === 'restore_theme_file' || a.type === 'restore_core_file').map((a) => `${a.site}|${a.path}`));
plan.fileActions = plan.fileActions.filter((a) => a.type !== 'delete_file' || !restoredPaths.has(`${a.site}|${a.path}`));
// Alteração de arquivo do núcleo que hoje bate com o checksum oficial (ex.: atualização automática) não é revisão
// manual: é o próprio WordPress.
const CORE_CHANGE_MESSAGES = new Set(['Arquivo monitorado foi alterado', 'Novo arquivo monitorado', 'Arquivo alterado excede o limite de inspeção']);
const reviewBefore = plan.manualReview.length;
plan.manualReview = plan.manualReview.filter((item) => {
  const key = `${item.site}|${item.details?.path}`;
  if (item.details?.path && restoredPaths.has(key)) return false;
  if (CORE_CHANGE_MESSAGES.has(item.message) && item.details?.path === ROOT_HTACCESS && rootHtaccessStandard.has(item.site)) return false;
  return !(CORE_CHANGE_MESSAGES.has(item.message) && coreVerified.get(item.site)?.has(item.details?.path));
});
if (reviewBefore !== plan.manualReview.length) console.log(`${reviewBefore - plan.manualReview.length} alerta(s) de arquivo saíram da revisão manual: núcleo igual ao oficial, .htaccess da raiz no padrão ou restauração já planejada.`);

// Links ocultos na home, conferidos agora (navegador e Googlebot): a origem é tratada pelas ações automáticas
// (plugins/temas maliciosos, snippet, conteúdo, opções do banco) e a home é conferida de novo depois da execução.
const homeSpam = new Map();
for (const site of sites) {
  const found = await checkHomeSpam(site);
  if (found.hosts.length) homeSpam.set(site.key, found);
}

const activeThemes = new Map();
for (const site of sites) {
  if (!site.db.enabled) continue;
  // Um banco inacessível vai para revisão manual e não impede o plano dos demais sites.
  try {
    const dbPlan = await inspectDatabaseForCleanup(site, baseline.sites?.[site.key] || {});
    plan.databaseActions.push(...dbPlan.actions);
    plan.manualReview.push(...dbPlan.manualReview);
    activeThemes.set(site.key, dbPlan.activeThemes);
  } catch (error) {
    // Mensagem completa e IP recusado no plano (describeDbError): sem eles, não dá para saber se foi senha ou IP fora
    // do MySQL Remoto da hospedagem.
    const db = describeDbError(error);
    console.warn(`Banco de ${site.name} não verificado: ${db.message || db.code}`);
    plan.manualReview.push({
      severity: 'critical', site: site.key, message: `Banco do site não verificado: ${db.text}`,
      details: { codigo: db.code, erro: db.message, ip_recusado: db.ip, host: `${site.db.host}:${site.db.port}` },
    });
  }
}

// Tema nunca é apagado sem saber qual está ativo: apagar o tema em uso derruba o site.
plan.fileActions = plan.fileActions.filter((action) => {
  const theme = action.type === 'delete_directory' && action.path.match(/^wp-content\/themes\/([^/]+)$/)?.[1];
  if (!theme) return true;
  const active = activeThemes.get(action.site);
  if (active && !active.includes(theme)) return true;
  plan.manualReview.push({
    severity: 'critical', site: action.site, details: { path: action.path },
    message: active ? 'Tema malicioso é o tema ativo; troque o tema antes de apagar' : 'Tema malicioso não removido: tema ativo desconhecido (banco não verificado)',
  });
  return false;
});

// Home com links ocultos: verificada de novo após a execução. Sem nenhuma ação automática que possa ser a origem
// (código ou banco do site), vira revisão manual com os domínios vistos agora.
const HOME_SOURCE_ACTIONS = new Set(['delete_directory', 'delete_kit_directory', 'delete_file', 'remove_malicious_active_plugins', 'delete_malicious_snippets', 'delete_malicious_options', 'remove_hidden_links', 'remove_hidden_links_options']);
plan.verifyHome = [];
for (const [siteKey, found] of homeSpam) {
  plan.verifyHome.push({ site: siteKey, links: found.hosts.length, dominios: [...new Set(found.hosts)].length, visto_como: found.agents });
  const covered = [...plan.fileActions, ...plan.databaseActions].some((action) => action.site === siteKey && HOME_SOURCE_ACTIONS.has(action.type));
  if (!covered) {
    plan.manualReview.push({
      severity: 'critical', site: siteKey, message: 'Links externos ocultos na home sem origem encontrada pela limpeza automática',
      details: { visto_como: found.agents.join(' e '), links: found.hosts.length, dominios: [...new Set(found.hosts)] },
    });
  }
}

// Cada varredura repete os alertas que continuam valendo (ex.: links ocultos na home): na revisão manual fica um item
// por problema, o mais recente, com os mesmos campos que distinguem itens no painel (makeItemKey).
const reviewKey = (item) => [item.site, item.message, item.details?.path, item.details?.header, item.details?.visto_como, item.details?.status, item.details?.hook, item.details?.postId, item.details?.login, item.details?.id].join('|');
plan.manualReview = [...new Map(plan.manualReview.map((item) => [reviewKey(item), item])).values()];
plan.fileActions = uniqueActions(plan.fileActions);
plan.databaseActions = uniqueActions(plan.databaseActions);
plan.id = crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 10).toUpperCase();
const actionCount = plan.fileActions.length + plan.databaseActions.length;
// Plano sem ações: prévia de quais sites teriam os alertas encerrados ao executar (o painel mostra o botão).
const closing = actionCount ? null : await sitesConfirmedByScan();
if (closing) plan.closeWithoutActions = { sites: closing.resolved, kept: closing.kept.map(({ site, motivo }) => ({ site, motivo })) };
await writeFileAtomic(PLAN_FILE, `${JSON.stringify(plan, null, 2)}\n`);

printPlan(plan);
if (!actionCount) {
  console.log('\nNenhuma ação automática segura está pendente. Nada foi alterado no site.');
  for (const { site, motivo } of closing.kept) console.log(`Alertas de ${site} continuam pendentes: ${motivo}`);
  if (PLAN_ONLY) {
    if (closing.resolved.length) console.log(`Ao executar, os alertas pendentes de ${closing.resolved.join(', ')} serão encerrados (a varredura confirmou que sumiram).`);
  } else {
    // Sem nada a alterar no site, os alertas dos sites que a última varredura confirmou limpos são encerrados com o
    // mesmo evento da limpeza (src/scope.mjs). Os demais seguem pendentes, com o motivo no terminal e no relatório.
    if (closing.resolved.length) {
      await appendAlertEvents(ALERT_FILE, [{
        timestamp: new Date().toISOString(), severity: 'info', site: 'monitor', message: 'cleanup_completed',
        details: { planId: plan.id, sites: closing.resolved, completed: [], semAcoes: true, alertasEncerrados: closing.counts },
      }]);
      console.log(`Alertas pendentes encerrados (a varredura confirmou que sumiram): ${closing.resolved.map((key) => `${key} (${closing.counts[key]})`).join(', ')}.`);
    }
    await writeCleanReport('nada-pendente', { closing });
  }
  process.exit(0);
}

if (PLAN_ONLY) {
  console.log(`\nPlano somente-leitura. Para executar, use "Executar plano" na Central de Limpeza do painel (ou run-cleanup.cmd) e digite o código de confirmação que aparecer.`);
  process.exit(0);
}

const confirmation = `LIMPAR-${plan.id}`;
const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
const answer = await terminal.question(`\nPara executar ${actionCount} ação(ões), digite exatamente ${confirmation}: `);
terminal.close();
if (answer.trim() !== confirmation) {
  console.log('Confirmação incorreta. Limpeza cancelada sem alterações.');
  await writeCleanReport('cancelada');
  process.exit(1);
}

const completed = [];
const failures = [];
let verification = [];
try {
  await executeFileActions(plan.fileActions, completed, failures);
  await executeDatabaseActions(plan.databaseActions, completed);
  verification = [...await verifyPublishedPages(completed), ...await verifyHomes(plan.verifyHome)];
} catch (error) {
  await writeCleanReport('erro', { completed, failures, error });
  throw error;
}
await writeCleanReport(failures.length ? 'executada-com-falhas' : 'executada', { completed, failures, verification });

// cleanup_completed marca como resolvidos os alertas dos sites listados em details.sites (src/scope.mjs). Site com
// ação que falhou fica de fora, para os alertas dele continuarem pendentes, e ganha um alerta próprio com as falhas.
const failedSites = new Set(failures.map((failure) => failure.action.site));
const now = new Date().toISOString();
await appendAlertEvents(ALERT_FILE, [
  {
    timestamp: now, severity: 'info', site: 'monitor', message: 'cleanup_completed',
    details: { planId: plan.id, sites: sites.map((s) => s.key).filter((key) => !failedSites.has(key)), completed, verification, failures },
  },
  ...[...failedSites].map((siteKey) => ({
    timestamp: now, severity: 'high', site: siteKey, message: 'Limpeza: ação de arquivo falhou (as demais seguiram)',
    details: { planId: plan.id, failures: failures.filter((failure) => failure.action.site === siteKey).map(({ action, error }) => ({ type: action.type, path: action.path, error })) },
  })),
]);
if (failures.length) {
  console.log(`\nLimpeza ${plan.id} concluída com ${failures.length} falha(s): ${completed.length} ação(ões) feitas. Veja o relatório e rode a varredura.`);
  process.exitCode = 1;
} else {
  console.log(`\nLimpeza ${plan.id} concluída: ${completed.length} ação(ões). Execute a varredura novamente para validar.`);
}

// Plano sem ações: um site tem os alertas pendentes (alto e crítico) encerrados quando a última varredura confirma
// que o problema sumiu:
// - ela terminou depois de todos os alertas pendentes (alerta mais novo, como a falha de uma limpeza, pede outra);
// - ela não repetiu nenhum deles (os que continuam valendo são emitidos de novo a cada varredura), salvo os que o
//   operador marcou como revisados;
// - não sobra item do site na revisão manual sem estar marcado como revisado.
// Varreduras anteriores a 14/12/2026 não gravavam scanStartedAt: nesse caso é preciso varrer o site de novo.
async function sitesConfirmedByScan() {
  // Dentro da função: constante de topo declarada aqui embaixo ainda não existiria quando o fluxo principal a chama.
  const STILL_BLOCKING = new Set(['Falha ao verificar o site', 'Falha geral da varredura', 'Temas não analisados']);
  const reviewed = (await readJson(REVIEWED_FILE, {})) || {};
  const isReviewed = (item) => Boolean(reviewed[makeItemKey(item)]);
  const result = { resolved: [], kept: [], counts: {} };
  for (const site of sites) {
    const pending = pendingAlerts.filter((a) => a.site === site.key && (a.severity === 'critical' || a.severity === 'high'));
    if (!pending.length) continue;
    const keep = (motivo) => result.kept.push({ site: site.key, motivo });
    const scan = state.sites?.[site.key];
    const started = Date.parse(scan?.scanStartedAt || '');
    const finished = Date.parse(scan?.scannedAt || '');
    if (!started || !finished) { keep('rode a varredura do site antes (a última não registrou o horário de início)'); continue; }
    const afterScan = pending.filter((a) => Date.parse(a.timestamp) > finished);
    if (afterScan.length) { keep(`${afterScan.length} alerta(s) depois da última varredura (${[...new Set(afterScan.map((a) => a.message))].slice(0, 3).join('; ')}); rode a varredura do site`); continue; }
    // Alertas que o plano confere ao vivo ou ignora (ignoredInPlanMessages) não indicam problema que continua: se
    // continuasse, o plano teria uma ação. Exceções: falha de varredura e temas não analisados.
    const repeated = pending.filter((a) => Date.parse(a.timestamp) >= started && !isReviewed(a)
      && (!ignoredInPlanMessages.has(a.message) || STILL_BLOCKING.has(a.message)));
    if (repeated.length) { keep(`a última varredura repetiu ${repeated.length} alerta(s): ${[...new Set(repeated.map((a) => a.message))].slice(0, 4).join('; ')}`); continue; }
    const review = plan.manualReview.filter((item) => item.site === site.key && !isReviewed(item));
    if (review.length) { keep(`${review.length} item(ns) na revisão manual sem marcar como revisado`); continue; }
    result.resolved.push(site.key);
    result.counts[site.key] = pending.length;
  }
  return result;
}

// Seção do relatório diário (reports/REPORT-DD.MM.AA.txt) para esta execução da limpeza.
async function writeCleanReport(status, { completed = [], failures = [], verification = [], error = null, closing = null } = {}) {
  try {
    const labels = {
      delete_file: 'Arquivo removido', delete_directory: 'Pasta removida', ensure_uploads_htaccess: 'Bloqueio de PHP em uploads aplicado',
      restore_root_htaccess: '.htaccess da raiz regravado com o padrão', ensure_wp_config_constants: 'Parâmetros obrigatórios aplicados no wp-config.php',
      ensure_wp_content_htaccess: 'wp-content/.htaccess regravado com o padrão', make_root_htaccess_readonly: '.htaccess da raiz deixado somente leitura',
      restore_theme_file: 'Arquivo do tema restaurado do pacote oficial', restore_core_file: 'Arquivo do núcleo restaurado da cópia oficial do WordPress',
      delete_users:'Usuários excluídos', delete_application_passwords: 'Application Passwords removidas',
      destroy_sessions: 'Sessões de login encerradas', disable_registration: 'Cadastro público desativado', delete_wpse_option: 'Opção wpse_user_id removida',
      restore_url: 'Endereço do site restaurado', remove_known_cron_hooks: 'Tarefas maliciosas removidas do WP-Cron', delete_malicious_options: 'Opções do malware removidas',
      remove_malicious_active_plugins: 'Plugins maliciosos retirados da lista de ativos', delete_malicious_snippets: 'Snippets maliciosos removidos',
      delete_spam_content: 'Spam removido', remove_hidden_links: 'Links externos ocultos removidos', delete_spam_revisions: 'Revisões com spam removidas',
      remove_hidden_links_options: 'Links ocultos removidos de opções do banco',
      delete_kit_directory: 'Pasta do kit de malware removida', delete_kit_htaccess: '.htaccess do kit removidos',
    };
    const describe = (a) => {
      if (a.type === 'delete_kit_htaccess') return `${labels[a.type]}: ${a.paths.length} arquivo(s) — ${a.paths.slice(0, 8).join(', ')}${a.paths.length > 8 ? ', …' : ''}`;
      const extra = ['delete_file', 'delete_directory', 'delete_kit_directory', 'ensure_uploads_htaccess', 'restore_root_htaccess', 'ensure_wp_config_constants', 'ensure_wp_content_htaccess', 'make_root_htaccess_readonly', 'restore_theme_file', 'restore_core_file'].includes(a.type) ? `${a.path} (${a.reason})`
        : a.type === 'delete_users' ? `${a.logins?.length ? `${a.logins.join(', ')} — ` : ''}IDs ${a.ids.join(', ')}`
          : a.type === 'remove_known_cron_hooks' ? a.hooks.join(', ')
            : a.type === 'remove_malicious_active_plugins' ? a.plugins.join(', ')
              : a.reason;
      return `${labels[a.type] || a.type}: ${extra}`;
    };
    const allActions = [...plan.fileActions, ...plan.databaseActions];
    const statusText = {
      'nada-pendente': `NENHUMA AÇÃO NECESSÁRIA — nada foi alterado no site.${closing?.resolved.length ? ` Alertas pendentes encerrados (a varredura confirmou que sumiram): ${closing.resolved.map((key) => `${key} (${closing.counts[key]})`).join(', ')}.` : ''}`,
      cancelada: `CANCELADA — confirmação incorreta; nada foi alterado (${allActions.length} ação(ões) propostas).`,
      executada: `EXECUTADA — ${completed.length} de ${allActions.length} ação(ões) concluídas.`,
      'executada-com-falhas': `EXECUTADA COM FALHAS — ${completed.length} de ${allActions.length} ação(ões) concluídas; ${failures.length} falharam (marcadas com [FALHOU] abaixo) e as demais seguiram.`,
      erro: `INTERROMPIDA POR ERRO — ${completed.length} de ${allActions.length} ação(ões) concluídas antes do erro: ${error?.message}${failures.length ? ` (antes disso, ${failures.length} ação(ões) de arquivo falharam)` : ''}`,
    }[status];
    const executed = status === 'executada' || status === 'executada-com-falhas' || status === 'erro';
    const summary = [
      `Plano: ${plan.id}`,
      `Sites: ${sites.map((s) => `${s.name} (${new URL(s.url).hostname})`).join(', ')}`,
      '',
      `RESULTADO: ${statusText}`,
    ];
    const lines = [];
    const done = new Set(completed);
    const failed = new Map(failures.map((failure) => [failure.action, failure.error]));
    for (const site of sites) {
      const proposed = allActions.filter((a) => a.site === site.key);
      const review = plan.manualReview.filter((m) => m.site === site.key);
      lines.push(`${site.name.toUpperCase()} — ${site.url}`, '');
      if (!proposed.length) lines.push(...bullet('Nenhuma ação automática necessária.'));
      const kept = closing?.kept.find((k) => k.site === site.key);
      if (kept) lines.push(...bullet(`Alertas continuam pendentes: ${kept.motivo}.`));
      if (closing?.resolved.includes(site.key)) lines.push(...bullet(`${closing.counts[site.key]} alerta(s) pendente(s) encerrado(s): a última varredura confirmou que sumiram.`));
      for (const a of proposed) {
        const prefix = !executed ? '[proposta] ' : done.has(a) ? '' : failed.has(a) ? `[FALHOU: ${failed.get(a)}] ` : '[NÃO EXECUTADA] ';
        lines.push(...bullet(prefix + describe(a)));
      }
      for (const v of verification.filter((x) => x.site === site.key)) {
        lines.push(...bullet(`Conferência "${v.title}" (${v.agent || '-'}): ${v.error ? `falhou (${v.error})` : v.remaining.length ? `AINDA HÁ ${v.remaining.length} link(s) oculto(s)` : `HTTP ${v.status}, nenhum link oculto`}.`));
      }
      if (review.length) {
        lines.push('', `Revisão manual (${review.length}, não alterados automaticamente)`);
        for (const m of review.slice(0, 15)) lines.push(...bullet(`[${String(m.severity).toUpperCase()}] ${m.message}${m.details?.path ? ` — ${m.details.path}` : ''}`));
        if (review.length > 15) lines.push(...bullet(`… e mais ${review.length - 15}.`));
      }
      lines.push('');
    }
    if (executed) {
      const backups = (await fs.readdir(BACKUP_DIR).catch(() => [])).filter((f) => f.startsWith(`${plan.id}-`));
      lines.push('Backups (tudo o que foi alterado ou apagado pode ser restaurado)');
      lines.push(...(backups.length ? backups.map((f) => bullet(`.monitor-data/backups/${f}`)).flat() : bullet('Nenhum (ações sem dados a guardar).')));
    }
    const now = new Date();
    const file = await appendSection(REPORTS_DIR, { title: `LIMPEZA — ${dateBR(now)}, ${timeBR(now)} (horário de Brasília)`, summary, lines }, now);
    console.log(`Relatório: ${path.relative(ROOT_DIR, file)}`);
  } catch (reportError) {
    console.warn(`Relatório não gravado: ${reportError.message}`);
  }
}

async function inspectDatabaseForCleanup(site, trustedSite) {
  const actions = [];
  const manualReview = [];
  const prefix = assertPrefix(site.db.prefix);
  const connection = await openDatabase(site);
  try {
    const [users] = await connection.query(
      `SELECT u.ID, u.user_login, u.user_email, COALESCE(m.meta_value, '') AS capabilities
       FROM \`${prefix}users\` u
       LEFT JOIN \`${prefix}usermeta\` m ON m.user_id = u.ID AND m.meta_key = ?
       ORDER BY u.ID`,
      [`${prefix}capabilities`],
    );
    const trustedUsers = new Map((trustedSite.users || []).map((user) => [String(user.id), user]));
    const unexpectedUsers = [];
    const allowed = new Set((site.allowedUsers || []).map((login) => login.toLowerCase()));
    if (allowed.size) {
      // Lista de permitidos configurada no site: ela manda (não a baseline). Qualquer outro login é excluído e o
      // conteúdo dele vai para o primeiro permitido existente. Sem nenhum permitido no banco, nada é excluído.
      const keep = users.filter((u) => allowed.has(String(u.user_login).toLowerCase()));
      const remove = users.filter((u) => !allowed.has(String(u.user_login).toLowerCase()));
      if (!keep.length) {
        manualReview.push({ severity: 'critical', site: site.key, message: 'Nenhum usuário da lista de permitidos existe no banco; exclusão de usuários não proposta', details: { logins: [...allowed] } });
      } else if (remove.length) {
        actions.push({
          type: 'delete_users', site: site.key, ids: remove.map((u) => Number(u.ID)), logins: remove.map((u) => u.user_login),
          allowlist: true, keepLogins: keep.map((u) => u.user_login), reassignTo: Number(keep[0].ID),
          reason: `Fora da lista de usuários permitidos (${keep.map((u) => u.user_login).join(', ')}); conteúdo transferido para ${keep[0].user_login}`,
        });
      }
    }
    for (const user of allowed.size ? [] : users) {
      const id = String(user.ID);
      const trusted = trustedUsers.get(id);
      if (!trusted) unexpectedUsers.push(user);
      else if (MALICIOUS_LOGINS.test(user.user_login)) {
        // Está na baseline: a exclusão automática recusaria (proteção dos usuários confiáveis).
        manualReview.push({ severity: 'critical', site: site.key, message: 'Login do invasor está na baseline confiável; exclua manualmente e refaça a baseline', details: { id, login: user.user_login } });
      } else if (trusted.login !== user.user_login || trusted.email !== user.user_email || trusted.capabilities !== user.capabilities) {
        manualReview.push({
          severity: 'critical', site: site.key, message: 'Usuário existente alterado; restauração manual necessária',
          details: { id, currentLogin: user.user_login, currentEmail: user.user_email },
        });
      }
    }
    const usersAction = (list, reason) => ({ type: 'delete_users', site: site.key, ids: list.map((u) => Number(u.ID)), logins: list.map((u) => u.user_login), reason });
    if (allowed.size) {
      // Já tratado pela lista de permitidos.
    } else if (trustedUsers.size) {
      if (unexpectedUsers.length) actions.push(usersAction(unexpectedUsers, 'Usuários ausentes da baseline confiável'));
    } else {
      // Sem usuários na baseline confiável, todos pareceriam "novos" (inclusive os administradores legítimos): só os
      // logins confirmados como do invasor são excluídos; o resto vai para revisão manual.
      const malicious = unexpectedUsers.filter((u) => MALICIOUS_LOGINS.test(u.user_login));
      const others = unexpectedUsers.filter((u) => !MALICIOUS_LOGINS.test(u.user_login));
      if (malicious.length) actions.push(usersAction(malicious, 'Login criado pelo invasor (confirmado pelo responsável)'));
      if (others.length) {
        manualReview.push({ severity: 'high', site: site.key, message: 'Site sem usuários na baseline confiável; exclusão dos demais usuários não proposta', details: { ids: others.map((u) => Number(u.ID)), logins: others.map((u) => u.user_login) } });
      }
    }

    const [[appPasswords]] = await connection.query(
      `SELECT COUNT(*) AS total FROM \`${prefix}usermeta\` WHERE meta_key = '_application_passwords'`,
    );
    if (Number(appPasswords.total)) actions.push({ type: 'delete_application_passwords', site: site.key, reason: `${appPasswords.total} registro(s)` });

    // O malware abriu sessões válidas de administradores; a limpeza encerra todas, inclusive as legítimas.
    const [[sessions]] = await connection.query(
      `SELECT COUNT(*) AS total FROM \`${prefix}usermeta\` WHERE meta_key = 'session_tokens'`,
    );
    if (Number(sessions.total)) actions.push({ type: 'destroy_sessions', site: site.key, reason: `Encerrar todas as sessões de login (${sessions.total} usuário(s))` });

    const [options] = await connection.query(
      `SELECT option_name, option_value FROM \`${prefix}options\`
       WHERE option_name IN ('users_can_register', 'siteurl', 'home', 'wpse_user_id', 'cron', 'template', 'stylesheet')`,
    );
    const optionMap = Object.fromEntries(options.map((row) => [row.option_name, String(row.option_value || '')]));
    if (optionMap.users_can_register === '1') actions.push({ type: 'disable_registration', site: site.key, reason: 'Cadastro público ativo' });
    if (optionMap.wpse_user_id) actions.push({ type: 'delete_wpse_option', site: site.key, reason: 'Persistência wpse_user_id' });
    for (const optionName of ['siteurl', 'home']) {
      if (safeHostname(optionMap[optionName]) !== new URL(site.url).hostname) {
        actions.push({ type: 'restore_url', site: site.key, optionName, value: site.url, reason: 'Domínio divergente' });
      }
    }
    const knownBadHooks = [
      'ucow453w8ve76hghgr', 'tf5uwlmqvz1oes',         // vapor-curator-tap
      'l13v100arr7tr8mgzf', 'qdpghrhactc02xeoyy1', 'rjwnz_2f9iqolq', // pulse-beacon-ops
      'sc_cron_fetch',                                 // framework "SC" (reinfecção de 24/10/2026)
    ].filter((hook) => (optionMap.cron || '').includes(hook));
    if (knownBadHooks.length) {
      actions.push({ type: 'remove_known_cron_hooks', site: site.key, hooks: knownBadHooks, reason: 'Hooks maliciosos conhecidos' });
    }

    // Persistência do framework "SC" no banco: opções sc_*, cópias do payload com nome hexadecimal e wpeditor_*.
    const [malOptions] = await connection.query(
      `SELECT option_name FROM \`${prefix}options\` WHERE option_name REGEXP ?`,
      ['^(sc_|_transient_sc_|_transient_timeout_sc_|wpeditor_|wp_editor_)|^[0-9a-f]{10}$|^[0-9a-f]{12}$'],
    );
    if (malOptions.length) {
      actions.push({ type: 'delete_malicious_options', site: site.key, names: malOptions.map((o) => o.option_name), reason: `${malOptions.length} opção(ões) do malware` });
    }

    // Plugins maliciosos ainda listados como ativos (os arquivos já foram removidos).
    const [[activeRow]] = await connection.query(`SELECT option_value FROM \`${prefix}options\` WHERE option_name = 'active_plugins'`);
    const activePlugins = Object.values(unserialize(String(activeRow?.option_value || 'a:0:{}')));
    const flagged = flaggedPlugins.get(site.key) || new Set();
    const badActive = activePlugins.filter((file) => {
      const slug = String(file).split('/')[0].replace(/\.php$/i, '');
      return MALICIOUS_PLUGIN.test(slug) || flagged.has(slug);
    });
    if (badActive.length) {
      actions.push({ type: 'remove_malicious_active_plugins', site: site.key, plugins: badActive, reason: `${badActive.length} plugin(s) malicioso(s) na lista de ativos` });
    }

    // Snippets maliciosos do Code Snippets (executam PHP a partir do banco).
    const [tables] = await connection.query('SHOW TABLES');
    if (tables.map((t) => Object.values(t)[0]).includes(`${prefix}snippets`)) {
      const [snippets] = await connection.query(`SELECT id, name FROM \`${prefix}snippets\` WHERE name = 'Site Optimizer Bridge' OR code LIKE '%SITE_OPTIMIZER%'`);
      if (snippets.length) actions.push({ type: 'delete_malicious_snippets', site: site.key, ids: snippets.map((s) => s.id), reason: `Snippet(s) malicioso(s): ${snippets.map((s) => s.name).join(', ')}` });
    }

    // Spam publicado com credenciais roubadas, só nos sites com data de corte definida e verificada.
    const spamIds = new Set();
    if (site.spamContentSince) {
      const [spam] = await connection.query(
        `SELECT ID, post_type FROM \`${prefix}posts\` WHERE (post_type = 'post' AND post_date >= ?) OR (post_type = 'page' AND post_date >= ?)`,
        [site.spamContentSince.post, site.spamContentSince.page],
      );
      spam.forEach((s) => spamIds.add(Number(s.ID)));
      if (spam.length) {
        const posts = spam.filter((s) => s.post_type === 'post').length;
        actions.push({ type: 'delete_spam_content', site: site.key, ids: spam.map((s) => Number(s.ID)), reason: `Spam: ${posts} post(s) e ${spam.length - posts} página(s) criados após a data de corte` });
      }
    }

    // SEO spam: links externos em blocos posicionados fora da tela, no Elementor e no post_content.
    const siteHost = new URL(site.url).hostname;
    const [contentRows] = await connection.query(
      `SELECT p.ID, p.post_parent, p.post_title, p.post_type, p.post_content, m.meta_value AS elementor
       FROM \`${prefix}posts\` p
       LEFT JOIN \`${prefix}postmeta\` m ON m.post_id = p.ID AND m.meta_key = '_elementor_data'
       WHERE p.post_type <> 'attachment' AND (p.post_content LIKE '%position%' OR m.meta_value LIKE '%position%')`,
    );
    const hiddenPosts = [];
    const spamRevisions = [];
    for (const row of contentRows) {
      // O que já será apagado como spam (e suas revisões) fica fora desta etapa.
      if (spamIds.has(Number(row.ID)) || spamIds.has(Number(row.post_parent))) continue;
      const elementor = row.elementor ? String(row.elementor) : '';
      const inElementor = elementor ? scanElementorData(elementor, siteHost) : [];
      const inContent = findHiddenBlocks(String(row.post_content || ''), siteHost);
      if (!inElementor.length && !inContent.length) continue;
      if (row.post_type === 'revision') { spamRevisions.push(Number(row.ID)); continue; }
      if (inElementor.length && !cleanElementorRaw(elementor, siteHost).ok) {
        manualReview.push({ severity: 'critical', site: site.key, message: 'Links ocultos que não puderam ser removidos com segurança', details: { postId: row.ID, titulo: row.post_title } });
        continue;
      }
      hiddenPosts.push({
        id: Number(row.ID), title: row.post_title, postType: row.post_type, elementor: inElementor.length > 0, content: inContent.length > 0,
        hosts: [...new Set([...inElementor.flatMap((f) => f.hosts), ...inContent.flatMap((b) => b.hosts)])],
      });
    }
    if (hiddenPosts.length) {
      actions.push({
        type: 'remove_hidden_links', site: site.key, posts: hiddenPosts,
        reason: `Links externos ocultos em ${hiddenPosts.length} página(s)/post(s): ${hiddenPosts.map((p) => `"${p.title}"`).join(', ')}`,
      });
    }
    if (spamRevisions.length) {
      actions.push({ type: 'delete_spam_revisions', site: site.key, ids: spamRevisions, reason: `${spamRevisions.length} revisão(ões) com links ocultos` });
    }

    // Links ocultos guardados em opções (widgets de texto/HTML, theme_mods, HTML do cabeçalho/rodapé de temas e
    // plugins): só o bloco oculto sai, o resto da opção fica. Opção serializada só é editada se a leitura e a
    // regravação sem mudanças devolverem exatamente o mesmo texto; senão vai para revisão manual.
    const [optionRows] = await connection.query(
      `SELECT option_name, option_value FROM \`${prefix}options\`
       WHERE option_value LIKE '%position%' AND option_value LIKE '%http%'
         AND option_name NOT LIKE '\\_transient%' AND option_name NOT LIKE '\\_site\\_transient%'
         AND LENGTH(option_value) < 2097152`,
    );
    const dirtyOptions = [];
    for (const row of optionRows) {
      const value = String(row.option_value || '');
      if (!findHiddenBlocks(value, siteHost).length) continue;
      const cleaned = cleanOptionValue(value, siteHost);
      if (cleaned.ok) dirtyOptions.push({ name: row.option_name, hosts: [...new Set(cleaned.removed)] });
      else manualReview.push({ severity: 'critical', site: site.key, message: 'Opção do banco com links ocultos que não pôde ser editada com segurança', details: { option: row.option_name, motivo: cleaned.error } });
    }
    if (dirtyOptions.length) {
      actions.push({
        type: 'remove_hidden_links_options', site: site.key, names: dirtyOptions.map((o) => o.name),
        reason: `Links externos ocultos em ${dirtyOptions.length} opção(ões) do banco: ${dirtyOptions.map((o) => o.name).join(', ')}`,
      });
    }
    // Tema pai e tema filho em uso: o plano nunca apaga um deles.
    const activeThemes = [optionMap.template, optionMap.stylesheet].filter(Boolean);
    return { actions, manualReview, activeThemes };
  } finally {
    await connection.end();
  }
}

// Marcadores de controle gravados pelo malware na raiz, em wp-content e em mu-plugins (ex.: sc_GG0cQk,
// .sd_pulse-beacon-ops, z). Não têm código; o limite de tamanho evita apagar PHP oculto, que continua
// sendo tratado pelos alertas do monitor.
async function inspectMalwareMarkers() {
  const pool = sftpPool();
  const actions = [];
  try {
    for (const site of sites) {
      // Um site inacessível vai para revisão manual e não impede o plano dos demais.
      try {
        const sftp = await pool.get(site);
        for (const relativeDir of MARKER_DIRS) {
          const remoteDir = relativeDir ? `${site.remoteRoot}/${relativeDir}` : site.remoteRoot;
          if (!await sftp.exists(remoteDir)) continue;
          for (const entry of await sftp.list(remoteDir)) {
            if (!isMalwareMarker(entry.name, entry.size, entry.type)) continue;
            const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            actions.push({ type: 'delete_file', site: site.key, path: rel, reason: 'Marcador de malware' });
          }
        }
        // Drop-ins e PHP solto em wp-content/cache: só o que for classificado como malicioso é removido.
        // Drop-in de origem desconhecida vai para revisão manual (pode ser de um plugin de cache legítimo).
        const candidates = [...DROPIN_FILES];
        const cacheDir = `${site.remoteRoot}/wp-content/cache`;
        if (await sftp.exists(cacheDir)) {
          for (const entry of await sftp.list(cacheDir)) {
            if (entry.type === '-' && isCacheRootPhp(`wp-content/cache/${entry.name}`)) candidates.push(`wp-content/cache/${entry.name}`);
          }
        }
        for (const rel of candidates) {
          const remote = `${site.remoteRoot}/${rel}`;
          if (!await sftp.exists(remote)) continue;
          const text = normalizeBuffer(await sftp.get(remote)).toString('latin1');
          const { verdict, reason } = classifyPhp(rel, text);
          if (verdict === 'malicious') {
            actions.push({ type: 'delete_file', site: site.key, path: rel, reason: `${isDropin(rel) ? 'Drop-in malicioso' : 'PHP malicioso em wp-content/cache'} (${reason})` });
          } else if (verdict === 'unknown') {
            plan.manualReview.push({ severity: 'high', site: site.key, message: `${isDropin(rel) ? 'Drop-in' : 'PHP em wp-content/cache'} sem origem reconhecida; confira antes de apagar`, details: { path: rel } });
          }
        }
        // PHP em mu-plugins: carregado em toda requisição sem ativação. Malicioso pelo nome ou conteúdo → apagado.
        const muDir = `${site.remoteRoot}/${MU_PLUGINS_DIR}`;
        if (await sftp.exists(muDir)) {
          for (const entry of await sftp.list(muDir)) {
            const rel = `${MU_PLUGINS_DIR}/${entry.name}`;
            if (entry.type !== '-' || !isMuPluginPhp(rel)) continue;
            if (entry.size > MU_PLUGIN_MAX_BYTES) {
              plan.manualReview.push({ severity: 'high', site: site.key, message: 'mu-plugin acima do limite de inspeção; confira antes de apagar', details: { path: rel, size: entry.size } });
              continue;
            }
            const { verdict, reason } = classifyMuPlugin(rel, normalizeBuffer(await sftp.get(`${site.remoteRoot}/${rel}`)).toString('latin1'));
            if (verdict === 'malicious') actions.push({ type: 'delete_file', site: site.key, path: rel, reason: `mu-plugin malicioso (${reason})` });
          }
        }
        // PHP dos temas (src/themes.mjs). Tema do wordpress.org: arquivo diferente do pacote oficial da mesma versão é
        // restaurado; PHP a mais é apagado se for malicioso, senão revisão manual. Tema fora do repositório: não há
        // cópia oficial, então malicioso/suspeito vai para revisão manual. Temas falsos do kit saem inteiros acima.
        const knownFiles = state.sites?.[site.key]?.files || {};
        const themes = await analyzeThemes({
          sftp, root: site.remoteRoot, cacheDir: OFFICIAL_THEMES_DIR,
          files: await listThemePhp(sftp, site.remoteRoot),
          knownHash: (file) => (knownFiles[file.rel]?.size === file.size && knownFiles[file.rel]?.mtime === file.mtime ? knownFiles[file.rel].hash : null),
          skip: (slug) => MALICIOUS_THEME.test(slug),
        });
        for (const theme of themes) {
          for (const file of theme.modified) {
            // Diferença sem sinal de malware pode ser personalização (ex.: drlui614 com Google Tag no functions.php do
            // royal-elementor-kit): vai para revisão manual em vez de ser sobrescrita.
            if (!file.motivo) {
              plan.manualReview.push({ severity: 'high', site: site.key, message: 'PHP do tema difere do pacote oficial sem sinal de malware; restaure se não for personalização', details: { path: file.path, tema: theme.slug, versao: theme.version } });
              continue;
            }
            actions.push({
              type: 'restore_theme_file', site: site.key, path: file.path, theme: theme.slug, version: theme.version,
              reason: `Difere do pacote oficial ${theme.slug} ${theme.version}${file.motivo ? ` (${file.motivo})` : ''}; restaurar a cópia oficial`,
            });
          }
          for (const file of theme.extra) {
            if (file.motivo) {
              actions.push({ type: 'delete_file', site: site.key, path: file.path, reason: `PHP a mais no tema oficial ${theme.slug} (${file.motivo})` });
            } else {
              plan.manualReview.push({ severity: 'high', site: site.key, message: 'PHP que não existe no pacote oficial do tema; confira antes de apagar', details: { path: file.path, tema: theme.slug, versao: theme.version, suspeita: file.suspeita } });
            }
          }
          if (!theme.official) {
            for (const file of theme.malicious) {
              plan.manualReview.push({ severity: 'critical', site: site.key, message: 'PHP malicioso em tema fora do repositório oficial; restaure a cópia original do tema', details: { path: file.path, tema: theme.slug, motivo: file.motivo } });
            }
            for (const file of theme.suspicious) {
              plan.manualReview.push({ severity: 'high', site: site.key, message: 'PHP suspeito em tema fora do repositório oficial; confira', details: { path: file.path, tema: theme.slug, motivo: file.motivo } });
            }
          }
          for (const rel of theme.skipped) {
            plan.manualReview.push({ severity: 'high', site: site.key, message: 'PHP de tema acima do limite de inspeção; confira', details: { path: rel, tema: theme.slug } });
          }
        }
        actions.push(...await inspectCore(sftp, site));
        const kit = await inspectKitDirectories(sftp, site);
        actions.push(...kit.actions);
        // Bloqueio de PHP em uploads, conferido agora pela sonda (403 = bloqueado). Sem bloqueio: cria o .htaccess ou
        // acrescenta o bloco ao existente (preserva regras de outros plugins). Se o bloco já está lá e mesmo assim não
        // dá 403, o servidor ignora .htaccess (ex.: Nginx): revisão manual em vez de repetir. O .htaccess do kit em
        // uploads (que também dá 403, mas libera o index.php/cache.php dele) é trocado inteiro pelo padrão.
        const probe = await probeStatus(site);
        if (kit.uploadsHtaccessIsKit) {
          actions.push({
            type: 'ensure_uploads_htaccess', site: site.key, path: UPLOADS_HTACCESS, mode: 'replace',
            reason: `O ${UPLOADS_HTACCESS} é o do kit de malware; regravar com o bloqueio de PHP padrão`,
          });
        } else if (probe !== null && probe !== 403) {
          const remoteHtaccess = `${site.remoteRoot}/${UPLOADS_HTACCESS}`;
          const current = (await sftp.exists(remoteHtaccess)) ? normalizeBuffer(await sftp.get(remoteHtaccess)).toString('utf8') : null;
          if (current !== null && /FilesMatch[^>]*php[\s\S]*?Require all denied/i.test(current)) {
            plan.manualReview.push({ severity: 'critical', site: site.key, message: 'Bloqueio de PHP em uploads existe no .htaccess, mas o servidor não aplica (sonda não dá 403)', details: { path: UPLOADS_HTACCESS, status: probe } });
          } else if (await sftp.exists(`${site.remoteRoot}/wp-content/uploads`)) {
            actions.push({
              type: 'ensure_uploads_htaccess', site: site.key, path: UPLOADS_HTACCESS, mode: current === null ? 'create' : 'append',
              reason: `Bloqueio de PHP em uploads não está ativo (sonda HTTP ${probe}); ${current === null ? 'criar' : 'acrescentar o bloco ao'} ${UPLOADS_HTACCESS}`,
            });
          }
        }
        // Padrão da raiz, conferido agora (src/hardening.mjs): .htaccess diferente do modelo é regravado inteiro;
        // wp-config.php recebe as constantes que faltam ou têm valor diferente. Sem ponto seguro de inserção no
        // wp-config.php, vai para revisão manual.
        const rootHtaccess = `${site.remoteRoot}/${ROOT_HTACCESS}`;
        const htaccessNow = (await sftp.exists(rootHtaccess)) ? normalizeBuffer(await sftp.get(rootHtaccess)).toString('utf8') : null;
        const htaccessDiff = checkRootHtaccess(htaccessNow, site.url, site.htaccessHostBlocks);
        if (!htaccessDiff) rootHtaccessStandard.add(site.key);
        if (htaccessDiff) {
          actions.push({
            type: 'restore_root_htaccess', site: site.key, path: ROOT_HTACCESS, mode: htaccessDiff.missing ? 'create' : 'replace',
            reason: `${htaccessDiff.missing ? 'O .htaccess da raiz não existe; criar com o padrão'
              : `O .htaccess da raiz difere do padrão (${htaccessDiff.extra.length} linha(s) a mais, ${htaccessDiff.absent.length} faltando); regravar com o padrão`} e deixar somente leitura`,
          });
        } else {
          const { mode } = await sftp.stat(rootHtaccess);
          if (!isReadOnly(mode)) {
            actions.push({ type: 'make_root_htaccess_readonly', site: site.key, path: ROOT_HTACCESS, reason: `Permissão ${formatMode(mode)}; deixar somente leitura (${formatMode(READ_ONLY_MODE)})` });
          }
        }
        const contentHtaccess = `${site.remoteRoot}/${WP_CONTENT_HTACCESS}`;
        const contentDiff = checkWpContentHtaccess((await sftp.exists(contentHtaccess)) ? normalizeBuffer(await sftp.get(contentHtaccess)).toString('utf8') : null);
        if (contentDiff && await sftp.exists(`${site.remoteRoot}/wp-content`)) {
          actions.push({
            type: 'ensure_wp_content_htaccess', site: site.key, path: WP_CONTENT_HTACCESS, mode: contentDiff.missing ? 'create' : 'replace',
            reason: contentDiff.missing ? 'O .htaccess de wp-content não existe; criar com o padrão' : 'O .htaccess de wp-content difere do padrão; regravar com o padrão',
          });
        }
        const wpConfig = `${site.remoteRoot}/${WP_CONFIG}`;
        if (await sftp.exists(wpConfig)) {
          const configNow = normalizeBuffer(await sftp.get(wpConfig)).toString('utf8');
          const { missing, wrong } = checkWpConfig(configNow);
          if (missing.length || wrong.length) {
            if (fixWpConfig(configNow)) {
              actions.push({
                type: 'ensure_wp_config_constants', site: site.key, path: WP_CONFIG,
                reason: [missing.length && `adicionar ${missing.join(', ')}`, wrong.length && `corrigir ${wrong.map((w) => `${w.name} (${w.atual} → ${w.esperado})`).join(', ')}`].filter(Boolean).join('; '),
              });
            } else {
              plan.manualReview.push({ severity: 'high', site: site.key, message: 'wp-config.php sem os parâmetros obrigatórios e sem ponto seguro para inseri-los', details: { path: WP_CONFIG, faltando: missing } });
            }
          }
        } else {
          plan.manualReview.push({ severity: 'high', site: site.key, message: 'wp-config.php não encontrado na raiz', details: { path: WP_CONFIG } });
        }
        // Pastas de plugin/tema maliciosas: desativar não basta, porque os webshells dentro delas respondem por URL
        // direta. São apagadas inteiras (com backup); um tema só depois de confirmar que não é o ativo.
        for (const [kind, isMalicious] of [['plugins', (name) => MALICIOUS_PLUGIN.test(name)], ['themes', (name) => MALICIOUS_THEME.test(name)]]) {
          const dir = `${site.remoteRoot}/wp-content/${kind}`;
          if (!await sftp.exists(dir)) continue;
          for (const entry of await sftp.list(dir)) {
            const rel = `wp-content/${kind}/${entry.name}`;
            if (entry.type === 'd' && isMalicious(entry.name)) {
              actions.push({ type: 'delete_directory', site: site.key, path: rel, reason: kind === 'plugins' ? 'Plugin malicioso conhecido' : 'Tema malicioso conhecido' });
              if (kind === 'plugins') flagPlugin(site, entry.name);
            } else if (kind === 'plugins') {
              const suspicion = await suspiciousPlugin(sftp, `${dir}/${entry.name}`, entry);
              if (!suspicion) continue;
              actions.push({ type: entry.type === 'd' ? 'delete_directory' : 'delete_file', site: site.key, path: rel, reason: `Plugin parecido com o malware (${suspicion})` });
              flagPlugin(site, entry.name.replace(/\.php$/i, ''));
            }
          }
        }
      } catch (error) {
        plan.manualReview.push({ severity: 'critical', site: site.key, message: `Arquivos do site não verificados (SFTP): ${error.message}` });
        await pool.drop(site);
      }
    }
  } finally {
    await pool.close();
  }
  return actions;
}

// Pastas e .htaccess do kit (src/kit-dirs.mjs). Os .htaccess vêm do inventário da última varredura (state.json) e são
// conferidos agora, um a um: pasta criada pelo kit sai inteira (delete_kit_directory); nas pastas legítimas sai só o
// .htaccess (uma ação delete_kit_htaccess por site, com a lista).
async function inspectKitDirectories(sftp, site) {
  const known = Object.keys(state.sites?.[site.key]?.files || {}).filter((rel) => rel === '.htaccess' || rel.endsWith('/.htaccess'));
  const kitDirs = [];
  await coreMapLimit(known, 4, async (rel) => {
    const remote = `${site.remoteRoot}/${rel}`;
    if (await sftp.exists(remote) !== '-') return;
    const body = normalizeBuffer(await sftp.get(remote));
    if (body.length <= KIT_HTACCESS_MAX_BYTES && isKitHtaccess(body.toString('latin1'))) kitDirs.push(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  });
  const uploadsHtaccessIsKit = kitDirs.includes('wp-content/uploads');
  if (!kitDirs.length) return { actions: [], uploadsHtaccessIsKit };
  const installed = await readCoreVersion(sftp, site.remoteRoot);
  const sums = installed ? await coreChecksums(installed.version, installed.locale, CORE_CHECKSUMS_DIR) : null;
  const coreDirs = coreDirsFrom(sums?.files);
  if (!coreDirs) console.warn(`Pastas do kit em ${site.name}: núcleo sem checksums; pastas extras de wp-admin/wp-includes só saem pelas regras de pasta "eco".`);
  const result = await planKitDirectories(kitDirs, {
    coreDirs,
    listDir: (dir) => sftp.list(dir ? `${site.remoteRoot}/${dir}` : site.remoteRoot),
  });
  const actions = result.deleteDirs.map((dir) => ({ type: 'delete_kit_directory', site: site.key, path: dir.path, reason: `Pasta do kit de malware: ${dir.reason}` }));
  if (result.htaccess.length) {
    actions.push({
      type: 'delete_kit_htaccess', site: site.key, path: '.htaccess (kit)', paths: result.htaccess,
      reason: `${result.htaccess.length} .htaccess do kit em pastas legítimas (a pasta fica, só o .htaccess sai)`,
    });
  }
  console.log(`Kit em ${site.name}: ${kitDirs.length} .htaccess do kit; ${result.deleteDirs.length} pasta(s) do kit a apagar, ${result.htaccess.length} .htaccess a apagar sozinhos`);
  return { actions, uploadsHtaccessIsKit };
}

// Núcleo do WordPress conferido com os checksums oficiais da versão instalada (src/core.mjs). Arquivo diferente →
// restore_core_file (cópia oficial conferida pelo MD5); PHP a mais em wp-admin/wp-includes/raiz → apagado se for
// malicioso, senão revisão manual. Os iguais ao oficial vão para coreVerified e tiram da revisão manual os alertas de
// alteração (atualização automática). O MD5 vem do state.json quando tamanho e data batem; senão o arquivo é baixado.
async function inspectCore(sftp, site) {
  const actions = [];
  const installed = await readCoreVersion(sftp, site.remoteRoot);
  const sums = installed ? await coreChecksums(installed.version, installed.locale, CORE_CHECKSUMS_DIR) : { files: null, reason: 'wp-includes/version.php não lido' };
  if (!sums.files) {
    console.warn(`Núcleo de ${site.name} não conferido: ${sums.reason}`);
    return actions;
  }
  const known = state.sites?.[site.key]?.files || {};
  // Só o que a varredura monitora (está no state.json) e os PHP: imagens e CSS do núcleo não são baixados a cada plano.
  const listed = (await listCoreFiles(sftp, site.remoteRoot)).filter((file) => file.size <= MAX_INSPECTED_CORE
    && (isCoreAreaPhp(file.rel) || (sums.files.has(file.rel) && known[file.rel])));
  const entries = new Map();
  const contents = new Map();
  await coreMapLimit(listed, 4, async (file) => {
    const entry = known[file.rel];
    if (entry?.md5 && entry.size === file.size && entry.mtime === file.mtime) { entries.set(file.rel, entry.md5); return; }
    const body = normalizeBuffer(await sftp.get(`${site.remoteRoot}/${file.rel}`));
    if (!sums.files.has(file.rel)) contents.set(file.rel, body);
    entries.set(file.rel, coreMd5(body));
  });
  const result = compareCore(sums.files, entries);
  coreVerified.set(site.key, new Set(result.verified));
  for (const rel of result.mismatched) {
    actions.push({
      type: 'restore_core_file', site: site.key, path: rel, version: installed.version, md5s: [...sums.files.get(rel)],
      reason: `Difere do arquivo oficial do WordPress ${installed.version}; restaurar a cópia oficial`,
    });
  }
  for (const rel of result.extras) {
    const body = contents.get(rel) || normalizeBuffer(await sftp.get(`${site.remoteRoot}/${rel}`));
    const signal = phpMalwareSignal(body.toString('latin1'));
    if (signal) actions.push({ type: 'delete_file', site: site.key, path: rel, reason: `PHP fora do pacote oficial do WordPress ${installed.version} (${signal})` });
    else plan.manualReview.push({ severity: 'high', site: site.key, message: 'PHP fora do pacote oficial do WordPress; confira antes de apagar', details: { path: rel, versao: installed.version } });
  }
  console.log(`Núcleo de ${site.name} (WordPress ${installed.version}${installed.locale ? `, ${installed.locale}` : ''}): ${result.verified.length} igual(is) ao oficial, ${result.mismatched.length} diferente(s), ${result.extras.length} PHP a mais`);
  return actions;
}

// Plugin fora da lista conhecida que se parece com o kit do malware: pelo nome, ou (se for pequeno: até
// SMALL_PLUGIN_ENTRIES itens, sem subpastas; ou um .php solto em plugins/) pelo conteúdo dos PHP. Devolve o motivo.
async function suspiciousPlugin(sftp, remote, entry) {
  if (entry.type === 'd') {
    if (SUSPICIOUS_PLUGIN_NAME.test(entry.name)) return 'nome no padrão do malware';
    const entries = await sftp.list(remote);
    if (entries.length > SMALL_PLUGIN_ENTRIES || entries.some((e) => e.type === 'd')) return null;
    for (const file of entries.filter((e) => e.type === '-' && /\.php$/i.test(e.name) && e.size <= MAX_INSPECTED_PHP)) {
      const reason = malwareSignals(normalizeBuffer(await sftp.get(`${remote}/${file.name}`)).toString('latin1'));
      if (reason) return `${file.name}: ${reason}`;
    }
    return null;
  }
  if (entry.type === '-' && /\.php$/i.test(entry.name) && !/^(?:index|hello)\.php$/i.test(entry.name) && entry.size <= MAX_INSPECTED_PHP) {
    const reason = malwareSignals(normalizeBuffer(await sftp.get(remote)).toString('latin1'));
    return reason ? `${entry.name}: ${reason}` : null;
  }
  return null;
}

// Sinais fortes do kit (todos os plugins falsos do drlui614 batem em pelo menos um).
function malwareSignals(text) {
  if (/all_plugins|pre_current_active_plugins|Stealth Mode/i.test(text)) return 'se esconde da lista de plugins';
  if (gotoObfuscation(text)) return 'código ofuscado com goto';
  const obfuscated = /gzinflate|gzuncompress|str_rot13|\beval\s*\(|create_function/i.test(text);
  if (obfuscated && /\$_(?:POST|GET|REQUEST|COOKIE)\b/.test(text)) return 'código ofuscado controlado pela requisição';
  if (obfuscated && text.split('\n').some((line) => line.length > 2000)) return 'código ofuscado em linha gigante';
  return null;
}

function flagPlugin(site, slug) {
  if (!flaggedPlugins.has(site.key)) flaggedPlugins.set(site.key, new Set());
  flaggedPlugins.get(site.key).add(slug);
}

// Uma conexão SFTP por credencial, aberta sob demanda e uma de cada vez (sites na mesma hospedagem
// compartilham a conexão; muitas conexões simultâneas fazem algumas hospedagens bloquear a porta 22).
function sftpPool() {
  const connections = new Map();
  return {
    async get(site) {
      const id = sftpKey(site);
      if (!connections.has(id)) {
        assertSftp(site);
        const client = new SftpClient(`wp-cleaner-${connections.size}`);
        await connectSftpWithRetry(client, site.sftp, {
          readyTimeout: 20000,
          maxAttempts: 3,
          baseDelayMs: 3000,
          onRetry: (attempt, max, reason, delayMs) => {
            console.warn(
              `[limpeza] ${site.name}: SFTP falhou (tentativa ${attempt}/${max} — ${reason}). ` +
              `Aguardando ${Math.round(delayMs / 1000)}s antes de tentar novamente...`,
            );
          },
        });
        connections.set(id, client);
      }
      return connections.get(id);
    },
    // Descarta a conexão de um site que falhou, para o próximo com a mesma credencial reconectar.
    async drop(site) {
      const id = sftpKey(site);
      if (connections.has(id)) {
        await connections.get(id).end().catch(() => {});
        connections.delete(id);
      }
    },
    async close() {
      for (const client of connections.values()) await client.end().catch(() => {});
    },
  };
}

// Uma ação de arquivo que falha não interrompe as outras nem as de banco: o erro vai para `failures` (e daí para o
// relatório e o alerts.jsonl) e a limpeza segue. Se o SFTP de um site não conecta, as demais ações dele falham na
// hora, sem repetir as tentativas de conexão.
async function executeFileActions(actions, completed, failures) {
  if (!actions.length) return;
  const pool = sftpPool();
  const unreachable = new Map();
  try {
    for (const action of actions) {
      try {
        const site = sites.find((candidate) => candidate.key === action.site);
        if (!site || !isSafeRemoteRelativePath(action.path)) throw new Error('Caminho remoto inseguro recusado');
        if (unreachable.has(site.key)) throw new Error(`SFTP indisponível: ${unreachable.get(site.key)}`);
        let sftp;
        try {
          sftp = await pool.get(site);
        } catch (error) {
          unreachable.set(site.key, error.message);
          throw error;
        }
        const remotePath = `${site.remoteRoot}/${action.path}`.replace(/\/+/g, '/');
        if (action.type === 'ensure_uploads_htaccess') {
          if (action.path !== UPLOADS_HTACCESS) throw new Error(`Caminho inesperado para o bloqueio de uploads: ${action.path}`);
          const current = (await sftp.exists(remotePath)) ? normalizeBuffer(await sftp.get(remotePath)).toString('utf8') : null;
          if (current !== null) {
            // Backup do .htaccess original: .monitor-data/backups/<plano>-<site>-arquivos/wp-content/uploads/.htaccess
            const local = path.join(BACKUP_DIR, `${plan.id}-${site.key}-arquivos`, ...action.path.split('/'));
            await fs.mkdir(path.dirname(local), { recursive: true });
            await fs.writeFile(local, current, 'utf8');
          }
          // replace: o .htaccess atual é o do kit (src/kit-dirs.mjs) e é trocado inteiro pelo padrão.
          const replace = current === null || (action.mode === 'replace' && isKitHtaccess(current));
          const content = replace ? UPLOADS_HTACCESS_CONTENT : `${current.replace(/\s*$/, '')}\n\n${UPLOADS_PHP_BLOCK}\n`;
          await sftp.put(Buffer.from(content, 'utf8'), remotePath);
          await trustWrittenFile(site, sftp, action.path, Buffer.from(content, 'utf8'));
          completed.push(action);
          const probe = await probeStatus(site);
          console.log(`Bloqueio de PHP em uploads ${current === null ? 'criado' : replace ? 'regravado no lugar do .htaccess do kit' : 'acrescentado ao .htaccess existente'}: ${site.name}/${action.path} — sonda agora: HTTP ${probe ?? 'sem resposta'}${probe === 403 ? ' (bloqueado)' : ' (ATENÇÃO: ainda não bloqueia; o servidor pode ignorar .htaccess)'}`);
          continue;
        }
        if (action.type === 'restore_theme_file' || action.type === 'restore_core_file') {
          // Restaura com a cópia oficial: do tema, pelo ZIP guardado na montagem do plano; do núcleo, pelo
          // core.svn.wordpress.org da versão instalada, aceita só se o MD5 bater com o checksum oficial.
          const isCore = action.type === 'restore_core_file';
          let content;
          let source;
          if (isCore) {
            if (!isCorePath(action.path) || !Array.isArray(action.md5s)) throw new Error(`Caminho inesperado para restore_core_file: ${action.path}`);
            content = await officialCoreFile(action.version, action.path, action.md5s);
            source = `WordPress ${action.version}`;
            if (!content) {
              // Falha ao baixar não interrompe as outras ações: o arquivo fica para a revisão manual.
              console.warn(`Cópia oficial de ${site.name}/${action.path} (WordPress ${action.version}) indisponível ou com MD5 diferente; nada alterado.`);
              plan.manualReview.push({ severity: 'critical', site: site.key, message: 'Arquivo do núcleo difere do oficial e a cópia oficial não pôde ser baixada; restaure manualmente', details: { path: action.path, versao: action.version } });
              continue;
            }
          } else {
            const prefix = `wp-content/themes/${action.theme}/`;
            if (!action.path.startsWith(prefix) || !isThemePhp(action.path)) throw new Error(`Caminho inesperado para restore_theme_file: ${action.path}`);
            const pkg = await officialThemePackage(action.theme, action.version, OFFICIAL_THEMES_DIR);
            content = pkg.files?.get(action.path.slice(prefix.length));
            source = `pacote oficial ${action.theme} ${action.version}`;
            if (!content) throw new Error(`Pacote oficial ${action.theme} ${action.version} indisponível para ${action.path} (${pkg.reason || 'arquivo fora do pacote'})`);
          }
          const current = (await sftp.exists(remotePath)) ? normalizeBuffer(await sftp.get(remotePath)) : null;
          if (current !== null && current.equals(content)) continue;
          const originalMode = current === null ? null : (await sftp.stat(remotePath)).mode & 0o777;
          // O original (infectado) não vai para o disco: só o registro (recordRemoved). Fica em memória para a
          // reversão abaixo, se a cópia oficial derrubar o site.
          if (current !== null) await recordRemoved(site, [{ path: action.path, acao: action.type, tamanho: current.length, sha256: sha256(current), motivo: action.reason }]);
          const checkUrl = `${site.url}/`;
          const before = await urlStatus(checkUrl);
          if (current !== null && isReadOnly(originalMode)) await sftp.chmod(remotePath, 0o644);
          await sftp.put(content, remotePath);
          const after = await urlStatus(checkUrl);
          if (before !== null && before < 500 && (after === null || after >= 500)) {
            if (current !== null) {
              await sftp.put(current, remotePath);
              await sftp.chmod(remotePath, originalMode);
            } else {
              await sftp.delete(remotePath, false);
            }
            const restored = await urlStatus(checkUrl);
            console.warn(`ATENÇÃO: a cópia oficial de ${site.name}/${action.path} derrubou o site (HTTP ${after ?? 'sem resposta'}); o arquivo anterior foi restaurado (HTTP ${restored ?? 'sem resposta'}).`);
            plan.manualReview.push({ severity: 'critical', site: site.key, message: `Cópia oficial do arquivo do ${isCore ? 'núcleo' : 'tema'} derrubou o site e foi revertida; confira manualmente`, details: { path: action.path, status: after } });
            continue;
          }
          if (current !== null && isReadOnly(originalMode)) await sftp.chmod(remotePath, originalMode);
          await trustWrittenFile(site, sftp, action.path, content);
          completed.push(action);
          console.log(`Restaurado do ${source}: ${site.name}/${action.path} — home HTTP ${after}`);
          continue;
        }
        if (action.type === 'make_root_htaccess_readonly') {
          if (action.path !== ROOT_HTACCESS || !await sftp.exists(remotePath)) continue;
          await sftp.chmod(remotePath, READ_ONLY_MODE);
          const { mode } = await sftp.stat(remotePath);
          if (!isReadOnly(mode)) throw new Error(`O servidor não aceitou deixar ${site.name}/${action.path} somente leitura (permissão ${formatMode(mode)})`);
          completed.push(action);
          console.log(`.htaccess da raiz agora somente leitura: ${site.name} (${formatMode(mode)})`);
          continue;
        }
        const FILE_STANDARD_PATHS = { restore_root_htaccess: ROOT_HTACCESS, ensure_wp_content_htaccess: WP_CONTENT_HTACCESS, ensure_wp_config_constants: WP_CONFIG };
        if (FILE_STANDARD_PATHS[action.type]) {
          if (action.path !== FILE_STANDARD_PATHS[action.type]) throw new Error(`Caminho inesperado para ${action.type}: ${action.path}`);
          const isRootHtaccess = action.type === 'restore_root_htaccess';
          const current = (await sftp.exists(remotePath)) ? normalizeBuffer(await sftp.get(remotePath)) : null;
          const originalMode = current === null ? null : (await sftp.stat(remotePath)).mode & 0o777;
          // O conteúdo é recalculado a partir do arquivo de agora, não do momento do plano. O wp-config.php é lido e
          // gravado em latin1, que preserva os bytes originais qualquer que seja a codificação do arquivo.
          let content;
          if (isRootHtaccess) {
            content = Buffer.from(expectedRootHtaccess(current === null ? null : current.toString('utf8'), site.url, site.htaccessHostBlocks), 'utf8');
            if (current !== null && current.equals(content) && isReadOnly(originalMode)) continue;
          } else if (action.type === 'ensure_wp_content_htaccess') {
            content = Buffer.from(WP_CONTENT_HTACCESS_CONTENT, 'utf8');
            if (current !== null && current.equals(content)) continue;
          } else {
            if (current === null) { console.warn(`wp-config.php não encontrado em ${site.name}; nada alterado.`); continue; }
            const fixed = fixWpConfig(current.toString('latin1'));
            if (!fixed) { console.warn(`wp-config.php de ${site.name} sem ponto seguro para inserir os parâmetros; nada alterado.`); continue; }
            if (!fixed.missing.length && !fixed.wrong.length) continue;
            content = Buffer.from(fixed.content, 'latin1');
          }
          if (current !== null) {
            const local = path.join(BACKUP_DIR, `${plan.id}-${site.key}-arquivos`, ...action.path.split('/'));
            await fs.mkdir(path.dirname(local), { recursive: true });
            await fs.writeFile(local, current);
          }
          // Se o site, que respondia, passa a dar erro 5xx ou não responder depois da gravação, o original volta na hora.
          // wp-content/.htaccess vale para a pasta wp-content, então a conferência é em wp-content/index.php (o
          // arquivo "silêncio é ouro" do WordPress); os demais, pela home.
          const checkUrl = action.type === 'ensure_wp_content_htaccess' ? `${site.url}/wp-content/index.php` : `${site.url}/`;
          const before = await urlStatus(checkUrl);
          // Um arquivo somente leitura não aceita gravação: a escrita é liberada só durante a troca.
          if (current !== null && isReadOnly(originalMode)) await sftp.chmod(remotePath, 0o644);
          await sftp.put(content, remotePath);
          const after = await urlStatus(checkUrl);
          if (before !== null && before < 500 && (after === null || after >= 500)) {
            if (current !== null) {
              await sftp.put(current, remotePath);
              await sftp.chmod(remotePath, originalMode);
            } else {
              await sftp.delete(remotePath, false);
            }
            const restored = await urlStatus(checkUrl);
            console.warn(`ATENÇÃO: ${site.name}/${action.path} no padrão derrubou o site (HTTP ${after ?? 'sem resposta'}); o arquivo anterior foi restaurado (HTTP ${restored ?? 'sem resposta'}).`);
            plan.manualReview.push({ severity: 'critical', site: site.key, message: `${action.path} no padrão derrubou o site e foi revertido; confira manualmente`, details: { path: action.path, status: after } });
            continue;
          }
          if (isRootHtaccess) {
            await sftp.chmod(remotePath, READ_ONLY_MODE);
          } else if (current !== null && isReadOnly(originalMode)) {
            await sftp.chmod(remotePath, originalMode);
          }
          await trustWrittenFile(site, sftp, action.path, content);
          completed.push(action);
          const done = {
            restore_root_htaccess: `.htaccess da raiz ${current === null ? 'criado' : 'regravado'} com o padrão e somente leitura`,
            ensure_wp_content_htaccess: `wp-content/.htaccess ${current === null ? 'criado' : 'regravado'} com o padrão`,
            ensure_wp_config_constants: 'Parâmetros obrigatórios aplicados no wp-config.php',
          }[action.type];
          console.log(`${done}: ${site.name} — ${checkUrl.endsWith('/') ? 'home' : 'wp-content/index.php'} HTTP ${after}`);
          continue;
        }
        if (action.type === 'delete_directory') {
          if (!REMOVABLE_DIRECTORY.test(action.path)) throw new Error(`Pasta fora de wp-content/plugins|themes recusada: ${action.path}`);
          if (await sftp.exists(remotePath) !== 'd') continue;
          await removeDirectory(sftp, site, action, remotePath);
          completed.push(action);
          continue;
        }
        if (action.type === 'delete_kit_directory') {
          // Conferido de novo na hora: pasta que nunca é apagada inteira é recusada, e o .htaccess do kit tem de
          // continuar lá (src/kit-dirs.mjs).
          if (isProtectedDir(action.path)) throw new Error(`Pasta protegida recusada: ${action.path}`);
          if (await sftp.exists(remotePath) !== 'd') continue;
          const htaccess = `${remotePath}/.htaccess`;
          if (await sftp.exists(htaccess) !== '-' || !isKitHtaccess(normalizeBuffer(await sftp.get(htaccess)).toString('latin1'))) {
            throw new Error(`O .htaccess do kit não está mais em ${action.path}; a pasta não foi apagada`);
          }
          await removeDirectory(sftp, site, action, remotePath);
          completed.push(action);
          continue;
        }
        if (action.type === 'delete_kit_htaccess') {
          // Um .htaccess do kit por pasta legítima. Cada um é conferido de novo (só sai se ainda for o do kit) e entra no
          // registro de removidos. Os que falharem fazem a ação falhar no fim, sem parar os outros.
          const errors = [];
          const removed = [];
          for (const rel of action.paths) {
            try {
              if (!isSafeRemoteRelativePath(rel) || !rel.endsWith('.htaccess') || MANAGED_HTACCESS.has(rel)) throw new Error('caminho recusado');
              const remote = `${site.remoteRoot}/${rel}`;
              if (await sftp.exists(remote) !== '-') continue;
              const body = normalizeBuffer(await sftp.get(remote));
              if (!isKitHtaccess(body.toString('latin1'))) continue;
              await sftp.delete(remote, false);
              removed.push({ path: rel, acao: action.type, tamanho: body.length, sha256: sha256(body), motivo: '.htaccess do kit' });
            } catch (error) {
              errors.push(`${rel}: ${error.message}`);
            }
          }
          await recordRemoved(site, removed);
          console.log(`.htaccess do kit removidos: ${site.name} — ${removed.length} de ${action.paths.length}`);
          if (errors.length) throw new Error(`${errors.length} .htaccess do kit não removido(s): ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? '…' : ''}`);
          completed.push(action);
          continue;
        }
        if (await sftp.exists(remotePath)) {
          // Sem cópia no computador (recordRemoved): só caminho, tamanho e SHA-256, calculados em memória.
          const body = normalizeBuffer(await sftp.get(remotePath));
          await sftp.delete(remotePath, false);
          await recordRemoved(site, [{ path: action.path, acao: action.type, tamanho: body.length, sha256: sha256(body), motivo: action.reason }]);
          completed.push(action);
          console.log(`Removido: ${site.name}/${action.path}`);
        }
      } catch (error) {
        failures.push({ action, error: error.message });
        console.error(`FALHA: ${action.site}/${action.path} (${action.type}): ${error.message}. A limpeza continua.`);
      }
    }
  } finally {
    await pool.close();
  }
}

async function executeDatabaseActions(actions, completed) {
  for (const site of sites) {
    const siteActions = actions.filter((action) => action.site === site.key);
    if (!siteActions.length) continue;
    const prefix = assertPrefix(site.db.prefix);
    const connection = await openDatabase(site);
    await connection.beginTransaction();
    try {
      for (const action of siteActions) {
        if (action.type === 'delete_users') {
          const ids = action.ids.map(Number).filter(Number.isInteger);
          if (!ids.length) throw new Error('Exclusão de usuários sem IDs recusada');
          if (action.allowlist) {
            // Reconfere no banco, dentro da transação: nenhum excluído é permitido e o destino do conteúdo é permitido.
            const allowedNow = new Set((site.allowedUsers || []).map((login) => login.toLowerCase()));
            const [rows] = await connection.query(`SELECT ID, user_login FROM \`${prefix}users\` WHERE ID IN (?) FOR UPDATE`, [[...ids, action.reassignTo]]);
            if (rows.some((row) => ids.includes(Number(row.ID)) && allowedNow.has(String(row.user_login).toLowerCase()))) {
              throw new Error('Exclusão recusada: um dos usuários está na lista de permitidos');
            }
            const target = rows.find((row) => Number(row.ID) === Number(action.reassignTo));
            if (!target || !allowedNow.has(String(target.user_login).toLowerCase())) throw new Error('Exclusão recusada: usuário de destino do conteúdo não é permitido ou não existe');
          } else {
            const trustedIds = new Set((baseline.sites?.[site.key]?.users || []).map((user) => Number(user.id)));
            if (ids.some((id) => trustedIds.has(id))) throw new Error('Tentativa de remover usuário da baseline recusada');
          }
          const [userRows] = await connection.query(`SELECT * FROM \`${prefix}users\` WHERE ID IN (?)`, [ids]);
          const [userMeta] = await connection.query(`SELECT * FROM \`${prefix}usermeta\` WHERE user_id IN (?)`, [ids]);
          await writeBackup(site, 'usuarios', { users: userRows, usermeta: userMeta, reassignTo: action.reassignTo || null });
          if (action.reassignTo) {
            // Usuário legítimo sobrando: o conteúdo dele fica no site, com o autor permitido.
            await connection.query(`UPDATE \`${prefix}posts\` SET post_author = ? WHERE post_author IN (?)`, [action.reassignTo, ids]);
            await connection.query(`UPDATE \`${prefix}comments\` SET user_id = ? WHERE user_id IN (?)`, [action.reassignTo, ids]);
          } else {
            // Usuário do invasor: o conteúdo dele é spam e sai junto.
            const [posts] = await connection.query(`SELECT ID FROM \`${prefix}posts\` WHERE post_author IN (?)`, [ids]);
            const postIds = posts.map((post) => Number(post.ID));
            if (postIds.length) {
              await connection.query(`DELETE FROM \`${prefix}term_relationships\` WHERE object_id IN (?)`, [postIds]);
              await connection.query(`DELETE FROM \`${prefix}postmeta\` WHERE post_id IN (?)`, [postIds]);
              await connection.query(`DELETE FROM \`${prefix}posts\` WHERE ID IN (?)`, [postIds]);
            }
            await connection.query(
              `DELETE cm FROM \`${prefix}commentmeta\` cm INNER JOIN \`${prefix}comments\` c ON c.comment_ID = cm.comment_id WHERE c.user_id IN (?)`,
              [ids],
            );
            await connection.query(`DELETE FROM \`${prefix}comments\` WHERE user_id IN (?)`, [ids]);
          }
          await connection.query(`DELETE FROM \`${prefix}usermeta\` WHERE user_id IN (?)`, [ids]);
          await connection.query(`DELETE FROM \`${prefix}users\` WHERE ID IN (?)`, [ids]);
        } else if (action.type === 'delete_application_passwords') {
          await connection.query(`DELETE FROM \`${prefix}usermeta\` WHERE meta_key = '_application_passwords'`);
        } else if (action.type === 'destroy_sessions') {
          await connection.query(`DELETE FROM \`${prefix}usermeta\` WHERE meta_key = 'session_tokens'`);
        } else if (action.type === 'disable_registration') {
          await connection.query(`UPDATE \`${prefix}options\` SET option_value = '0' WHERE option_name = 'users_can_register'`);
        } else if (action.type === 'delete_wpse_option') {
          await connection.query(`DELETE FROM \`${prefix}options\` WHERE option_name = 'wpse_user_id'`);
        } else if (action.type === 'restore_url') {
          await connection.query(`UPDATE \`${prefix}options\` SET option_value = ? WHERE option_name = ?`, [action.value, action.optionName]);
        } else if (action.type === 'remove_known_cron_hooks') {
          const [rows] = await connection.query(`SELECT option_value FROM \`${prefix}options\` WHERE option_name = 'cron' FOR UPDATE`);
          const parsedCron = unserialize(String(rows[0]?.option_value || 'a:0:{}'));
          for (const timestamp of Object.keys(parsedCron)) {
            if (timestamp === 'version' || !parsedCron[timestamp] || typeof parsedCron[timestamp] !== 'object') continue;
            for (const hook of action.hooks) delete parsedCron[timestamp][hook];
            if (Object.keys(parsedCron[timestamp]).length === 0) delete parsedCron[timestamp];
          }
          const cleanedCron = serialize(parsedCron);
          for (const hook of action.hooks) {
            if (cleanedCron.includes(hook)) throw new Error(`Falha ao remover hook ${hook}`);
          }
          await connection.query(`UPDATE \`${prefix}options\` SET option_value = ? WHERE option_name = 'cron'`, [cleanedCron]);
        } else if (action.type === 'delete_malicious_options') {
          const [rows] = await connection.query(`SELECT * FROM \`${prefix}options\` WHERE option_name IN (?)`, [action.names]);
          await writeBackup(site, 'opcoes', rows);
          await connection.query(`DELETE FROM \`${prefix}options\` WHERE option_name IN (?)`, [action.names]);
        } else if (action.type === 'remove_malicious_active_plugins') {
          const [rows] = await connection.query(`SELECT option_value FROM \`${prefix}options\` WHERE option_name = 'active_plugins' FOR UPDATE`);
          await writeBackup(site, 'plugins-ativos', rows);
          const current = Object.values(unserialize(String(rows[0]?.option_value || 'a:0:{}')));
          const removed = new Set(action.plugins || []);
          const kept = [...new Set(current.filter((file) => !removed.has(file) && !MALICIOUS_PLUGIN.test(String(file).split('/')[0])))];
          await connection.query(`UPDATE \`${prefix}options\` SET option_value = ? WHERE option_name = 'active_plugins'`, [serialize(kept)]);
        } else if (action.type === 'delete_malicious_snippets') {
          const [rows] = await connection.query(`SELECT * FROM \`${prefix}snippets\` WHERE id IN (?)`, [action.ids]);
          await writeBackup(site, 'snippets', rows);
          await connection.query(`DELETE FROM \`${prefix}snippets\` WHERE id IN (?)`, [action.ids]);
        } else if (action.type === 'delete_spam_content') {
          if (!site.spamContentSince) throw new Error('Exclusão de spam recusada: site sem data de corte');
          const [children] = await connection.query(`SELECT ID FROM \`${prefix}posts\` WHERE post_parent IN (?) AND post_type IN ('revision', 'attachment')`, [action.ids]);
          const ids = [...new Set([...action.ids, ...children.map((c) => Number(c.ID))])];
          const [posts] = await connection.query(`SELECT * FROM \`${prefix}posts\` WHERE ID IN (?)`, [ids]);
          const [postmeta] = await connection.query(`SELECT * FROM \`${prefix}postmeta\` WHERE post_id IN (?)`, [ids]);
          const [terms] = await connection.query(`SELECT * FROM \`${prefix}term_relationships\` WHERE object_id IN (?)`, [ids]);
          await writeBackup(site, 'spam', { posts, postmeta, term_relationships: terms });
          await connection.query(
            `DELETE cm FROM \`${prefix}commentmeta\` cm INNER JOIN \`${prefix}comments\` c ON c.comment_ID = cm.comment_id WHERE c.comment_post_ID IN (?)`,
            [ids],
          );
          await connection.query(`DELETE FROM \`${prefix}comments\` WHERE comment_post_ID IN (?)`, [ids]);
          await connection.query(`DELETE FROM \`${prefix}term_relationships\` WHERE object_id IN (?)`, [ids]);
          await connection.query(`DELETE FROM \`${prefix}postmeta\` WHERE post_id IN (?)`, [ids]);
          await connection.query(`DELETE FROM \`${prefix}posts\` WHERE ID IN (?)`, [ids]);
        } else if (action.type === 'remove_hidden_links') {
          await removeHiddenLinks(connection, prefix, site, action);
        } else if (action.type === 'delete_spam_revisions') {
          const ids = action.ids.map(Number).filter(Number.isInteger);
          const [revisions] = await connection.query(`SELECT * FROM \`${prefix}posts\` WHERE ID IN (?) AND post_type = 'revision' FOR UPDATE`, [ids]);
          if (revisions.length !== ids.length) throw new Error('Exclusão de revisões recusada: algum ID não é revisão');
          const [revisionMeta] = await connection.query(`SELECT * FROM \`${prefix}postmeta\` WHERE post_id IN (?)`, [ids]);
          await writeBackup(site, 'revisoes', { posts: revisions, postmeta: revisionMeta });
          await connection.query(`DELETE FROM \`${prefix}postmeta\` WHERE post_id IN (?)`, [ids]);
          await connection.query(`DELETE FROM \`${prefix}posts\` WHERE ID IN (?) AND post_type = 'revision'`, [ids]);
        } else if (action.type === 'remove_hidden_links_options') {
          const siteHost = new URL(site.url).hostname;
          const [rows] = await connection.query(`SELECT option_id, option_name, option_value FROM \`${prefix}options\` WHERE option_name IN (?) FOR UPDATE`, [action.names]);
          await writeBackup(site, 'opcoes-links-ocultos', rows);
          for (const row of rows) {
            const cleaned = cleanOptionValue(String(row.option_value || ''), siteHost);
            if (!cleaned.ok) throw new Error(`Opção ${row.option_name} não pôde ser limpa: ${cleaned.error}`);
            if (findHiddenBlocks(cleaned.value, siteHost).length) throw new Error(`Opção ${row.option_name}: ainda restam links ocultos depois da edição`);
            await connection.query(`UPDATE \`${prefix}options\` SET option_value = ? WHERE option_id = ?`, [cleaned.value, row.option_id]);
          }
        } else {
          throw new Error(`Ação desconhecida: ${action.type}`);
        }
        completed.push(action);
        console.log(`Banco ${site.name}: ${action.type}`);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      await connection.end();
    }
  }
}

// Passos 1 a 3 do SEO spam: backup do conteúdo original, remoção dos blocos ocultos (Elementor e
// post_content) e descarte do cache de elementos do Elementor, que é regenerado na próxima visita.
async function removeHiddenLinks(connection, prefix, site, action) {
  const siteHost = new URL(site.url).hostname;
  const ids = action.posts.map((p) => p.id);
  const [posts] = await connection.query(`SELECT ID, post_title, post_content FROM \`${prefix}posts\` WHERE ID IN (?) FOR UPDATE`, [ids]);
  const [meta] = await connection.query(
    `SELECT meta_id, post_id, meta_key, meta_value FROM \`${prefix}postmeta\` WHERE post_id IN (?) AND meta_key IN ('_elementor_data', '_elementor_element_cache') FOR UPDATE`,
    [ids],
  );
  await writeBackup(site, 'conteudo', { posts, postmeta: meta });
  for (const post of posts) {
    const data = meta.find((m) => m.post_id === post.ID && m.meta_key === '_elementor_data');
    if (data && scanElementorData(String(data.meta_value), siteHost).length) {
      const result = cleanElementorRaw(String(data.meta_value), siteHost);
      if (!result.ok) throw new Error(`Não foi possível limpar o Elementor do post ${post.ID}: ${result.error}`);
      await connection.query(`UPDATE \`${prefix}postmeta\` SET meta_value = ? WHERE meta_id = ?`, [result.json, data.meta_id]);
    }
    const content = stripHiddenBlocks(String(post.post_content || ''), siteHost);
    if (content.removed.length) await connection.query(`UPDATE \`${prefix}posts\` SET post_content = ? WHERE ID = ?`, [content.html, post.ID]);
  }
  await connection.query(`DELETE FROM \`${prefix}postmeta\` WHERE post_id IN (?) AND meta_key = '_elementor_element_cache'`, [ids]);
}

// Arquivos apagados do site (ou trocados pela cópia oficial) não são copiados para o computador: o conteúdo é malware e
// o antivírus da máquina acusa e põe em quarentena (pedido do responsável em 10/12/2026). Fica só o registro em
// .monitor-data/backups/<plano>-<site>-removidos.json: caminho, tamanho, SHA-256 (calculado em memória) e o motivo.
async function recordRemoved(site, entries) {
  if (!entries.length) return;
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `${plan.id}-${site.key}-removidos.json`);
  const current = JSON.parse(await fs.readFile(file, 'utf8').catch(() => '[]'));
  const at = new Date().toISOString();
  current.push(...entries.map((entry) => ({ ...entry, em: at })));
  await writeFileAtomic(file, `${JSON.stringify(current, null, 1)}\n`);
}

// Declaração de função (içada): o fluxo principal roda em top-level await, antes desta linha. Como `const` dava
// "Cannot access 'sha256' before initialization" na limpeza de 14/12/2026 (rezendenetto).
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function writeBackup(site, kind, data) {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `${plan.id}-${site.key}-${kind}.json`);
  await fs.writeFile(file, `${JSON.stringify(data, null, 1)}\n`, 'utf8');
  console.log(`Backup salvo: ${path.relative(ROOT_DIR, file)}`);
}

// Tira os blocos ocultos de uma opção do banco. Texto simples: direto. Serializado (PHP): edita as strings por dentro
// e serializa de novo, só se a ida e volta sem mudanças reproduzir o texto original (senão recusa, para não corromper).
function cleanOptionValue(raw, siteHost) {
  if (!/^(?:a|O|s|i|d|b|N):/.test(raw) || raw === 'N;') {
    const result = stripHiddenBlocks(raw, siteHost);
    return { ok: true, value: result.html, removed: result.removed.flatMap((block) => block.hosts) };
  }
  let parsed;
  try { parsed = unserialize(raw); } catch (error) { return { ok: false, error: `serializado não pôde ser lido (${error.message})` }; }
  try {
    if (serialize(parsed) !== raw) return { ok: false, error: 'serializado não volta idêntico ao ser regravado' };
  } catch (error) {
    return { ok: false, error: `serializado não pôde ser regravado (${error.message})` };
  }
  const removed = [];
  const walk = (value) => {
    if (typeof value === 'string') {
      const result = stripHiddenBlocks(value, siteHost);
      removed.push(...result.removed.flatMap((block) => block.hosts));
      return result.html;
    }
    if (value && typeof value === 'object') for (const key of Object.keys(value)) value[key] = walk(value[key]);
    return value;
  };
  const value = serialize(walk(parsed));
  try { unserialize(value); } catch { return { ok: false, error: 'resultado serializado inválido' }; }
  return { ok: true, value, removed };
}

// Arquivo gravado pela própria limpeza: o hash, o tamanho e a data dele entram no state.json e na baseline, para a
// próxima varredura não acusar "Arquivo monitorado foi alterado" por uma mudança que a limpeza fez.
async function trustWrittenFile(site, sftp, relativePath, content) {
  const stat = await sftp.stat(`${site.remoteRoot}/${relativePath}`);
  const entry = { hash: crypto.createHash('sha256').update(content).digest('hex'), size: stat.size, mtime: stat.modifyTime };
  for (const file of [STATE_FILE, BASELINE_FILE]) {
    const data = await readJson(file, null);
    if (!data?.sites?.[site.key]?.files) continue;
    data.sites[site.key].files[relativePath] = entry;
    await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`);
  }
  if (baseline.sites?.[site.key]?.files) baseline.sites[site.key].files[relativePath] = entry;
}

// Status HTTP de uma URL do site (null = sem resposta).
async function urlStatus(url) {
  try {
    const response = await fetch(`${url}?nocache=${Date.now()}`, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
    return response.status;
  } catch {
    return null;
  }
}

// Status HTTP da sonda de PHP em uploads (null = sem resposta: não conclui nada).
async function probeStatus(site) {
  try {
    const response = await fetch(`${site.url}/${UPLOADS_PROBE}?nocache=${Date.now()}`, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    return response.status;
  } catch {
    return null;
  }
}

// Home pedida agora como navegador e como Googlebot (algumas injeções só aparecem para o buscador).
async function checkHomeSpam(site) {
  const host = new URL(site.url).hostname;
  const found = { hosts: [], agents: [] };
  for (const [label, agent] of HOME_AGENTS) {
    try {
      const response = await fetch(`${site.url}/?nocache=${Date.now()}`, { headers: { 'user-agent': agent }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
      const hosts = findHiddenBlocks(await response.text(), host).flatMap((block) => block.hosts);
      if (hosts.length) { found.hosts.push(...hosts); found.agents.push(label); }
    } catch {
      // Home fora do ar não é "spam": o monitor já alerta indisponibilidade.
    }
  }
  return found;
}

// Depois da execução: a home dos sites que tinham links ocultos é conferida de novo (entra no relatório).
async function verifyHomes(entries) {
  const results = [];
  for (const entry of entries || []) {
    const site = sites.find((candidate) => candidate.key === entry.site);
    if (!site) continue;
    const host = new URL(site.url).hostname;
    for (const [label, agent] of HOME_AGENTS) {
      try {
        const response = await fetch(`${site.url}/?nocache=${Date.now()}`, { headers: { 'user-agent': agent }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
        const remaining = findHiddenBlocks(await response.text(), host).flatMap((block) => block.hosts);
        results.push({ site: site.key, postId: null, title: 'Página inicial', agent: label, status: response.status, remaining });
      } catch (error) {
        results.push({ site: site.key, postId: null, title: 'Página inicial', agent: label, error: error.message });
      }
    }
  }
  for (const r of results) {
    console.log(`Verificação ${r.site} "${r.title}" (${r.agent}): ${r.error ? `falhou (${r.error})` : r.remaining.length ? `AINDA HÁ ${r.remaining.length} link(s) oculto(s)` : `HTTP ${r.status}, nenhum link oculto`}`);
  }
  return results;
}

// Passo 5: confere o HTML publicado das páginas limpas (como navegador e como Googlebot).
async function verifyPublishedPages(actions) {
  const results = [];
  for (const action of actions.filter((a) => a.type === 'remove_hidden_links')) {
    const site = sites.find((s) => s.key === action.site);
    const host = new URL(site.url).hostname;
    for (const post of action.posts) {
      for (const agent of ['WordPress-External-Security-Monitor/1.0', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)']) {
        try {
          const query = post.postType === 'page' ? 'page_id' : 'p';
          const response = await fetch(`${site.url}/?${query}=${post.id}&nocache=${Date.now()}`, { headers: { 'user-agent': agent }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
          const remaining = findHiddenBlocks(await response.text(), host);
          results.push({ site: site.key, postId: post.id, title: post.title, agent: agent.includes('Googlebot') ? 'Googlebot' : 'navegador', status: response.status, remaining: remaining.flatMap((b) => b.hosts) });
        } catch (error) {
          results.push({ site: site.key, postId: post.id, title: post.title, error: error.message });
        }
      }
    }
  }
  for (const r of results) {
    console.log(`Verificação ${r.site} "${r.title}" (${r.agent || '-'}): ${r.error ? `falhou (${r.error})` : r.remaining.length ? `AINDA HÁ ${r.remaining.length} link(s) oculto(s): ${[...new Set(r.remaining)].join(', ')}` : `HTTP ${r.status}, nenhum link oculto`}`);
  }
  return results;
}

function printPlan(value) {
  console.log(`\nPlano ${value.id} — ${value.scope ? `só o site ${value.scope.join(', ')}` : 'todos os sites'}`);
  for (const action of value.fileActions) {
    if (action.type === 'ensure_uploads_htaccess') console.log(`  [ARQUIVO] ${action.mode === 'create' ? 'criar' : action.mode === 'replace' ? 'regravar' : 'complementar'} ${action.site}/${action.path} — ${action.reason}`);
    else if (action.type === 'restore_root_htaccess') console.log(`  [ARQUIVO] ${action.mode === 'create' ? 'criar' : 'regravar'} ${action.site}/${action.path} — ${action.reason}`);
    else if (action.type === 'ensure_wp_content_htaccess') console.log(`  [ARQUIVO] ${action.mode === 'create' ? 'criar' : 'regravar'} ${action.site}/${action.path} — ${action.reason}`);
    else if (action.type === 'ensure_wp_config_constants') console.log(`  [ARQUIVO] ajustar ${action.site}/${action.path} — ${action.reason}`);
    else if (action.type === 'make_root_htaccess_readonly') console.log(`  [PERMISSÃO] ${action.site}/${action.path} — ${action.reason}`);
    else if (action.type === 'restore_theme_file' || action.type === 'restore_core_file') console.log(`  [ARQUIVO] restaurar ${action.site}/${action.path} — ${action.reason}`);
    else if (action.type === 'delete_kit_htaccess') console.log(`  [ARQUIVO] excluir ${action.paths.length} .htaccess do kit em ${action.site} — ${action.paths.slice(0, 5).join(', ')}${action.paths.length > 5 ? ', …' : ''}`);
    else console.log(`  [${action.type === 'delete_directory' || action.type === 'delete_kit_directory' ? 'PASTA' : 'ARQUIVO'}] excluir ${action.site}/${action.path} — ${action.reason}`);
  }
  for (const action of value.databaseActions) console.log(`  [BANCO] ${action.site}: ${action.type} — ${action.reason}`);
  for (const home of value.verifyHome || []) {
    console.log(`  [HOME] ${home.site}: ${home.links} link(s) oculto(s) na home agora (${home.visto_como.join(' e ')}); conferida de novo após a execução`);
  }
  if (value.manualReview.length) {
    console.log(`\nRevisão manual (${value.manualReview.length}):`);
    for (const item of value.manualReview.slice(0, 20)) console.log(`  [${String(item.severity).toUpperCase()}] ${item.site}: ${item.message}${item.details?.path ? ` — ${item.details.path}` : ''}`);
  }
}

function uniqueActions(actions) {
  const seen = new Set();
  return actions.filter((action) => {
    // Ação de arquivo (inclusive restore_theme_file/restore_core_file) é única por caminho: sem ele na chave, várias
    // restaurações do mesmo site virariam uma só.
    const key = action.path
      ? `${action.type}|${action.site}|${action.path}`
      : action.type === 'delete_users'
        ? `${action.type}|${action.site}|${[...action.ids].sort((a, b) => a - b).join(',')}`
        : `${action.type}|${action.site}|${action.optionName || ''}|${(action.hooks || []).join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Pasta apagada sem cópia no computador (recordRemoved): só a lista dos arquivos com o tamanho de cada um. O conteúdo
// é malware e o antivírus da máquina acusaria e poria em quarentena (pedido do responsável em 10/12/2026).
async function removeDirectory(sftp, site, action, remotePath) {
  const files = await listRemoteFiles(sftp, remotePath);
  await sftp.rmdir(remotePath, true);
  await recordRemoved(site, [{
    path: action.path, acao: action.type, motivo: action.reason, pasta: true, arquivos: files.length,
    tamanho: files.reduce((sum, file) => sum + file.size, 0), lista: files.map((file) => `${file.rel} (${file.size} B)`),
  }]);
  console.log(`Pasta removida: ${site.name}/${action.path} (${files.length} arquivo(s), registrados em ${plan.id}-${site.key}-removidos.json)`);
}

// Arquivos de uma pasta remota, recursivo: caminho relativo (com "/") e tamanho.
async function listRemoteFiles(sftp, dir, prefix = '') {
  const files = [];
  for (const entry of await sftp.list(dir)) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.type === 'd') files.push(...await listRemoteFiles(sftp, `${dir}/${entry.name}`, rel));
    else if (entry.type === '-') files.push({ rel, size: entry.size });
  }
  return files;
}

function isSafeRemoteRelativePath(value) {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.includes('..') && !value.includes('\\');
}

// O SFTP às vezes devolve o arquivo em pedaços (array de Buffers).
function normalizeBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (Array.isArray(value)) return Buffer.concat(value.map((part) => normalizeBuffer(part)));
  if (typeof value === 'string') return Buffer.from(value);
  throw new TypeError(`Resposta SFTP inesperada: ${Object.prototype.toString.call(value)}`);
}

function assertPrefix(value) {
  if (!/^[A-Za-z0-9_]+$/.test(value)) throw new Error(`Prefixo de banco inválido: ${value}`);
  return value;
}

function openDatabase(site) {
  return mysql.createConnection({
    host: site.db.host, port: site.db.port, database: site.db.database,
    user: site.db.user, password: site.db.password, connectTimeout: 10000,
    ssl: site.db.ssl ? {} : undefined,
  });
}

function safeHostname(value) {
  try { return new URL(value).hostname; } catch { return ''; }
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (arguments.length > 1 && error.code === 'ENOENT') return fallback;
    throw error;
  }
}

// Linha corrompida (ex.: gravações simultâneas no volume do Docker no Windows deixaram pedaços como `…7f9e696f"}}`)
// não interrompe a limpeza: vira um evento "info" no mesmo lugar, como no painel (server/data.mjs), para as posições
// usadas por lastCleanupFinder continuarem iguais nas duas pontas.
async function readJsonLines(file) {
  try {
    let invalid = 0;
    const events = (await fs.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch {
        invalid += 1;
        return { severity: 'info', site: 'monitor', message: 'Linha inválida em alerts.jsonl', details: {} };
      }
    });
    if (invalid) console.warn(`Aviso: ${invalid} linha(s) inválida(s) em ${path.basename(file)} ignorada(s).`);
    return events;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}


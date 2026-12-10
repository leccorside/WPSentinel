// Exclusão manual, pelo painel, de um arquivo ou pasta apontado por um item de revisão manual do plano.
// Mesmas garantias da limpeza automática: caminho relativo e seguro, registro no relatório diário e no alerts.jsonl.
// Sem cópia no computador (o conteúdo é malware e o antivírus acusaria; pedido do responsável em 10/12/2026): fica só
// o registro em .monitor-data/backups/<id>-<site>-removidos.json, com caminho, tamanho e SHA-256 (calculado em memória).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import SftpClient from 'ssh2-sftp-client';
import { connectSftpWithRetry } from '../src/config.mjs';
import { appendSection, bullet, dateBR, timeBR } from '../src/report.mjs';
import { appendAlertEvents } from '../src/alert-log.mjs';

// Pastas só dentro de plugins/themes (ex.: um plugin legítimo usado pelo invasor); arquivos em qualquer lugar
// abaixo da raiz do WordPress, exceto o wp-config.php, que derrubaria o site.
const REMOVABLE_DIRECTORY = /^wp-content\/(?:plugins|themes)\/[^/]+$/;
const PROTECTED_FILES = new Set(['wp-config.php', 'index.php', 'wp-load.php', 'wp-settings.php', 'wp-blog-header.php']);

export function isDeletablePath(rel) {
  return typeof rel === 'string' && rel.length > 0 && !rel.startsWith('/') && !rel.includes('..')
    && !rel.includes('\\') && !PROTECTED_FILES.has(rel);
}

// Código que o operador digita para confirmar (mesma ideia do LIMPAR-<ID> da limpeza).
export const confirmationFor = (key) => `EXCLUIR-${String(key).slice(0, 6).toUpperCase()}`;
// Código do "Excluir todos": vale para o plano atual inteiro.
export const batchConfirmationFor = (planId) => `EXCLUIR-TODOS-${String(planId).slice(0, 6).toUpperCase()}`;

// Conexão SFTP para várias exclusões seguidas no mesmo site ("Excluir todos" no painel).
export async function openSftp(site) {
  const client = new SftpClient(`manual-delete-${site.key}-${Date.now()}`);
  await connectSftpWithRetry(client, site.sftp, { readyTimeout: 20000, maxAttempts: 2 });
  return client;
}

// sftp: conexão já aberta (openSftp), que fica aberta no fim; sem ela, uma conexão é aberta e fechada só para esta exclusão.
export async function deleteReviewedPath({ site, rel, dataDir, reportsDir, reason, sftp = null }) {
  if (!isDeletablePath(rel)) throw Object.assign(new Error(`Caminho recusado: ${rel}`), { status: 400 });
  const id = crypto.createHash('sha256').update(`${site.key}:${rel}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 10).toUpperCase();
  const remote = `${site.remoteRoot}/${rel}`.replace(/\/+/g, '/');
  const client = sftp || await openSftp(site);
  let result;
  let entry;
  try {
    const type = await client.exists(remote);
    if (!type) throw Object.assign(new Error(`Não existe mais no servidor: ${rel}`), { status: 404 });
    if (type === 'd') {
      if (!REMOVABLE_DIRECTORY.test(rel)) throw Object.assign(new Error(`Só pastas de wp-content/plugins ou themes podem ser apagadas pelo painel: ${rel}`), { status: 400 });
      const files = await listRemoteFiles(client, remote);
      await client.rmdir(remote, true);
      result = { kind: 'pasta', files: files.length };
      entry = { path: rel, pasta: true, arquivos: files.length, tamanho: files.reduce((sum, f) => sum + f.size, 0), lista: files.map((f) => `${f.rel} (${f.size} B)`) };
    } else if (type === '-') {
      const raw = await client.get(remote);
      const body = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      await client.delete(remote, false);
      result = { kind: 'arquivo', files: 1 };
      entry = { path: rel, tamanho: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
    } else {
      throw Object.assign(new Error(`Tipo não suportado (${type}): ${rel}`), { status: 400 });
    }
  } finally {
    if (!sftp) await client.end().catch(() => {});
  }

  const recordFile = path.join(dataDir, 'backups', `${id}-${site.key}-removidos.json`);
  await fs.mkdir(path.dirname(recordFile), { recursive: true });
  await fs.writeFile(recordFile, `${JSON.stringify([{ ...entry, acao: 'manual_delete', motivo: reason, em: new Date().toISOString() }], null, 1)}\n`, 'utf8');
  const registro = path.relative(path.dirname(dataDir), recordFile).replace(/\\/g, '/');
  const event = {
    timestamp: new Date().toISOString(), severity: 'info', site: site.key, message: 'manual_delete',
    details: { path: rel, tipo: result.kind, arquivos: result.files, registro, motivo: reason },
  };
  await appendAlertEvents(path.join(dataDir, 'alerts.jsonl'), event);
  try {
    const now = new Date();
    await appendSection(reportsDir, {
      title: `EXCLUSÃO MANUAL PELO PAINEL — ${dateBR(now)}, ${timeBR(now)} (horário de Brasília)`,
      summary: [`Site: ${site.name} (${new URL(site.url).hostname})`, '', `RESULTADO: ${result.kind.toUpperCase()} REMOVIDO(A) — ${rel}`],
      lines: [
        ...bullet(`Item de revisão manual: ${reason || '-'}`),
        ...bullet(`${result.files} arquivo(s) removido(s), sem cópia no computador; registro em ${registro}.`),
      ],
    }, now);
  } catch (error) {
    console.warn(`Relatório da exclusão manual não gravado: ${error.message}`);
  }
  return { ...result, path: rel, registro, id };
}

async function listRemoteFiles(client, dir, prefix = '') {
  const files = [];
  for (const item of await client.list(dir)) {
    const rel = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.type === 'd') files.push(...await listRemoteFiles(client, `${dir}/${item.name}`, rel));
    else if (item.type === '-') files.push({ rel, size: item.size });
  }
  return files;
}

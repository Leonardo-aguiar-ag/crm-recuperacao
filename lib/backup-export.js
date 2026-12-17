// Exportacao do backup do CRM para o agente salvar no Google Drive privado
// do dono. Remove qualquer campo que pareca segredo antes de sair do
// servidor; dados pessoais do CRM (leads/clientes) sao o proprio backup e
// so saem com autenticacao de dono/segredo de servidor.
const SECRET_KEY = /(senha|password|token|secret|api[_-]?key|private[_-]?key|refresh|credential)/i;

function sanitizeBackup(value) {
  if (Array.isArray(value)) return value.map(sanitizeBackup);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !SECRET_KEY.test(k))
        .map(([k, v]) => [k, sanitizeBackup(v)]),
    );
  }
  return value;
}

function backupExportPayload(backup, now = new Date()) {
  const clean = sanitizeBackup(backup || {});
  return {
    fileName: 'crm-backup.json',
    exportedAt: now.toISOString(),
    backup: clean,
  };
}

export { sanitizeBackup, backupExportPayload };

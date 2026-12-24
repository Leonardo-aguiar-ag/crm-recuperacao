/* Idempotencia na criacao de lead (24/12/2026).
   Bug: salvarNovoLead usava collection.add() (id aleatorio) sem trava de
   envio em andamento — clique duplo/replay gerava 2 cards identicos
   (caso Mariana, total 52->54). Correcao: cada abertura do formulario
   ganha uma chave unica; o documento nasce com id deterministico
   derivado da chave (set no mesmo doc em replay) e a trava impede
   segundo envio com a mesma chave, em andamento ou ja concluido.
   Cadastro legitimo novo (nova abertura = nova chave, inclusive mesmo
   telefone confirmado no aviso de duplicado) continua criando outro. */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.crmIdempotenciaLead = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  function novaChave() {
    try {
      if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    } catch (e) { /* segue no fallback */ }
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
  }
  function docIdDaChave(chave) {
    return 'lead_' + String(chave || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  }
  function criarTrava() {
    var emAndamento = null;
    var concluidas = {};
    return {
      iniciar: function (chave) {
        if (!chave) return { ok: false, motivo: 'sem-chave' };
        if (concluidas[chave]) return { ok: false, motivo: 'ja-salvo', id: concluidas[chave] };
        if (emAndamento) return { ok: false, motivo: 'em-andamento' };
        emAndamento = chave;
        return { ok: true };
      },
      concluir: function (chave, id) {
        if (chave && id) concluidas[chave] = id;
        if (emAndamento === chave) emAndamento = null;
      },
      falhar: function (chave) {
        if (emAndamento === chave) emAndamento = null;
      }
    };
  }
  return { novaChave: novaChave, docIdDaChave: docIdDaChave, criarTrava: criarTrava };
});

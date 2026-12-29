// Sinal por arte + carimbos de etapa + LGPD autosave (28/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { arteDeUtmContent, arteCodigoEmTexto, carimbosTransicao } from '../lib/origem.js';
import { extrairMensagens, montarLeadNovo, camposAtualizacao } from '../lib/meta-whatsapp-webhook.js';
import { buildLeadDocument, buildUpdateFields } from '../lib/site-lead.js';
import { montarUpsertLead } from '../lib/painel-sync.js';

const AGORA = '2026-12-28T22:00:00.000Z';

test('arte: codigo extraido do texto, utm_content validado sem PII', () => {
  assert.equal(arteCodigoEmTexto('anuncio SM1-15 mei'), 'sm1-15');
  assert.equal(arteCodigoEmTexto('sem arte aqui'), '');
  assert.deepEqual(arteDeUtmContent('amp1-3'),
    { arteCodigo: 'amp1-3', arteId: '', arteNome: '', arteEvidencia: 'utm_content' });
  assert.equal(arteDeUtmContent('120248468615120292').arteId, '120248468615120292');
  // Cara de e-mail/telefone/CPF nao vira arte.
  assert.equal(arteDeUtmContent('maria@teste.com').arteEvidencia, '');
  assert.equal(arteDeUtmContent('11999990000').arteEvidencia, '');
  assert.equal(arteDeUtmContent('52998224725').arteEvidencia, '');
  assert.equal(arteDeUtmContent('').arteCodigo, '');
});

test('webhook referral sm1-15 preenche arte no lead novo e no existente sem sobrescrever', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '999', display_phone_number: '5511934152666' },
      contacts: [{ profile: { name: 'Maria' }, wa_id: '5511987654321' }],
      messages: [{
        from: '5511987654321', id: 'wamid.arte1', timestamp: '1766700000', type: 'text',
        text: { body: 'Quero simular' },
        referral: {
          source_url: 'https://fb.me/abc?x=1', source_id: '120248468615120292',
          source_type: 'ad', headline: 'MEI/CNPJ: Smart Up', body: '75% OFF',
          ctwa_clid: 'clid',
        },
      }],
    } }] }],
  };
  const [msg] = extrairMensagens(payload);
  assert.equal(msg.arte.arteCodigo, 'sm1-15');
  assert.equal(msg.arte.arteId, '120248468615120292');
  assert.equal(msg.arte.arteNome, 'MEI/CNPJ: Smart Up');
  assert.equal(msg.arte.arteEvidencia, 'meta-referral');
  assert.equal(msg.referral.sourceUrl, 'https://fb.me/abc');
  assert.equal(msg.referral.body, '75% OFF');
  const lead = montarLeadNovo(msg, { ownerUid: 'u', organizationId: 'u', iso: AGORA });
  assert.equal(lead.arteCodigo, 'sm1-15');
  assert.equal(lead.campanha, 'SM1');
  const campos = camposAtualizacao({ historico: [] }, msg, AGORA);
  assert.equal(campos.arteCodigo, 'sm1-15');
  const jaTem = camposAtualizacao({ historico: [], arteCodigo: 'sm1-9' }, msg, AGORA);
  assert.equal('arteCodigo' in jaTem, false);
});

const payloadSite = {
  nome: 'Maria Teste', whatsapp: '(11) 99999-0000', email: 'maria@teste.com',
  cpf: '529.982.247-25', cidade: 'Guarulhos/SP', tipo: 'Empresarial',
  consentimento_lgpd: 'sim', request_id: 'req-arte-1234',
};

test('site utm_content grava arte e deriva campanha; update vazio nao apaga', () => {
  const r = buildLeadDocument({ ...payloadSite, utm_content: 'amp1-3' },
    { ownerUid: 'u', now: new Date(AGORA) });
  assert.equal(r.doc.arteCodigo, 'amp1-3');
  assert.equal(r.doc.arteEvidencia, 'utm_content');
  assert.equal(r.doc.campanha, 'AMP1');
  assert.equal(r.doc.codigoOrigem, 'AMP1');
  const semArte = buildLeadDocument({ ...payloadSite, utm_content: '' },
    { ownerUid: 'u', now: new Date(AGORA) });
  const campos = buildUpdateFields(semArte.doc, semArte.iso);
  assert.equal('arteCodigo' in campos, false);
  assert.equal('campanha' in campos, false);
});

test('site quiz completo com cidade+idades carimba triagem; incompleto nao', () => {
  const completo = buildLeadDocument(
    { ...payloadSite, vidas_idades: '35, 32', para_quem: 'Família' },
    { ownerUid: 'u', now: new Date(AGORA) });
  assert.equal(completo.doc.triagemCompletaEm, AGORA);
  const semIdades = buildLeadDocument(payloadSite, { ownerUid: 'u', now: new Date(AGORA) });
  assert.equal(semIdades.doc.triagemCompletaEm, undefined);
});

test('carimbos: uma vez so, so na transicao que completa a etapa', () => {
  const antes = { status: 'Em Atendimento', cidade: 'SP' };
  const depois = { ...antes, idades: '35', paraQuem: 'Família', status: 'Em Negociação' };
  assert.deepEqual(carimbosTransicao(antes, depois, AGORA),
    { triagemCompletaEm: AGORA, propostaEnviadaEm: AGORA });
  // Ja carimbado / ja estava na etapa: nada novo (sem data retroativa).
  assert.deepEqual(carimbosTransicao(
    { ...depois, triagemCompletaEm: '2026-12-01T00:00:00Z', propostaEnviadaEm: '2026-12-02T00:00:00Z' },
    depois, AGORA), {});
  assert.deepEqual(carimbosTransicao(depois, depois, AGORA), {});
  // Venda carimba vendaEm (e proposta se ainda nao tinha).
  assert.deepEqual(carimbosTransicao(antes, { ...antes, status: 'Convertido' }, AGORA),
    { propostaEnviadaEm: AGORA, vendaEm: AGORA });
  // Documentos: checklist completo na transicao.
  const checklist = { rg_cnh: { status: 'recebido' }, cpf: { status: 'recebido' },
    endereco: { status: 'pendente' } };
  assert.deepEqual(carimbosTransicao(
    { status: 'Em Negociação', documentosChecklist: checklist },
    { status: 'Em Negociação', documentosChecklist: { ...checklist, endereco: { status: 'recebido' } } },
    AGORA), { documentosRecebidosEm: AGORA });
});

test('painel: proposalSent e status de venda carimbam uma vez', () => {
  const evento = { type: 'label_status', phone: '5511987654321', name: '', labels: [],
    campaign: '', status: 'Em Negociação', proposalSent: true, ts: new Date(AGORA) };
  const up = montarUpsertLead({ status: 'Em Atendimento', historico: [] }, evento, 'u', new Date(AGORA));
  assert.equal(up.campos.propostaEnviadaEm, AGORA);
  const deNovo = montarUpsertLead(
    { status: 'Em Negociação', historico: [], propostaEnviadaEm: '2026-12-01T00:00:00Z' },
    evento, 'u', new Date(AGORA));
  assert.equal('propostaEnviadaEm' in deNovo.campos, false);
});

function carregarOperacao() {
  const src = fs.readFileSync(new URL('../modules/crm-operacao.js', import.meta.url), 'utf8');
  const sandbox = { console, setInterval: () => 0, module: { exports: {} } };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox);
  return sandbox.module.exports;
}

test('custoPorCodigo conta AMP1 e carimbo; legado vira estimado', () => {
  const op = carregarOperacao();
  const leads = [
    { codigoOrigem: 'AMP1', arteCodigo: 'amp1-3', triagemCompletaEm: AGORA,
      propostaEnviadaEm: AGORA, status: 'Em Negociação' },
    { arteCodigo: 'amp1-3', cidade: 'SP', idades: '35', status: 'Convertido' },
    { codigo: 'SM1', status: 'Novo' },
  ];
  const porCodigo = op.custoPorCodigo(leads, op.parseGastoCsv('AMP1 90\nsm1-15;120'));
  const amp1 = porCodigo.find(r => r.codigo === 'AMP1');
  assert.equal(amp1.leads, 2);
  assert.equal(amp1.triagens, 2);
  assert.equal(amp1.triagensEstimadas, 1);
  assert.equal(amp1.propostas, 2);
  assert.equal(amp1.vendas, 1);
  assert.equal(amp1.vendasEstimadas, 1);
  assert.equal(amp1.gasto, 90);
  assert.equal(amp1.custoTriagem, 45);
  const porArte = op.custoPorArte(leads, { 'amp1-3': 60 });
  const arte = porArte.find(r => r.arte === 'amp1-3');
  assert.equal(arte.leads, 2);
  assert.equal(arte.custoProposta, 30);
  assert.equal(op.parseGastoCsv('sm1-15;120')['sm1-15'], 120);
  assert.equal(op.codigoLead({ arteCodigo: 'amp1-3' }), 'AMP1');
});

test('funil: planoMassa mover carimba proposta/venda uma vez', () => {
  const modulo = fs.readFileSync(new URL('../modules/crm-360-funil-ficha.js', import.meta.url), 'utf8');
  const window = { localStorage: { getItem: () => null, setItem: () => {} } };
  const document = {
    body: { classList: { contains: () => false, toggle: () => {} } },
    getElementById: () => null, querySelector: () => null,
    querySelectorAll: () => [], addEventListener: () => {}, readyState: 'complete',
  };
  vm.runInNewContext(modulo, { window, document, setInterval: () => 0, setTimeout });
  const f = window.crm360Funil;
  const plano = f.planoMassa(
    [{ id: '1', status: 'Em Atendimento' }, { id: '2', status: 'Em Negociação', propostaEnviadaEm: 'x' }],
    { tipo: 'mover', coluna: 'Convertido' }, { agora: AGORA, por: 'u' });
  assert.equal(plano[0].depois.propostaEnviadaEm, AGORA);
  assert.equal(plano[0].depois.vendaEm, AGORA);
  assert.equal(plano[1].depois.vendaEm, AGORA);
  assert.equal('propostaEnviadaEm' in plano[1].depois, false);
});

test('LGPD autosave: sem CPF/CNPJ e purga maior que 24h na abertura', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /_AUTOSAVE_CAMPOS_DOCUMENTO=\['cCpfTitular','cCnpjTitular','depCpf'\]/);
  assert.match(html, /dependentes:_autosaveSemDocumento\(dependentesTemp\)/);
  assert.match(html, /_purgarRascunhoVencido\(\);/);
  // Executa os helpers reais extraidos do index com localStorage falso.
  const inicio = html.indexOf('const _AUTOSAVE_CAMPOS_DOCUMENTO');
  const fim = html.indexOf('_purgarRascunhoVencido();', inicio);
  const trecho = html.slice(inicio, fim);
  const guardado = new Map();
  const sandbox = {
    AUTOSAVE_KEY: 'rascunhoFichaCliente',
    localStorage: {
      getItem: k => guardado.get(k) ?? null,
      setItem: (k, v) => guardado.set(k, v),
      removeItem: k => guardado.delete(k),
    },
  };
  vm.runInNewContext(trecho + '\nthis._sem = _autosaveSemDocumento; this._purgar = _purgarRascunhoVencido;', sandbox);
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandbox._sem([{ nome: 'Ana', cpf: '123', cnpj: '456', idade: 30 }]))),
    [{ nome: 'Ana', idade: 30 }]);
  guardado.set('rascunhoFichaCliente', JSON.stringify({ ts: Date.now() - 25 * 3600 * 1000, campos: {} }));
  sandbox._purgar();
  assert.equal(guardado.has('rascunhoFichaCliente'), false);
  guardado.set('rascunhoFichaCliente', JSON.stringify({ ts: Date.now(), campos: {} }));
  sandbox._purgar();
  assert.equal(guardado.has('rascunhoFichaCliente'), true);
});

test('cache v137 meta-consentimento', () => {
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /crm-recupera-v137-20261228-meta-consentimento/);
  assert.match(sw, /crm-recupera-shell-v137-20261228-meta-consentimento/);
});

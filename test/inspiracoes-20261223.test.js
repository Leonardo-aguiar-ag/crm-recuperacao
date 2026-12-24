import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Inspirações aprovadas 23/12/2026: fila, conversão por campanha,
// temperatura, triagem na ficha e score transparente.

const modulo = fs.readFileSync(new URL('../modules/crm-inspiracoes-20261223.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

function carregar() {
  const elementos = {};
  const window = {};
  const document = {
    getElementById: id => elementos[id] || (elementos[id] = { innerHTML: '', dataset: {} }),
    querySelectorAll: () => []
  };
  vm.runInNewContext(modulo, { window, document });
  return { api: window.crmInspiracoes, elementos };
}
const HOJE = new Date('2026-12-23T12:00:00');

test('item 5: score transparente soma 100 e explica cada ponto', () => {
  const { api } = carregar();
  const completo = api.scoreLead({
    status: 'Em Negociação', cidade: 'São Paulo', uf: 'SP', paraQuem: 'Família',
    idades: '34, 32', dataRetorno: '2026-12-24', ultimoContato: '2026-12-23T09:00:00'
  }, { temProposta: true, hoje: HOJE });
  assert.equal(completo.total, 100);
  assert.equal(completo.nivel, 'Alto');
  assert.equal(completo.motivos.reduce((a, m) => a + m.maximo, 0), 100);
  assert.match(completo.explicacao, /Respondeu/);
  assert.match(completo.explicacao, /Triagem completa/);

  const novo = api.scoreLead({ status: 'Novo', abertura: '2026-12-10T09:00:00' }, { hoje: HOJE });
  assert.ok(novo.total < 40);
  assert.match(novo.explicacao, /Ainda não respondeu/);
  assert.match(novo.explicacao, /falta cidade\/UF, para quem é, idades\/vidas/);
  assert.match(api.scoreDetalheHtml({ status: 'Novo' }, { hoje: HOJE }), /não promete fechamento/);
  assert.match(api.scoreChipHtml({ status: 'Novo' }, { hoje: HOJE }), /Score \d+/);
});

test('item 3: temperatura verde/amarelo/vermelho/cinza com legenda', () => {
  const { api } = carregar();
  assert.equal(api.temperaturaLead({ status: 'Em Atendimento', ultimoContato: '2026-12-22' }, HOJE).classe, 'temp-recente');
  assert.equal(api.temperaturaLead({ status: 'Em Atendimento', ultimoContato: '2026-12-18' }, HOJE).classe, 'temp-esfriando');
  assert.equal(api.temperaturaLead({ status: 'Em Atendimento', ultimoContato: '2026-12-10' }, HOJE).classe, 'temp-parado');
  assert.equal(api.temperaturaLead({ status: 'Em Atendimento' }, HOJE).classe, 'temp-sem-data');
  assert.equal(api.temperaturaLead({ status: 'Convertido', ultimoContato: '2026-12-01' }, HOJE).classe, 'temp-neutra');
  assert.match(html, /Temperatura pelo tempo sem contato/);
  assert.match(html, /Verde · até 2 dias/);
  assert.match(css, /\.lead-card\.temp-parado\{border-left:6px solid #c2432b!important/);
  assert.match(html, /crmInspiracoes\.temperaturaLead\(l\)/);
});

test('item 1: fila ordena por urgência+score e ignora finalizados', () => {
  const { api } = carregar();
  const leads = [
    { id: 'parado', nome: 'Parado', status: 'Em Atendimento', ultimoContato: '2026-12-13', abertura: '2026-12-01' },
    { id: 'atrasado', nome: 'Atrasado', status: 'Em Atendimento', dataRetorno: '2026-12-20', ultimoContato: '2026-12-20' },
    { id: 'hoje', nome: 'Hoje', status: 'Em Negociação', dataRetorno: '2026-12-23', ultimoContato: '2026-12-22' },
    { id: 'novo', nome: 'Novo', status: 'Novo', abertura: '2026-12-23', ultimoContato: '2026-12-23' },
    { id: 'proposta', nome: 'Proposta', status: 'Em Negociação', ultimoContato: '2026-12-21' },
    { id: 'convertido', nome: 'Fim', status: 'Convertido', dataRetorno: '2026-12-20' },
    { id: 'invalido', nome: 'Fim 2', status: 'Perfil Inválido', ultimoContato: '2026-12-01' },
    { id: 'recente', nome: 'Recente', status: 'Em Atendimento', ultimoContato: '2026-12-23' }
  ];
  const fila = api.montarFila(leads, { hoje: HOJE });
  assert.equal(fila.map(i => i.lead.id).join(','), 'atrasado,hoje,novo,proposta,parado');
  assert.equal(fila[0].categoria, 'retorno-atrasado');
  assert.match(fila[0].motivo, /atrasado há 3 dia/);
  // Fila no topo do dashboard, antes dos cards; clique abre a ficha.
  // Correcao do Leonardo (23/12 21h52): cards e grafico no topo; fila abaixo.
  assert.ok(html.indexOf('dashTotal"') < html.indexOf('graficoLeadsDia'));
  assert.ok(html.indexOf('graficoVendasMes') < html.indexOf('filaPrecisaVoceCard'));
  assert.ok(html.indexOf('filaPrecisaVoceCard') < html.indexOf('conversaoCampanha'));
  assert.match(modulo, /onclick="editarLead\('/);
  assert.match(html, /crmInspiracoes\.renderFila\(/);
});

test('item 2: conversão por campanha/origem e motivos de Perfil Inválido', () => {
  const { api } = carregar();
  const leads = [
    { status: 'Convertido', codigoOrigem: 'SM1' },
    { status: 'Em Atendimento', codigoOrigem: 'SM1' },
    { status: 'Perfil Inválido', codigoOrigem: 'OF1', motivoPerda: 'preço' },
    { status: 'Perfil Inválido', origem: 'Google', motivoPerda: 'Preço' },
    { status: 'Perfil Inválido', origem: 'Site Hapvida' },
    { status: 'Novo' }
  ];
  const clientes = [
    { status: 'Em Análise', codigo: 'SM1' },
    { status: 'Desistiu', codigo: 'SM1' },
    { status: 'Implantado', fonteVenda: 'Google' }
  ];
  const linhas = api.conversaoPorCampanha(leads, clientes, {
    campanhaLead: l => api.classificarCampanha(l, l.codigoOrigem, l.origem),
    campanhaCliente: c => api.classificarCampanha(c, c.codigo, c.fonteVenda)
  });
  const sm1 = linhas.find(l => l.campanha === 'SM1');
  assert.equal([sm1.leads, sm1.propostas, sm1.convertidos, sm1.taxa].join(','), '2,1,1,50');
  assert.equal(linhas.find(l => l.campanha === 'Orgânico/sem código').leads, 1);
  assert.equal(linhas.length, 8);
  const motivos = api.motivosPerfilInvalido(leads);
  assert.equal(motivos[0].motivo, 'Preço'); assert.equal(motivos[0].total, 2); // grafia inicial normalizada
  assert.ok(motivos.some(m => m.motivo === 'Sem motivo registrado'));
  assert.match(html, /id="conversaoCampanha"/);
  assert.match(html, /id="motivosPerfilInvalido"/);
  assert.match(html, /crmInspiracoes\.renderConversao\(\{leads:leadsRecorte/);
});

test('item 4: triagem na ficha, condicional CNPJ/CAEPF, sem obrigatório novo', () => {
  const { api } = carregar();
  for (const id of ['novoLeadParaQuem', 'novoLeadIdades', 'novoLeadQtdVidas',
    'novoLeadEmpresaWrap', 'novoLeadTipoDocumentoEmpresa', 'novoLeadDocumentoEmpresa']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  for (const opcao of ['Só eu', 'Família', 'Empresa']) {
    assert.ok(html.includes(`data-chip-paraquem="${opcao}"`), opcao);
  }
  assert.match(html, /atualizarEmpresaFichaLead/);
  assert.match(html, /paraQuem==='Empresa'\|\|doc/);
  assert.match(html, /_triagemFormularioLead\(null\)/);
  assert.match(html, /_triagemFormularioLead\(old\)/);
  assert.ok(!/novoLead(ParaQuem|Idades|QtdVidas|DocumentoEmpresa)"[^>]*required/.test(html));
  // Regra CRM só tráfego pago preservada na ficha.
  assert.match(html, /CRM é só para lead de tráfego pago/);
  assert.equal(api.formatarDocumentoEmpresa('12345678000199'), '12.345.678/0001-99');
  assert.equal(api.paraQuemLead({ quiz: { paraQuem: 'para a família' } }), 'Família');
  assert.equal(api.vidasLead({ idades: '34, 32 e 5' }), 3);
  assert.match(api.triagemResumo({ paraQuem: 'Empresa', qtdVidas: 4, tipoDocumentoEmpresa: 'CAEPF', documentoEmpresa: '12345678000199' }),
    /Empresa · 4 vida\(s\) · CAEPF 12\.345\.678\/0001-99/);
});

test('integração: módulo carregado, score no card/ficha e Exportar CSV antigo mantido', () => {
  assert.match(html, /crm-inspiracoes-20261223\.js\?v=20261223-inspiracoes/);
  assert.match(html, /crmInspiracoes\.scoreChipHtml\(l,\{temProposta:_temProp\}\)/);
  assert.match(html, /crmInspiracoes\.scoreDetalheHtml\(l,\{temProposta:clientesLead\.length>0\}\)/);
  assert.match(html, /crmInspiracoes\.triagemHtml\(l\)/);
  assert.match(html, /Exportar CSV/);
  assert.match(css, /Inspirações 23\/12\/2026/);
  assert.match(css, /@media\(max-width:768px\)\{[^}]*\.fila-item/s);
});

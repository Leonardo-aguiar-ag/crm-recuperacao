import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const equipe = fs.readFileSync(new URL('../modules/crm-equipe.js', import.meta.url), 'utf8');

const inicio = html.indexOf('/* LEADS FILTROS INICIO */');
const fim = html.indexOf('/* LEADS FILTROS FIM */');
assert.ok(inicio >= 0 && fim > inicio);
const ctx = { _dataLocalIso: (d) => { const x = d instanceof Date ? d : new Date(d || Date.now()); const p = n => String(n).padStart(2, '0'); return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate()); } };
vm.createContext(ctx);
vm.runInContext(html.slice(inicio, fim) + `
;this.api={_leadCampanha,_leadResponsavelId,_leadClienteVinculado,_leadValor,_leadModalidade,_leadTipo,_leadPraca,_leadEtiquetas,_leadWhatsApp,_leadDesconto,_leadFiltroMatch};`, ctx);
const api = ctx.api;

const base = { busca:'', codigo:'', status:'', modalidade:'', praca:'', admin:'', dataIni:'', dataFim:'', ultimoContatoDias:'', etiqueta:'', meus:false };
const lead = {
  id:'l1', nome:'Maria Silva', telefone:'+55 11 99999-1234', email:'maria@exemplo.com', cpf:'12345678901',
  cidade:'São Paulo', uf:'SP', status:'Em Negociação', abertura:'2026-12-10T12:00:00Z', ultimoContato:'2026-12-10T12:00:00Z',
  responsavelId:'vend1', obs:'Veio do anúncio (SM1)', quiz:{ modalidade:'PJ', codigo:'SM1' }, etiquetas:['Retorno'],
  whatsappAtendimentoNome:'Principal', whatsappAtendimentoNumero:'5511934152666', temDesconto:true,
};
const cliente = { id:'c1', leadId:'l1', numeroProposta:'PROP-77', valorComDescontoNum:336.66, modalidadePlano:'EMPRESARIAL', praca:'São Paulo · SP', etiquetas:[{nome:'Família'}] };
const contexto = { cliente, origem:{categoria:'outro',texto:'manual sm1'}, coluna:'Em Negociação', uid:'vend1', hoje:new Date('2026-12-21T12:00:00Z'), adminNome:'Leonardo Aguiar' };
const match = (f, l=lead, c=contexto) => api._leadFiltroMatch(l, { ...base, ...f }, c);

test('layout do print: painel, linhas de campos, presets e Lista/Pipeline', () => {
  for (const id of ['searchLead','filterCodigoLead','filterStatusLead','filterModalidadeLead','filterPracaLead','filterAdminLead','filterDataIniLead','filterDataFimLead','filterUltimoContatoLead','filterEtiquetaLead','filtrosLeadSalvosList','filtroMeusLeads','viewListBtn','viewPipelineBtn']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  for (const rotulo of ['Busca Geral','Código','Status','Modalidade','Praça','Responsável','Data início','Data fim','Último contato há mais de','Etiqueta','Salvar Filtro','Limpar','Só meus','Relatório','Exportar CSV','Novo Lead']) {
    assert.ok(html.includes(rotulo), rotulo);
  }
  const secaoLeads = html.slice(html.indexOf('id="leadsTab"'), html.indexOf('id="leadViewContainer"'));
  for (const fora of ['filterTipoLead','filterValorMinLead','filterValorMaxLead','filterMesLead','filterOrigemLead','filterDescontoLead','filterWhatsAppLead','>🏢 Admin.</label>']) {
    assert.ok(!secaoLeads.includes(fora), 'removido: ' + fora);
  }
  assert.match(html, /placeholder="Nome, CPF, CNPJ, proposta\.\.\."/);
  assert.match(css, /\.lead-filtros-grid\{display:grid;grid-template-columns:repeat\(12/);
  assert.match(css, /@media\(max-width:430px\)[\s\S]*?\.lead-filtro[^{]*\{grid-column:span 12\}/);
});

test('busca geral acha nome, CPF, telefone, e-mail e proposta vinculada', () => {
  assert.equal(match({ busca:'maria' }), true);
  assert.equal(match({ busca:'456789' }), true);
  assert.equal(match({ busca:'999991234' }), true);
  assert.equal(match({ busca:'PROP-77' }), true);
  assert.equal(match({ busca:'joao' }), false);
  assert.equal(match({ busca:'silva maria' }), true); // fora de ordem
  assert.equal(match({ busca:'MARIA SILVA' }), true); // caixa + nome do meio
  assert.equal(match({ busca:'maria@exemplo' }), true);
  assert.equal(match({ busca:'sao paulo' }), true); // cidade sem acento
  assert.equal(match({ busca:'sm1' }), true); // codigo/campanha
  assert.equal(match({ busca:'retorno' }), true); // etiqueta
});

test('busca geral NAO casa responsavel/admin/whatsapp: nome inexistente = nenhum lead', () => {
  assert.equal(match({ busca:'leonardo' }), false); // responsavel, nao e o lead
  assert.equal(match({ busca:'aguiar' }), false);
  assert.equal(match({ busca:'xyz' }), false);
  assert.equal(match({ busca:'nomequenaoexiste' }), false);
  assert.equal(match({ busca:'principal' }), false); // WhatsApp atendimento fora da busca
  assert.equal(match({ busca:'934152666' }), false); // numero do WhatsApp de atendimento
  // Lead que realmente se chama Leonardo continua achando pelo nome dele.
  assert.equal(match({ busca:'leonardo' }, { ...lead, nome:'Leonardo Teste' }), true);
  // Contagens Lista/Pipeline vem do mesmo _leadsFiltrados: busca sem match zera tudo.
  const leads=[lead,{...lead,id:'l2',nome:'Lucia'}];
  assert.equal(leads.filter(l=>match({busca:'xyz'},l)).length,0);
  assert.equal(leads.filter(l=>match({busca:'leonardo'},l)).length,0);
  assert.match(html, /Nenhum lead\./);
  assert.match(html, /Nenhum lead<\/p>/);
});

test('código de campanha, sem código e status', () => {
  assert.equal(api._leadCampanha(lead), 'SM1');
  assert.equal(match({ codigo:'SM1' }), true);
  assert.equal(match({ codigo:'OF1' }), false);
  assert.equal(match({ codigo:'sem_codigo' }, { ...lead, obs:'', quiz:{} }), true);
  assert.equal(match({ status:'Em Negociação' }), true);
});

test('modalidade, praça e datas', () => {
  assert.equal(match({ modalidade:'PJ' }), true);
  assert.equal(match({ praca:'São Paulo · SP' }), true);
  assert.equal(match({ dataIni:'2026-12-01', dataFim:'2026-12-31' }), true);
  assert.equal(match({ dataIni:'2026-12-11' }), false);
  const mei = { ...lead, quiz:{ modalidade:'MEI' } };
  assert.equal(api._leadTipo(mei, null), 'MEI');
});

test('admin/responsável, só meus e sem responsável (escopo)', () => {
  assert.equal(match({ admin:'vend1' }), true);
  assert.equal(match({ admin:'vend2' }), false);
  assert.equal(match({ meus:true }), true);
  assert.equal(match({ meus:true }, lead, { ...contexto, uid:'vend2' }), false);
  assert.equal(match({ admin:'sem_responsavel' }, { ...lead, responsavelId:'' }), true);
  // Vendedor: Admin travado nele; gerente/supervisor escolhem da equipe.
  assert.match(html, /papel==='vendedor'[\s\S]*?adminSel\.disabled=true/);
  assert.match(equipe, /window\.crmEquipeMembrosAtribuiveis/);
});

test('último contato e etiqueta', () => {
  assert.equal(match({ ultimoContatoDias:'7' }), true); // 11 dias
  assert.equal(match({ ultimoContatoDias:'11' }), false); // há MAIS de 11: não
  assert.equal(match({ etiqueta:'retorno' }), true);
  assert.equal(match({ etiqueta:'família' }), true);
});

test('Lista e Pipeline usam o mesmo filtro; limpar e presets por uid', () => {
  assert.match(html, /function renderLeads\(\)\{\s*let f=_leadsFiltrados\(\);/);
  assert.match(html, /function renderPipeline\(\)\{[^}]*const filtrados=_leadsFiltrados\(\);/);
  assert.match(html, /function limparFiltrosLeads\(\)/);
  assert.match(html, /'crmLeadFiltros:'\+\(currentUser\?\.uid\|\|'anon'\)/);
  assert.match(html, /function salvarFiltroLead\(\)/);
  assert.match(html, /function aplicarFiltroLeadSalvo\(id\)/);
  assert.match(html, /function excluirFiltroLeadSalvo\(id\)/);
  // Troca de conta limpa os campos (não vaza filtro/base anterior).
  assert.match(html, /querySelectorAll\('\.lead-filtros input,\.lead-filtros select'\)/);
});

test('vínculo lead x cliente por leadId/telefone/CPF/e-mail', () => {
  assert.equal(api._leadClienteVinculado(lead, [cliente]).id, 'c1');
  assert.equal(api._leadClienteVinculado(lead, [{ id:'c2', telefoneTitular:'11999991234' }]).id, 'c2');
  assert.equal(api._leadClienteVinculado(lead, [{ id:'c3', cpfTitular:'12345678901' }]).id, 'c3');
  assert.equal(api._leadClienteVinculado(lead, [{ id:'c4', emailTitular:'MARIA@exemplo.com' }]).id, 'c4');
  assert.equal(api._leadClienteVinculado(lead, [{ id:'c5', telefoneTitular:'11888880000' }]), null);
});

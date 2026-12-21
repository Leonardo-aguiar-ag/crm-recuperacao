import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const mod=fs.readFileSync(new URL('../modules/crm-melhorias-6.js',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../styles.css',import.meta.url),'utf8');
const api=fs.readFileSync(new URL('../api/backup-crm.js',import.meta.url),'utf8');
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
test('Ctrl+K sem CPF no resultado',()=>{assert.match(mod,/ctrlKey.*metaKey/);assert.doesNotMatch(mod,/cpfTitular|l\.cpf/);});
test('dashboard vendas origem conversao',()=>{assert.match(mod,/Vendas por origem\/código/);assert.match(mod,/Conversão lead/);assert.match(mod,/periodoFiltro/);});
test('mobile barra inferior e tabelas cartoes',()=>{assert.match(mod,/Leads.*Tarefas.*Propostas.*Mais/s);assert.match(css,/crm-barra-mobile/);assert.match(css,/crm-tabela-cartoes/);assert.match(css,/min-height:44px/);});
test('tema densidade barra 275 mantida',()=>{assert.match(mod,/crmDensidade/);assert.match(css,/--sidebar-width:275px/);});
test('confianca loading timeout salvou erro',()=>{assert.match(mod,/20000/);assert.match(mod,/Salvo com sucesso/);assert.match(mod,/mensagemErroAmigavel/);});
test('backup visivel dry-run sem gravar',()=>{assert.match(mod,/test-restore/);assert.match(api,/dryRun: true/);assert.match(mod,/Última cópia/);});
test('modulo carregado e 12 funcoes',()=>{assert.match(html,/crm-melhorias-6\.js/);assert.equal(fs.readdirSync(new URL('../api/',import.meta.url)).filter(f=>f.endsWith('.js')).length,12);});
test('ranking resultado sem codigo explicito e OF1 reconhecido',()=>{
 const site=fs.readFileSync(new URL('../modules/crm-site-hapvida.js',import.meta.url),'utf8');
 const meta=fs.readFileSync(new URL('../lib/meta-ads.js',import.meta.url),'utf8');
 assert.match(mod,/Ranking por resultado/); assert.match(mod,/sem atribuição/);
 assert.match(mod,/b\[1\]\.fechadas - a\[1\]\.fechadas/);
 assert.match(site,/OF1: 'Meta · OF1'/); assert.match(site,/Mais propostas \(código\)/); assert.match(site,/Mais vendas \(código\)/);
 assert.match(meta,/'SM1', 'OF1'/);
});
test('atalhos N T P barra sem disparar digitando',()=>{
 assert.match(mod,/abrirModalNovoLead/); assert.match(mod,/abrirModalTarefa/);
 assert.match(mod,/switchTab\?\.\('propostasTab'\)/); assert.doesNotMatch(mod,/e\.key === '\/'/); // barra/Ctrl+K: dono unico busca global topbar
 assert.match(mod,/INPUT\|TEXTAREA\|SELECT/); assert.match(mod,/isContentEditable/);
 assert.match(mod,/crmAtalhosAjuda/); assert.match(css,/crm-atalhos-ajuda/);
});

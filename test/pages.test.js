import test from 'node:test';import assert from 'node:assert';import fs from 'node:fs';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const vercel=JSON.parse(fs.readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
const routes=['/dashboard','/ficha-cliente','/pesquisar','/leads','/minhas-tarefas','/analises','/parcelas','/importar-csv','/meu-perfil'];
test('cada pagina tem rota propria no menu e rewrite',()=>{for(const r of routes){assert.ok(html.includes(`href="${r}"`),r);assert.ok(vercel.rewrites.some(x=>x.source===r&&x.destination==='/index.html'),r);}});
test('roteamento titulo e voltar/avancar',()=>{assert.ok(html.includes('popstate'));assert.ok(html.includes('crmTabFromLocation'));});
test('login sem facebook/microsoft/criar conta',()=>{assert.ok(!/facebookLogin|microsoftLogin|abrirCadastro|modalCadastro|createUserWithEmailAndPassword/.test(html));});
test('exportar csv leads e clientes so do dono',()=>{assert.ok(html.includes('exportarLeadsClientesCSV'));assert.ok(html.includes('r.userId===uid'));assert.ok(html.includes('EXPORT_CSV_LEADS_CLIENTES'));});
test('modalidade depende do tipo PF/PJ e ficha em grupos',()=>{assert.ok(html.includes("PF:['INDIVIDUAL','FAMILIAR']"));assert.ok(html.includes("PJ:['PME','PIM','EMPRESARIAL']"));assert.ok(html.includes('atualizarModalidadesPorTipo'));assert.equal((html.match(/ficha-grupo"/g)||[]).length,5);});

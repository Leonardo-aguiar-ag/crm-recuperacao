import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sanitizarProposta } from '../lib/equipe.js';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
test('ficha: titular pessoa e razao social separada do CNPJ', () => {
  assert.match(html, /id="cNomeTitular"[^>]*placeholder="Pessoa titular"/);
  assert.match(html, /id="campoRazaoSocial"[\s\S]*Razão social \(CNPJ\)[\s\S]*id="cRazaoSocial"/);
  assert.match(html, /razaoSocial:document\.getElementById\('cTipoCliente'\)\.value==='PJ'/);
  assert.match(html, /cRazaoSocial:'razaoSocial'/);
  assert.match(html, /razao\.style\.display=pj\?'':'none'/);
});
test('dependente: nascimento e aproveitamento editaveis e exibidos', () => {
  assert.match(html, /id="depDataNascimento"[^>]*type="date"|type="date" id="depDataNascimento"/);
  assert.match(html, /id="depAproveitamentoCarencia"[\s\S]*value="sim">Sim[\s\S]*value="nao">Não/);
  assert.match(html, /dataNascimento:document\.getElementById\('depDataNascimento'\)/);
  assert.match(html, /aproveitamentoCarencia:document\.getElementById\('depAproveitamentoCarencia'\)/);
  assert.match(html, /Aproveitamento de carência: /);
  assert.match(html, /getElementById\('depDataNascimento'\)\.value=d\.dataNascimento/);
});
test('servidor persiste razaoSocial e normaliza dependentes sem escopo do corpo', () => {
  const out = sanitizarProposta({ nomeTitular: 'Pessoa', razaoSocial: 'Empresa LTDA', organizationId: 'x',
    dependentes: [{ nome: 'Dep', dataNascimento: '2000-01-02', aproveitamentoCarencia: 'sim' },
      { nome: 'Dep2', dataNascimento: '02/01/2000', aproveitamentoCarencia: 'talvez' }] });
  assert.equal(out.razaoSocial, 'Empresa LTDA');
  assert.equal(out.organizationId, undefined);
  assert.equal(out.dependentes[0].dataNascimento, '2000-01-02');
  assert.equal(out.dependentes[0].aproveitamentoCarencia, 'sim');
  assert.equal(out.dependentes[1].dataNascimento, '');
  assert.equal(out.dependentes[1].aproveitamentoCarencia, '');
});

test('data nascimento exibida sem deslocar dia por fuso', () => {
  const fn = html.split('\n').find(l => l.startsWith('function formatarDataBr'));
  const formatarDataBr = new Function(fn + '; return formatarDataBr;')();
  assert.equal(formatarDataBr('2000-01-02'), '02/01/2000');
  assert.equal(formatarDataBr('2026-12-28'), '28/12/2026');
  assert.equal(formatarDataBr(''), '-');
});

test('dependentes: labels em todos campos e grid alinhado', () => {
  for (const id of ['depNome','depCpf','depEmail','depTelefone','depDataNascimento','depAproveitamentoCarencia','depValorPlano'])
    assert.match(html, new RegExp('for="'+id+'"'));
  assert.match(html, /id="dependentesTab"[\s\S]*align-items-end/);
});

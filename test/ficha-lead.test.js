import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Ficha de novo lead bonita/organizada (23/12/2026), sem mudar cadastro.
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const inicio = html.indexOf('id="modalNovoLead"');
const fim = html.indexOf('id="modalConfirmarExcluirLead"');
const ficha = html.slice(inicio, fim);

test('ficha em secoes claras com avatar e hierarquia', () => {
  for (const secao of ['1</span> Quem é', '2</span> Triagem rápida',
    '3</span> Origem e status', '4</span> Próxima ação', '5</span> Observação inicial']) {
    assert.ok(ficha.includes(secao), secao);
  }
  assert.match(ficha, /id="fichaLeadAvatar"/);
  assert.match(ficha, /id="fichaLeadNomePreview"/);
  assert.match(html, /function atualizarPreviewFichaLead\(\)/);
  assert.match(html, /oninput="atualizarPreviewFichaLead\(\);limparErroFichaLead\(this\)"/);
  assert.match(css, /\.ficha-lead-secao\{/);
  assert.match(css, /\.ficha-lead-avatar\{width:52px/);
  // Padrao dos CRMs de referencia: painel lateral, chips, mais opcoes, salvar com acao
  assert.match(ficha, /Mais opções/);
  assert.match(ficha, /data-chip-origem="SM1"/);
  assert.match(ficha, /data-chip-status="Em Atendimento"/);
  assert.match(ficha, /Salvar e abrir WhatsApp/);
  assert.match(ficha, /Salvar e cadastrar outro/);
  assert.match(html, /Abrir ficha existente/);
  assert.match(html, /erroFichaLead\('novoLeadNome'/);
  assert.match(css, /ficha-lead-dialog\{margin:0 0 0 auto;max-width:min\(640px,42vw\)/);
});

test('campos atuais preservados, nenhum obrigatorio novo', () => {
  for (const id of ['novoLeadId', 'novoLeadNome', 'novoLeadTelefone', 'novoLeadEmail',
    'novoLeadCpf', 'novoLeadOperadoraAtual', 'novoLeadVigenciaAtual',
    'novoLeadFonteVerificada', 'novoLeadCidade', 'novoLeadUf', 'novoLeadStatus',
    'novoLeadFollowUp', 'novoLeadCadencia', 'novoLeadQuiz', 'novoLeadOrigem',
    'novoLeadCampanha', 'novoLeadObs', 'novoLeadMotivoPerda', 'btnSalvarNovoLead']) {
    assert.ok(ficha.includes(`id="${id}"`), id);
  }
  assert.ok(!/required/.test(ficha));
  assert.match(ficha, /CRM é só para lead de tráfego pago/);
  assert.match(ficha, /onclick="salvarNovoLead\(\)"/);
});

test('botoes grandes no celular e temas claro/escuro', () => {
  assert.match(css, /\.ficha-lead-rodape \.btn\{min-height:52px/);
  assert.match(css, /@media\(max-width:576px\)\{[\s\S]*\.ficha-lead-rodape \.btn\{min-height:54px\}/);
  assert.match(css, /\.ficha-lead-secao\{[^}]*var\(--border\)/);
  assert.match(css, /body\.dark-mode \.ficha-lead-passo/);
});

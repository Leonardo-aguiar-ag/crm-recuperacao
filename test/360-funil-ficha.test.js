import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Etapa 2 (funil e ficha) da lista 360 — 23/12/2026:
// itens 10 (massa), 12 (motivo), 13 (reativacao), 16 (carteira),
// 17 (documentos + foto privada pelo celular).

const modulo = fs.readFileSync(new URL('../modules/crm-360-funil-ficha.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

function carregar() {
  const window = { localStorage: { getItem: () => null, setItem: () => {} } };
  const document = {
    body: { classList: { contains: () => false, toggle: () => {} } },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    readyState: 'complete'
  };
  vm.runInNewContext(modulo, { window, document, setInterval: () => 0, setTimeout });
  return window.crm360Funil;
}

test('item 12: motivo de perda e lista fechada + outro com texto', () => {
  const f = carregar();
  assert.deepEqual([...f.MOTIVOS_PERDA.map(m => m.codigo)],
    ['sem_interesse', 'clicou_por_erro', 'ja_tem_plano', 'preco',
     'sem_cnpj_caepf', 'fora_da_praca', 'nao_respondeu', 'outro']);
  assert.equal(f.montarMotivo('preco').motivoPerda, 'Preço');
  assert.equal(f.montarMotivo('outro', 'mudou de ideia').motivoPerda, 'mudou de ideia');
  assert.equal(f.montarMotivo('outro', '   '), null);
  assert.equal(f.montarMotivo('inventado'), null);
  // Legado em texto livre cai na lista (relatorio antigo nao quebra).
  assert.equal(f.codigoDoMotivo('achou caro'), 'preco');
  assert.equal(f.codigoDoMotivo('sem retorno'), 'nao_respondeu');
  assert.equal(f.codigoDoMotivo(''), '');
  // Ficha e arrastar usam a lista; prompt livre saiu.
  assert.match(html, /<select id="novoLeadMotivoPerda"/);
  assert.match(html, /value="sem_cnpj_caepf"/);
  assert.match(html, /crm360Funil\.pedirMotivoPerda\(1\)/);
  assert.doesNotMatch(html, /prompt\('Motivo/);
  assert.match(html, /motivoPerdaCodigo:_motivoF\.motivoPerdaCodigo/);
});

test('item 10: plano de massa move/etiqueta/atribui com antes p/ desfazer', () => {
  const f = carregar();
  const leads = [
    { id: 'a', nome: 'Ana', status: 'Em Atendimento', etiquetas: ['SM1'], responsavelId: 'u1' },
    { id: 'b', nome: 'Beto', status: 'Perfil Inválido', etiquetas: [], responsavelId: 'u2' }
  ];
  const ctx = { por: 'gerente1', porNome: 'Léo', agora: '2026-12-23T12:00:00.000Z' };
  const mover = f.planoMassa(leads, {
    tipo: 'mover', coluna: 'Perfil Inválido',
    motivo: f.montarMotivo('nao_respondeu')
  }, ctx);
  assert.equal(mover[0].depois.status, 'Perfil Inválido');
  assert.equal(mover[0].depois.motivoPerda, 'Não respondeu');
  assert.equal(mover[0].antes.status, 'Em Atendimento');
  assert.equal(mover[0].historico.via, 'massa');
  assert.equal(mover[1].depois, null); // ja esta na coluna: nada muda

  const etiqueta = f.planoMassa(leads, { tipo: 'etiqueta', etiqueta: 'SM1' }, ctx);
  assert.equal(etiqueta[0].depois, null); // ja tem a etiqueta
  assert.deepEqual([...etiqueta[1].depois.etiquetas], ['SM1']);

  const atribuir = f.planoMassa(leads, { tipo: 'atribuir', responsavelId: 'u2' }, ctx);
  assert.equal(atribuir[0].depois.responsavelId, 'u2');
  assert.equal(atribuir[0].antes.responsavelId, 'u1');
  assert.equal(atribuir[1].depois, null);

  // UI: checkbox, selecionar visiveis, confirmacao com contagem, desfazer.
  assert.match(modulo, /data-crm360-selecionar/);
  assert.match(modulo, /Selecionar visíveis/);
  assert.match(modulo, /Aplicar em \$\{afetados\.length\} lead\(s\)/);
  assert.match(modulo, /desfazerUltimaMassa/);
  assert.match(modulo, /historicoAcoes/);
  assert.match(modulo, /MASSA_/);
  // Atribuir so gerente/supervisor, pela API assign da equipe.
  assert.match(modulo, /podeAtribuir\(\) \{ return \['gerente', 'supervisor'\]/);
  assert.match(modulo, /action: 'assign', collection: 'leads'/);
});

test('item 13: reativacao 30/60/90 respeita exclusoes e retorno futuro', () => {
  const f = carregar();
  const hoje = '2026-12-23T12:00:00.000Z';
  const base = { status: 'Em Atendimento', nome: 'Maria Silva', cidade: 'Campinas' };
  assert.equal(f.faixaReativacao({ ...base, ultimoContato: '2026-11-20T12:00:00Z' }, hoje), 30);
  assert.equal(f.faixaReativacao({ ...base, ultimoContato: '2026-10-20T12:00:00Z' }, hoje), 60);
  assert.equal(f.faixaReativacao({ ...base, ultimoContato: '2026-08-20T12:00:00Z' }, hoje), 90);
  assert.equal(f.faixaReativacao({ ...base, ultimoContato: '2026-12-20T12:00:00Z' }, hoje), null);
  // Fora: final, sem interesse, encerrado, retorno futuro, Waldemir/Jamile.
  const antigo = '2026-08-20T12:00:00Z';
  assert.equal(f.faixaReativacao({ ...base, status: 'Convertido', ultimoContato: antigo }, hoje), null);
  assert.equal(f.faixaReativacao({ ...base, status: 'Perfil Inválido', ultimoContato: antigo }, hoje), null);
  assert.equal(f.faixaReativacao({ ...base, motivoPerdaCodigo: 'sem_interesse', ultimoContato: antigo }, hoje), null);
  assert.equal(f.faixaReativacao({ ...base, encerrado: true, ultimoContato: antigo }, hoje), null);
  assert.equal(f.faixaReativacao({ ...base, dataRetorno: '2027-01-15', ultimoContato: antigo }, hoje), null);
  assert.equal(f.faixaReativacao({ ...base, nome: 'Waldemir Souza', ultimoContato: antigo }, hoje), null);
  assert.equal(f.faixaReativacao({ ...base, nome: 'Jamile Lima', ultimoContato: antigo }, hoje), null);

  const fila = f.filaReativacao([
    { ...base, id: '1', ultimoContato: '2026-11-20T12:00:00Z' },
    { ...base, id: '2', ultimoContato: '2026-08-20T12:00:00Z' }
  ], hoje);
  assert.equal(fila[30].length, 1);
  assert.equal(fila[90].length, 1);

  // Abordagem pronta p/ copiar: sem saudacao, sem envio automatico.
  const texto = f.abordagemReativacao(base, 30);
  assert.doesNotMatch(texto, /^(bom dia|boa tarde|boa noite|oi|olá)/i);
  assert.match(texto, /Maria/);
  assert.match(modulo, /Copiar abordagem/);
  assert.match(modulo, /nada é enviado automaticamente/);
  assert.doesNotMatch(modulo, /contatarWhatsApp\(/);
});

test('item 16: carteira usa so dado real da ficha/cliente vinculado', () => {
  const f = carregar();
  const lead = { id: 'l1', nome: 'Ana', operadoraAtual: 'Amil', vigenciaAtual: '2026-06-01', qtdVidas: 3 };
  const carteira = f.carteiraDe(lead, null);
  assert.equal(carteira.operadora, 'Amil');
  assert.equal(carteira.vigencia, '2026-06-01');
  assert.equal(carteira.vidas, 3);
  assert.equal(carteira.planoAtual, ''); // nao inventa
  assert.equal(carteira.status, 'sem_plano');

  const cliente = { leadId: 'l1', modalidadePlano: 'Smart Up', valorComDescontoNum: 375.49, qtdVidas: 2, dependentes: [{ nome: 'Bebê' }] };
  const vinculada = f.carteiraDe(lead, cliente);
  assert.equal(vinculada.planoAtual, 'Smart Up');
  assert.equal(vinculada.valorMensal, 375.49);
  assert.deepEqual([...vinculada.dependentes], ['Bebê']);

  const salva = f.carteiraDe({ ...lead, carteira: { planoAtual: 'Nosso Médico', status: 'ativo' } }, cliente);
  assert.equal(salva.planoAtual, 'Nosso Médico'); // carteira salva manda
  assert.equal(salva.status, 'ativo');
  assert.match(modulo, /Salvar carteira/);
  assert.match(modulo, /operadoraAtual: carteira\.operadora/);
});

test('item 17: checklist PF/PJ, status, foto privada c/ camera e exclusao', () => {
  const f = carregar();
  assert.deepEqual([...f.itensChecklist({ nome: 'Ana' }).map(i => i.codigo)],
    ['rg_cnh', 'cpf', 'endereco']);
  assert.deepEqual([...f.itensChecklist({ nome: 'Empresa', cnpj: '12345678000199' }).map(i => i.codigo)],
    ['rg_cnh', 'cpf', 'endereco', 'cnpj', 'contrato_social']);
  const lead = {
    nome: 'Ana',
    documentosChecklist: {
      rg_cnh: { status: 'recebido', marcadoEm: '2026-12-23T10:00:00Z', marcadoPorNome: 'Léo', arquivoPathname: 'clientes/org/doc.jpg' },
      cpf: { status: 'ilegivel' }
    }
  };
  const checklist = f.checklistDe(lead);
  assert.equal(checklist.rg_cnh.status, 'recebido');
  assert.equal(checklist.cpf.status, 'ilegivel');
  assert.equal(checklist.endereco.status, 'pendente');
  assert.deepEqual({ ...f.resumoChecklist(lead) }, { recebidos: 1, total: 3, completo: false });

  // Foto pelo celular: camera + galeria, Blob privado kind=anexo,
  // sem link publico, previa e excluir com confirmacao.
  assert.match(modulo, /capture="environment"/);
  assert.match(modulo, /accept="image\/\*"/);
  assert.match(modulo, /enviarArquivoBlob\(pronto, nome, 'anexo'/);
  assert.match(modulo, /sem link público/);
  assert.match(modulo, /Excluir documento anexado/);
  assert.match(modulo, /comprimirFoto/);
  assert.doesNotMatch(modulo, /access: 'public'|getDownloadURL/);
});

test('etapa 2: modulo ligado, CSS claro/escuro e celular, sem Portais', () => {
  assert.match(html, /crm-360-funil-ficha\.js\?v=20261223-360-funil-ficha/);
  assert.match(css, /\.crm360-barra-massa\.show\{display:flex\}/);
  assert.match(css, /\.crm360-doc-img\{/);
  assert.match(css, /@media \(max-width:576px\)\{[\s\S]*\.crm360-motivos\{grid-template-columns:1fr\}/);
  assert.doesNotMatch(modulo, /portalhapvida|affix\.com/i);
});

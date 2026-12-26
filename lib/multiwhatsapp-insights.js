// Insights estilo Kommo/RD/Datacrazy/Agendor, sem IA externa: resumo,
// objeção provável, próximo passo e distribuição a partir do texto da conversa.
export function analisarConversa(texto) {
  const t = String(texto || '').toLowerCase();
  let objecao = 'sem objeção clara', proximo = 'Perguntar cidade e idades (triagem em etapas).', etapa = 'Em Atendimento';
  if (/caro|preço|preco|valor|desconto/.test(t)) { objecao = 'preço'; proximo = 'Isolar: é o valor mensal ou a 1ª? Mostrar total x parcial.'; etapa = 'Em Negociação'; }
  else if (/carência|carencia|parto|grávida|gravida|bebê|bebe/.test(t)) { objecao = 'carência/parto'; proximo = 'Não confirmar aproveitamento sem o Leonardo; pedir operadora atual e tempo de plano.'; etapa = 'Em Negociação'; }
  else if (/hospital|rede|médico|medico|clínica|clinica/.test(t)) { objecao = 'rede'; proximo = 'Enviar rede próxima do bairro e perguntar hospital de preferência.'; etapa = 'Em Negociação'; }
  else if (/documento|rg|cnh|comprovante|cnpj|mei/.test(t)) { objecao = 'documentação'; proximo = 'Pedir documento faltante e avisar o Leonardo na hora.'; etapa = 'Em Negociação'; }
  else if (/não quero|nao quero|sem interesse|para de|encerra/.test(t)) { objecao = 'recusa'; proximo = 'Encerrar educado, Perfil Inválido, sem follow-up.'; etapa = 'Perfil Inválido'; }
  else if (/quero|fechar|contratar|assinar|pagar/.test(t)) { objecao = 'intenção de fechar'; proximo = 'Confirmar plano escolhido e transferir pra digitação.'; etapa = 'Em Negociação'; }
  const resumo = String(texto || '').trim().slice(0, 180) || 'Sem mensagens ainda.';
  return { resumo, objecao, proximo, etapa, followUpHoras: etapa === 'Perfil Inválido' ? null : 2.5 };
}
export function distribuirVendedor(vendedores, indice) {
  const ativos = (vendedores || []).filter(v => v && v.ativo !== false);
  if (!ativos.length) return null;
  return ativos[Math.abs(indice || 0) % ativos.length];
}
export const CANAIS_FUTUROS = [
  { id: 'instagram', nome: 'Instagram Direct', status: 'futuro', nota: 'Caixa única quando ligar a conta comercial.' },
  { id: 'tiktok', nome: 'TikTok', status: 'futuro', nota: 'Posts diários já rodam; DM entra na caixa quando a API liberar.' },
  { id: 'email', nome: 'E-mail', status: 'futuro', nota: 'Histórico no card do cliente.' },
];

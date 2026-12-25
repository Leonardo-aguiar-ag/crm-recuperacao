import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dispararPushLeadNovo } from '../lib/push.js';
import { pushHandler } from '../lib/push-handler.js';
const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

import { LOGO_ASSETS } from '../lib/logo-assets.js';
function pngSize(nome){const b=Buffer.from(LOGO_ASSETS[nome].base64,'base64');return [b.readUInt32BE(16),b.readUInt32BE(20)];}
test('logo nova no login/header e icones PWA quadrados',()=>{
  assert.match(index,/logo-nd-hv\.png\?v=20261225-logo-limpa/);
  assert.deepEqual(pngSize('icon-192'),[192,192]);
  assert.deepEqual(pngSize('icon-512'),[512,512]);
  assert.deepEqual(pngSize('icon-maskable-512'),[512,512]);
  assert.ok(manifest.icons.every(i=>i.src.startsWith('/icon-')));
});
test('exportacao CSV sem CPF e sem e-mail',()=>{
  const trecho=index.slice(index.indexOf('async function exportarLeadsClientesCSV'),index.indexOf('async function exportBackup'));
  assert.doesNotMatch(trecho,/cpf|email/i);
  const lote=index.slice(index.indexOf("if(a==='exportar')"),index.indexOf("if(a==='whatsapp')"));
  assert.doesNotMatch(lote,/cpf|email/i);
});
test('trava de duplicado por telefone bloqueia sem override',()=>{
  assert.match(index,/Este telefone já está no lead/);
  assert.match(index,/Este telefone já está no cliente/);
  assert.doesNotMatch(index,/Criar mesmo assim/);
});
test('metas e comissao configuraveis sem valor inventado',()=>{
  const equipe=fs.readFileSync(new URL('../modules/crm-360-equipe-pos-venda.js',import.meta.url),'utf8');
  assert.match(equipe,/data-salvar-metas/);
  assert.match(equipe,/data-salvar-comissoes/);
  assert.match(equipe,/sem dado/);
});
const env={PUSH_ENABLED:'true',VAPID_PUBLIC_KEY:'pub',VAPID_PRIVATE_KEY:'priv',VAPID_SUBJECT:'mailto:x@y.z'};
test('push lead novo dispara so p/ responsavel e limpa expirada',async()=>{
  const patches=[];
  const db={query:async()=>[
    {id:'a',data:{uid:'u1',endpoint:'https://push.example/a',keys:{p256dh:'k',auth:'a'}}},
    {id:'b',data:{uid:'u1',endpoint:'https://push.example/b',keys:{p256dh:'k',auth:'a'},removidoEm:'x'}}],
    patchDoc:async(p,d)=>patches.push([p,d])};
  let chamadas=0;
  const r=await dispararPushLeadNovo(db,{uid:'u1',nome:'Maria',leadId:'l1',env,
    transporte:async()=>{chamadas++;const e=new Error('gone');e.statusCode=410;throw e;}});
  assert.equal(chamadas,1);assert.equal(r.falhas,1);assert.equal(patches.length,1);
});
test('push desligado nao dispara e GET nao vaza chave privada',async()=>{
  const r=await dispararPushLeadNovo(null,{uid:'u1',env:{}});
  assert.equal(r.estado,'nao-ativado');
  let status,body;
  const res={status(c){status=c;return this;},setHeader(){return this;},send(b){body=JSON.parse(b);}};
  await pushHandler({method:'GET',headers:{}},res,{env});
  assert.equal(status,200);assert.equal(body.vapidPublicKey,'pub');
  assert.doesNotMatch(JSON.stringify(body),/priv/);
});

﻿import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { validarRegistro, esCorreoValido, normalizarCorreo } from '../../shared/validacion-registro.mjs';
import { crearLimitadorReautenticacion as crear, SaturacionScryptError, SolicitudReautenticacionCanceladaError } from '../src/reautenticacion.js';
const password='Ficticia-Prueba17!';
const valid=(nombre)=>validarRegistro({nombre,correo:'a@example.test',contrasena:password});
const id=()=>randomUUID();
const defer=()=>{let resolve; const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const mail254='a'.repeat(64)+'@'+'b'.repeat(63)+'.'+'c'.repeat(63)+'.'+'d'.repeat(61);
test('HU07-U01 nombre Unicode y trim',()=>{for(const n of [' A ','😀','😀'.repeat(100)]){const r=valid(n);assert.equal(r.errores.nombre,undefined);assert.equal(r.nombre,n.trim());}});
test('HU07-U02 nombre vacío y límites',()=>{for(const n of ['', '\u2003', '😀'.repeat(101),null])assert.ok(valid(n).errores.nombre);});
test('HU07-U03 correo normalizado y límite',()=>{assert.equal(normalizarCorreo(' A@EXAMPLE.TEST '),'a@example.test');assert.equal(mail254.length,254);assert.ok(esCorreoValido(mail254));});
test('HU07-U04 correo inválido',()=>{for(const n of ['', 'a@', 'a@bad_domain.test',mail254+'a',null,7,{}])assert.equal(esCorreoValido(normalizarCorreo(n)),false);});
test('HU07-U05 cinco fallos y ventana',t=>{const l=crear(),u=id();let now=Date.now();t.mock.method(Date,'now',()=>now);for(let i=0;i<5;i++)l.reservar(u).finalizar(false);assert.equal(l.reservar(u).permitido,false);now+=900000;const r=l.reservar(u);assert.equal(r.permitido,true);r.finalizar();});
test('HU07-U06 cuotas compartidas entre sesiones',()=>{const a=crear(),b=crear(),u=id(),rs=Array.from({length:5},()=>a.reservar(u));try{assert.equal(b.reservar(u).permitido,false);const otro=b.reservar(id());assert.equal(otro.permitido,true);otro.finalizar();}finally{rs.forEach(r=>r.finalizar());}});
test('HU07-U07 máximo global y FIFO',async()=>{const l=crear(),g=defer(),started=[],rs=[],jobs=[];try{for(let i=0;i<8;i++){const r=l.reservar(id());rs.push(r);jobs.push(r.ejecutar(async()=>{started.push(i);await g.promise;}));}await Promise.resolve();assert.deepEqual(started,[0,1]);const r=l.reservar(id());rs.push(r);await assert.rejects(r.ejecutar(()=>assert.fail('no callback')),SaturacionScryptError);g.resolve();await Promise.all(jobs);assert.deepEqual(started,[0,1,2,3,4,5,6,7]);}finally{g.resolve();await Promise.allSettled(jobs);rs.forEach(r=>r.finalizar());}});
test('HU07-U08 recursos tras éxito/excepción',async()=>{const l=crear();for(const error of [false,true]){const r=l.reservar(id());try{if(error)await assert.rejects(r.ejecutar(()=>{throw Error('controlado');}));else assert.equal(await r.ejecutar(()=>42),42);}finally{r.finalizar();}}const r=l.reservar(id());try{assert.equal(await r.ejecutar(()=>true),true);}finally{r.finalizar();}});
test('HU07-U09 retirar pendiente abortada',async()=>{const l=crear(),g=defer(),rs=[l.reservar(id()),l.reservar(id()),l.reservar(id())],c=new AbortController();const jobs=rs.slice(0,2).map(r=>r.ejecutar(()=>g.promise));try{await Promise.resolve();const p=rs[2].ejecutar(()=>assert.fail('cancelada'),c.signal);c.abort();await assert.rejects(p,SolicitudReautenticacionCanceladaError);}finally{g.resolve();await Promise.allSettled(jobs);rs.forEach(r=>r.finalizar());}});
test('HU07-U10 solo false consume fallo ante error cancelación y saturación',async()=>{
 const l=crear(),u=id();
 const tryReserve=async(work)=>{const r=l.reservar(u);assert.equal(r.permitido,true);try{await work(r);}finally{r.finalizar(undefined);}};
 // Más de cinco errores técnicos no deben agotar la cuota ni bloquear recursos.
 for(let i=0;i<6;i++)await tryReserve(r=>assert.rejects(r.ejecutar(()=>{throw Error('FALLO_CONTROLADO');}),/FALLO_CONTROLADO/));
 const held=[],jobs=[],g=defer(),started=defer();let n=0;
 try{
 for(let i=0;i<8;i++){const r=l.reservar(id());held.push(r);jobs.push(r.ejecutar(async()=>{if(++n===2)started.resolve();await g.promise;}));}
 await started.promise;
 for(let i=0;i<6;i++)await tryReserve(r=>assert.rejects(r.ejecutar(()=>assert.fail('no callback')),SaturacionScryptError));
 g.resolve();await Promise.all(jobs);
 }finally{g.resolve();await Promise.allSettled(jobs);held.forEach(r=>r.finalizar());}
 const two=[],running=[],g2=defer();
 try{
 for(let i=0;i<2;i++){const r=l.reservar(id());two.push(r);running.push(r.ejecutar(()=>g2.promise));}
 for(let i=0;i<6;i++)await tryReserve(async r=>{const c=new AbortController();const p=r.ejecutar(()=>assert.fail('cancel callback'),c.signal);c.abort();await assert.rejects(p,SolicitudReautenticacionCanceladaError);});
 }finally{g2.resolve();await Promise.allSettled(running);two.forEach(r=>r.finalizar());}
 for(let i=0;i<5;i++){const r=l.reservar(u);assert.equal(r.permitido,true);assert.equal(await r.ejecutar(()=>false),false);r.finalizar(false);}
 assert.equal(l.reservar(u).permitido,false);
});

import { collection, doc, getDocs, updateDoc } from 'firebase/firestore';
import { db } from '../../services/firebase.js';
import { appState, saveAppState } from '../../services/app-store.js';
import { auth } from '../../services/firebase.js';
import { getSellablePieces } from '../../calculations/jobs.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const money = value => 'Bs ' + Number(value || 0).toLocaleString('es-BO',{minimumFractionDigits:2,maximumFractionDigits:2});
const fields = ['tipoRegistro','codigo','nombre','descripcion','precioVenta','colores','otrosColoresPedido','productoNombre'];
const CLOUDINARY_CLOUD_NAME='ixkzxqpv';
const CLOUDINARY_UPLOAD_PRESET='plastiqueria_productos';
let records = [];

function overrides() {
  if (!appState.settings || typeof appState.settings !== 'object') appState.settings = {};
  if (!appState.settings.catalogoPublicaciones || typeof appState.settings.catalogoPublicaciones !== 'object') appState.settings.catalogoPublicaciones = {};
  return appState.settings.catalogoPublicaciones;
}

function collections() {
  if(!Array.isArray(appState.settings.catalogoColecciones)) appState.settings.catalogoColecciones=[];
  return appState.settings.catalogoColecciones;
}
function collectionFor(id) { return collections().find(item=>item.id===id&&item.active!==false)||null; }
async function uploadCollectionIcon(file,id) {
  if(!file) return '';
  if(!auth?.currentUser) throw new Error('Debes iniciar sesión para subir el icono.');
  if(!['image/png','image/webp','image/svg+xml'].includes(file.type)) throw new Error('Usa un icono PNG, WebP o SVG. Para conservar transparencia, se recomienda PNG o SVG.');
  if(file.size>4*1024*1024) throw new Error('El icono debe pesar como máximo 4 MB.');
  const data=new FormData();data.append('file',file);data.append('upload_preset',CLOUDINARY_UPLOAD_PRESET);
  data.append('public_id','coleccion-'+String(id||'nueva').replace(/[^a-zA-Z0-9_-]/g,'-')+'-'+Date.now());
  const response=await fetch('https://api.cloudinary.com/v1_1/'+CLOUDINARY_CLOUD_NAME+'/image/upload',{method:'POST',body:data});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.secure_url) throw new Error(result?.error?.message||'Cloudinary no pudo guardar el icono.');
  return result.secure_url;
}
function collectionMetadata(id) { const item=collectionFor(id);return item?{id:item.id,nombre:item.nombre,iconUrl:item.iconUrl||'',overlayUrl:item.overlayUrl||''}:null; }
async function uploadCollectionZoomLogo(file,id) {
  if(!file) return '';
  if(!auth?.currentUser) throw new Error('Debes iniciar sesión para subir el logo.');
  if(!['image/png','image/webp','image/svg+xml'].includes(file.type)) throw new Error('Usa un logo PNG, WebP o SVG con transparencia.');
  if(file.size>4*1024*1024) throw new Error('El logo debe pesar como máximo 4 MB.');
  const data=new FormData();data.append('file',file);data.append('upload_preset',CLOUDINARY_UPLOAD_PRESET);
  data.append('public_id','coleccion-logo-zoom-'+String(id||'nueva').replace(/[^a-zA-Z0-9_-]/g,'-')+'-'+Date.now());
  const response=await fetch('https://api.cloudinary.com/v1_1/'+CLOUDINARY_CLOUD_NAME+'/image/upload',{method:'POST',body:data});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.secure_url) throw new Error(result?.error?.message||'Cloudinary no pudo guardar el logo.');
  return result.secure_url;
}
async function syncCollectionToPublicDocs(id,metadata) {
  const affected=records.filter(record=>(overrides()[record.id]?.collectionId||record.coleccionCatalogo?.id||'')===id&&!record._archived);
  await Promise.all(affected.map(record=>updateDoc(doc(db,'catalogo_publico',record.id),{coleccionCatalogo:metadata})));
}

function safeFields(source={}) {
  const result={};
  for(const key of fields) if(source[key]!==undefined) result[key]=source[key];
  result.colores=Array.isArray(result.colores)?result.colores.map(x=>String(x).trim()).filter(Boolean).slice(0,30):[];
  result.precioVenta=Math.max(0,Number(result.precioVenta||0));
  return result;
}
function setSourcePublished(id,visible) {
  const product=appState.products.find(item=>'producto_'+String(item.id).replace(/[^a-zA-Z0-9_-]/g,'_')===id);
  if(product) product.publicadoCatalogo=visible;
  const job=appState.jobs.find(item=>'trabajo_'+String(item.id).replace(/[^a-zA-Z0-9_-]/g,'_')===id);
  if(job?.data) {
    job.data.catalogoPublicado=visible;
    job.data.catalogoProductoId=job.data.catalogoProductoId||job.data.productoId||job.data.productId||job.data.producto?.id||'';
  }
}
function sourceName(id,record) {
  const product=appState.products.find(item=>'producto_'+String(item.id).replace(/[^a-zA-Z0-9_-]/g,'_')===id);
  const job=appState.jobs.find(item=>'trabajo_'+String(item.id).replace(/[^a-zA-Z0-9_-]/g,'_')===id);
  return product?.nombre||job?.data?.nombre||record.nombre||'Publicación';
}

// Costo unitario sin ganancia: usa costoTotal (antes de ganancia) y piezas vendibles.
// Para un producto con varios trabajos, calcula el promedio ponderado por unidades.
function catalogCostBasis(record) {
  const jobId = appState.jobs.find(item=>'trabajo_'+String(item.id).replace(/[^a-zA-Z0-9_-]/g,'_')===record.id)?.id;
  const product = appState.products.find(item=>'producto_'+String(item.id).replace(/[^a-zA-Z0-9_-]/g,'_')===record.id);
  let sourceJobs = [];
  if (jobId) {
    sourceJobs = appState.jobs.filter(item=>item.id===jobId);
  } else if (product) {
    sourceJobs = appState.jobs.filter(job => {
      const data = job?.data || {};
      const linkedId = data.catalogoProductoId || data.productoId || data.productId || data.producto?.id;
      return String(linkedId || '') === String(product.id);
    });
  }
  const valid = sourceJobs.map(job => {
    const quantity = getSellablePieces(job);
    const totalCost = Number(job?.calc?.costoTotal);
    return Number.isFinite(totalCost) && totalCost > 0 && quantity > 0
      ? { totalCost, quantity } : null;
  }).filter(Boolean);
  const totalCost = valid.reduce((sum,row)=>sum+row.totalCost,0);
  const totalPieces = valid.reduce((sum,row)=>sum+row.quantity,0);
  return totalPieces > 0 ? { unitCost: totalCost / totalPieces, totalPieces, jobs: valid.length } : null;
}
function weeklyOfferAmounts(unitCost,publishedPrice,percentage) {
  const costCents=Math.round(Number(unitCost)*100);
  const publishedPriceCents=Math.round(Number(publishedPrice)*100);
  const discountCents=Math.round(costCents*Number(percentage)/100);
  return {cost:costCents/100,publishedPrice:publishedPriceCents/100,discount:discountCents/100,offer:(publishedPriceCents-discountCents)/100};
}
async function loadRecords() {
  if(!db) throw new Error('Firebase no está configurado.');
  const snapshot=await getDocs(collection(db,'catalogo_publico'));
  const stored=overrides();
  const live=snapshot.docs.map(doc=>({id:doc.id,...doc.data()}));
  const liveIds=new Set(live.map(item=>item.id));
  const archived=Object.entries(stored).filter(([id,value])=>value?.visible===false&&!liveIds.has(id))
    .map(([id,value])=>({id,...safeFields(value.fields||{}),_archived:true}));
  records=[...live,...archived].map(record=>{
    const override=stored[record.id];
    const merged=override?.fields?{...record,...safeFields(override.fields)}:record;
    const collectionId=override?.collectionId||record.coleccionCatalogo?.id||'';
    return {...merged,collectionId,coleccionCatalogo:collectionMetadata(collectionId)||record.coleccionCatalogo||null};
  }).sort((a,b)=>String(a.nombre||'').localeCompare(String(b.nombre||''),'es'));
}
function renderList(root) {
  const term=root.querySelector('#catalog-admin-search').value.trim().toLocaleLowerCase('es');
  const status=root.querySelector('#catalog-admin-status').value;
  const filtered=records.filter(item=>{
    const archived=item._archived||overrides()[item.id]?.visible===false;
    if(status==='publicadas'&&archived)return false;
    if(status==='retiradas'&&!archived)return false;
    return [item.nombre,item.codigo,item.descripcion,item.id].join(' ').toLocaleLowerCase('es').includes(term);
  });
  root.querySelector('#catalog-admin-count').textContent=filtered.length+' publicaciones';
  root.querySelector('#catalog-admin-list').innerHTML=filtered.length?filtered.map(item=>{
    const archived=item._archived||overrides()[item.id]?.visible===false;
    const image=item.imagenUrl?'<img src="'+esc(item.imagenUrl)+'" alt="" loading="lazy">':'<div class="catalog-admin-no-image">AM3D</div>';
    const season=item.coleccionCatalogo;
    const seasonTag=season?'<span class="catalog-admin-collection-tag">'+(season.iconUrl?'<img src="'+esc(season.iconUrl)+'" alt="">':'')+esc(season.nombre)+'</span>':'';
    const promo=item.productoSemana;
    const promoActive=promo&&Date.parse(promo.fin)>Date.now();
    const promoTag=promoActive?'<span class="catalog-weekly-admin-tag">★ PRODUCTO DE LA SEMANA · -'+esc(promo.descuentoPorcentaje)+'%</span>':(promo?'<span class="catalog-weekly-admin-expired">OFERTA VENCIDA</span>':'');
    const actions=archived?'':'<button type="button" class="management-button secondary" data-catalog-collection="'+esc(item.id)+'">Asignar colección</button><button type="button" class="management-button secondary" data-catalog-weekly="'+esc(item.id)+'">'+(promoActive?'Editar oferta semanal':'Producto de la semana')+'</button>';
    return '<article class="catalog-admin-card"><div class="catalog-admin-thumb">'+image+'</div><div class="catalog-admin-info"><span class="catalog-admin-status '+(archived?'is-hidden':'is-live')+'">'+(archived?'RETIRADA':'PUBLICADA')+'</span>'+promoTag+seasonTag+'<h3>'+esc(item.nombre||'Publicación')+'</h3><small>'+esc(item.codigo||item.id)+' · '+(item.tipoRegistro==='trabajo'?'Trabajo':'Producto')+'</small><strong>'+money(item.precioVenta)+'</strong><p>'+esc(item.descripcion||'Sin descripción')+'</p></div><div class="catalog-admin-actions">'+actions+'<button type="button" class="management-button secondary" data-catalog-edit="'+esc(item.id)+'">Editar</button><button type="button" class="management-button '+(archived?'':'danger')+'" data-catalog-toggle="'+esc(item.id)+'">'+(archived?'Volver a publicar':'Retirar')+'</button></div></article>';
  }).join(''):'<p class="management-empty">No hay publicaciones en esta vista.</p>';
}
function openEditor(root,record) {
  const dialog=document.createElement('dialog');
  dialog.className='management-form-dialog catalog-admin-dialog';
  const colors=Array.isArray(record.colores)?record.colores.join(', '):'';
  dialog.innerHTML='<form class="management-dialog-form"><div class="management-dialog-heading"><div><p class="eyebrow">GESTIÓN DEL CATÁLOGO</p><h3>Editar publicación</h3><p>Los cambios afectan la ficha pública, no el costo ni el historial del taller.</p></div><button type="button" class="management-dialog-close" data-close>×</button></div><label class="management-field">Nombre público<input name="nombre" maxlength="160" required></label><label class="management-field">Código visible<input name="codigo" maxlength="80"></label><label class="management-field">Descripción pública<textarea name="descripcion" rows="4" maxlength="1200"></textarea></label><label class="management-field">Precio público (Bs)<input name="precioVenta" type="number" min="0" step="0.01" required></label><p class="catalog-image-note">La fotografía se toma del producto registrado en PLASTIQUERA. Para cambiarla, edita la imagen del producto.</p><label class="management-field">Colores disponibles<input name="colores" placeholder="Negro, blanco, rojo"><small>Separa los colores con comas.</small></label><label class="catalog-publish-other-colors"><input name="otrosColoresPedido" type="checkbox"> Mostrar «Otros colores disponibles a pedido»</label><label class="management-field">Temporada o colección<select name="collectionId"><option value="">Sin colección especial</option>'+collections().map(item=>'<option value="'+esc(item.id)+'">'+esc(item.nombre)+'</option>').join('')+'</select><small>Las publicaciones de una colección se muestran primero en el catálogo.</small></label><p class="management-dialog-error" hidden role="alert"></p><div class="management-dialog-actions"><button type="button" class="management-button secondary" data-close>Cancelar</button><button type="submit" class="management-button">Guardar cambios</button></div></form>';
  const form=dialog.querySelector('form');
  form.elements.nombre.value=record.nombre||'';
  form.elements.codigo.value=record.codigo||'';
  form.elements.descripcion.value=record.descripcion||'';
  form.elements.precioVenta.value=Number(record.precioVenta||0);
  form.elements.colores.value=colors;
  form.elements.otrosColoresPedido.checked=record.otrosColoresPedido===true;
  form.elements.collectionId.value=record.collectionId||'';
  dialog.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const error=dialog.querySelector('.management-dialog-error');
    const price=Number(form.elements.precioVenta.value);
    if(!Number.isFinite(price)||price<0){error.textContent='El precio debe ser un valor válido.';error.hidden=false;return;}
    const previous=JSON.parse(JSON.stringify(overrides()[record.id]||{}));
    const nextFields=safeFields({
      tipoRegistro:record.tipoRegistro||'producto',
      codigo:form.elements.codigo.value.trim(),
      nombre:form.elements.nombre.value.trim(),
      descripcion:form.elements.descripcion.value.trim(),
      precioVenta:price,
      colores:form.elements.colores.value.split(',').map(x=>x.trim()).filter(Boolean),
      otrosColoresPedido:form.elements.otrosColoresPedido.checked,
      productoNombre:record.productoNombre||record.nombre||'',
    });
    const collectionId=form.elements.collectionId.value;
    const nextCollection=collectionMetadata(collectionId);
    overrides()[record.id]={...previous,visible:previous.visible!==false,fields:nextFields,collectionId};
    const submit=form.querySelector('[type="submit"]');
    submit.disabled=true;submit.textContent='Guardando…';
    try {
      const saved=await saveAppState();
      if(!saved)throw new Error('Firestore no confirmó el guardado.');
      if(!record._archived) await updateDoc(doc(db,'catalogo_publico',record.id),{coleccionCatalogo:nextCollection});
      dialog.close();
      await loadRecords();
      renderList(root);renderCollections(root);
      root.querySelector('#catalog-admin-feedback').hidden=false;
      root.querySelector('#catalog-admin-feedback').textContent='Publicación actualizada y sincronizada.';
    } catch(err) {
      overrides()[record.id]=previous;
      error.textContent='No se pudo guardar: '+err.message;error.hidden=false;
      submit.disabled=false;submit.textContent='Guardar cambios';
    }
  });
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  document.body.append(dialog);
  dialog.showModal();
}


function showAdminFeedback(root,message) {
  const feedback=root.querySelector('#catalog-admin-feedback');
  feedback.hidden=false;feedback.textContent=message;
}
function openCollectionAssignment(root,record) {
  const dialog=document.createElement('dialog');dialog.className='management-form-dialog catalog-admin-dialog';
  dialog.innerHTML='<form class="management-dialog-form"><div class="management-dialog-heading"><div><p class="eyebrow">DESTACAR EN CATÁLOGO</p><h3>Asignar colección</h3><p>'+esc(record.nombre||'Publicación')+'</p></div><button type="button" class="management-dialog-close" data-close>×</button></div><label class="management-field">Colección<select name="collectionId"><option value="">Sin colección especial</option>'+collections().map(item=>'<option value="'+esc(item.id)+'">'+esc(item.nombre)+'</option>').join('')+'</select></label><p class="management-dialog-error" hidden role="alert"></p><div class="management-dialog-actions"><button type="button" class="management-button secondary" data-close>Cancelar</button><button type="submit" class="management-button">Guardar selección</button></div></form>';
  const form=dialog.querySelector('form');form.elements.collectionId.value=record.collectionId||'';
  dialog.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
  form.addEventListener('submit',async event=>{
    event.preventDefault();const error=dialog.querySelector('.management-dialog-error');const submit=form.querySelector('[type="submit"]');
    const id=form.elements.collectionId.value;const metadata=collectionMetadata(id);const previous=JSON.parse(JSON.stringify(overrides()[record.id]||{}));
    submit.disabled=true;submit.textContent='Guardando…';
    try {
      overrides()[record.id]={...previous,collectionId:id};
      const saved=await saveAppState();if(!saved)throw new Error('Firestore no confirmó el guardado.');
      await updateDoc(doc(db,'catalogo_publico',record.id),{coleccionCatalogo:metadata});
      dialog.close();await loadRecords();renderList(root);renderCollections(root);
      showAdminFeedback(root,metadata?'Publicación asignada a «'+metadata.nombre+'».':'Publicación retirada de su colección.');
    } catch(err) {
      overrides()[record.id]=previous;error.textContent='No se pudo guardar: '+err.message;error.hidden=false;submit.disabled=false;submit.textContent='Guardar selección';
    }
  });
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});document.body.append(dialog);dialog.showModal();
}
function openWeeklyOffer(root,record) {
  const current=record.productoSemana&&Date.parse(record.productoSemana.fin)>Date.now()?record.productoSemana:null;
  const costBasis=catalogCostBasis(record);
  const dialog=document.createElement('dialog');dialog.className='management-form-dialog catalog-admin-dialog';
  const salePrice=Number(record.precioVenta);
  const hasSalePrice=Number.isFinite(salePrice)&&salePrice>0;
  dialog.innerHTML='<form class="management-dialog-form"><div class="management-dialog-heading"><div><p class="eyebrow">PROMOCIÓN DESTACADA</p><h3>Producto de la semana</h3><p>'+esc(record.nombre||'Publicación')+'</p></div><button type="button" class="management-dialog-close" data-close>×</button></div><div class="catalog-weekly-base-price">Precio final de venta: <strong>'+(hasSalePrice?money(salePrice):'No disponible')+'</strong><small>Este es el precio original publicado en el catálogo; no se modifica.</small></div><div class="catalog-weekly-base-price">Costo unitario sin ganancia: <strong>'+(costBasis?money(costBasis.unitCost):'No disponible')+'</strong>'+(costBasis?'<small>Costo de elaboración por unidad, calculado con '+costBasis.totalPieces+' pieza(s) vendible(s) en '+costBasis.jobs+' trabajo(s).</small>':'<small>No hay trabajos vinculados con costo de producción registrado. No se puede calcular una oferta fiable.</small>')+'</div><label class="management-field">Descuento (%)<input name="discount" type="number" min="1" max="90" step="1" required placeholder="Ej. 15" '+(costBasis&&hasSalePrice?'':'disabled')+'><small>Descuento = costo de elaboración unitario × porcentaje ÷ 100. Ese importe se resta del precio original publicado. La promoción dura siete días exactos.</small></label><div class="catalog-weekly-price-preview" aria-live="polite"></div><p class="catalog-weekly-single-note">Solo puede haber un producto de la semana activo a la vez. Al activar otro, la oferta anterior termina. El precio normal de catálogo no se modifica.</p><p class="management-dialog-error" hidden role="alert"></p><div class="management-dialog-actions"><button type="button" class="management-button secondary" data-close>Cancelar</button><button type="submit" class="management-button" '+(costBasis&&hasSalePrice?'':'disabled')+'>Activar por 7 días</button></div></form>';
  const form=dialog.querySelector('form');form.elements.discount.value=current?.descuentoPorcentaje||'';
  const preview=dialog.querySelector('.catalog-weekly-price-preview');
  const updatePreview=()=>{const pct=Number(form.elements.discount.value);if(costBasis&&hasSalePrice&&pct>=1&&pct<=90){const amounts=weeklyOfferAmounts(costBasis.unitCost,salePrice,pct);preview.innerHTML='<span>Costo unitario × '+pct+' % ÷ 100</span><strong>'+money(amounts.discount)+'</strong><small>Precio original publicado: '+money(amounts.publishedPrice)+' − descuento: '+money(amounts.discount)+' = <b>Precio promocional: '+money(amounts.offer)+'</b></small>';}else preview.textContent=costBasis&&hasSalePrice?'Introduce un descuento entre 1 % y 90 %.':'Se necesita un costo registrado y un precio original publicado válido.';};
  form.elements.discount.addEventListener('input',updatePreview);updatePreview();
  dialog.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
  form.addEventListener('submit',async event=>{
    event.preventDefault();const error=dialog.querySelector('.management-dialog-error');const submit=form.querySelector('[type="submit"]');const pct=Number(form.elements.discount.value);
    if(!costBasis){error.textContent='No se encontró un costo total válido en los trabajos vinculados.';error.hidden=false;return;}
    if(!hasSalePrice){error.textContent='La publicación no tiene un precio final de venta válido.';error.hidden=false;return;}
    if(!Number.isInteger(pct)||pct<1||pct>90){error.textContent='El descuento debe ser un número entero entre 1 % y 90 %.';error.hidden=false;return;}
    const now=Date.now();const amounts=weeklyOfferAmounts(costBasis.unitCost,salePrice,pct);
    if(amounts.discount<=0||amounts.offer<=0){error.textContent='El importe del descuento no puede ser igual o superior al precio original publicado.';error.hidden=false;return;}
    const promo={descuentoPorcentaje:pct,costoBase:amounts.cost,montoDescuento:amounts.discount,precioAnterior:amounts.publishedPrice,precioOferta:amounts.offer,piezasBase:costBasis.totalPieces,inicio:new Date(now).toISOString(),fin:new Date(now+7*24*60*60*1000).toISOString()};
    const previousOverrides=JSON.parse(JSON.stringify(overrides()));
    submit.disabled=true;submit.textContent='Activando…';
    try {
      for(const item of records) {
        if(item._archived)continue;
        if(item.id===record.id) {
          await updateDoc(doc(db,'catalogo_publico',item.id),{productoSemana:promo});
          overrides()[item.id]={...(overrides()[item.id]||{}),productoSemana:promo};
        } else if(item.productoSemana) {
          await updateDoc(doc(db,'catalogo_publico',item.id),{productoSemana:null});
          if(overrides()[item.id]?.productoSemana)delete overrides()[item.id].productoSemana;
        }
      }
      const saved=await saveAppState();if(!saved)throw new Error('Firestore no confirmó la promoción.');
      dialog.close();await loadRecords();renderList(root);renderCollections(root);
      showAdminFeedback(root,'«'+record.nombre+'» es ahora el producto de la semana con un descuento equivalente al '+pct+' % del costo de elaboración, restado del precio original publicado, durante siete días.');
    } catch(err) {
      appState.settings.catalogoPublicaciones=previousOverrides;
      await Promise.all(records.filter(item=>!item._archived).map(item=>updateDoc(doc(db,'catalogo_publico',item.id),{productoSemana:item.productoSemana||null}).catch(()=>null)));
      error.textContent='No se pudo activar la promoción: '+err.message;error.hidden=false;submit.disabled=false;submit.textContent='Activar por 7 días';
    }
  });
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});document.body.append(dialog);dialog.showModal();
}

function renderCollections(root) {
  const target=root.querySelector('#catalog-collections-list');
  target.innerHTML=collections().length?collections().map(item=>{
    const total=records.filter(record=>record.collectionId===item.id&&!record._archived).length;
    return '<article class="catalog-collection-admin-item">'+(item.iconUrl?'<img src="'+esc(item.iconUrl)+'" alt="">':'<span class="catalog-collection-admin-placeholder">✦</span>')+'<div><strong>'+esc(item.nombre)+'</strong><small>'+total+' publicaciones asignadas'+(item.overlayUrl?' · Logo de zoom configurado':' · Sin logo de zoom')+'</small></div><div class="catalog-collection-admin-actions"><button type="button" class="management-button secondary" data-collection-edit="'+esc(item.id)+'">Editar</button><button type="button" class="management-button danger" data-collection-delete="'+esc(item.id)+'">Eliminar</button></div></article>';
  }).join(''):'<p class="management-empty">Todavía no hay temporadas o colecciones creadas.</p>';
}
function openCollectionEditor(root,item=null) {
  const dialog=document.createElement('dialog');dialog.className='management-form-dialog catalog-admin-dialog';
  dialog.innerHTML='<form class="management-dialog-form"><div class="management-dialog-heading"><div><p class="eyebrow">TEMPORADAS Y COLECCIONES</p><h3>'+(item?'Editar colección':'Nueva colección')+'</h3><p>El icono identifica la colección. El logo adicional aparece sobre las fotos solo al ampliarlas.</p></div><button type="button" class="management-dialog-close" data-close>×</button></div><label class="management-field">Nombre de la colección<input name="nombre" maxlength="60" required placeholder="Ej. Navidad 2026"></label><label class="management-field">Icono de colección<input name="icono" type="file" accept="image/png,image/webp,image/svg+xml"><small>PNG, WebP o SVG · máximo 4 MB. Si no eliges otro archivo, se conserva el icono actual.</small></label><div class="catalog-collection-icon-preview">'+(item?.iconUrl?'<img src="'+esc(item.iconUrl)+'" alt="Vista previa del icono">':'<span>Vista previa del icono</span>')+'</div><label class="management-field">Logo transparente para el zoom<input name="logoZoom" type="file" accept="image/png,image/webp,image/svg+xml"><small>PNG, WebP o SVG con transparencia · máximo 4 MB. Solo aparecerá en la vista ampliada.</small></label><div class="catalog-collection-zoom-logo-preview">'+(item?.overlayUrl?'<img src="'+esc(item.overlayUrl)+'" alt="Vista previa del logo">':'<span>Vista previa del logo para zoom</span>')+'</div><label class="catalog-collection-remove-logo"><input name="removeLogoZoom" type="checkbox"> Quitar el logo de zoom actual</label><p class="management-dialog-error" hidden role="alert"></p><div class="management-dialog-actions"><button type="button" class="management-button secondary" data-close>Cancelar</button><button type="submit" class="management-button">Guardar colección</button></div></form>';
  const form=dialog.querySelector('form');form.elements.nombre.value=item?.nombre||'';
  form.elements.icono.addEventListener('change',()=>{const file=form.elements.icono.files?.[0];if(file){const url=URL.createObjectURL(file);dialog.querySelector('.catalog-collection-icon-preview').innerHTML='<img src="'+url+'" alt="Vista previa del icono">';}});
  form.elements.logoZoom.addEventListener('change',()=>{const file=form.elements.logoZoom.files?.[0];if(file){form.elements.removeLogoZoom.checked=false;const url=URL.createObjectURL(file);dialog.querySelector('.catalog-collection-zoom-logo-preview').innerHTML='<img src="'+url+'" alt="Vista previa del logo">';}});
  form.elements.removeLogoZoom.addEventListener('change',()=>{if(form.elements.removeLogoZoom.checked){form.elements.logoZoom.value='';dialog.querySelector('.catalog-collection-zoom-logo-preview').innerHTML='<span>El logo se quitará al guardar</span>';}});
  dialog.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
  form.addEventListener('submit',async event=>{
    event.preventDefault();const error=dialog.querySelector('.management-dialog-error');const submit=form.querySelector('[type="submit"]');submit.disabled=true;submit.textContent='Guardando…';
    const id=item?.id||('coleccion_'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)));const previous=JSON.parse(JSON.stringify(collections()));
    try {
      const file=form.elements.icono.files?.[0];const iconUrl=file?await uploadCollectionIcon(file,id):(item?.iconUrl||'');
      const logoFile=form.elements.logoZoom.files?.[0];const overlayUrl=form.elements.removeLogoZoom.checked?'':(logoFile?await uploadCollectionZoomLogo(logoFile,id):(item?.overlayUrl||''));
      const next={id,nombre:form.elements.nombre.value.trim(),iconUrl,overlayUrl,active:true};if(!next.nombre)throw new Error('Escribe un nombre para la colección.');
      const list=collections();const index=list.findIndex(entry=>entry.id===id);if(index>=0)list[index]=next;else list.push(next);
      const saved=await saveAppState();if(!saved)throw new Error('Firestore no confirmó el guardado.');
      if(item)await syncCollectionToPublicDocs(id,next);
      dialog.close();renderCollections(root);renderList(root);root.querySelector('#catalog-admin-feedback').hidden=false;root.querySelector('#catalog-admin-feedback').textContent='Colección guardada y sincronizada.';
    } catch(err) {appState.settings.catalogoColecciones=previous;error.textContent='No se pudo guardar: '+err.message;error.hidden=false;submit.disabled=false;submit.textContent='Guardar colección';}
  });
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});document.body.append(dialog);dialog.showModal();
}
async function deleteCollection(root,id) {
  const item=collectionFor(id);if(!item)return;if(!confirm('¿Eliminar la colección "'+item.nombre+'"? Las publicaciones no se borrarán; quedarán sin colección.'))return;
  const previousCollections=JSON.parse(JSON.stringify(collections()));const previousOverrides=JSON.parse(JSON.stringify(overrides()));
  try {
    appState.settings.catalogoColecciones=collections().filter(entry=>entry.id!==id);
    for(const record of records)if(record.collectionId===id){overrides()[record.id]={...(overrides()[record.id]||{}),collectionId:''};if(!record._archived)await updateDoc(doc(db,'catalogo_publico',record.id),{coleccionCatalogo:null});}
    const saved=await saveAppState();if(!saved)throw new Error('Firestore no confirmó el guardado.');
    await loadRecords();renderCollections(root);renderList(root);root.querySelector('#catalog-admin-feedback').hidden=false;root.querySelector('#catalog-admin-feedback').textContent='Colección eliminada. Las publicaciones se conservaron.';
  } catch(error) {appState.settings.catalogoColecciones=previousCollections;appState.settings.catalogoPublicaciones=previousOverrides;alert('No se pudo eliminar la colección: '+error.message);}
}

export async function renderCatalogManagement(root) {
  root.innerHTML='<section class="management-module catalog-admin-module"><div class="management-heading"><div><p class="eyebrow">CATÁLOGO PÚBLICO</p><h2>Gestionar publicaciones</h2><p>Edita precios, descripciones, colores e imágenes. Retira publicaciones sin borrar tus productos ni trabajos.</p></div><a class="management-button secondary" href="'+import.meta.env.BASE_URL+'#catalogo" target="_blank" rel="noopener">↗ Ver catálogo público</a></div><div id="catalog-admin-feedback" class="management-message" role="status" hidden></div><section class="management-card catalog-collections-manager"><div class="catalog-collections-heading"><div><h3>Temporadas y colecciones</h3><p>Crea campañas como Navidad, Día de la Madre o colecciones especiales. El icono transparente se muestra sobre las publicaciones asignadas.</p></div><button type="button" class="management-button" id="catalog-new-collection">+ Nueva colección</button></div><div id="catalog-collections-list" class="catalog-collections-list"></div></section><section class="management-card catalog-admin-toolbar"><label class="management-field">Buscar<input id="catalog-admin-search" type="search" placeholder="Nombre, código o descripción"></label><label class="management-field">Estado<select id="catalog-admin-status"><option value="">Todas</option><option value="publicadas">Publicadas</option><option value="retiradas">Retiradas</option></select></label><strong id="catalog-admin-count"></strong></section><div id="catalog-admin-list" class="catalog-admin-list"><p class="management-empty">Cargando publicaciones…</p></div></section>';
  try { await loadRecords(); }
  catch(error) { root.querySelector('#catalog-admin-list').innerHTML='<p class="management-empty">No se pudo leer el catálogo público: '+esc(error.message)+'</p>'; return; }
  renderList(root);renderCollections(root);
  root.querySelector('#catalog-new-collection').addEventListener('click',()=>openCollectionEditor(root));
  root.querySelector('#catalog-collections-list').addEventListener('click',event=>{const edit=event.target.closest('[data-collection-edit]');const remove=event.target.closest('[data-collection-delete]');if(edit){const item=collectionFor(edit.dataset.collectionEdit);if(item)openCollectionEditor(root,item);}if(remove)deleteCollection(root,remove.dataset.collectionDelete);});
  root.querySelector('#catalog-admin-search').addEventListener('input',()=>renderList(root));
  root.querySelector('#catalog-admin-status').addEventListener('change',()=>renderList(root));
  root.querySelector('#catalog-admin-list').addEventListener('click',async event=>{
    const edit=event.target.closest('[data-catalog-edit]');
    const toggle=event.target.closest('[data-catalog-toggle]');
    const assign=event.target.closest('[data-catalog-collection]');
    const weekly=event.target.closest('[data-catalog-weekly]');
    if(assign) {const record=records.find(item=>item.id===assign.dataset.catalogCollection);if(record)openCollectionAssignment(root,record);return;}
    if(weekly) {const record=records.find(item=>item.id===weekly.dataset.catalogWeekly);if(record)openWeeklyOffer(root,record);return;}
    if(edit) {
      const record=records.find(item=>item.id===edit.dataset.catalogEdit);
      if(record)openEditor(root,record);
      return;
    }
    if(toggle) {
      const record=records.find(item=>item.id===toggle.dataset.catalogToggle);
      if(!record)return;
      const archived=record._archived||overrides()[record.id]?.visible===false;
      const nextVisible=archived;
      if(!confirm(nextVisible?'¿Volver a publicar esta ficha?':'¿Retirar esta publicación del catálogo público? El producto y el trabajo original se conservarán.'))return;
      const previous=JSON.parse(JSON.stringify(overrides()[record.id]||{}));
      overrides()[record.id]={...previous,visible:nextVisible,fields:safeFields(previous.fields||record)};
      setSourcePublished(record.id,nextVisible);
      try {
        const saved=await saveAppState();
        if(!saved)throw new Error('Firestore no confirmó el cambio.');
        await loadRecords();renderList(root);renderCollections(root);
        root.querySelector('#catalog-admin-feedback').hidden=false;
        root.querySelector('#catalog-admin-feedback').textContent=nextVisible?'Publicación activada.':'Publicación retirada. El registro original se mantiene.';
      } catch(error) {
        overrides()[record.id]=previous;
        setSourcePublished(record.id,!nextVisible);
        alert('No se pudo actualizar la publicación: '+error.message);
      }
    }
  });
}

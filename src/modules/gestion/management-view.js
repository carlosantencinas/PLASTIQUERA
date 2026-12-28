import JsBarcode from 'jsbarcode';
import { getMostUsedFilament, filamentColorCode, buildProductCode } from '../../calculations/product-codes.js';
import { normalizePurchaseQuantity } from '../../calculations/inventory.js';
import { uploadProductImage } from '../../services/product-images.js';
import { appState, saveAppState, exportBackup, importBackup, makeId, DEFAULT_SETTINGS } from '../../services/app-store.js';
import { inventoryState, applyProductionBatchMaterials, reverseProductionBatchMaterials } from '../../services/inventory-store.js';
import { getProductStock, getJobSellableQuantity, assertJobCanSell, assertJobVariantCanSell, assertProductCanMove, consignmentBalance, positiveInteger, assertVariantCanMove, getProductVariantStock, assertProductionBatchCanReverse, createProductionBatch, reverseProductionBatch } from '../../calculations/commerce.js';
import { isProductCodeAvailable, validateVariantInput, getProductVariants } from '../../calculations/product-variants.js';
import { getProductionBatchMaterialConsumptions } from '../../calculations/production-consumption.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = value => 'Bs ' + Number(value || 0).toLocaleString('es-BO',{minimumFractionDigits:2,maximumFractionDigits:2});
const dateText = value => value ? new Date(value).toLocaleDateString('es-BO') : '—';
const dateValue = value => { const d = value ? new Date(value) : new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const pieces = job => getJobSellableQuantity(job);
const jobIdsFor = productId => appState.jobs.filter(j => j.data?.productoId === productId);
const stockFor = productId => getProductStock(productId, appState.jobs, appState.sales, appState.consignments);
const availableFor = productId => stockFor(productId).available;
const getProduct = id => appState.products.find(p => p.id === id);
const getJob = id => appState.jobs.find(j => j.id === id);
const findClientByName = (name, type) => { const key=String(name||'').trim().toLocaleLowerCase('es'); const matches=appState.clients.filter(client=>String(client.nombre||'').trim().toLocaleLowerCase('es')===key&&(!type||client.tipo===type)); return matches.length===1?matches[0]:null; };
const notify = message => { const node=document.querySelector('#management-message'); if(node){node.textContent=message;node.hidden=false;setTimeout(()=>node.hidden=true,2600);} };
async function requestProductionBatchOptions(job, consumptions) {
  const materials=inventoryState.materials.filter(item=>item.categoria==='Filamento'&&item.unidad==='g');
  const rows=consumptions.map((row,index)=>{
    const original=inventoryState.materials.find(item=>item.id===row.materialId);
    return `<div class="batch-change-row"><label><input type="checkbox" data-change-material="${index}"> Cambiar ${esc(original?.nombre||'material')} (${row.grams.toFixed(1)} g)</label><select data-material-choice="${index}" disabled><option value="">Selecciona filamento</option>${materials.map(item=>`<option value="${esc(item.id)}" ${item.id===row.materialId?'selected':''}>${esc(item.nombre)} · ${Number(item.stock||0).toFixed(1)} g</option>`).join('')}</select></div>`;
  }).join('');
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='production-batch-dialog';
    dialog.innerHTML=`<form method="dialog" class="production-batch-form">
      <div class="production-batch-head"><p class="eyebrow">PRODUCCIÓN</p><h3>Agregar producción al mismo trabajo</h3><p>Se conservará esta cotización y producto. El consumo de filamento se calculará con la receta original.</p></div>
      <div class="batch-quantity-fields"><label>Cantidad adicional a producir<input name="produced" type="number" min="1" step="1" value="1" required></label><label>Piezas fallidas<input name="failed" type="number" min="0" step="1" value="0" required></label></div>
      <label class="batch-change-toggle"><input type="checkbox" id="batch-material-change"> Cambiar material o color</label>
      <div class="batch-material-fields" hidden>${rows||'<p>No hay materiales para modificar.</p>'}</div>
      <div class="production-batch-actions"><button type="button" class="management-button secondary" data-batch-cancel>Cancelar</button><button type="submit" class="management-button">Agregar producción</button></div>
    </form>`;
    const materialToggle=dialog.querySelector('#batch-material-change');
    materialToggle.addEventListener('change',()=>{dialog.querySelector('.batch-material-fields').hidden=!materialToggle.checked;});
    dialog.querySelectorAll('[data-change-material]').forEach(check=>{
      check.addEventListener('change',()=>{dialog.querySelector('[data-material-choice="'+check.dataset.changeMaterial+'"]').disabled=!check.checked;});
    });
    let settled=false;
    const finish=value=>{if(settled)return;settled=true;dialog.close();dialog.remove();resolve(value);};
    dialog.querySelector('[data-batch-cancel]').addEventListener('click',()=>finish(null));
    dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
    dialog.addEventListener('close',()=>finish(null));
    dialog.addEventListener('submit',event=>{
      event.preventDefault();
      const produced=Number(dialog.querySelector('[name="produced"]').value);
      const failed=Number(dialog.querySelector('[name="failed"]').value);
      if(!Number.isSafeInteger(produced)||produced<=0||!Number.isSafeInteger(failed)||failed<0||failed>produced){alert('Revisa las cantidades: las piezas fallidas deben estar entre cero y las producidas.');return;}
      const revised=consumptions.map((row,index)=>{
        const check=dialog.querySelector('[data-change-material="'+index+'"]');
        const select=dialog.querySelector('[data-material-choice="'+index+'"]');
        return check?.checked?{...row,materialId:select.value}:row;
      });
      if(revised.some(row=>!row.materialId)){alert('Selecciona el nuevo filamento para cada cambio marcado.');return;}
      finish({produced,failed,consumptions:revised,quantityChanged:true});
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

function createVariantForBatch(product, materialIds) {
  if(!product)return null;
  const ids=[...new Set(materialIds)].sort();
  const existing=getProductVariants(product).find(variant=>Array.isArray(variant.materialIds)&&[...variant.materialIds].sort().join('|')===ids.join('|'));
  if(existing)return existing;
  const names=ids.map(id=>inventoryState.materials.find(item=>item.id===id)?.nombre||'Filamento').join(' + ');
  const suffix=names.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,18)||'COLOR';
  const base=String(product.codigo)+'-'+suffix;
  let code=base,index=2;
  while(!isProductCodeAvailable(code,appState.products))code=base+'-'+index++;
  const values=validateVariantInput({code,name:names},appState.products);
  const variant={id:makeId('var'),...values,materialIds:ids,activo:true,createdAt:Date.now(),source:'production-batch'};
  if(!Array.isArray(product.variantes))product.variantes=[];
  product.variantes.push(variant);
  return variant;
}

let active = 'dashboard';
let pendingSaleProductId = null;
let pendingSaleJobId = null;

function shell(section) {
  const titles = {dashboard:'Panel principal',products:'Productos',clients:'Clientes',sales:'Ventas',consignments:'Consignaciones',finance:'Finanzas',settings:'Configuración'};
  return `
  <section class="management-module">
    <div class="management-heading"><div><p class="eyebrow">GESTIÓN COMERCIAL</p><h2>${titles[section]}</h2><p>${section==='products'?'Productos terminados, existencias listas para vender y asignación de trabajos.':section==='dashboard'?'Resumen de producción, ventas y operación del taller.':'Registros relacionados con la producción, los clientes y la venta de productos.'}</p></div><span class="local-data-tag">Datos guardados en Firebase</span></div>
    <div id="management-message" class="management-message" hidden role="status"></div>
    ${section==='dashboard'?dashboard():section==='products'?products():section==='clients'?clients():section==='sales'?sales():section==='finance'?finance():section==='settings'?settings():consignments()}
    <section class="backup-panel"><div><strong>Respaldo de datos</strong><p>Exporta periódicamente un archivo JSON. La importación reemplaza los datos actuales de Firebase.</p></div><div class="backup-actions"><button type="button" class="management-button secondary" id="backup-export">Exportar respaldo</button><label class="management-button secondary file-button">Importar respaldo<input type="file" id="backup-import" accept=".json,application/json" hidden></label></div></section>
  </section>`;
}


function settings() {
  const s = { ...DEFAULT_SETTINGS, ...(appState.settings || {}) };
  const field = (name, label, unit, help='') => `
    <label class="management-field">${label} (${unit})
      <input name="${name}" type="number" min="0" step="any" value="${esc(s[name])}" required>
      ${help ? `<small class="settings-help">${help}</small>` : ''}
    </label>`;
  return `
    <form class="management-card settings-form" id="settings-form">
      <div class="settings-intro"><h3>Parámetros automáticos de costos</h3><p class="management-help">Se aplican como valores predeterminados al crear un trabajo nuevo. No alteran los costos ni los precios históricos ya guardados.</p></div>
      <div class="management-grid settings-grid">
        ${field('precioKwh','Costo de energía eléctrica','Bs/kWh','Tarifa usada para estimar el costo de impresión.')}
        ${field('potenciaW','Potencia predeterminada de impresora','W','Potencia de referencia para el cálculo energético.')}
        ${field('mantenimientoHora','Mantenimiento de impresora','Bs/hora')}
        ${field('tarifaHora','Mano de obra','Bs/hora')}
        ${field('horasTrabajo','Tiempo predeterminado de mano de obra','horas')}
        ${field('fallas','Reserva por fallas','%')}
        ${field('margen','Margen de ganancia','%')}
        ${field('precioFilamentoKg','Costo manual de filamento','Bs/kg','Se usa cuando el trabajo no está vinculado a una bobina del inventario.')}
      </div>
      <div class="management-actions"><button class="management-button" type="submit">Guardar configuración</button><button class="management-button secondary" type="button" id="settings-reset">Restablecer valores iniciales</button></div>
      <p class="management-help">Moneda: bolivianos (Bs). Los parámetros se guardan en Firestore y se comparten entre los dispositivos que acceden a esta cuenta de taller.</p>
    </form>`;
}
function attachSettings(root) {
  const form = root.querySelector('#settings-form');
  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const next = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      const value = Number(data[key]);
      if (!Number.isFinite(value) || value < 0) { alert('Revisa los parámetros: todos deben ser números iguales o mayores que cero.'); return; }
      next[key] = value;
    }
    appState.settings = next;
    saveAppState();
    renderManagementView(root, 'settings');
    notify('Configuración guardada.');
  });
  root.querySelector('#settings-reset').addEventListener('click', () => {
    if (!confirm('¿Restablecer los parámetros iniciales?')) return;
    appState.settings = { ...DEFAULT_SETTINGS };
    saveAppState();
    renderManagementView(root, 'settings');
    notify('Parámetros iniciales restaurados.');
  });
}

function dashboard() {
  const completedJobs=appState.jobs.filter(job=>!job.data?.estadoTrabajo||job.data.estadoTrabajo==='realizado');
  const totalJobs=appState.jobs.length;
  const totalSales=appState.sales.reduce((n,s)=>n+Number(s.monto||0),0);
  const pending=appState.consignments.reduce((n,item)=>n+consignmentBalance(item).pending,0);
  const sellable=appState.jobs.reduce((n,j)=>n+pieces(j),0);
  const printerHours=completedJobs.reduce((sum,job)=>sum+Math.max(0,Number(job.data?.horasImpresion||0)),0);
  const usedGrams=inventoryState.jobMovements
    .filter(movement=>completedJobs.some(job=>job.id===movement.jobId))
    .reduce((sum,movement)=>sum+Math.max(0,Number(movement.grams||0)),0);
  const formatDuration=hours=>{
    const totalMinutes=Math.round(hours*60);
    const days=Math.floor(totalMinutes/1440);
    const h=Math.floor((totalMinutes%1440)/60);
    const mins=totalMinutes%60;
    return [days?days+' d':'',h? h+' h':'',mins?mins+' min':''].filter(Boolean).join(' ')||'0 min';
  };
  const filamentRows=inventoryState.materials
    .filter(item=>item.categoria==='Filamento'&&String(item.unidad).toLowerCase()==='g')
    .sort((a,b)=>String(a.nombre).localeCompare(String(b.nombre),'es'))
    .map(item=>{
      const color=/^#[0-9a-f]{6}$/i.test(String(item.colorHex||''))?item.colorHex:'#c5c9d1';
      const hex=color.slice(1);
      const channels=[0,2,4].map(index=>parseInt(hex.slice(index,index+2),16)/255).map(value=>value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4);
      const luminance=0.2126*channels[0]+0.7152*channels[1]+0.0722*channels[2];
      // En filamentos blancos, el área sin stock usa gris suave para hacer visible el nivel.
      const emptyColor=channels.every(channel=>channel>0.88)?'#dfe3e8':'#ffffff';
      const textColor=luminance>0.179?'#171717':'#ffffff';
      const matchingPurchases=inventoryState.purchases.filter(purchase =>
        purchase.categoria==='Filamento' &&
        String(purchase.nombre||'').trim().toLowerCase()===String(item.nombre||'').trim().toLowerCase() &&
        (/^#[0-9a-f]{6}$/i.test(String(purchase.colorHex||''))?String(purchase.colorHex).toLowerCase():'')===color.toLowerCase()
      );
      const historicalPurchased=matchingPurchases.reduce((sum,purchase)=>{
        try{return sum+normalizePurchaseQuantity(purchase.cantidad,purchase.unidad);}catch{return sum;}
      },0);
      const stock=Math.max(0,Number(item.stock||0));
      const recordedPurchased=Number(item.totalCompradoGramos);
      const purchasedFromMaterial=Number.isFinite(recordedPurchased)?recordedPurchased:0;
      const consumed=inventoryState.jobMovements
        .filter(movement=>movement.materialId===item.id)
        .reduce((sum,movement)=>sum+Math.max(0,Number(movement.grams||0)),0);
      // Para materiales antiguos sin totalCompradoGramos, reconstruye el total
      // como stock actual + consumo acumulado registrado por trabajo.
      const purchased=Math.max(purchasedFromMaterial,historicalPurchased,stock+consumed);
      const percentage=purchased>0?Math.max(0,Math.min(100,stock/purchased*100)):0;
      const fillStop=percentage;
      const adaptiveTextColor=(luminance>0.179||percentage<55)?'#171717':'#ffffff';
      const typeMatch=String(item.nombre).toUpperCase().match(/\\b(PETG|PLA|TPU|ABS|ASA|PVA|HIPS|PC|NYLON|PA|PET|PLA\\+|PETG\\+)\\b/);
      return {
        name:item.nombre,
        type:typeMatch?.[0]||String(item.nombre).trim().toUpperCase(),
        color,textColor:adaptiveTextColor,emptyColor,
        stock,purchased,consumed,percentage,fillStop,
      };
    });
  return `<div class="management-stats dashboard-production-stats">
    <article><span>TRABAJOS TOTALES</span><strong>${totalJobs}</strong><small>${completedJobs.length} realizados</small></article>
    <article><span>TIEMPO DE IMPRESIÓN</span><strong>${formatDuration(printerHours)}</strong><small>Acumulado de trabajos realizados</small></article>
    <article><span>FILAMENTO UTILIZADO</span><strong>${usedGrams.toLocaleString('es-BO',{maximumFractionDigits:1})} g</strong><small>Consumo registrado en inventario</small></article>
    <article><span>PIEZAS PRODUCIDAS</span><strong>${completedJobs.reduce((sum,job)=>sum+pieces(job),0)}</strong><small>Unidades de trabajos realizados</small></article>
    <article><span>VENTAS REGISTRADAS</span><strong>${money(totalSales)}</strong><small>${appState.sales.length} operaciones</small></article>
  </div>
  <div class="management-card dashboard-filament-card">
    <div class="dashboard-section-heading"><div><p class="eyebrow">MATERIALES</p><h3>Filamento restante por color</h3></div><span>${filamentRows.length} materiales</span></div>
    ${filamentRows.length?`<div class="dashboard-filament-list">${filamentRows.map(item=>`
      <div class="dashboard-filament-tile" title="Stock restante: ${item.stock.toLocaleString('es-BO',{maximumFractionDigits:1})} g de ${item.purchased.toLocaleString('es-BO',{maximumFractionDigits:1})} g comprados (${item.percentage.toFixed(1)}%)" style="--tile-color:${item.color};--tile-text:${item.textColor};--tile-fill:${item.fillStop}%;--tile-empty:${item.emptyColor}">
        <span class="dashboard-filament-type">${esc(item.type)}</span>
        <strong class="dashboard-filament-stock">${item.stock.toLocaleString('es-BO',{maximumFractionDigits:1})}<small>g</small></strong>
        <span class="dashboard-filament-material-name">${esc(item.name)}</span>
        <span class="dashboard-filament-percentage">${Math.round(item.percentage)}% restante</span>
      </div>`).join('')}</div>`:'<p class="management-empty">No hay filamentos registrados en inventario. Registra compras de filamento para visualizar existencias por color.</p>'}
  </div>
  <div class="management-card"><h3>Resumen de operación</h3><div class="management-summary-grid">
    <div><span>Piezas vendibles registradas</span><b>${sellable}</b></div>
    <div><span>Clientes y tiendas</span><b>${appState.clients.length}</b></div>
    <div><span>Ventas registradas</span><b>${appState.sales.length}</b></div>
    <div><span>Entregas en consignación</span><b>${appState.consignments.length}</b></div>
    <div><span>Por cobrar en consignación</span><b>${money(pending)}</b></div>
  </div><p class="management-help">El tiempo se calcula con las horas de impresión registradas en cada trabajo realizado. El filamento utilizado se obtiene de los movimientos de consumo del inventario; los trabajos antiguos sin movimientos registrados no se estiman.</p></div>`;
}

function products() {
  return `<section class="management-card product-catalog-card catalog-operations-card">
    <div class="product-catalog-heading"><div><p class="eyebrow">CATÁLOGO AM3D</p><h3>Catálogo y producción</h3><p>Productos, trabajos, códigos, cantidades, ventas y reimpresiones en una sola tabla.</p></div><button type="button" class="management-button" id="catalog-add-product">+ Nuevo producto</button></div>
    <div class="catalog-filter-toolbar">
      <label class="catalog-filter-search"><span>Buscar</span><input class="management-search" id="product-search" type="search" placeholder="Producto, código, trabajo o cliente…"></label>
      <label><span>Desde</span><input id="catalog-date-from" type="date"></label><label><span>Hasta</span><input id="catalog-date-to" type="date"></label>
      <label><span>Tipo</span><select id="catalog-type-filter"><option value="">Todos los tipos</option>${PRODUCT_TYPES.map(([code,label])=>`<option value="${esc(code)}">${esc(label)}</option>`).join('')}</select></label>
      <label><span>Estado</span><select id="catalog-status-filter"><option value="">Todos los estados</option><option value="cotizacion">Cotización</option><option value="pendiente">Pendiente</option><option value="realizado">Realizado</option></select></label>
      <label><span>Cliente</span><input id="catalog-client-filter" type="search" placeholder="Nombre del cliente"></label>
      <button type="button" class="management-button secondary" id="catalog-clear-filters">Limpiar filtros</button>
    </div>
    <div id="products-table" class="catalog-unified-table"></div>
  </section>`;
}
function clients() {
  return `<div class="management-card client-ledger-intro"><div><p class="eyebrow">CARTERA DE CLIENTES</p><h3>Directorio e historial comercial</h3><p>Las cotizaciones y trabajos nuevos registran automáticamente al cliente. Desde aquí puedes consultar su actividad y situación de pagos.</p></div></div>
  <div class="management-grid">
    <form class="management-card" id="client-form"><h3 id="client-form-title">Nuevo cliente o tienda</h3><input type="hidden" name="id">
      <label class="management-field">Tipo<select name="tipo"><option>Cliente</option><option>Tienda</option></select></label>
      <label class="management-field">Nombre<input name="nombre" required></label>
      <label class="management-field">Teléfono<input name="telefono"></label>
      <label class="management-field">Contacto adicional<input name="contacto"></label>
      <label class="management-field">Dirección<input name="direccion"></label>
      <label class="management-field">Notas<textarea name="notas" rows="3"></textarea></label>
      <div class="management-actions"><button class="management-button" type="submit">Guardar</button><button class="management-button secondary" type="reset">Limpiar</button></div>
    </form>
    <div class="management-card"><div class="client-directory-heading"><h3>Clientes registrados</h3><span id="client-count"></span></div><input class="management-search" id="client-search" placeholder="Buscar por nombre, teléfono o notas"><div id="clients-table" class="management-table-wrap"></div></div>
  </div>
  <div id="client-duplicates" class="management-card client-duplicates"></div>
  <div id="client-history" class="management-card client-history" hidden></div>`;
}

function sales() {
  return `<div class="management-grid">
    <form class="management-card" id="sale-form"><h3>Registrar venta</h3>
      <label class="management-field">Producto<select name="productoId" id="sale-product" required><option value="">Selecciona un producto</option>${[...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(p=>`<option value="${esc(p.id)}" ${pendingSaleProductId===p.id?'selected':''}>${esc(p.codigo)} — ${esc(p.nombre)}</option>`).join('')}</select></label>
      <div id="sale-product-preview" class="sale-product-preview" hidden></div>
      <input type="hidden" name="jobId" id="sale-job-id">
      <label class="management-field">Variante<select name="variantId" id="sale-variant"><option value="">Selecciona producto primero</option></select></label>
      <label class="management-field">Cliente<input name="cliente" list="management-clients" placeholder="Nombre del cliente"><datalist id="management-clients">${[...appState.clients].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(c=>`<option value="${esc(c.nombre)}"></option>`).join('')}</datalist></label>
      <div class="management-form-row"><label class="management-field">Cantidad<input name="cantidad" type="number" min="1" step="1" value="1" required></label><label class="management-field">Monto (Bs)<input name="monto" type="number" min="0.01" step="0.01" required></label></div>
      <div class="management-form-row"><label class="management-field">Fecha<input name="fecha" type="date" value="${dateValue()}"></label><label class="management-field">Método de pago<select name="metodoPago"><option>Efectivo</option><option>QR</option><option>Transferencia</option><option>Tarjeta</option><option>Otro</option></select></label></div>
      <label class="management-field">Vendido por<input name="vendidoPor"></label><label class="management-field">Notas<textarea name="notas" rows="2"></textarea></label>
      <button class="management-button" type="submit">Guardar venta</button><p class="management-help" id="sale-stock-help">Al asociar un trabajo se validan las piezas restantes y se descuenta la cantidad vendida del stock disponible.</p>
    </form>
    <div class="management-card sales-history-card"><h3>Historial de ventas</h3><div id="sales-summary" class="sales-summary"></div><div id="sales-profitability" class="sales-profitability"></div><div class="management-table-wrap" id="sales-table"></div><div class="management-actions"><button class="management-button secondary" id="sales-print">Imprimir reporte</button><button class="management-button secondary" id="sales-csv">Exportar CSV</button></div></div>
  </div>`;
}

function consignments() {
  return `<div class="management-grid">
    <form class="management-card" id="consignment-form"><h3>Registrar entrega a tienda</h3>
      <label class="management-field">Tienda<input name="tienda" list="management-stores" required><datalist id="management-stores">${[...appState.clients].filter(c=>c.tipo==='Tienda').sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(c=>`<option value="${esc(c.nombre)}"></option>`).join('')}</datalist></label>
      <label class="management-field">Contacto<input name="contacto"></label>
      <label class="management-field">Producto<select name="productoId" id="cons-product"><option value="">Producto libre / sin código</option>${[...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(p=>`<option value="${esc(p.id)}">${esc(p.codigo)} — ${esc(p.nombre)}</option>`).join('')}</select></label>
      <label class="management-field">Variante<select name="variantId" id="cons-variant"><option value="">Selecciona producto primero</option></select></label>
      <label class="management-field">Descripción libre<input name="productoLibre" placeholder="Descripción si no hay producto"></label>
      <div class="management-form-row"><label class="management-field">Cantidad<input name="cantidad" type="number" min="1" step="1" value="1" required></label><label class="management-field">Precio por unidad (Bs)<input name="precioUnitario" type="number" min="0.01" step="0.01" required></label></div>
      <div class="management-form-row"><label class="management-field">Fecha<input name="fecha" type="date" value="${dateValue()}"></label><label class="management-field">Monto pagado (Bs)<input name="montoPagado" type="number" min="0" step="0.01" value="0" required></label></div>
      <label class="management-field">Notas<textarea name="notas" rows="2"></textarea></label>
      <button class="management-button" type="submit">Registrar entrega</button><p class="management-help" id="cons-stock-help">Las piezas entregadas dejan de estar disponibles en taller hasta que se vendan o devuelvan.</p>
    </form>
    <div class="management-card"><h3>Resumen por tienda</h3><div id="consignment-summary"></div></div>
  </div>
  <div class="management-card"><h3>Historial de consignaciones</h3><div class="management-table-wrap" id="consignments-table"></div><div class="management-actions"><button class="management-button secondary" id="cons-print">Imprimir reporte</button></div></div>`;
}

function renderSellableProductsTable(root) {
  const availableProducts = [...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(product => {
    const stock = stockFor(product.id);
    const relatedJobs = jobIdsFor(product.id).sort((a,b) =>
      Number(b.updatedAt || b.createdAt || b.data?.fecha || 0) - Number(a.updatedAt || a.createdAt || a.data?.fecha || 0)
    );
    const latestJob = relatedJobs[0];
    const price = latestJob
      ? (Number(latestJob.data?.piezasVendibles ?? 1) > 1
        ? Number(latestJob.calc?.precioUnitario || 0)
        : Number(latestJob.calc?.precioVenta || 0))
      : 0;
    return { product, stock, price };
  }).filter(item => item.stock.available > 0);

  if (!availableProducts.length) {
    root.innerHTML = '<p class="management-empty">No hay productos terminados disponibles para vender. Registra trabajos y asígnalos a un producto para calcular sus existencias.</p>';
    return;
  }
  root.innerHTML = `<table class="management-table"><thead><tr><th>Código</th><th>Producto terminado</th><th>Unidades disponibles</th><th>Precio referencial</th><th>Acción</th></tr></thead><tbody>${availableProducts.map(({product,stock,price}) =>
    `<tr><td>${esc(product.codigo)}</td><td><b>${esc(product.nombre)}</b><small>${esc(product.notas || '')}</small></td><td><b>${stock.available}</b></td><td>${price > 0 ? money(price) : 'Sin precio calculado'}</td><td><button type="button" class="management-button product-quick-sale" data-sell-product="${esc(product.id)}">Vender</button></td></tr>`
  ).join('')}</tbody></table>`;
}

const PRODUCT_TYPES = [
  ['DEC','Decoración'],['FUN','Funcional y utilitario'],['REP','Repuestos y reparaciones'],
  ['PER','Personalizados'],['MIN','Miniaturas y figuras'],['ACC','Accesorios'],
  ['HOG','Hogar y organización'],['PRO','Prototipos'],
];
function defaultFilamentMaterial(jobId = null) {
  const scopedMovements = jobId
    ? inventoryState.jobMovements.filter(movement => movement.jobId === jobId)
    : [];
  const movements = scopedMovements.length ? scopedMovements : inventoryState.jobMovements;
  return getMostUsedFilament(inventoryState.materials, movements);
}
function nextProductCode(prefix, colorCode = null) {
  const material = defaultFilamentMaterial();
  return buildProductCode(prefix, colorCode || filamentColorCode(material), appState.products);
}
function nextVariantCode(product, name) {
  const suffix = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'VARIANTE';
  const base = String(product?.codigo || 'AM3D') + '-' + suffix;
  let code = base;
  let index = 2;
  while (!isProductCodeAvailable(code, appState.products)) code = base + '-' + index++;
  return code;
}
function renderCompletedJobs(root, query='') {
  const completed = appState.jobs.filter(job => !job.data?.estadoTrabajo || job.data.estadoTrabajo === 'realizado')
    .sort((a,b) => Number(b.createdAt || b.updatedAt || b.data?.fecha || 0) - Number(a.createdAt || a.updatedAt || a.data?.fecha || 0));
  const q=String(query||'').trim().toLocaleLowerCase('es');
  const filtered=completed.filter(job=>[job.data?.nombre,job.data?.cliente,getProduct(job.data?.productoId)?.nombre,getProduct(job.data?.productoId)?.codigo].join(' ').toLocaleLowerCase('es').includes(q));
  if (!filtered.length) {
    root.innerHTML = '<p class="management-empty">Todavía no hay trabajos realizados. Cuando marques un trabajo como realizado aparecerá aquí automáticamente.</p>';
    return;
  }
  root.innerHTML = filtered.map(job => {
    const quantity = pieces(job);
    const sold = appState.sales.filter(sale => sale.jobId === job.id).reduce((sum,sale) => sum + Number(sale.cantidad || 1),0);
    const available = Math.max(0,quantity-sold);
    const product = getProduct(job.data.productoId);
    const variants = getProductVariants(product);
    const selectedCategory = product?.tipo || 'ACC';
    const prefix = PRODUCT_TYPES.some(([code])=>code===selectedCategory) ? selectedCategory : 'ACC';
    const assignmentStatus = !product ? ['unassigned','SIN CÓDIGO ASIGNADO'] : job.data.variantId && variants.some(v=>v.id===job.data.variantId) ? ['assigned','CÓDIGO '+(variants.find(v=>v.id===job.data.variantId)?.codigo||'')] : ['partial','PRODUCTO '+product.codigo+' · '+(variants.length?'FALTA VARIANTE':'CÓDIGO ASIGNADO')];
    const status = available === 0 ? ['agotado','Agotado'] : sold > 0 ? ['parcial','Disponible parcial'] : ['available','Disponible'];
    const soldItems = appState.sales.filter(sale => sale.jobId === job.id);
    const soldDetail = soldItems.length ? soldItems.map(sale => dateText(sale.fecha)+' · '+(sale.cliente||'Sin cliente')+' · '+(sale.cantidad||1)+' pza · '+money(sale.monto)).join(' | ') : 'Sin ventas registradas';
    const batches = Array.isArray(job.data.productionBatches) ? job.data.productionBatches : [];
    return `<article class="production-job-card">
      <div class="production-job-top">
        <div class="production-job-identity"><span class="production-job-date">${dateText(job.data.fecha)}</span><h5>${esc(job.data.nombre || 'Trabajo sin nombre')}</h5><p>${esc(job.data.cliente || 'Sin cliente')}</p></div>
        <span class="production-status production-status-${assignmentStatus[0]}" title="Estado de asignación">${esc(assignmentStatus[1])}</span>
      </div>
      <div class="production-job-metrics">
        <div><small>PRODUCIDAS</small><b>${quantity}</b></div>
        <div><small>VENDIDAS</small><b>${sold}</b></div>
        <div><small>DISPONIBLES</small><b>${available}</b></div>
        <div class="production-job-stock"><div class="production-stock-bar"><i style="width:${quantity ? Math.min(100,sold/quantity*100) : 0}%"></i></div><small>Stock del trabajo</small></div>
      </div>
      <div class="production-job-link">
        <label>Producto<select data-existing-product="${esc(job.id)}">
          <option value="">Sin clasificar / asignar producto</option>${[...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(p=>`<option value="${esc(p.id)}" ${product?.id===p.id?'selected':''}>${esc(p.codigo)} — ${esc(p.nombre)}</option>`).join('')}
        </select></label>
        <label>Variante<select data-existing-variant="${esc(job.id)}" ${!variants.length?'disabled':''}>
          <option value="">${variants.length?'Sin variante':'Este producto no tiene variantes'}</option>${variants.map(v=>'<option value="'+esc(v.id)+'" '+(job.data.variantId===v.id?'selected':'')+'>'+esc(v.nombre)+' · '+esc(v.codigo)+'</option>').join('')}
        </select></label>
        <button type="button" class="management-button production-assign-button" data-assign-existing="${esc(job.id)}">Guardar asignación</button>
      </div>
      <div class="production-job-actions">
        ${available > 0 ? `<button type="button" class="management-button product-quick-sale" data-sell-job="${esc(job.id)}">Vender unidades</button>` : ''}
        <button type="button" class="management-button secondary" data-production-batch="${esc(job.id)}">+ Agregar producción</button>
        <details class="production-new-product"><summary>Crear producto nuevo desde este trabajo</summary><div class="production-new-fields">
          <input data-new-name="${esc(job.id)}" value="${esc(job.data.nombre)}" aria-label="Nombre del producto" placeholder="Nombre del producto">
          <select data-new-type="${esc(job.id)}" aria-label="Tipo de producto">${PRODUCT_TYPES.map(([code,label])=>`<option value="${code}" ${prefix===code?'selected':''}>${label}</option>`).join('')}</select>
          <input data-new-code="${esc(job.id)}" value="${nextProductCode(prefix,filamentColorCode(defaultFilamentMaterial(job.id)))}" aria-label="Código del producto">
          <button type="button" class="management-button" data-create-assign="${esc(job.id)}">Crear y asignar</button>
        </div></details>
      </div>
      ${batches.length ? '<details class="production-batch-history"><summary>Historial de reimpresiones ('+batches.length+')</summary><ul>'+batches.map(batch=>{const consumed=(batch.materialConsumptions||[]).map(row=>{const material=inventoryState.materials.find(item=>item.id===row.materialId);return esc(material?.nombre||'Material histórico')+' '+Number(row.grams||0).toFixed(1)+' g';}).join(', ')||'Sin consumo detallado';return '<li><b>'+dateText(batch.date)+'</b> · '+Number(batch.producedQuantity||0)+' producidas · '+(batch.variantName?'Variante: '+esc(batch.variantName)+' · ':'')+Number(batch.failedQuantity||0)+' fallidas · '+Number(batch.sellableQuantity||0)+' vendibles · '+(batch.status==='reversed'?'Revertido':'Activo')+'<small>'+consumed+'</small>'+(batch.status==='reversed'?'':' <button type="button" class="management-link danger" data-reverse-production-batch="'+esc(job.id)+'" data-batch-id="'+esc(batch.id)+'">Revertir lote</button>')+'</li>';}).join('')+'</ul></details>' : ''}
    </article>`;
  }).join('');
}
function barcodeImageSource(code) {
  const value=String(code||'').trim();if(!value)return '';
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('xmlns','http://www.w3.org/2000/svg');
  JsBarcode(svg,value,{format:'CODE128',displayValue:true,font:'Arial',fontSize:18,fontOptions:'bold',textMargin:4,margin:0,marginLeft:18,marginRight:18,height:66,width:2,lineColor:'#111111',background:'#ffffff'});
  svg.setAttribute('preserveAspectRatio','xMinYMin meet');
  svg.setAttribute('shape-rendering','crispEdges');
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
}

function downloadBarcodeSvg(code) {
  const value=String(code||'').trim();if(!value)return;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('xmlns',ns);
  JsBarcode(svg,value,{format:'CODE128',displayValue:true,font:'Arial',fontSize:22,fontOptions:'bold',textMargin:6,margin:0,marginLeft:22,marginRight:22,height:82,width:2.4,lineColor:'#000000',background:'#ffffff'});
  svg.setAttribute('shape-rendering','crispEdges');
  svg.setAttribute('version','1.1');
  const serialized=new XMLSerializer().serializeToString(svg);
  const blob=new Blob(['<?xml version="1.0" encoding="UTF-8"?>'+serialized],{type:'image/svg+xml;charset=utf-8'});
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download='codigo-'+value.replace(/[^a-z0-9_-]/gi,'-')+'.svg';
  document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),3000);
}

function printProductBarcode(product, variant = null) {
  const code=String(variant?.codigo||product?.codigo||'').trim(),labelName=variant?product.nombre+' · '+variant.nombre:product?.nombre;
  if(!code){notify('Este registro no tiene un código interno.');return;}
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('xmlns',ns);svg.setAttribute('width','70mm');svg.setAttribute('height','40mm');svg.setAttribute('viewBox','0 0 700 400');svg.setAttribute('version','1.1');
  const textNode=(x,y,value,size,weight='normal')=>{const node=document.createElementNS(ns,'text');node.setAttribute('x',x);node.setAttribute('y',y);node.setAttribute('text-anchor','middle');node.setAttribute('font-family','Arial,sans-serif');node.setAttribute('font-size',size);node.setAttribute('font-weight',weight);node.setAttribute('fill','#111');node.textContent=value;svg.append(node);};
  const border=document.createElementNS(ns,'rect');border.setAttribute('x','12');border.setAttribute('y','12');border.setAttribute('width','676');border.setAttribute('height','376');border.setAttribute('rx','8');border.setAttribute('fill','#fff');border.setAttribute('stroke','#aaa');border.setAttribute('stroke-width','2');svg.append(border);
  textNode(350,72,String(labelName||'Producto').slice(0,60),30,'bold');
  const barcode=document.createElementNS(ns,'svg');JsBarcode(barcode,code,{format:'CODE128',displayValue:false,margin:8,height:150,width:2});
  const vb=barcode.getAttribute('viewBox');barcode.setAttribute('x','85');barcode.setAttribute('y','105');barcode.setAttribute('width','530');barcode.setAttribute('height','180');if(vb)barcode.setAttribute('viewBox',vb);barcode.setAttribute('preserveAspectRatio','xMidYMid meet');barcode.setAttribute('overflow','visible');svg.append(barcode);
  textNode(350,335,code,28,'bold');textNode(350,372,'AM3D · CODE 128 · '+(variant?'VARIANTE':'PRODUCTO'),17);
  const serialized=new XMLSerializer().serializeToString(svg),blob=new Blob(['<?xml version="1.0" encoding="UTF-8"?>'+serialized],{type:'image/svg+xml;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download='etiqueta-'+code.replace(/[^a-z0-9_-]/gi,'-')+'.svg';document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),3000);
}

function renderProductsTable(root, filters = {}) {
  const state=typeof filters==='string'?{search:filters}:(filters||{});
  const q=String(state.search||'').trim().toLocaleLowerCase('es'),from=String(state.from||''),to=String(state.to||''),type=String(state.type||''),status=String(state.status||''),client=String(state.client||'').trim().toLocaleLowerCase('es');
  const hasJobFilters=Boolean(from||to||type||status||client);
  const normalize=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es');
  const jobMatches=(job,product=null)=>{
    const date=job.data?.fecha?dateValue(job.data.fecha):'',jobStatus=job.data?.estadoTrabajo||'realizado',jobClient=normalize(job.data?.cliente||''),jobType=String(product?.tipo||job.data?.tipoProducto||job.data?.tipo||'');
    if(from&&(!date||date<from))return false;if(to&&(!date||date>to))return false;if(type&&jobType!==type)return false;if(status&&jobStatus!==status)return false;if(client&&!jobClient.includes(client))return false;
    const productText=product?normalize([product.nombre,product.codigo,product.tipo,...getProductVariants(product).flatMap(v=>[v.nombre,v.codigo])].join(' ')):'';
    const jobText=normalize([job.data?.nombre,job.data?.cliente,job.id].join(' '));
    return !q||productText.includes(q)||jobText.includes(q);
  };
  const products=appState.products.filter(p=>{
    const productText=normalize([p.nombre,p.codigo,p.tipo,...getProductVariants(p).flatMap(v=>[v.nombre,v.codigo])].join(' ')),productMatch=!q||productText.includes(q);
    const linked=appState.jobs.filter(j=>j.data?.productoId===p.id&&jobMatches(j,p));
    return hasJobFilters?linked.length>0:(productMatch||linked.length>0);
  });
  // Deduplica por ID y excluye registros que no tengan la estructura de un trabajo.
  // También reconoce los nombres alternativos de vínculo usados por versiones anteriores.
  const uniqueJobs=new Map();
  appState.jobs.forEach(job=>{
    if(job?.id&&job.data&&typeof job.data==='object'&&!Array.isArray(job.data))uniqueJobs.set(String(job.id),job);
  });
  const completed=[...uniqueJobs.values()].filter(j=>(!j.data.estadoTrabajo||j.data.estadoTrabajo==='realizado'));
  const hasValidProductLink=job=>{
    const data=job?.data||{};
    const productId=data.productoId||data.productId||data.producto?.id||job?.productoId||job?.productId;
    if(productId&&appState.products.some(product=>String(product.id)===String(productId)))return true;
    const productCode=data.codigoProducto||data.productCode||job?.codigoProducto||job?.productCode;
    if(productCode&&appState.products.some(product=>String(product.codigo||'').trim().toLocaleLowerCase('es')===String(productCode).trim().toLocaleLowerCase('es')))return true;
    return false;
  };
  const unassigned=completed.filter(job=>!hasValidProductLink(job)&&jobMatches(job,null));
  products.sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0));
  const cards=products.map(p=>{
    const st=stockFor(p.id),vs=getProductVariants(p),productBarcode=barcodeImageSource(p.codigo),linked=appState.jobs.filter(j=>j.data?.productoId===p.id&&jobMatches(j,p)).sort((a,b)=>Number(b.createdAt||b.updatedAt||b.data?.fecha||0)-Number(a.createdAt||a.updatedAt||a.data?.fecha||0)),publishedJobs=linked.filter(j=>j.data?.catalogoPublicado===true).length,publishButtonLabel=linked.length>0&&publishedJobs===linked.length?'Ya publicado':publishedJobs>0?`Publicar trabajos (${publishedJobs}/${linked.length})`:'Publicar trabajos';
    const jobRows=linked.map(j=>{
      const qty=pieces(j),sold=appState.sales.filter(x=>x.jobId===j.id).reduce((n,x)=>n+Number(x.cantidad||1),0),available=Math.max(0,qty-sold),variant=vs.find(v=>v.id===j.data?.variantId),jobStatus=j.data?.estadoTrabajo||'realizado',statusLabel=jobStatus==='realizado'?'Realizado':jobStatus==='pendiente'?'Pendiente':'Cotización';
      return `<article class="catalog-dashboard-job"><div class="catalog-dashboard-job-title"><b>${esc(j.data?.nombre||p.nombre)}</b><span class="catalog-job-status status-${esc(jobStatus)}">${statusLabel}</span></div><small>${esc(j.data?.cliente||'Sin cliente')} · ${dateText(j.data?.fecha)}</small>
      <div class="catalog-dashboard-job-metrics"><span><b>${qty}</b> prod.</span><span><b>${sold}</b> vend.</span><span><b>${available}</b> disp.</span></div>
      <div class="catalog-dashboard-job-controls"><select data-existing-variant="${esc(j.id)}" ${!vs.length?'disabled':''} aria-label="Variante del trabajo"><option value="">${vs.length?'Sin variante':'Sin variantes'}</option>${vs.map(v=>`<option value="${esc(v.id)}" ${variant?.id===v.id?'selected':''}>${esc(v.codigo)} · ${esc(v.nombre)}</option>`).join('')}</select><button class="management-link" data-assign-existing="${esc(j.id)}">Guardar variante</button>${available&&jobStatus==='realizado'? `<button class="management-button" data-sell-job="${esc(j.id)}">Venta</button>`:''}${jobStatus==='realizado'? `<button class="management-button secondary" data-production-batch="${esc(j.id)}">Agregar producción</button>`:''}</div>
      <details class="catalog-dashboard-history"><summary>Historial de ventas y lotes</summary>${appState.sales.filter(x=>x.jobId===j.id).map(x=>`<p>${dateText(x.fecha)} · ${x.cantidad||1} unidades · ${money(x.monto)}</p>`).join('')}${(j.data.productionBatches||[]).map(x=>`<p>${dateText(x.date)} · ${x.producedQuantity} producidas · ${x.sellableQuantity} vendibles · ${x.status==='reversed'?'Revertida':'Activa'} ${x.status==='reversed'?'':`<button class="management-link danger" data-reverse-production-batch="${esc(j.id)}" data-batch-id="${esc(x.id)}">Revertir</button>`}</p>`).join('')}</details></article>`;
    }).join('');
    const variantRows=vs.map(v=>{
      const x=getProductVariantStock(p.id,v.id,appState.jobs,appState.sales,appState.consignments),src=barcodeImageSource(v.codigo);
      return `<div class="catalog-dashboard-variant"><span class="catalog-variant-info"><b>${esc(v.nombre)}</b><small>${esc(v.codigo)} · ${x.available} disponibles</small><img class="catalog-inline-barcode variant-barcode" src="${esc(src)}" alt="Código de barras ${esc(v.codigo)}" title="Código vectorial con número legible debajo" loading="lazy"></span><span class="catalog-barcode-actions"><button type="button" class="management-link" data-download-barcode="${esc(v.codigo)}">SVG vectorial</button><button class="management-link" data-variant-barcode="${esc(p.id)}" data-variant-id="${esc(v.id)}">Etiqueta</button></span></div>`;
    }).join('');
    const image=p.imageUrl?`<img class="catalog-dashboard-image" data-product-image-preview="${esc(p.id)}" src="${esc(p.imageUrl)}" alt="Vista previa de ${esc(p.nombre)}" title="Clic para ampliar" loading="lazy">`:'<div class="catalog-dashboard-image catalog-dashboard-image-empty"><span>＋</span><small>Añadir imagen</small></div>';
    return `<article class="catalog-dashboard-card catalog-dashboard-vertical-card"><div class="catalog-dashboard-product-layout"><div class="catalog-dashboard-image-wrap">${image}</div><div class="catalog-dashboard-product-info"><div class="catalog-dashboard-identity"><span class="catalog-row-kind">${esc(PRODUCT_TYPES.find(x=>x[0]===p.tipo)?.[1]||p.tipo||'PRODUCTO')}</span><h3>${esc(p.nombre)}</h3><code>${esc(p.codigo)}</code>${p.notas?`<p>${esc(p.notas)}</p>`:''}</div><div class="catalog-dashboard-stock"><b>${st.available}</b><span>Disponibles</span></div>
    <div class="catalog-dashboard-barcode-panel"><img class="catalog-inline-barcode product-barcode" src="${esc(productBarcode)}" alt="Código de barras ${esc(p.codigo)}" title="Código de barras ${esc(p.codigo)}"></div>
    <div class="catalog-dashboard-kpis"><div><small>Producidas</small><b>${st.produced}</b></div><div><small>Vendidas</small><b>${st.sold}</b></div><div><small>Variantes</small><b>${vs.length}</b></div><div><small>Trabajos</small><b>${linked.length}</b></div></div>
    <div class="catalog-dashboard-actions"><button type="button" class="management-button product-quick-sale" data-sell-product="${esc(p.id)}">Vender</button><button class="management-button ${publishedJobs>0?'catalog-published':''}" data-product-toggle-catalog="${esc(p.id)}">${publishButtonLabel}</button><button class="management-link" data-product-barcode="${esc(p.id)}">Etiqueta</button><button class="management-link" data-product-edit="${esc(p.id)}">Editar</button><button class="management-link" data-variant-add="${esc(p.id)}">+ Variante</button><button class="management-link danger" data-product-delete="${esc(p.id)}">Eliminar</button></div></div></div>
    <details class="catalog-dashboard-details"><summary>Variantes y códigos (${vs.length})</summary><div class="catalog-dashboard-variants">${variantRows||'<p class="management-empty">Todavía no hay variantes.</p>'}</div></details>
    ${jobRows?`<details class="catalog-dashboard-details"><summary>Trabajos asociados (${linked.length})</summary><div class="catalog-dashboard-jobs">${jobRows}</div></details>`:'<p class="catalog-dashboard-no-jobs">Todavía no hay trabajos asociados.</p>'}</article>`;
  }).join('');
  const loose=unassigned.map(j=>`<article class="catalog-unassigned-card"><div><span class="catalog-row-kind">TRABAJO SIN PRODUCTO</span><b>${esc(j.data?.nombre||'Trabajo')}</b><small>${esc(j.data?.cliente||'Sin cliente')} · ${dateText(j.data?.fecha)}</small></div><div class="catalog-quantities"><b>${pieces(j)}</b> piezas vendibles</div><div class="catalog-assignment-controls"><select data-existing-product="${esc(j.id)}"><option value="">Asignar a producto…</option>${[...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(p=>`<option value="${esc(p.id)}">${esc(p.codigo)} · ${esc(p.nombre)}</option>`).join('')}</select><button class="management-link" data-assign-existing="${esc(j.id)}">Guardar</button></div><details class="catalog-create-product"><summary>Crear producto desde trabajo</summary><div class="production-new-fields"><input data-new-name="${esc(j.id)}" value="${esc(j.data?.nombre||'')}" aria-label="Nombre del producto"><select data-new-type="${esc(j.id)}">${PRODUCT_TYPES.map(([code,label])=>`<option value="${code}">${esc(label)}</option>`).join('')}</select><input data-new-code="${esc(j.id)}" value="${nextProductCode('ACC',filamentColorCode(defaultFilamentMaterial(j.id)))}" aria-label="Código del producto"><button class="management-button" data-create-assign="${esc(j.id)}">Crear y asignar</button></div></details></article>`).join('');
  root.innerHTML=`<div class="catalog-dashboard-grid">${cards||'<p class="management-empty">No hay productos que coincidan con esos filtros.</p>'}</div>${loose?`<section class="catalog-unassigned-section"><h4>Casos especiales · trabajos sin producto (${loose.length})</h4><div class="catalog-unassigned-grid">${loose}</div></section>`:''}`;
}

function renderAssignments(root) {
  if (!appState.jobs.length) { root.innerHTML='<p class="management-empty">Registra primero un trabajo para poder asignarlo.</p>'; return; }
  root.innerHTML=appState.jobs.map(j=>{
    const selected=j.data.productoId||'';
    return `<label class="assignment-row"><span><b>${esc(j.data.nombre)}</b><small>${esc(j.data.cliente||'Sin cliente')} · ${pieces(j)} piezas vendibles</small></span><select data-job-product="${esc(j.id)}"><option value="">Sin producto</option>${[...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(p=>`<option value="${esc(p.id)}" ${selected===p.id?'selected':''}>${esc(p.codigo)} — ${esc(p.nombre)}</option>`).join('')}</select></label>`;
  }).join('')+'<button class="management-button" id="save-assignments">Guardar asignaciones</button>';
}
function normalizeClientName(value) {
  return String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es').replace(/[^a-z0-9\s]/g,' ').replace(/\s+/g,' ').trim();
}
function clientNameSimilarity(a,b) {
  const left=normalizeClientName(a),right=normalizeClientName(b);
  if(!left||!right)return 0;
  if(left===right)return 1;
  const leftTokens=[...new Set(left.split(' ').filter(token=>token.length>=3))];
  const rightTokens=[...new Set(right.split(' ').filter(token=>token.length>=3))];
  const shared=leftTokens.filter(token=>rightTokens.includes(token));
  // Un nombre corto contenido en uno compuesto también es una coincidencia útil:
  // "Pablo" debe aparecer como posible duplicado de "Juan Pablo".
  if(shared.length){
    const overlap=shared.length/Math.max(1,Math.min(leftTokens.length,rightTokens.length));
    if(overlap>=0.5)return Math.min(0.98,0.86+overlap*0.12);
  }
  if(Math.min(left.length,right.length)<5)return 0;
  const prev=Array.from({length:right.length+1},(_,i)=>i);
  for(let i=1;i<=left.length;i++){
    let diagonal=prev[0];prev[0]=i;
    for(let j=1;j<=right.length;j++){
      const above=prev[j];
      prev[j]=Math.min(prev[j]+1,prev[j-1]+1,diagonal+(left[i-1]===right[j-1]?0:1));
      diagonal=above;
    }
  }
  return 1-prev[right.length]/Math.max(left.length,right.length);
}
function findPossibleClientDuplicates() {
  const clients=appState.clients.filter(client=>client?.nombre);
  const pairs=[];
  for(let i=0;i<clients.length;i++)for(let j=i+1;j<clients.length;j++){
    if((clients[i].tipo||'Cliente')!==(clients[j].tipo||'Cliente'))continue;
    const a=clients[i],b=clients[j];
    const excluded=(Array.isArray(a.similarityExclusions)&&a.similarityExclusions.includes(b.id))||(Array.isArray(b.similarityExclusions)&&b.similarityExclusions.includes(a.id));
    if(excluded)continue;
    const score=clientNameSimilarity(a.nombre,b.nombre);
    if(score>=0.86)pairs.push({a,b,score});
  }
  return pairs.sort((x,y)=>y.score-x.score);
}
function renderClientDuplicates(root) {
  if(!root)return;
  const pairs=findPossibleClientDuplicates();
  root.innerHTML=pairs.length?'<div class="client-duplicates-heading"><div><p class="eyebrow">REVISIÓN DE IDENTIDAD</p><h3>Posibles clientes duplicados</h3><p>Comprueba si son la misma persona. La similitud del nombre no basta para unirlos.</p></div><span>'+pairs.length+' coincidencias</span></div>'+pairs.map(({a,b,score})=>'<div class="client-duplicate-row"><div><b>'+esc(a.nombre)+'</b><small>'+esc(a.tipo)+' · '+Math.round(score*100)+'% de similitud</small></div><span class="client-duplicate-vs">↔</span><div><b>'+esc(b.nombre)+'</b><small>'+esc(b.telefono||'Sin teléfono')+'</small></div><div class="client-duplicate-actions"><button type="button" class="management-button secondary" data-client-merge-primary="'+esc(a.id)+'" data-client-merge-duplicate="'+esc(b.id)+'">Conservar primero</button><button type="button" class="management-button secondary" data-client-merge-primary="'+esc(b.id)+'" data-client-merge-duplicate="'+esc(a.id)+'">Conservar segundo</button><button type="button" class="management-button secondary" data-client-similarity-dismiss="'+esc(a.id)+'" data-client-similarity-other="'+esc(b.id)+'">No son la misma persona</button></div></div>').join(''):'<div class="client-duplicates-heading"><div><h3>Posibles clientes duplicados</h3><p>No se detectaron nombres suficientemente parecidos.</p></div></div>';
}
async function mergeClientRecords(primaryId,duplicateId,root) {
  const primary=appState.clients.find(client=>client.id===primaryId);
  const duplicate=appState.clients.find(client=>client.id===duplicateId);
  if(!primary||!duplicate||primary.id===duplicate.id||primary.tipo!==duplicate.tipo)return;
  const relatedJobs=appState.jobs.filter(job=>job.data?.clientId===duplicate.id);
  const relatedSales=appState.sales.filter(sale=>sale.clientId===duplicate.id);
  const relatedConsignments=appState.consignments.filter(item=>item.clientId===duplicate.id);
  const related=relatedJobs.length+relatedSales.length+relatedConsignments.length;
  if(!confirm('¿Unificar "'+duplicate.nombre+'" dentro de "'+primary.nombre+'"?\\n\\nSe transferirán '+relatedJobs.length+' trabajos/cotizaciones, '+relatedSales.length+' ventas y '+relatedConsignments.length+' consignaciones. Los pagos permanecerán dentro de sus trabajos originales. Esta acción no modifica importes ni fechas.'))return;
  const clientsSnapshot=appState.clients.map(client=>({...client}));
  const jobSnapshot=relatedJobs.map(job=>({job,clientId:job.data.clientId,nombre:job.data.cliente}));
  const salesSnapshot=relatedSales.map(sale=>({sale,clientId:sale.clientId,nombre:sale.cliente}));
  const consignmentSnapshot=relatedConsignments.map(item=>({item,clientId:item.clientId,nombre:item.tienda}));
  const fields=['telefono','contacto','direccion','notas'];
  fields.forEach(field=>{if(!String(primary[field]||'').trim()&&String(duplicate[field]||'').trim())primary[field]=duplicate[field];});
  relatedJobs.forEach(job=>{job.data.clientId=primary.id;job.data.cliente=primary.nombre;});
  relatedSales.forEach(sale=>{sale.clientId=primary.id;sale.cliente=primary.nombre;});
  relatedConsignments.forEach(item=>{item.clientId=primary.id;item.tienda=primary.nombre;});
  primary.updatedAt=Date.now();
  appState.clients=appState.clients.filter(client=>client.id!==duplicate.id);
  try{
    const saved=await saveAppState();
    if(!saved)throw new Error('Firestore no confirmó la unificación.');
    renderManagementView(root,'clients');
    notify('Clientes unificados. Se trasladaron '+related+' registros; pagos e importes se conservaron.');
  }catch(error){
    appState.clients=clientsSnapshot;
    jobSnapshot.forEach(x=>{x.job.data.clientId=x.clientId;x.job.data.cliente=x.nombre;});
    salesSnapshot.forEach(x=>{x.sale.clientId=x.clientId;x.sale.cliente=x.nombre;});
    consignmentSnapshot.forEach(x=>{x.item.clientId=x.clientId;x.item.tienda=x.nombre;});
    alert('No se pudo guardar la unificación: '+error.message);
  }
}
function clientLedger(client) {
  const jobs=appState.jobs.filter(x=>x.data?.clientId===client.id);
  const isQuote=job=>job.data?.estadoTrabajo==='cotizacion'||job.data?.estadoPedido==='cotizacion';
  const quotes=jobs.filter(isQuote);
  const completed=jobs.filter(x=>x.data?.estadoTrabajo==='realizado'&&!isQuote(x));
  const sales=appState.sales.filter(x=>x.clientId===client.id);
  const consignments=appState.consignments.filter(x=>x.clientId===client.id);
  const quoteTotal=quotes.reduce((n,x)=>n+Number(x.calc?.precioVenta||0),0);
  const jobPayments=jobs.flatMap(x=>Array.isArray(x.data?.pagos)?x.data.pagos:[]);
  const paidJobs=jobPayments.reduce((n,p)=>n+Number(p.monto||0),0);
  const salesTotal=sales.reduce((n,x)=>n+Number(x.monto||0),0);
  const consPaid=consignments.reduce((n,x)=>n+Number(x.montoPagado||0),0);
  const consDue=consignments.reduce((n,x)=>n+consignmentBalance(x).pending,0);
  const activeJobs=jobs.filter(x=>!isQuote(x)&&x.data?.estadoPedido!=='cancelado');
  const jobDue=activeJobs.reduce((n,x)=>{
    const paid=(Array.isArray(x.data?.pagos)?x.data.pagos:[]).reduce((sum,p)=>sum+Number(p.monto||0),0);
    const sold=sales.filter(s=>s.jobId===x.id).reduce((sum,s)=>sum+Number(s.monto||0),0);
    return n+Math.max(0,Number(x.calc?.precioVenta||0)-paid-sold);
  },0);
  const salesCollected=sales.reduce((n,sale)=>{const job=sale.jobId?jobs.find(item=>item.id===sale.jobId):null;const paidBefore=job?(job.data?.pagos||[]).filter(payment=>Number(payment.fecha||0)<=Number(sale.fecha||0)).reduce((sum,payment)=>sum+Number(payment.monto||0),0):0;return n+Math.max(0,Number(sale.monto||0)-paidBefore);},0);
  const totalPaid=paidJobs+salesCollected+consPaid;
  return {jobs,quotes,completed,sales,consignments,quoteTotal,paidJobs,salesTotal,consPaid,consDue,jobDue,totalPaid,pending:jobDue+consDue};
}
async function syncHistoricalClientRecords(root) {
  const originalClients=appState.clients.slice();
  const assignments=[];
  const created={Cliente:0,Tienda:0};
  const linked={jobs:0,sales:0,consignments:0};
  const normalize=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLocaleLowerCase('es');
  const findOrCreate=(rawName,type,recordDate)=>{
    const name=String(rawName??'').trim();
    const key=normalize(name);
    if(!key)return null;
    const matches=appState.clients.filter(client=>normalize(client.nombre)===key&&(type==='Tienda'?client.tipo==='Tienda':client.tipo!=='Tienda'));
    if(matches.length===1)return matches[0];
    if(matches.length>1)return null;
    const client={id:makeId('cli'),tipo:type,nombre:name,telefono:'',contacto:'',direccion:'',notas:'',createdAt:Date.now(),updatedAt:Date.now()};
    appState.clients.push(client);
    created[type]=(created[type]||0)+1;
    return client;
  };
  const assign=(record,field,client,kind)=>{
    if(!record||record[field]||!client)return;
    assignments.push({record,field,previous:record[field]});
    record[field]=client.id;
    linked[kind]++;
  };
  appState.jobs.forEach(job=>{
    if(!job?.data||job.data.clientId)return;
    const client=findOrCreate(job.data.cliente,'Cliente',job.data.fecha||job.createdAt);
    assign(job.data,'clientId',client,'jobs');
  });
  appState.sales.forEach(sale=>{
    if(!sale||sale.clientId)return;
    const client=findOrCreate(sale.cliente,'Cliente',sale.fecha||sale.createdAt);
    assign(sale,'clientId',client,'sales');
  });
  appState.consignments.forEach(item=>{
    if(!item||item.clientId)return;
    const client=findOrCreate(item.tienda,'Tienda',item.fecha||item.createdAt);
    assign(item,'clientId',client,'consignments');
  });
  const total=linked.jobs+linked.sales+linked.consignments;
  const createdTotal=created.Cliente+created.Tienda;
  if(!total&&!createdTotal)return;
  try{
    const saved=await saveAppState();
    if(!saved)throw new Error('Firestore no confirmó la sincronización.');
    if(root?.isConnected){
      renderClientsTable(root.querySelector('#clients-table'),root.querySelector('#client-search')?.value||'');
      renderClientDuplicates(root.querySelector('#client-duplicates'));
      const history=root.querySelector('#client-history');
      if(history)history.hidden=true;
      notify('Historial recuperado: '+createdTotal+' clientes/tiendas creados y '+total+' registros vinculados.');
    }
  }catch(error){
    assignments.forEach(({record,field,previous})=>{if(previous===undefined)delete record[field];else record[field]=previous;});
    appState.clients=originalClients;
    console.error('No se pudo sincronizar el historial de clientes:',error);
    if(root?.isConnected)notify('No se pudo guardar la recuperación en Firebase. No se conservaron cambios parciales.');
  }
}

function renderClientsTable(root, query='') {
  const q=query.toLowerCase();
  const rows=appState.clients.filter(c=>[c.nombre,c.telefono,c.notas,c.tipo].join(' ').toLowerCase().includes(q)).sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0));
  const count=root.parentElement?.querySelector('#client-count');if(count)count.textContent=rows.length+' registros';
  if(!rows.length){root.innerHTML='<p class="management-empty">No hay clientes o tiendas que coincidan.</p>';return;}
  root.innerHTML=`<table class="management-table client-ledger-table"><thead><tr><th>Cliente</th><th>Cotizaciones</th><th>Trabajos realizados</th><th>Ventas</th><th>Pagado</th><th>Pendiente</th><th></th></tr></thead><tbody>${rows.map(c=>{const l=clientLedger(c);return `<tr><td><b>${esc(c.nombre)}</b><small>${esc(c.tipo)} · ${esc(c.telefono||'Sin teléfono')}</small></td><td>${l.quotes.length}<small>${money(l.quoteTotal)}</small></td><td>${l.completed.length}</td><td>${l.sales.length}<small>${money(l.salesTotal)}</small></td><td><b class="finance-positive">${money(l.totalPaid)}</b></td><td><b class="${l.pending>0?'finance-negative':'finance-positive'}">${money(l.pending)}</b></td><td><button class="management-link" data-client-history="${esc(c.id)}">Ver ficha</button> <button class="management-link" data-client-edit="${esc(c.id)}">Editar</button> <button class="management-link danger" data-client-delete="${esc(c.id)}">Eliminar</button></td></tr>`}).join('')}</tbody></table>`;
}
function getSaleQuoteBreakdown(sale) {
  if (sale?.cotizacionUnitSnapshot && typeof sale.cotizacionUnitSnapshot === 'object') {
    return { values: sale.cotizacionUnitSnapshot, hasQuote: true, source: 'snapshot' };
  }
  let candidates = sale?.jobId
    ? appState.jobs.filter(job => job.id === sale.jobId)
    : appState.jobs.filter(job => job.data?.productoId === sale?.productoId);
  if (sale?.variantId) {
    const matching = candidates.filter(job =>
      job.data?.variantId === sale.variantId ||
      (Array.isArray(job.data?.productionBatches) && job.data.productionBatches.some(batch => batch.variantId === sale.variantId))
    );
    if (matching.length) candidates = matching;
  }
  const fields = ['costoMaterial','costoEnergia','costoMantenimiento','costoManoObra','costoOtros','costoFallas','ganancia'];
  const totals = Object.fromEntries(fields.map(key => [key, 0]));
  let weight = 0;
  candidates.forEach(job => {
    const quantity = Math.max(0, Number(pieces(job)) || 0);
    if (!quantity || !job.calc) return;
    fields.forEach(key => { totals[key] += Number(job.calc[key] || 0) / quantity * quantity; });
    weight += quantity;
  });
  if (!weight) return { values: totals, hasQuote: false, source: 'missing' };
  fields.forEach(key => { totals[key] /= weight; });
  return { values: totals, hasQuote: true, source: 'estimated' };
}

function saleFinancials(sale) {
  const qty = Math.max(0, Number(sale.cantidad || 1));
  const quote = getSaleQuoteBreakdown(sale);
  const values = Object.fromEntries(Object.entries(quote.values).map(([key,value]) => [key, Number(value || 0) * qty]));
  const costs = ['costoMaterial','costoEnergia','costoMantenimiento','costoManoObra','costoOtros','costoFallas']
    .reduce((sum,key) => sum + values[key], 0);
  const quotedGain = values.ganancia || 0;
  const quotedTotal = costs + quotedGain;
  const revenue = Number(sale.monto || 0);
  const discount = quote.hasQuote ? Math.max(0, quotedTotal - revenue) : 0;
  return { ...values, costs, quotedGain, quotedTotal, revenue, discount, netGain: quote.hasQuote ? revenue - costs : null, hasQuote: quote.hasQuote, source: quote.source, quantity: qty };
}

function renderSalesTable(root) {
  const sales=[...appState.sales].sort((a,b)=>Number(b.fecha||b.createdAt||0)-Number(a.fecha||a.createdAt||0));
  const total=sales.reduce((sum,sale)=>sum+Number(sale.monto||0),0);
  const units=sales.reduce((sum,sale)=>sum+Number(sale.cantidad||1),0);
  const average=sales.length?total/sales.length:0;
  const summary=root.parentElement.querySelector('#sales-summary');
  const productTotals=new Map();
  const overall={units:0,revenue:0,costoMaterial:0,costoEnergia:0,costoMantenimiento:0,costoManoObra:0,costoOtros:0,costoFallas:0,quotedGain:0,discount:0,netGain:0,knownUnits:0,unknownUnits:0};
  sales.forEach(sale=>{
    const fin=saleFinancials(sale);
    const key=sale.productoId||sale.productoNombre||'sin-producto';
    const row=productTotals.get(key)||{name:sale.productoNombre||'Producto sin nombre',...Object.fromEntries(['units','revenue','costoMaterial','costoEnergia','costoMantenimiento','costoManoObra','costoOtros','costoFallas','quotedGain','discount','netGain','knownUnits','unknownUnits'].map(k=>[k,0]))};
    ['units','revenue','costoMaterial','costoEnergia','costoMantenimiento','costoManoObra','costoOtros','costoFallas','quotedGain','discount'].forEach(k=>row[k]+=k==='units'?fin.quantity:k==='revenue'?fin.revenue:fin[k]||0);
    if(fin.hasQuote){row.netGain+=fin.netGain;row.knownUnits+=fin.quantity;overall.netGain+=fin.netGain;overall.knownUnits+=fin.quantity;}
    else {row.unknownUnits+=fin.quantity;overall.unknownUnits+=fin.quantity;}
    productTotals.set(key,row);
    overall.units+=fin.quantity;overall.revenue+=fin.revenue;
    ['costoMaterial','costoEnergia','costoMantenimiento','costoManoObra','costoOtros','costoFallas','quotedGain','discount'].forEach(k=>overall[k]+=fin[k]||0);
  });
  if(summary)summary.innerHTML=`<div><span>OPERACIONES</span><b>${sales.length}</b></div><div><span>UNIDADES VENDIDAS</span><b>${units}</b></div><div><span>INGRESOS REGISTRADOS</span><b>${money(total)}</b></div><div><span>GANANCIA NETA CALCULADA</span><b>${money(overall.netGain)}</b></div>`;
  const breakdown=root.parentElement.querySelector('#sales-profitability');
  if(breakdown){
    const labels=[['costoMaterial','Material'],['costoEnergia','Energía'],['costoMantenimiento','Mantenimiento'],['costoManoObra','Mano de obra'],['costoOtros','Otros costos'],['costoFallas','Colchón por fallas']];
    breakdown.innerHTML=`<div class="sales-profitability-heading"><div><h4>Rentabilidad por producto vendido</h4><p>Los costos se mantienen íntegros. Los descuentos se descuentan únicamente de la ganancia.</p></div></div>
      <div class="management-table-wrap"><table class="management-table sales-profitability-table"><thead><tr><th>Producto</th><th>Unid.</th><th>Ingresos</th>${labels.map(([,label])=>'<th>'+label+'</th>').join('')}<th>Ganancia cotizada</th><th>Descuento</th><th>Ganancia neta</th></tr></thead><tbody>
      ${[...productTotals.values()].map(row=>`<tr><td><b>${esc(row.name)}</b>${row.unknownUnits?'<small>'+row.unknownUnits+' unidad(es) sin cotización vinculada</small>':''}</td><td>${row.units}</td><td>${money(row.revenue)}</td>${labels.map(([key])=>'<td>'+money(row[key])+'</td>').join('')}<td>${money(row.quotedGain)}</td><td>${money(row.discount)}</td><td>${row.knownUnits?money(row.netGain):'—'}</td></tr>`).join('')}
      </tbody><tfoot><tr><th>TOTAL</th><th>${overall.units}</th><th>${money(overall.revenue)}</th>${labels.map(([key])=>'<th>'+money(overall[key])+'</th>').join('')}<th>${money(overall.quotedGain)}</th><th>${money(overall.discount)}</th><th>${overall.knownUnits?money(overall.netGain):'—'}</th></tr></tfoot></table></div>
      <p class="management-help">La ganancia neta se calcula como ingreso real menos costos cotizados. ${overall.unknownUnits?overall.unknownUnits+' unidad(es) vendidas no tienen una cotización asociada y no se incluyen en la ganancia calculada.':'Todas las ventas tienen un desglose de costos disponible.'} ${sales.some(s=>saleFinancials(s).source==='estimated')?'En ventas anteriores sin desglose guardado se usa un promedio ponderado de las cotizaciones del producto.':''}</p>`;
  }
  if(!sales.length){root.innerHTML='<p class="management-empty">Todavía no hay ventas registradas.</p>';return;}
  root.innerHTML=`<table class="management-table sales-detail-table"><thead><tr><th>Fecha</th><th>Cliente</th><th>Producto</th><th>Trabajo</th><th>Cantidad</th><th>Precio unitario</th><th>Total</th><th>Pago</th><th>Vendido por</th><th>Notas</th><th></th></tr></thead><tbody>${sales.map(s=>{
    const qty=Number(s.cantidad||1), unit=qty?Number(s.monto||0)/qty:0;
    return `<tr><td>${dateText(s.fecha)}</td><td><b>${esc(s.cliente||'Sin cliente')}</b></td><td>${esc(s.productoNombre||'Sin producto asociado')}</td><td>${esc(s.jobNombre||'Venta independiente')}</td><td><b>${qty}</b></td><td>${money(unit)}</td><td class="sales-total">${money(s.monto)}</td><td><span class="sales-payment">${esc(s.metodoPago||'No especificado')}</span></td><td>${esc(s.vendidoPor||'—')}</td><td class="sales-notes" title="${esc(s.notas||'Sin notas')}">${esc(s.notas||'—')}</td><td><button class="management-link" data-sale-edit="${esc(s.id)}">Editar</button> <button class="management-link danger" data-sale-delete="${esc(s.id)}">Eliminar</button></td></tr>`;
  }).join('')}</tbody></table>`;
}
function renderConsignments(root) {
  if(!appState.consignments.length){root.innerHTML='<p class="management-empty">Todavía no hay entregas registradas.</p>';return;}
  root.innerHTML=`<table class="management-table"><thead><tr><th>Fecha</th><th>Tienda</th><th>Producto</th><th>Entregado</th><th>Devuelto</th><th>A cobrar</th><th>Pagado</th><th></th></tr></thead><tbody>${[...appState.consignments].sort((a,b)=>b.fecha-a.fecha).map(c=>{
    const balance=consignmentBalance(c);
    return `<tr><td>${dateText(c.fecha)}</td><td><b>${esc(c.tienda)}</b></td><td>${esc(c.productoNombre)}</td><td>${c.cantidad}</td><td>${c.cantidadDevuelta||0}</td><td>${money(balance.due)}</td><td>${money(balance.paid)}${balance.credit>0?`<small>Saldo a favor: ${money(balance.credit)}</small>`:''}</td><td><button class="management-link" data-cons-pay="${esc(c.id)}">Pago</button> <button class="management-link" data-cons-return="${esc(c.id)}">Devolución</button> <button class="management-link danger" data-cons-delete="${esc(c.id)}">Eliminar</button></td></tr>`;
  }).join('')}</tbody></table>`;
}
function renderConsignmentSummary(root) {
  const map=new Map();
  appState.consignments.forEach(c=>{const n=Math.max(0,c.cantidad-(c.cantidadDevuelta||0));const balance=consignmentBalance(c);const row=map.get(c.tienda)||{pieces:0,pending:0,credit:0};row.pieces+=n;row.pending+=balance.pending;row.credit+=balance.credit;map.set(c.tienda,row);});
  root.innerHTML=map.size?[...map].map(([name,r])=>`<div class="summary-row"><b>${esc(name)}</b><span>${r.pieces} piezas · pendiente ${money(r.pending)}${r.credit>0?' · saldo a favor '+money(r.credit):''}</span></div>`).join(''):'<p class="management-empty">Sin entregas aún.</p>';
}

function attachBackup(root) {
  root.querySelector('#backup-export').addEventListener('click',exportBackup);
  root.querySelector('#backup-import').addEventListener('change',async e=>{
    const file=e.target.files?.[0]; if(!file)return;
    if(!confirm('La importación reemplazará todos los datos actuales de Agencia de Modelos 3D en Firebase. ¿Continuar?')){e.target.value='';return;}
    try{await importBackup(file);notify('Respaldo importado correctamente.');renderManagementView(root,active);}catch(error){alert(error.message);}
  });
}

function openProductDialog(root, product=null) {
  const editing=Boolean(product);
  const dialog=document.createElement('dialog');
  dialog.className='management-form-dialog product-edit-dialog';
  const typeOptions=PRODUCT_TYPES.map(([value,label])=>`<option value="${value}" ${(product?.tipo||'ACC')===value?'selected':''}>${label}</option>`).join('');
  const initialType=product?.tipo||'ACC';
  const productJobIds=new Set(product?jobIdsFor(product.id).map(job=>job.id):[]);
  const productMovements=product?inventoryState.jobMovements.filter(movement=>productJobIds.has(movement.jobId)):[];
  const suggestedFilament=productMovements.length
    ?getMostUsedFilament(inventoryState.materials,productMovements)
    :defaultFilamentMaterial();
  const initialFilamentId=product?.colorPrincipalMaterialId||suggestedFilament?.id||'';
  const initialFilament=inventoryState.materials.find(item=>item.id===initialFilamentId)||null;
  const filamentOptions=`<option value="">Sin color principal definido</option>`+inventoryState.materials
    .filter(item=>item.categoria==='Filamento')
    .sort((a,b)=>String(a.nombre||'').localeCompare(String(b.nombre||''),'es'))
    .map(item=>`<option value="${esc(item.id)}" data-color-code="${esc(filamentColorCode(item))}" ${item.id===initialFilamentId?'selected':''}>${esc(item.nombre)} · ${esc(filamentColorCode(item))}</option>`).join('');
  const initialCode=product?.codigo||nextProductCode(initialType,filamentColorCode(initialFilament));
  dialog.innerHTML=`<form method="dialog" class="management-dialog-form" id="product-dialog-form">
    <div class="management-dialog-heading"><div><p class="eyebrow">CATÁLOGO DE PRODUCTOS</p><h3>${editing?'Editar producto':'Crear producto'}</h3><p>${editing?'Actualiza los datos del producto. Los trabajos y ventas vinculados se conservarán.':'El código se genera automáticamente según el tipo y puedes modificarlo antes de guardar.'}</p></div><button type="button" class="management-dialog-close" aria-label="Cerrar" data-dialog-close>×</button></div>
    <label class="management-field">Tipo de producto<select name="tipo" required>${typeOptions}</select></label>
    <label class="management-field">Nombre del producto<input name="nombre" required maxlength="120" value="${esc(product?.nombre||'')}" placeholder="Ej. Soporte para celular"></label>
    <label class="management-field">Color principal del filamento<select name="filamentoPrincipal">${filamentOptions}</select><small>Se propone el filamento con mayor consumo registrado. Puedes elegir otro; el color se incorpora al código del producto.</small></label>
    <label class="management-field">Código del producto<div class="management-code-field"><input name="codigo" required maxlength="80" value="${esc(initialCode)}"><button type="button" class="management-button secondary" data-regenerate-code>Generar</button></div><small>Formato recomendado: AM3D-TIPO-COLOR-0001. Los guiones separan los segmentos para facilitar la lectura del código de barras.</small></label>
    <section class="product-gallery-editor">
      <div class="product-gallery-heading"><div><b>Fotografías del producto</b><small>Hasta 5 imágenes. La principal aparecerá en el catálogo.</small></div><strong data-image-count>0/5</strong></div>
      <label class="management-field product-gallery-upload">Añadir fotografías<input name="imagenes" type="file" accept="image/*" multiple><small>Se optimizan sin deformarse: máximo 1080 × 1920 px, proporción original y calidad JPEG 90 %. Recomendado: fotos verticales tipo iPhone.</small></label>
      <div class="product-gallery-list" data-image-list></div>
      <p class="product-gallery-note">Puedes elegir la foto principal, cambiar el orden, reemplazar o eliminar imágenes. Las fotos anteriores se conservan al editar.</p>
    </section>
    <label class="management-field">Descripción para el catálogo público<textarea name="descripcionCatalogo" rows="3" maxlength="1200" placeholder="Describe el producto para tus clientes…">${esc(product?.descripcionCatalogo||'')}</textarea><small>Esta descripción será visible en la página pública; las notas internas no se publican.</small></label>
    <label class="management-field">Precio de venta para el catálogo (Bs)<input name="precioVenta" type="number" min="0" step="0.01" value="${esc(product?.precioVenta??'')}" placeholder="Ej. 85.00"><small>Precio independiente de las cotizaciones de trabajos.</small></label>
    <label class="management-field"><span><input name="publicadoCatalogo" type="checkbox" ${product?.publicadoCatalogo===true?'checked':''}> Publicar este producto en el catálogo público</span><small>Al activarlo, el producto y su precio serán visibles para cualquier visitante.</small></label>
    <label class="management-field">Notas internas<textarea name="notas" rows="3">${esc(product?.notas||'')}</textarea></label>
    <p class="management-dialog-error" role="alert" hidden></p>
    <div class="management-dialog-actions"><button type="button" class="management-button secondary" data-dialog-close>Cancelar</button><button type="submit" class="management-button">${editing?'Guardar cambios':'Crear producto'}</button></div>
  </form>`;
  const form=dialog.querySelector('form');
  const error=dialog.querySelector('.management-dialog-error');
  const imageInput=form.elements.imagenes;
  const imageList=dialog.querySelector('[data-image-list]');
  const imageCount=dialog.querySelector('[data-image-count]');
  const storedImages=(Array.isArray(product?.imageUrls)&&product.imageUrls.length?product.imageUrls:[product?.imageUrl])
    .filter(url=>/^https:\/\//i.test(String(url||''))).slice(0,5);
  const mainImage=String(product?.imageUrl||storedImages[0]||'');
  const orderedStoredImages=mainImage?[mainImage,...storedImages.filter(url=>url!==mainImage)]:storedImages;
  let imagesDraft=orderedStoredImages.map(url=>({url:String(url),file:null,preview:String(url)}));
  let primaryIndex=0;
  const revokePreview=item=>{if(item?.objectUrl)URL.revokeObjectURL(item.objectUrl);};
  const renderImages=()=>{
    imageCount.textContent=imagesDraft.length+'/5';
    imageList.innerHTML=imagesDraft.map((item,index)=>`
      <article class="product-gallery-item" data-image-index="${index}">
        <img src="${esc(item.preview)}" alt="Fotografía ${index+1}" loading="lazy">
        <div class="product-gallery-item-info">
          <label><input type="radio" name="mainProductImage" value="${index}" ${index===primaryIndex?'checked':''}> ${index===primaryIndex?'Foto principal':'Usar como principal'}</label>
          <small>Foto ${index+1} de ${imagesDraft.length}</small>
          <div class="product-gallery-item-actions">
            <button type="button" class="management-link" data-image-action="up" data-index="${index}" ${index===0?'disabled':''}>↑ Subir</button>
            <button type="button" class="management-link" data-image-action="down" data-index="${index}" ${index===imagesDraft.length-1?'disabled':''}>↓ Bajar</button>
            <label class="management-link product-gallery-replace">Reemplazar<input type="file" accept="image/*" data-image-replace="${index}" hidden></label>
            <button type="button" class="management-link danger" data-image-action="remove" data-index="${index}">Eliminar</button>
          </div>
        </div>
      </article>`).join('')||'<p class="management-empty">Todavía no hay fotografías. Añade al menos una para publicar el producto.</p>';
  };
  const addImages=files=>{
    const incoming=Array.from(files||[]);
    if(!incoming.length)return;
    const valid=incoming.filter(file=>file.type.startsWith('image/')&&file.size<=12*1024*1024);
    if(valid.length!==incoming.length)notify('Se omitieron archivos no válidos o mayores de 12 MB.');
    const available=Math.max(0,5-imagesDraft.length);
    if(valid.length>available)notify('El límite es de 5 fotografías por producto.');
    valid.slice(0,available).forEach(file=>{
      const objectUrl=URL.createObjectURL(file);
      imagesDraft.push({file,preview:objectUrl,objectUrl});
    });
    renderImages();
  };
  imageInput.addEventListener('change',()=>{addImages(imageInput.files);imageInput.value='';});
  imageList.addEventListener('change',event=>{
    if(event.target.matches('input[name="mainProductImage"]')){primaryIndex=Number(event.target.value);renderImages();}
    if(event.target.matches('[data-image-replace]')){
      const index=Number(event.target.dataset.imageReplace),file=event.target.files?.[0];
      if(!file)return;
      if(!file.type.startsWith('image/')||file.size>12*1024*1024){alert('Selecciona una imagen válida de hasta 12 MB.');return;}
      const objectUrl=URL.createObjectURL(file),previous=imagesDraft[index];
      revokePreview(previous);
      imagesDraft[index]={file,preview:objectUrl,objectUrl};
      renderImages();
    }
  });
  imageList.addEventListener('click',event=>{
    const button=event.target.closest('[data-image-action]');
    if(!button)return;
    const index=Number(button.dataset.index),action=button.dataset.imageAction;
    if(!imagesDraft[index])return;
    if(action==='remove'){
      revokePreview(imagesDraft[index]);imagesDraft.splice(index,1);
      if(primaryIndex===index)primaryIndex=0;else if(primaryIndex>index)primaryIndex--;
    }else if(action==='up'&&index>0){
      [imagesDraft[index-1],imagesDraft[index]]=[imagesDraft[index],imagesDraft[index-1]];
      if(primaryIndex===index)primaryIndex--;else if(primaryIndex===index-1)primaryIndex++;
    }else if(action==='down'&&index<imagesDraft.length-1){
      [imagesDraft[index+1],imagesDraft[index]]=[imagesDraft[index],imagesDraft[index+1]];
      if(primaryIndex===index)primaryIndex++;else if(primaryIndex===index+1)primaryIndex--;
    }
    renderImages();
  });
  dialog.addEventListener('paste',event=>{
    const items=Array.from(event.clipboardData?.items||[]);
    const pasted=items.find(item=>item.kind==='file'&&item.type.startsWith('image/'))?.getAsFile();
    if(pasted){event.preventDefault();addImages([new File([pasted],`foto-producto-${Date.now()}.png`,{type:pasted.type} )]);}
  });
  renderImages();
  dialog.addEventListener('close',()=>{imagesDraft.forEach(revokePreview);dialog.remove();});
  const codeInput=form.elements.codigo;
  const filamentSelect=form.elements.filamentoPrincipal;
  const selectedColorCode=()=>filamentSelect.selectedOptions[0]?.dataset.colorCode||'SIN';
  const regenerate=()=>{codeInput.value=nextProductCode(form.elements.tipo.value,selectedColorCode());};
  form.elements.tipo.addEventListener('change',()=>{if(codeInput.dataset.manual!=='true')regenerate();});
  filamentSelect.addEventListener('change',()=>{if(codeInput.dataset.manual!=='true')regenerate();});
  codeInput.addEventListener('input',()=>{codeInput.dataset.manual='true';});
  dialog.querySelector('[data-regenerate-code]').addEventListener('click',()=>{codeInput.dataset.manual='false';regenerate();});
  dialog.querySelectorAll('[data-dialog-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const data=Object.fromEntries(new FormData(form));
    const name=String(data.nombre||'').trim(), code=String(data.codigo||'').trim(), type=String(data.tipo||'').trim().toUpperCase();
    error.hidden=true;
    if(!name||!code||!PRODUCT_TYPES.some(([value])=>value===type)){error.textContent='Completa el nombre, tipo y código del producto.';error.hidden=false;return;}
    if((!editing||code!==product.codigo)&&!code.includes('-')){error.textContent='El código debe incluir guiones para separar sus segmentos. Usa el formato AM3D-TIPO-COLOR-0001.';error.hidden=false;return;}
    if(!isProductCodeAvailable(code,appState.products,{productId:product?.id||null,kind:'product'})){error.textContent='Ese código ya está utilizado por otro producto o variante.';error.hidden=false;return;}
    const previous=product?{...product}:null;
    const catalogPriceText=String(data.precioVenta??'').trim();
    const catalogPrice=catalogPriceText===''?0:Number(catalogPriceText);
    const publishToCatalog=form.elements.publicadoCatalogo.checked;
    if(publishToCatalog&&(!Number.isFinite(catalogPrice)||catalogPrice<=0)){error.textContent='Para publicar el producto, define primero un precio de venta mayor que cero.';error.hidden=false;return;}
    if(publishToCatalog&&!imagesDraft.length){error.textContent='Para publicar el producto, primero añade al menos una fotografía.';error.hidden=false;return;}
    if(catalogPriceText!==''&&(!Number.isFinite(catalogPrice)||catalogPrice<0)){error.textContent='El precio de venta debe ser un número igual o mayor que cero.';error.hidden=false;return;}
    const record=product||{id:makeId('prod'),createdAt:Date.now()};
    const selectedFilament=inventoryState.materials.find(item=>item.id===String(data.filamentoPrincipal||''))||null;
    Object.assign(record,{
      codigo:code,tipo:type,nombre:name,
      colorPrincipalMaterialId:selectedFilament?.id||'',
      colorPrincipalNombre:selectedFilament?.nombre||'',
      colorPrincipalHex:selectedFilament?.colorHex||'',
      colorPrincipalCodigo:filamentColorCode(selectedFilament),
      notas:String(data.notas||'').trim(),descripcionCatalogo:String(data.descripcionCatalogo||'').trim(),
      precioVenta:catalogPrice,publicadoCatalogo:publishToCatalog
    });
    if(!product)appState.products.push(record);
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;submit.textContent='Guardando…';
    try{
      const uploadedImages=[];
      for(const image of imagesDraft){
        uploadedImages.push(image.file?await uploadProductImage(image.file,record.id):image.url);
      }
      const selectedPrimaryUrl=uploadedImages[primaryIndex]||uploadedImages[0]||'';
      record.imageUrls=selectedPrimaryUrl?[selectedPrimaryUrl,...uploadedImages.filter(url=>url!==selectedPrimaryUrl)]:uploadedImages;
      record.imageUrl=selectedPrimaryUrl;
      const persisted=await saveAppState();
      if(!persisted)throw new Error('Firestore no confirmó el guardado.');
      dialog.close();renderManagementView(root,'products');notify(editing?'Producto actualizado.':'Producto creado con el código '+code+'.');
    }catch(err){
      if(product)Object.assign(product,previous);else appState.products=appState.products.filter(item=>item.id!==record.id);
      error.textContent='No se pudo guardar: '+err.message;error.hidden=false;submit.disabled=false;submit.textContent=editing?'Guardar cambios':'Crear producto';
    }
  });
  document.body.append(dialog);dialog.showModal();
}



function openProductCatalogDialog(root,product) {
  const linkedJobs=appState.jobs.filter(job=>job&&job.data&&String(job.data.catalogoProductoId||job.data.productoId||job.data.productId||job.data.producto?.id||'')===String(product.id));
  if(!linkedJobs.length){
    alert('Este producto todavía no tiene trabajos asociados. Asigna primero los trabajos al producto desde la tabla de Productos.');
    return;
  }
  if(!/^https:\/\//i.test(String(product.imageUrl||''))){
    alert('Este producto no tiene una fotografía guardada. Añade primero su imagen en Editar producto; todas sus publicaciones utilizarán esa fotografía.');
    return;
  }
  const productColors=getProductVariants(product).filter(variant=>variant&&variant.activo!==false).map(variant=>String(variant.nombre||'').trim()).filter(Boolean);
  const dialog=document.createElement('dialog');
  dialog.className='management-form-dialog product-catalog-publish-dialog';
  const rows=linkedJobs.map(job=>{
    const data=job.data||{};
    const colors=Array.isArray(data.catalogoColores)?data.catalogoColores:productColors;
    const checked=data.catalogoPublicado===true;
    const quoteAmount=Number(job.calc?.precioVenta||0);
    return '<article class="catalog-publish-job" data-catalog-job-row="'+esc(job.id)+'">'+
      '<label class="catalog-publish-job-select"><input type="checkbox" data-catalog-job="'+esc(job.id)+'" '+(checked?'checked':'')+'><span><b>'+esc(data.nombre||product.nombre)+'</b><small>'+esc(data.codigoCatalogo||'Código TR pendiente')+' · '+esc(data.cliente||'Sin cliente')+'</small></span>'+(checked?'<strong class="catalog-publish-status">YA PUBLICADO</strong>':'')+'</label>'+
      '<p class="catalog-publish-quote-reference"><span>Monto de cotización registrado</span><strong>'+money(quoteAmount)+'</strong><small>Referencia interna; no se mostrará en el catálogo público.</small></p>'+
      '<div class="catalog-publish-job-fields">'+
        '<label class="management-field">Precio de publicación (Bs)<input type="number" min="0.01" step="0.01" data-catalog-price="'+esc(job.id)+'" value="'+esc(data.catalogoPrecioVenta??'')+'" placeholder="Ej. 85.00"></label>'+
        '<label class="management-field">Colores para esta publicación<input type="text" data-catalog-colors="'+esc(job.id)+'" value="'+esc(colors.join(', '))+'" placeholder="Rojo, azul, negro"><small>Se cargan desde las variantes del producto. Puedes editar la lista separando los colores por comas.</small></label>'+
        '<label class="catalog-publish-other-colors"><input type="checkbox" data-catalog-others="'+esc(job.id)+'" '+(data.catalogoOtrosColores!==false?'checked':'')+'> Mostrar «Otros colores disponibles a pedido»</label>'+
      '</div></article>';
  }).join('');
  dialog.innerHTML='<form method="dialog" class="management-dialog-form">'+
    '<div class="management-dialog-heading"><div><p class="eyebrow">CATÁLOGO PÚBLICO</p><h3>Publicar trabajos</h3><p>'+esc(product.nombre)+' · La fotografía se tomará del registro del producto.</p></div><button type="button" class="management-dialog-close" data-catalog-close>×</button></div>'+
    '<div class="catalog-publish-product-preview"><img src="'+esc(product.imageUrl)+'" alt="'+esc(product.nombre)+'"><div><b>'+esc(product.nombre)+'</b><small>'+esc(product.codigo)+' · '+(productColors.length?productColors.length+' colores/variantes registrados':'Sin colores registrados en variantes')+'</small><small>El costo interno del producto no se publica.</small></div></div>'+
    '<p class="management-help">Selecciona los trabajos que quieres mostrar. Cada trabajo tendrá su propio precio y colores; los cambios aquí no modificarán el producto ni sus variantes originales.</p>'+
    '<div class="catalog-publish-job-list">'+rows+'</div>'+
    '<p class="management-dialog-error" role="alert" hidden></p>'+
    '<div class="management-dialog-actions"><button type="button" class="management-button secondary" data-catalog-close>Cancelar</button><button type="submit" class="management-button">Guardar publicaciones</button></div>'+
  '</form>';
  const form=dialog.querySelector('form');
  const error=dialog.querySelector('.management-dialog-error');
  dialog.querySelectorAll('[data-catalog-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    error.hidden=true;
    const updates=[];
    for(const job of linkedJobs){
      const id=String(job.id);
      const selected=form.querySelector('[data-catalog-job="'+CSS.escape(id)+'"]')?.checked===true;
      const priceText=String(form.querySelector('[data-catalog-price="'+CSS.escape(id)+'"]')?.value||'').trim();
      const price=Number(priceText);
      if(selected&&(!Number.isFinite(price)||price<=0)){
        error.textContent='Define un precio mayor que cero para cada trabajo seleccionado.';
        error.hidden=false;
        return;
      }
      const colorsText=String(form.querySelector('[data-catalog-colors="'+CSS.escape(id)+'"]')?.value||'');
      const colors=[...new Set(colorsText.split(',').map(value=>value.trim()).filter(Boolean))].slice(0,30);
      updates.push({job,selected,price,colors,others:form.querySelector('[data-catalog-others="'+CSS.escape(id)+'"]')?.checked!==false});
    }
    const previous=updates.map(item=>({job:item.job,data:JSON.parse(JSON.stringify(item.job.data||{}))}));
    const submit=form.querySelector('[type="submit"]');
    submit.disabled=true;
    submit.textContent='Guardando…';
    try{
      for(const item of updates){
        const data=item.job.data||(item.job.data={});
        data.catalogoPublicado=item.selected;
        data.catalogoProductoId=product.id;
        data.catalogoColores=item.colors;
        data.catalogoOtrosColores=item.others;
        if(item.selected){
          data.catalogoPrecioVenta=item.price;
          data.catalogoDescripcion=String(data.descripcion||product.descripcionCatalogo||'').trim();
          if(!data.codigoCatalogo){
            const suffix=String(item.job.id||'').replace(/[^a-z0-9]/gi,'').slice(-8).toUpperCase();
            data.codigoCatalogo='TR-'+(suffix||'TRABAJO');
          }
        }
        item.job.updatedAt=Date.now();
      }
      const persisted=await saveAppState();
      if(!persisted)throw new Error('Firestore no confirmó el guardado.');
      dialog.close();
      renderManagementView(root,'products');
      notify('Publicaciones de trabajos guardadas. La sincronización del catálogo se realiza en segundo plano.');
    }catch(err){
      for(const item of previous){item.job.data=item.data;}
      alert('No se pudieron guardar las publicaciones: '+err.message);
      submit.disabled=false;
      submit.textContent='Guardar publicaciones';
    }
  });
  document.body.append(dialog);
  dialog.showModal();
}

function openVariantDialog(root,product) {
  const dialog=document.createElement('dialog');dialog.className='management-form-dialog product-edit-dialog';
  dialog.innerHTML=`<form method="dialog" class="management-dialog-form"><div class="management-dialog-heading"><div><p class="eyebrow">VARIANTES</p><h3>Nueva variante</h3><p>${esc(product.nombre)} · Código base ${esc(product.codigo)}</p></div><button type="button" class="management-dialog-close" data-dialog-close>×</button></div><label class="management-field">Nombre de la variante<input name="nombre" required placeholder="Ej. Negro"></label><label class="management-field">Código / SKU<div class="management-code-field"><input name="codigo" required><button type="button" class="management-button secondary" data-regenerate-variant>Generar</button></div></label><p class="management-dialog-error" role="alert" hidden></p><div class="management-dialog-actions"><button type="button" class="management-button secondary" data-dialog-close>Cancelar</button><button type="submit" class="management-button">Guardar variante</button></div></form>`;
  const form=dialog.querySelector('form'),code=form.elements.codigo,error=dialog.querySelector('.management-dialog-error');
  const generate=()=>{code.value=nextVariantCode(product,form.elements.nombre.value);};
  form.elements.nombre.addEventListener('input',generate);dialog.querySelector('[data-regenerate-variant]').addEventListener('click',generate);
  dialog.querySelectorAll('[data-dialog-close]').forEach(b=>b.addEventListener('click',()=>dialog.close()));
  form.addEventListener('submit',async e=>{e.preventDefault();try{const values=validateVariantInput({code:code.value,name:form.elements.nombre.value},appState.products);const variant={id:makeId('var'),...values,activo:true,createdAt:Date.now()};if(!Array.isArray(product.variantes))product.variantes=[];product.variantes.push(variant);const ok=await saveAppState();if(!ok)throw new Error('Firestore no confirmó el guardado.');dialog.close();renderManagementView(root,'products');notify('Variante guardada.');}catch(err){error.textContent=err.message;error.hidden=false;}});
  document.body.append(dialog);dialog.showModal();
}

function attachProducts(root) {
  root.querySelector('#catalog-add-product').addEventListener('click',()=>openProductDialog(root));
  const getFilters=()=>({search:root.querySelector('#product-search').value,from:root.querySelector('#catalog-date-from').value,to:root.querySelector('#catalog-date-to').value,type:root.querySelector('#catalog-type-filter').value,status:root.querySelector('#catalog-status-filter').value,client:root.querySelector('#catalog-client-filter').value});
  const refresh=()=>renderProductsTable(root.querySelector('#products-table'),getFilters());
  ['#product-search','#catalog-client-filter'].forEach(selector=>root.querySelector(selector).addEventListener('input',refresh));
  ['#catalog-date-from','#catalog-date-to','#catalog-type-filter','#catalog-status-filter'].forEach(selector=>root.querySelector(selector).addEventListener('change',refresh));
  root.querySelector('#catalog-clear-filters').addEventListener('click',()=>{['#product-search','#catalog-date-from','#catalog-date-to','#catalog-type-filter','#catalog-status-filter','#catalog-client-filter'].forEach(selector=>root.querySelector(selector).value='');refresh();});
  root.querySelector('#products-table').addEventListener('click',async e=>{
    const imagePreview=e.target.closest('[data-product-image-preview]');
    if(imagePreview){
      const product=getProduct(imagePreview.dataset.productImagePreview);
      if(product?.imageUrl){
        const dialog=document.createElement('dialog');
        dialog.className='catalog-product-image-dialog';
        dialog.innerHTML=`<button type="button" class="catalog-product-image-close" aria-label="Cerrar">×</button><img src="${esc(product.imageUrl)}" alt="Imagen principal de ${esc(product.nombre)}"><span>${esc(product.nombre)}</span>`;
        dialog.querySelector('button').addEventListener('click',()=>dialog.close());
        dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
        dialog.addEventListener('close',()=>dialog.remove());
        document.body.append(dialog);dialog.showModal();
      }
      return;
    }
    const quickSale=e.target.closest('[data-sell-product]');
    if(quickSale){pendingSaleProductId=quickSale.dataset.sellProduct;pendingSaleJobId=null;renderManagementView(root,'sales');return;}
    const catalogToggle=e.target.closest('[data-product-toggle-catalog]');
    if(catalogToggle){
      const product=getProduct(catalogToggle.dataset.productToggleCatalog);
      if(product)openProductCatalogDialog(root,product);
      return;
    }
    const edit=e.target.closest('[data-product-edit]'),del=e.target.closest('[data-product-delete]'),barcode=e.target.closest('[data-product-barcode]');
    const addVariant=e.target.closest('[data-variant-add]'),variantBarcode=e.target.closest('[data-variant-barcode]'),downloadBarcode=e.target.closest('[data-download-barcode]');
    if(downloadBarcode){downloadBarcodeSvg(downloadBarcode.dataset.downloadBarcode);return;}
    if(barcode){const product=getProduct(barcode.dataset.productBarcode);if(product)printProductBarcode(product);}
    if(variantBarcode){const product=getProduct(variantBarcode.dataset.variantBarcode);const variant=getProductVariants(product).find(item=>item.id===variantBarcode.dataset.variantId);if(product&&variant)printProductBarcode(product,variant);}
    if(addVariant){
      const product=getProduct(addVariant.dataset.variantAdd);if(!product)return;
      openVariantDialog(root,product);
      return;
    }
    if(edit){const p=getProduct(edit.dataset.productEdit);if(p)openProductDialog(root,p);}
    if(del){const id=del.dataset.productDelete;
      const hasSales=appState.sales.some(s=>s.productoId===id);
      const hasConsignments=appState.consignments.some(c=>c.productoId===id);
      const hasJobs=appState.jobs.some(j=>j.data?.productoId===id);
      if(hasSales||hasConsignments||hasJobs){alert('No se puede eliminar este producto porque tiene historial comercial o trabajos vinculados. Para conservar la trazabilidad, mantenlo en el catálogo; más adelante se podrá marcar como inactivo.');return;}
      if(!confirm('¿Eliminar este producto sin movimientos ni trabajos asociados?'))return;
      appState.products=appState.products.filter(p=>p.id!==id);saveAppState();renderManagementView(root,'products');notify('Producto eliminado.');}
  });
  root.querySelector('#products-table').addEventListener('change',e=>{
    const productSelect=e.target.closest('[data-existing-product]');
    if(productSelect){const jobId=productSelect.dataset.existingProduct;const product=getProduct(productSelect.value);const variantSelect=root.querySelector('[data-existing-variant="'+jobId+'"]');if(variantSelect){variantSelect.innerHTML='<option value="">Sin variante</option>'+getProductVariants(product).map(v=>'<option value="'+esc(v.id)+'">'+esc(v.nombre)+' · '+esc(v.codigo)+'</option>').join('');}return;}
    const type=e.target.closest('[data-new-type]');
    if(type){
      const codeField=root.querySelector('[data-new-code="'+type.dataset.newType+'"]');
      if(codeField)codeField.value=nextProductCode(type.value,filamentColorCode(defaultFilamentMaterial(type.dataset.newType)));
    }
  });
  root.querySelector('#products-table').addEventListener('click',async e=>{
    const reverseButton=e.target.closest('[data-reverse-production-batch]');
    if(reverseButton){
      const job=getJob(reverseButton.dataset.reverseProductionBatch);
      const batch=job?.data?.productionBatches?.find(item=>item.id===reverseButton.dataset.batchId);
      if(!job||!batch){alert('No se encontró el trabajo o lote.');return;}
      if(batch.status==='reversed'){alert('Este lote ya está revertido.');return;}
      let quantity;
      try{
        ({quantity}=assertProductionBatchCanReverse(job,batch,appState.jobs,appState.sales,appState.consignments));
      }catch(error){alert('No se puede revertir: '+error.message);return;}
      const reason=prompt('Motivo de la reversión del lote:');
      if(reason===null)return;
      const reversalId=makeId('reversion-lote');
      const previousJobData=JSON.parse(JSON.stringify(job.data));
      const previousProducts=JSON.parse(JSON.stringify(appState.products));
      const previousMaterials=JSON.parse(JSON.stringify(inventoryState.materials));
      const previousMovements=JSON.parse(JSON.stringify(inventoryState.jobMovements));
      reverseButton.disabled=true;
      try{
        const event=reverseProductionBatch(batch,reason,reversalId);
        reverseProductionBatchMaterials(batch,reversalId);
        if(!Array.isArray(job.data.productionBatchReversals))job.data.productionBatchReversals=[];
        job.data.productionBatchReversals.push(event);
        batch.status='reversed';
        batch.reversedAt=event.date;
        batch.reversalId=reversalId;
        job.updatedAt=Date.now();
        const persisted=await saveAppState();
        if(!persisted) throw new Error('Firestore no confirmó el guardado. Se restauraron los datos de esta operación en pantalla.');
        renderManagementView(root,'products');
        notify('Lote revertido y guardado en Firestore.');
      }catch(error){
        job.data=previousJobData;
        appState.products.splice(0,appState.products.length,...previousProducts);
        inventoryState.materials.splice(0,inventoryState.materials.length,...previousMaterials);
        inventoryState.jobMovements.splice(0,inventoryState.jobMovements.length,...previousMovements);
        alert('No se pudo completar la reversión: '+error.message);
        renderManagementView(root,'products');
      }
      return;
    }
    const batchButton=e.target.closest('[data-production-batch]');
    if(batchButton){
      const job=getJob(batchButton.dataset.productionBatch);
      if(!job?.data){alert('No se encontró el trabajo.');return;}
      let produced=1, failed=0, consumptions, batchOptions;
      try {
        consumptions=getProductionBatchMaterialConsumptions(job,inventoryState.jobMovements,produced);
        if(!consumptions.length) throw new Error('No se encontró una receta de materiales para este trabajo. No se puede registrar la reimpresión sin un consumo verificable.');
        const missing=consumptions.filter(row=>!inventoryState.materials.some(material=>material.id===row.materialId));
        if(missing.length) throw new Error('El trabajo original contiene un material que ya no está en el inventario. Revisa el registro antes de reimprimir.');

        batchOptions=await requestProductionBatchOptions(job,consumptions);
        if(!batchOptions)return;
        produced=batchOptions.produced;
        failed=batchOptions.failed;
        consumptions=batchOptions.consumptions.map(row=>({...row,grams:Number((row.grams*produced).toFixed(3))}));
        const combined=new Map();
        for(const row of consumptions) combined.set(row.materialId,(combined.get(row.materialId)||0)+row.grams);
        const insufficient=[...combined].map(([id,grams])=>({grams,material:inventoryState.materials.find(item=>item.id===id)}))
          .filter(({grams,material})=>!material||Number(material.stock||0)+1e-9<grams);
        if(insufficient.length) throw new Error('Stock insuficiente para la reimpresión: '+insufficient.map(({grams,material})=>(material?.nombre||'Material')+' requiere '+grams.toFixed(1)+' g y tiene '+Number(material?.stock||0).toFixed(1)+' g').join('; '));
        consumptions=[...combined].map(([materialId,grams])=>({materialId,grams}));
      } catch(error) { alert(error.message); return; }
      const previousJobData=JSON.parse(JSON.stringify(job.data));
      const previousProducts=JSON.parse(JSON.stringify(appState.products));
      const previousMaterials=JSON.parse(JSON.stringify(inventoryState.materials));
      const previousMovements=JSON.parse(JSON.stringify(inventoryState.jobMovements));
      batchButton.disabled=true;
      try{
        if(!Array.isArray(job.data.productionBatches))job.data.productionBatches=[];
        const changedMaterials=consumptions.some((row,index)=>row.materialId!==getProductionBatchMaterialConsumptions(job,inventoryState.jobMovements,produced)[index]?.materialId);
        const product=getProduct(job.data.productoId);
        const variant=changedMaterials&&product?createVariantForBatch(product,consumptions.map(row=>row.materialId)):null;
        const batch=createProductionBatch(job,{id:makeId('lote'),date:Date.now(),producedQuantity:produced,failedQuantity:failed,materialConsumptions:consumptions,variantId:variant?.id||job.data.variantId||null,variantName:variant?.nombre||null},job.data.productionBatches);
        applyProductionBatchMaterials(job,batch);
        job.data.productionBatches.push(batch);
        job.updatedAt=Date.now();
        const persisted=await saveAppState();
        if(!persisted) throw new Error('Firestore no confirmó el guardado. Se restauraron los datos de esta operación en pantalla.');
        renderManagementView(root,'products');
        notify('Producción adicional registrada: '+batch.sellableQuantity+' piezas vendibles. Se descontó el filamento y se actualizó el stock del mismo producto.');
      }catch(error){
        job.data=previousJobData;
        appState.products.splice(0,appState.products.length,...previousProducts);
        inventoryState.materials.splice(0,inventoryState.materials.length,...previousMaterials);
        inventoryState.jobMovements.splice(0,inventoryState.jobMovements.length,...previousMovements);
        alert('No se pudo registrar la reimpresión: '+error.message);
        renderManagementView(root,'products');
      }
      return;
    }
    const sellJob=e.target.closest('[data-sell-job]');
    const assign=e.target.closest('[data-assign-existing]');
    const create=e.target.closest('[data-create-assign]');
    if(create){
      const job=getJob(create.dataset.createAssign);
      const nameField=root.querySelector('[data-new-name="'+create.dataset.createAssign+'"]');
      const typeField=root.querySelector('[data-new-type="'+create.dataset.createAssign+'"]');
      const codeField=root.querySelector('[data-new-code="'+create.dataset.createAssign+'"]');
      const name=String(nameField?.value||'').trim();
      const type=String(typeField?.value||'').trim().toUpperCase();
      const code=String(codeField?.value||'').trim();
      if(!job?.data){alert('No se encontró el trabajo que deseas asignar.');return;}
      if(!name||!code||!PRODUCT_TYPES.some(([value])=>value===type)){alert('Completa un nombre, tipo y código válido.');return;}
      if(!code.includes('-')){alert('El código debe incluir guiones para separar sus segmentos. Usa el formato AM3D-TIPO-COLOR-0001.');return;}
      if(!isProductCodeAvailable(code,appState.products,{kind:'product'})){alert('El código '+code+' ya está utilizado.');return;}
      const previousProductId=job.data.productoId??null;
      const previousVariantId=job.data.variantId??null;
      const primaryFilament=defaultFilamentMaterial(job.id);
      const product={id:makeId('prod'),codigo:code,tipo:type,nombre:name,notas:'',
        colorPrincipalMaterialId:primaryFilament?.id||'',colorPrincipalNombre:primaryFilament?.nombre||'',
        colorPrincipalHex:primaryFilament?.colorHex||'',colorPrincipalCodigo:filamentColorCode(primaryFilament),createdAt:Date.now()};
      create.disabled=true;
      appState.products.push(product);
      job.data.productoId=product.id;
      job.data.variantId=null;
      job.updatedAt=Date.now();
      try{
        const persisted=await saveAppState();
        if(!persisted)throw new Error('Firestore no confirmó el guardado.');
        renderManagementView(root,'products');
        notify('Producto creado y trabajo asignado con el código '+code+'.');
      }catch(error){
        appState.products=appState.products.filter(item=>item.id!==product.id);
        job.data.productoId=previousProductId;
        job.data.variantId=previousVariantId;
        alert('No se pudo crear y asignar el producto: '+error.message);
        renderProductsTable(root.querySelector('#products-table'),root.querySelector('#product-search')?.value||'');
      }
      return;
    }
    if(sellJob){
      const job=getJob(sellJob.dataset.sellJob),product=getProduct(job?.data?.productoId);
      if(!job||!product){alert('Primero asigna este trabajo a un producto del catálogo.');return;}
      const variants=getProductVariants(product),variant=variants.find(v=>v.id===job.data?.variantId);
      if(variants.length&&!variant){alert('Selecciona y guarda la variante/código antes de vender.');return;}
      const qtyText=prompt('Cantidad a vender. Disponibles: '+Math.max(0,pieces(job)-appState.sales.filter(x=>x.jobId===job.id).reduce((n,x)=>n+Number(x.cantidad||1),0)),'1');
      if(qtyText===null)return;const qty=Number(qtyText);
      if(!Number.isSafeInteger(qty)||qty<1){alert('Ingresa una cantidad entera válida.');return;}
      const unit=Number(job.calc?.precioUnitario||job.calc?.precioVenta||0);
      const amountText=prompt('Monto total de la venta (Bs):',String((unit*qty).toFixed(2)));
      if(amountText===null)return;const amount=Number(amountText);
      if(!Number.isFinite(amount)||amount<=0){alert('Ingresa un monto válido.');return;}
      const client=prompt('Cliente (opcional):','')??'';
      try{assertJobCanSell(job,qty,appState.sales);if(variant)assertJobVariantCanSell(job,variant.id,qty,appState.sales);else assertProductCanMove(product.id,qty,appState.jobs,appState.sales,appState.consignments);}catch(error){alert(error.message);return;}
      const sale={id:makeId('venta'),clientId:findClientByName(client)?.id||null,jobId:job.id,jobNombre:job.data.nombre||'',productoId:product.id,variantId:variant?.id||null,productoNombre:product.nombre,cliente:client.trim(),cantidad:qty,monto:amount,fecha:Date.now(),metodoPago:'No especificado',vendidoPor:'',notas:'',createdAt:Date.now()};
      appState.sales.push(sale);sellJob.disabled=true;
      try{const persisted=await saveAppState();if(!persisted)throw new Error('Firestore no confirmó el registro.');renderProductsTable(root.querySelector('#products-table'),root.querySelector('#product-search').value);notify('Venta registrada en el catálogo.');}
      catch(error){appState.sales=appState.sales.filter(item=>item.id!==sale.id);alert('No se pudo guardar la venta: '+error.message);renderProductsTable(root.querySelector('#products-table'),root.querySelector('#product-search').value);}
      return;
    }
    if(assign){
      const job=getJob(assign.dataset.assignExisting);
      const select=root.querySelector('[data-existing-product="'+assign.dataset.assignExisting+'"]');
      const productId=String(select?select.value:(job?.data?.productoId||''));
      const product=appState.products.find(item=>item.id===productId);
      if(!job||!job.data||!productId||!product){alert('Selecciona un producto existente válido.');return;}
      const variantSelect=root.querySelector('[data-existing-variant="'+assign.dataset.assignExisting+'"]');
      const variantId=String(variantSelect?.value||'');
      if(variantId&&!getProductVariants(product).some(v=>v.id===variantId)){alert('La variante no pertenece al producto seleccionado.');return;}
      const previousProductId=job.data.productoId??null;
      const previousVariantId=job.data.variantId??null;
      assign.disabled=true;
      try{
        job.data.productoId=product.id;
        job.data.variantId=variantId||null;
        job.updatedAt=Date.now();
        const persisted=await saveAppState();
        if(!persisted)throw new Error('Firestore no confirmó el guardado.');
        renderProductsTable(root.querySelector('#products-table'));
        
        notify('Trabajo asignado y guardado en Firebase.');
      }catch(error){
        job.data.productoId=previousProductId;
        job.data.variantId=previousVariantId;
        alert('No se pudo guardar la asignación: '+error.message);
        renderProductsTable(root.querySelector('#products-table'));
      }
    }

  });
}
function attachClients(root) {
  const form=root.querySelector('#client-form');
  form.addEventListener('submit',async e=>{
    e.preventDefault();const d=Object.fromEntries(new FormData(form));const name=d.nombre.trim();
    const existing=appState.clients.find(c=>normalizeClientName(c.nombre)===normalizeClientName(name)&&c.id!==d.id&&c.tipo===d.tipo);
    if(existing&&d.id){alert('Ya existe otra ficha con ese nombre. Usa "Posibles clientes duplicados" para unificar los registros de forma segura.');return;}
    if(existing&&!confirm('Ya existe un registro con ese nombre. ¿Actualizar los datos de esa ficha?'))return;
    const target=d.id?appState.clients.find(c=>c.id===d.id):existing;
    const previousName=target?.nombre||'';
    const snapshot=target?{...target}:null;
    const linkedJobs=target?appState.jobs.filter(job=>job.data?.clientId===target.id).map(job=>({job,nombre:job.data.cliente})): [];
    const linkedSales=target?appState.sales.filter(sale=>sale.clientId===target.id).map(sale=>({sale,nombre:sale.cliente})): [];
    const linkedConsignments=target?appState.consignments.filter(item=>item.clientId===target.id).map(item=>({item,nombre:item.tienda})): [];
    const createdClient=target?null:{id:makeId('cli')};
    const data={tipo:d.tipo,nombre:name,telefono:d.telefono.trim(),contacto:d.contacto.trim(),direccion:d.direccion.trim(),notas:d.notas.trim(),updatedAt:Date.now()};
    if(target)Object.assign(target,data);
    else appState.clients.push({...createdClient,...data,createdAt:Date.now()});
    if(target&&normalizeClientName(previousName)!==normalizeClientName(name)){
      linkedJobs.forEach(({job})=>{job.data.cliente=name;});
      linkedSales.forEach(({sale})=>{sale.cliente=name;});
      linkedConsignments.forEach(({item})=>{item.tienda=name;});
    }
    try{
      const saved=await saveAppState();if(!saved)throw new Error('Firestore no confirmó el guardado.');
      renderManagementView(root,'clients');notify('Ficha actualizada. El historial, los pagos y los trabajos siguen vinculados.');
    }catch(error){
      if(target)Object.assign(target,snapshot);
      else appState.clients=appState.clients.filter(client=>client.id!==createdClient.id);
      linkedJobs.forEach(({job,nombre})=>{job.data.cliente=nombre;});
      linkedSales.forEach(({sale,nombre})=>{sale.cliente=nombre;});
      linkedConsignments.forEach(({item,nombre})=>{item.tienda=nombre;});
      alert('No se pudo guardar la ficha: '+error.message);
    }
  });
  form.addEventListener('reset',()=>setTimeout(()=>{
    root.querySelector('#client-form-title').textContent='Nuevo cliente o tienda';
    const submit=form.querySelector('button[type="submit"]');
    if(submit)submit.textContent='Guardar';
  },0));
  root.querySelector('#client-search').addEventListener('input',e=>renderClientsTable(root.querySelector('#clients-table'),e.target.value));
  root.querySelector('#clients-table').addEventListener('click',async e=>{
    const history=e.target.closest('[data-client-history]'),edit=e.target.closest('[data-client-edit]'),del=e.target.closest('[data-client-delete]');
    if(history){
      const client=appState.clients.find(x=>x.id===history.dataset.clientHistory);if(!client)return;
      const l=clientLedger(client),panel=root.querySelector('#client-history');panel.hidden=false;
      const jobRows=l.jobs.sort((a,b)=>Number(b.createdAt||b.data?.fecha||0)-Number(a.createdAt||a.data?.fecha||0)).map(x=>{
        const state=x.data?.estadoTrabajo==='cotizacion'||x.data?.estadoPedido==='cotizacion'?'cotizacion':x.data?.estadoTrabajo||'realizado',paid=(x.data?.pagos||[]).reduce((n,p)=>n+Number(p.monto||0),0),due=Math.max(0,Number(x.calc?.precioVenta||0)-paid-l.sales.filter(s=>s.jobId===x.id).reduce((n,s)=>n+Number(s.monto||0),0));
        const options='<option value="">Sin cliente asignado</option>'+appState.clients.filter(c=>c.tipo!=='Tienda').sort((a,b)=>String(a.nombre).localeCompare(String(b.nombre),'es')).map(c=>'<option value="'+esc(c.id)+'" '+(c.id===x.data?.clientId?'selected':'')+'>'+esc(c.nombre)+'</option>').join('');
        const payments=(Array.isArray(x.data?.pagos)?x.data.pagos:[]).map((p,pIndex)=>'<div class="client-payment-row"><span>'+money(p.monto)+' · '+dateText(p.fecha)+' · '+esc(p.metodoPago||'Sin método')+'</span><button type="button" class="management-link" data-client-payment-edit="'+esc(x.id)+'" data-client-payment-index="'+pIndex+'">Editar</button></div>').join('');
        return `<tr><td><b>${esc(x.data?.nombre||'Trabajo')}</b><small><select data-client-job-target="${esc(x.id)}" aria-label="Asignar cliente">${options}</select> <button type="button" class="management-link" data-client-job-reassign="${esc(x.id)}">Guardar asignación</button></small></td><td>${esc(state==='cotizacion'?'Cotización':state==='realizado'?'Realizado':'Pendiente')}</td><td>${dateText(x.data?.fecha)}</td><td>${money(x.calc?.precioVenta||0)}</td><td><b>${money(paid)}</b><div class="client-payment-list">${payments||'<small>Sin pagos registrados</small>'}</div><button type="button" class="management-button secondary client-add-payment" data-client-payment-add="${esc(x.id)}" ${due<=0?'disabled':''}>+ Registrar pago</button></td><td class="${due>0?'finance-negative':'finance-positive'}">${money(due)}</td><td><button type="button" class="management-link" data-client-job-edit="${esc(x.id)}">Editar trabajo</button></td></tr>`;
      }).join('');
      const salesRows=l.sales.sort((a,b)=>Number(b.createdAt||b.fecha||0)-Number(a.createdAt||a.fecha||0)).map(x=>`<tr><td>${esc(x.productoNombre||x.jobNombre||'Venta')}</td><td>${dateText(x.fecha)}</td><td>${Number(x.cantidad||1)}</td><td>${money(x.monto)}</td><td class="finance-positive">Registrada</td></tr>`).join('');
      const consRows=l.consignments.map(x=>`<tr><td>${esc(x.productoNombre||'Consignación')}</td><td>${dateText(x.fecha)}</td><td>${Number(x.cantidad||0)}</td><td>${money(x.montoPagado||0)}</td><td class="${consignmentBalance(x).pending>0?'finance-negative':'finance-positive'}">${money(consignmentBalance(x).pending)}</td></tr>`).join('');
      panel.innerHTML=`<div class="client-history-heading"><div><p class="eyebrow">FICHA DEL CLIENTE</p><h3>${esc(client.nombre)}</h3><p>${esc(client.telefono||'Sin teléfono')} · ${esc(client.direccion||'Sin dirección')}</p></div><button type="button" class="management-button secondary" data-client-history-close>Cerrar ficha</button></div>
        <div class="client-history-stats"><article><span>COTIZACIONES</span><b>${l.quotes.length}</b><small>${money(l.quoteTotal)}</small></article><article><span>TRABAJOS REALIZADOS</span><b>${l.completed.length}</b></article><article><span>VENTAS</span><b>${l.sales.length}</b><small>${money(l.salesTotal)}</small></article><article><span>TOTAL PAGADO</span><b class="finance-positive">${money(l.totalPaid)}</b></article><article><span>SALDO PENDIENTE</span><b class="${l.pending>0?'finance-negative':'finance-positive'}">${money(l.pending)}</b></article></div>
        <h4>Cotizaciones y trabajos</h4><div class="management-table-wrap"><table class="management-table"><thead><tr><th>Trabajo</th><th>Estado</th><th>Fecha</th><th>Total</th><th>Pagado y pagos</th><th>Saldo</th><th>Acciones</th></tr></thead><tbody>${jobRows||'<tr><td colspan="7">Sin cotizaciones ni trabajos registrados.</td></tr>'}</tbody></table></div>
        <h4>Ventas</h4><div class="management-table-wrap"><table class="management-table"><thead><tr><th>Producto</th><th>Fecha</th><th>Cantidad</th><th>Monto</th><th>Estado</th></tr></thead><tbody>${salesRows||'<tr><td colspan="5">Sin ventas registradas.</td></tr>'}</tbody></table></div>
        <h4>Consignaciones y cobros</h4><div class="management-table-wrap"><table class="management-table"><thead><tr><th>Producto</th><th>Fecha</th><th>Unidades</th><th>Pagado</th><th>Pendiente</th></tr></thead><tbody>${consRows||'<tr><td colspan="5">Sin consignaciones.</td></tr>'}</tbody></table></div>
        <p class="management-help">Las cotizaciones se muestran como referencia y no se suman a las deudas hasta que el trabajo sea aceptado. Las ventas registradas se consideran cobradas según el registro actual.</p>`;
      return;
    }
    if(edit){
      const c=appState.clients.find(x=>x.id===edit.dataset.clientEdit);
      if(!c)return;
      // Carga explícita de campos para evitar fallos de acceso por nombre en form.elements.
      form.elements.id.value=String(c.id||'');
      form.elements.tipo.value=c.tipo||'Cliente';
      form.elements.nombre.value=c.nombre||'';
      form.elements.telefono.value=c.telefono||'';
      form.elements.contacto.value=c.contacto||'';
      form.elements.direccion.value=c.direccion||'';
      form.elements.notas.value=c.notas||'';
      root.querySelector('#client-form-title').textContent='Editar registro: '+c.nombre;
      const submit=form.querySelector('button[type="submit"]');
      if(submit)submit.textContent='Guardar cambios';
      form.scrollIntoView({behavior:'smooth',block:'start'});
      form.elements.nombre.focus();
    }
    if(del){const l=clientLedger(appState.clients.find(c=>c.id===del.dataset.clientDelete));if((l?.jobs.length||l?.sales.length||l?.consignments.length)&&!confirm('Este cliente tiene movimientos asociados. Se conservarán, pero quedarán sin ficha vinculada. ¿Eliminar el cliente?'))return;if(!confirm('¿Eliminar este registro de cliente?'))return;appState.clients=appState.clients.filter(c=>c.id!==del.dataset.clientDelete);const saved=await saveAppState();if(!saved){alert('Firestore no confirmó el cambio.');return;}renderManagementView(root,'clients');notify('Registro eliminado.');}
  });
  root.querySelector('#client-history').addEventListener('click',async e=>{
    if(e.target.closest('[data-client-history-close]'))root.querySelector('#client-history').hidden=true;
    const editJob=e.target.closest('[data-client-job-edit]');
    if(editJob){window.dispatchEvent(new CustomEvent('plastiqueria:edit-job-request',{detail:{jobId:editJob.dataset.clientJobEdit}}));return;}
    const dismiss=e.target.closest('[data-client-similarity-dismiss]');
    if(dismiss){
      const a=appState.clients.find(c=>c.id===dismiss.dataset.clientSimilarityDismiss),other=dismiss.dataset.clientSimilarityOther;
      if(!a||!appState.clients.some(c=>c.id===other))return;
      const previous=Array.isArray(a.similarityExclusions)?[...a.similarityExclusions]:[];
      a.similarityExclusions=[...new Set([...previous,other])];
      try{if(!await saveAppState())throw new Error('Firestore no confirmó el cambio.');renderClientDuplicates(root.querySelector('#client-duplicates'));notify('Coincidencia marcada como personas diferentes.');}
      catch(error){a.similarityExclusions=previous;alert('No se pudo guardar la exclusión: '+error.message);}
      return;
    }
    const reassign=e.target.closest('[data-client-job-reassign]');
    if(reassign){
      const job=appState.jobs.find(x=>x.id===reassign.dataset.clientJobReassign),select=root.querySelector('[data-client-job-target="'+reassign.dataset.clientJobReassign+'"]');
      if(!job||!select)return;
      const target=appState.clients.find(c=>c.id===select.value);
      const previous={clientId:job.data.clientId,nombre:job.data.cliente};
      const linkedSales=appState.sales.filter(sale=>sale.jobId===job.id);
      const salesPrevious=linkedSales.map(sale=>({sale,clientId:sale.clientId,cliente:sale.cliente}));
      job.data.clientId=target?.id||null;job.data.cliente=target?.nombre||'';job.updatedAt=Date.now();
      linkedSales.forEach(sale=>{sale.clientId=target?.id||null;sale.cliente=target?.nombre||'';});
      try{if(!await saveAppState())throw new Error('Firestore no confirmó la reasignación.');notify('Trabajo, pagos y ventas vinculadas reasignados.');const current=appState.clients.find(c=>c.id===target?.id)||appState.clients.find(c=>c.id===previous.clientId);if(current){const button=root.querySelector('[data-client-history="'+current.id+'"]');if(button)button.click();}}
      catch(error){job.data.clientId=previous.clientId;job.data.cliente=previous.nombre;salesPrevious.forEach(x=>{x.sale.clientId=x.clientId;x.sale.cliente=x.cliente;});alert('No se pudo reasignar el trabajo: '+error.message);}
      return;
    }
    const addPayment=e.target.closest('[data-client-payment-add]');
    if(addPayment){
      const job=appState.jobs.find(x=>x.id===addPayment.dataset.clientPaymentAdd);
      if(!job)return;
      const alreadyPaid=(job.data?.pagos||[]).reduce((sum,p)=>sum+Number(p.monto||0),0);
      const linkedSales=appState.sales.filter(sale=>sale.jobId===job.id).reduce((sum,sale)=>sum+Number(sale.monto||0),0);
      const balance=Math.max(0,Number(job.calc?.precioVenta||0)-alreadyPaid-linkedSales);
      if(balance<=0){alert('Este trabajo no tiene saldo pendiente.');return;}
      const amountText=prompt('Monto cobrado (Bs). Saldo disponible: '+money(balance),balance.toFixed(2));
      if(amountText===null)return;
      const amount=Number(amountText);
      if(!Number.isFinite(amount)||amount<=0||amount>balance+0.01){alert('El monto debe ser mayor que cero y no superar el saldo disponible de '+money(balance)+'.');return;}
      const dateTextValue=prompt('Fecha del cobro (AAAA-MM-DD):',dateValue());
      if(dateTextValue===null)return;
      const parsedDate=new Date(dateTextValue+'T12:00:00').getTime();
      if(!Number.isFinite(parsedDate)){alert('La fecha no es válida.');return;}
      const method=prompt('Método de pago (Efectivo, QR, Transferencia, Tarjeta u otro):','Efectivo');
      if(method===null)return;
      const note=prompt('Observación del cobro (opcional):','');
      if(note===null)return;
      if(!Array.isArray(job.data.pagos))job.data.pagos=[];
      const payment={id:makeId('pago'),monto:amount,fecha:parsedDate,metodoPago:method.trim()||'No especificado',notas:note.trim(),createdAt:Date.now()};
      job.data.pagos.push(payment);
      job.updatedAt=Date.now();
      addPayment.disabled=true;
      try{
        if(!await saveAppState())throw new Error('Firestore no confirmó el registro.');
        notify('Pago registrado. Se actualizaron la ficha del cliente y los movimientos de Finanzas.');
        const historyButton=root.querySelector('[data-client-history="'+job.data.clientId+'"]');
        if(historyButton)historyButton.click();
      }catch(error){
        job.data.pagos=job.data.pagos.filter(item=>item!==payment);
        addPayment.disabled=false;
        alert('No se pudo registrar el pago: '+error.message);
      }
      return;
    }
    const editPayment=e.target.closest('[data-client-payment-edit]');
    if(editPayment){
      const job=appState.jobs.find(x=>x.id===editPayment.dataset.clientPaymentEdit),payment=job?.data?.pagos?.[Number(editPayment.dataset.clientPaymentIndex)];
      if(!job||!payment)return;
      const amountText=prompt('Monto del pago (Bs):',String(payment.monto??''));
      if(amountText===null)return;
      const amount=Number(amountText);
      if(!Number.isFinite(amount)||amount<=0){alert('Ingresa un monto mayor que cero.');return;}
      const otherPayments=(job.data.pagos||[]).filter(item=>item!==payment).reduce((sum,item)=>sum+Number(item.monto||0),0);
      const linkedSalesTotal=appState.sales.filter(sale=>sale.jobId===job.id).reduce((sum,sale)=>sum+Number(sale.monto||0),0);
      const maxAllowed=Math.max(0,Number(job.calc?.precioVenta||0)-otherPayments-linkedSalesTotal);
      if(amount>maxAllowed+0.01){alert('El pago no puede superar el saldo disponible de '+money(maxAllowed)+'.');return;}
      const dateObj=new Date(Number(payment.fecha||Date.now()));
      const dateDefault=Number.isNaN(dateObj.getTime())?'':dateObj.toISOString().slice(0,10);
      const dateTextValue=prompt('Fecha del pago (AAAA-MM-DD):',dateDefault);
      if(dateTextValue===null)return;
      const parsedDate=new Date(dateTextValue+'T12:00:00').getTime();
      if(!Number.isFinite(parsedDate)){alert('La fecha no es válida.');return;}
      const method=prompt('Método de pago:',String(payment.metodoPago||''));
      if(method===null)return;
      const previous={monto:payment.monto,fecha:payment.fecha,metodoPago:payment.metodoPago};
      Object.assign(payment,{monto:amount,fecha:parsedDate,metodoPago:method.trim()||'No especificado',updatedAt:Date.now()});
      job.updatedAt=Date.now();
      try{if(!await saveAppState())throw new Error('Firestore no confirmó la edición.');notify('Pago actualizado; el saldo del cliente se recalculó.');const button=root.querySelector('[data-client-history="'+job.data.clientId+'"]');if(button)button.click();}
      catch(error){Object.assign(payment,previous);alert('No se pudo guardar el pago: '+error.message);}
    }
  });
  root.querySelector('#client-duplicates').addEventListener('click',async e=>{
    const dismiss=e.target.closest('[data-client-similarity-dismiss]');
    if(dismiss){
      const a=appState.clients.find(c=>c.id===dismiss.dataset.clientSimilarityDismiss),other=dismiss.dataset.clientSimilarityOther;
      if(!a||!appState.clients.some(c=>c.id===other))return;
      const previous=Array.isArray(a.similarityExclusions)?[...a.similarityExclusions]:[];
      a.similarityExclusions=[...new Set([...previous,other])];
      try{if(!await saveAppState())throw new Error('Firestore no confirmó el cambio.');renderClientDuplicates(root.querySelector('#client-duplicates'));notify('Coincidencia marcada como personas diferentes.');}
      catch(error){a.similarityExclusions=previous;alert('No se pudo guardar la exclusión: '+error.message);}
      return;
    }
    const merge=e.target.closest('[data-client-merge-primary]');
    if(merge)mergeClientRecords(merge.dataset.clientMergePrimary,merge.dataset.clientMergeDuplicate,root);
  });
}
function attachSales(root) {
  const form=root.querySelector('#sale-form'), prodSel=form.elements.productoId, variantSel=form.elements.variantId, jobIdInput=form.elements.jobId;
  let selectedJobId=pendingSaleJobId||null;
  let editingOriginalProductId=null;
  let saleAmountEdited=false;
  const preview=root.querySelector('#sale-product-preview');
  let editingSaleId=null;
  const submitButton=form.querySelector('button[type="submit"]');
  const formTitle=form.querySelector('h3');
  const refreshSaleProduct=()=>{
    const product=getProduct(prodSel.value);
    const variants=getProductVariants(product);
    const previousVariant=variantSel.value;
    variantSel.innerHTML='<option value="">'+(variants.length?'Selecciona variante':'Sin variante')+'</option>'+variants.map(v=>'<option value="'+esc(v.id)+'">'+esc(v.nombre)+' · '+esc(v.codigo)+'</option>').join('');
    if(previousVariant&&variants.some(v=>v.id===previousVariant))variantSel.value=previousVariant;else if(variants.length===1)variantSel.value=variants[0].id;
    const qty=Math.max(1,Math.floor(Number(form.elements.cantidad.value||1)));
    const sameProductEdit=Boolean(editingSaleId&&editingOriginalProductId===product?.id);
    const existingSale=sameProductEdit?appState.sales.find(s=>s.id===editingSaleId):null;
    const candidates=product?appState.jobs.filter(item=>item.data?.productoId===product.id&&(!item.data?.estadoTrabajo||item.data.estadoTrabajo==='realizado')).sort((a,b)=>Number(b.createdAt||b.updatedAt||b.data?.fecha||0)-Number(a.createdAt||a.updatedAt||a.data?.fecha||0)).map(item=>{const sold=appState.sales.filter(s=>s.jobId===item.id&&s.id!==editingSaleId).reduce((n,s)=>n+Number(s.cantidad||1),0);return {item,available:Math.max(0,pieces(item)-sold)};}).filter(x=>x.available>0):[];
    let chosen=null;
    if(existingSale)chosen=existingSale.jobId?candidates.find(x=>x.item.id===existingSale.jobId)?.item||appState.jobs.find(x=>x.id===existingSale.jobId):null;
    else if(selectedJobId)chosen=candidates.find(x=>x.item.id===selectedJobId)?.item||appState.jobs.find(x=>x.id===selectedJobId&&x.data?.productoId===product?.id)||null;
    else {const variant=variantSel.value;const matching=variant?candidates.filter(x=>x.item.data?.variantId===variant):candidates;chosen=(matching.find(x=>x.available>=qty)||matching[0])?.item||null;}
    if(chosen?.data?.variantId&&variants.some(v=>v.id===chosen.data.variantId)&&!variantSel.value)variantSel.value=chosen.data.variantId;
    if(chosen&&variantSel.value&&chosen.data?.variantId&&chosen.data.variantId!==variantSel.value){const matching=candidates.filter(x=>x.item.data?.variantId===variantSel.value);chosen=(matching.find(x=>x.available>=qty)||matching[0])?.item||null;}
    selectedJobId=chosen?.id||null;jobIdInput.value=selectedJobId||'';
    if(product){
      preview.hidden=false;const stock=stockFor(product.id);const lot=candidates.find(x=>x.item.id===selectedJobId);const lotAvailable=lot?.available??stock.available;
      preview.innerHTML=(product.imageUrl?'<img src="'+esc(product.imageUrl)+'" alt="'+esc(product.nombre)+'">':'<div class="sale-product-no-image">Sin fotografía</div>')+'<div><b>'+esc(product.nombre)+'</b><small>'+esc(product.codigo)+'</small><span>'+stock.available+' unidades disponibles en total</span>'+(chosen?'<small>Lote asignado automáticamente: '+esc(chosen.data?.nombre||'Trabajo')+' · '+lotAvailable+' disponibles</small>':'<small>Sin lote de producción disponible; se validará el stock general.</small>')+'</div>';
      const unit=chosen?Number(chosen.calc?.precioUnitario||((Number(chosen.data?.piezasVendibles||1)>1)?Number(chosen.calc?.precioVenta||0)/Math.max(1,Number(chosen.data?.piezasVendibles||1)):Number(chosen.calc?.precioVenta||0))):0;
      if(unit>0&&!saleAmountEdited)form.elements.monto.value=(unit*qty).toFixed(2);
      root.querySelector('#sale-stock-help').textContent=chosen?'Lote asignado automáticamente según variante y disponibilidad: '+lotAvailable+' unidades. No necesitas elegir el trabajo manualmente.':'Stock general disponible: '+stock.available+' unidades. La venta se validará contra las existencias del producto.';
    }else{preview.hidden=true;preview.innerHTML='';selectedJobId=null;jobIdInput.value='';root.querySelector('#sale-stock-help').textContent='Selecciona un producto para consultar su fotografía, variantes y existencias disponibles.';}
  };
  prodSel.addEventListener('change',()=>{selectedJobId=null;saleAmountEdited=false;form.elements.monto.value='';refreshSaleProduct();});
  variantSel.addEventListener('change',()=>{if(!editingSaleId){selectedJobId=null;saleAmountEdited=false;}refreshSaleProduct();});
  form.elements.monto.addEventListener('input',()=>{saleAmountEdited=true;});
  form.elements.cantidad.addEventListener('input',()=>{if(!editingSaleId){selectedJobId=null;refreshSaleProduct();}});
  refreshSaleProduct();
  form.addEventListener('submit',async e=>{
    e.preventDefault();const d=Object.fromEntries(new FormData(form));const qty=Math.floor(Number(d.cantidad)), amount=Number(d.monto);
    if(!Number.isInteger(qty)||qty<1||!Number.isFinite(amount)||amount<=0){alert('Cantidad o monto no válido.');return;}
    const job=d.jobId?appState.jobs.find(item=>item.id===d.jobId&&item.data?.productoId===d.productoId&&(!item.data?.estadoTrabajo||item.data.estadoTrabajo==='realizado')):null;
    const product=getProduct(d.productoId);
    if(!product){alert('Selecciona un producto para registrar la venta.');return;}
    const variantId=String(d.variantId||'');
    if(product&&getProductVariants(product).length&&!variantId){alert('Selecciona la variante para registrar la venta.');return;}
    if(product&&variantId&&!getProductVariants(product).some(v=>v.id===variantId)){alert('La variante seleccionada no pertenece al producto.');return;}
    const editingSale=editingSaleId?appState.sales.find(item=>item.id===editingSaleId):null;
    const salesForStock=editingSale?appState.sales.filter(item=>item.id!==editingSale.id):appState.sales;
    if(d.jobId&&!job){alert('El trabajo seleccionado no corresponde al producto o no está terminado.');return;}
    if(job&&variantId){
      try{
        assertJobVariantCanSell(job,variantId,qty,salesForStock);
        assertVariantCanMove(product.id,variantId,qty,appState.jobs,salesForStock,appState.consignments);
      }catch(error){alert(error.message);return;}
    } else if(job&&!variantId&&job.data?.variantId){
      alert('Este trabajo está clasificado en una variante. Selecciona esa variante para registrar la venta.');return;
    } else if(job){
      try{assertJobCanSell(job,qty,salesForStock);}catch(error){alert(error.message);return;}
    } else if(product){
      try{if(variantId)assertVariantCanMove(product.id,variantId,qty,appState.jobs,salesForStock,appState.consignments);else assertProductCanMove(product.id,qty,appState.jobs,salesForStock,appState.consignments);}catch(error){alert(error.message);return;}
    }
    const linkedClient=findClientByName(d.cliente);
    const quote=getSaleQuoteBreakdown({productoId:d.productoId,variantId,jobId:job?.id||null});
    const saleData={clientId:linkedClient?.id||null,jobId:job?.id||null,jobNombre:job?.data.nombre||'',productoId:d.productoId||null,variantId:variantId||job?.data?.variantId||null,productoNombre:product?.nombre||'',cliente:d.cliente.trim(),cantidad:qty,monto:amount,cotizacionUnitSnapshot:quote.hasQuote?quote.values:null,fecha:d.fecha?new Date(d.fecha+'T12:00:00').getTime():Date.now(),metodoPago:d.metodoPago,vendidoPor:d.vendidoPor.trim(),notas:d.notas.trim()};
    const previousSale=editingSale?{...editingSale}:null;
    const sale=editingSale?Object.assign(editingSale,saleData,{updatedAt:Date.now()}):{id:makeId('venta'),...saleData,createdAt:Date.now()};
    if(!editingSale)appState.sales.push(sale);
    submitButton.disabled=true;
    try{
      const persisted=await saveAppState();
      if(!persisted)throw new Error('Firestore no confirmó el guardado.');
      pendingSaleProductId=null;pendingSaleJobId=null;
      renderManagementView(root,'sales');notify(editingSale?'Venta actualizada y guardada en Firebase.':'Venta registrada y guardada en Firebase.');
    }catch(error){
      if(previousSale)Object.assign(editingSale,previousSale);
      else appState.sales=appState.sales.filter(item=>item.id!==sale.id);
      submitButton.disabled=false;
      alert('No se pudo guardar la venta: '+error.message);
    }
  });
  if(pendingSaleProductId && prodSel.querySelector('option[value="'+pendingSaleProductId+'"]')){prodSel.value=pendingSaleProductId;refreshSaleProduct();}
  if(pendingSaleJobId){const linked=appState.jobs.find(item=>item.id===pendingSaleJobId);if(linked?.data?.productoId){prodSel.value=linked.data.productoId;selectedJobId=linked.id;refreshSaleProduct();}}
  root.querySelector('#sales-table').addEventListener('click',e=>{
    const edit=e.target.closest('[data-sale-edit]');
    if(edit){
      const sale=appState.sales.find(item=>item.id===edit.dataset.saleEdit);if(!sale)return;
      editingSaleId=sale.id;editingOriginalProductId=sale.productoId||null;selectedJobId=sale.jobId||null;saleAmountEdited=true;
      prodSel.value=sale.productoId||'';refreshSaleProduct();variantSel.value=sale.variantId||'';refreshSaleProduct();
      form.elements.cliente.value=sale.cliente||'';
      form.elements.cantidad.value=Number(sale.cantidad||1);
      form.elements.monto.value=Number(sale.monto||0).toFixed(2);
      form.elements.fecha.value=dateValue(sale.fecha);
      form.elements.metodoPago.value=sale.metodoPago||'Efectivo';
      form.elements.vendidoPor.value=sale.vendidoPor||'';
      form.elements.notas.value=sale.notas||'';
      formTitle.textContent='Editar venta';
      submitButton.textContent='Guardar cambios';
      form.scrollIntoView({behavior:'smooth',block:'start'});
      return;
    }
    const del=e.target.closest('[data-sale-delete]');if(!del)return;
    if(!confirm('¿Eliminar esta venta? Las piezas volverán a estar disponibles.'))return;
    appState.sales=appState.sales.filter(s=>s.id!==del.dataset.saleDelete);saveAppState();renderManagementView(root,'sales');notify('Venta eliminada.');
  });
  root.querySelector('#sales-print').addEventListener('click',()=>window.print());
  root.querySelector('#sales-csv').addEventListener('click',()=>downloadCsv('ventas.csv',['Fecha','Cliente','Producto','Trabajo','Cantidad','Precio unitario','Monto','Método de pago','Vendido por','Notas'],appState.sales.map(s=>[dateText(s.fecha),s.cliente,s.productoNombre,s.jobNombre,s.cantidad,Number(s.monto||0)/Number(s.cantidad||1),s.monto,s.metodoPago,s.vendidoPor,s.notas])));
}
function attachConsignments(root) {
  const form=root.querySelector('#consignment-form'), productSel=form.elements.productoId, variantSel=form.elements.variantId;
  const refreshConsignmentVariants=()=>{const p=getProduct(productSel.value);const variants=getProductVariants(p);variantSel.innerHTML='<option value="">'+(variants.length?'Selecciona variante':'Sin variante')+'</option>'+variants.map(v=>'<option value="'+esc(v.id)+'">'+esc(v.nombre)+' · '+esc(v.codigo)+'</option>').join('');variantSel.required=variants.length>0;};
  productSel.addEventListener('change',refreshConsignmentVariants);refreshConsignmentVariants();
  productSel.addEventListener('change',()=>{const p=getProduct(productSel.value);if(p)form.elements.productoLibre.value=p.codigo+' — '+p.nombre;});
  form.addEventListener('submit',e=>{
    e.preventDefault();const d=Object.fromEntries(new FormData(form));const product=getProduct(d.productoId);
    let qty;
    try{qty=positiveInteger(d.cantidad);}catch(error){alert(error.message);return;}
    const price=Number(d.precioUnitario),paid=Number(d.montoPagado);
    if(!d.tienda.trim()||(!product&&!d.productoLibre.trim())||!Number.isFinite(price)||price<=0||!Number.isFinite(paid)||paid<0||paid>qty*price){alert('Completa tienda, producto, cantidad y valores de pago válidos.');return;}
    const variantId=String(d.variantId||'');
    if(product&&getProductVariants(product).length&&!variantId){alert('Selecciona la variante para consignar.');return;}
    if(product){try{if(variantId)assertVariantCanMove(product.id,variantId,qty,appState.jobs,appState.sales,appState.consignments);else assertProductCanMove(product.id,qty,appState.jobs,appState.sales,appState.consignments);}catch(error){alert(error.message);return;}}
    const consignmentDate=d.fecha?new Date(d.fecha+'T12:00:00').getTime():Date.now();
    const linkedStore=findClientByName(d.tienda,'Tienda');appState.consignments.push({id:makeId('consig'),clientId:linkedStore?.id||null,tienda:d.tienda.trim(),contacto:d.contacto.trim(),productoId:product?.id||null,variantId:variantId||null,productoNombre:product?product.codigo+' — '+product.nombre:d.productoLibre.trim(),cantidad:qty,cantidadDevuelta:0,precioUnitario:price,valorTotal:qty*price,estadoPago:paid===0?'Pendiente':paid===qty*price?'Pagado':'Parcial',montoPagado:paid,pagos:paid>0?[{monto:paid,fecha:consignmentDate,metodoPago:'No especificado'}]:[],fecha:consignmentDate,notas:d.notas.trim(),createdAt:Date.now()});
    saveAppState();renderManagementView(root,'consignments');notify('Entrega registrada.');
  });
  root.querySelector('#consignments-table').addEventListener('click',e=>{
    const pay=e.target.closest('[data-cons-pay]'),ret=e.target.closest('[data-cons-return]'),del=e.target.closest('[data-cons-delete]');
    const c=appState.consignments.find(x=>x.id===(pay?.dataset.consPay||ret?.dataset.consReturn||del?.dataset.consDelete));if(!c)return;
    if(pay){const balance=consignmentBalance(c);const value=prompt(`¿Cuánto pagó ahora? Saldo pendiente: ${money(balance.pending)}`,'');if(value===null)return;const amount=Number(value);if(!Number.isFinite(amount)||amount<=0||amount>balance.pending){alert('El pago debe ser mayor a cero y no superar el saldo pendiente.');return;}if(!Array.isArray(c.pagos))c.pagos=[];c.pagos.push({monto:amount,fecha:Date.now(),metodoPago:'No especificado'});c.montoPagado=Number(c.montoPagado||0)+amount;c.estadoPago=c.montoPagado>=balance.due?'Pagado':'Parcial';}
    if(ret){const left=Math.max(0,c.cantidad-c.cantidadDevuelta);const value=prompt(`Cantidad devuelta sin vender (máximo ${left}):`,'1');if(value===null)return;const amount=Math.floor(Number(value));if(!Number.isInteger(amount)||amount<1||amount>left){alert('Cantidad devuelta no válida.');return;}c.cantidadDevuelta+=amount;const balance=consignmentBalance(c);c.estadoPago=c.montoPagado<=0?'Pendiente':c.montoPagado>=balance.due?'Pagado':'Parcial';}
    if(del){if(c.montoPagado>0&&!confirm('Esta consignación tiene pagos registrados. Al eliminarla se perderá ese historial de cobro. ¿Continuar?'))return;if(!c.montoPagado&&!confirm('¿Eliminar la consignación? Las piezas volverán a estar disponibles.'))return;appState.consignments=appState.consignments.filter(x=>x.id!==c.id);}
    saveAppState();renderManagementView(root,'consignments');notify('Consignación actualizada.');
  });
  renderConsignmentSummary(root.querySelector('#consignment-summary'));
  root.querySelector('#cons-print').addEventListener('click',()=>window.print());
}
function downloadCsv(filename,headers,rows) {
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const csv='\uFEFF'+[headers,...rows].map(row=>row.map(cell).join(';')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url);
}

export 
function finance() {
  const today=dateValue();
  return `<div class="finance-toolbar management-card">
    <div><h3>Período de análisis</h3><p class="management-help">Los ingresos incluyen anticipos de pedidos, saldos finales de ventas y pagos de consignaciones. Los anticipos vinculados se descuentan del saldo final para no duplicar ingresos.</p></div>
    <div class="finance-filters"><label class="management-field">Desde<input type="date" id="finance-from" value="${today.slice(0,7)}-01"></label><label class="management-field">Hasta<input type="date" id="finance-to" value="${today}"></label></div>
  </div>
  <div id="finance-summary" class="management-stats"></div>
  <div class="management-grid">
    <form class="management-card" id="expense-form"><h3>Registrar egreso</h3>
      <label class="management-field">Concepto<input name="concepto" required placeholder="Ej. electricidad del taller"></label>
      <label class="management-field">Categoría<select name="categoria"><option>Electricidad</option><option>Materiales e insumos</option><option>Mantenimiento</option><option>Herramientas y equipos</option><option>Alquiler</option><option>Transporte</option><option>Servicios</option><option>Otros</option></select></label>
      <div class="management-form-row"><label class="management-field">Monto (Bs)<input name="monto" type="number" min="0.01" step="0.01" required></label><label class="management-field">Fecha<input name="fecha" type="date" value="${today}" required></label></div>
      <label class="management-field">Método de pago<select name="metodoPago"><option>Efectivo</option><option>QR</option><option>Transferencia</option><option>Tarjeta</option><option>Otro</option></select></label>
      <label class="management-field">Notas<textarea name="notas" rows="2"></textarea></label>
      <button class="management-button" type="submit">Guardar egreso</button>
    </form>
    <div class="management-card"><h3>Ingresos y egresos por categoría</h3><div id="finance-breakdown"></div></div>
  </div>
  <div class="management-card"><h3>Movimientos del período</h3><div class="management-table-wrap" id="finance-table"></div><div class="management-actions"><button class="management-button secondary" id="finance-csv">Exportar CSV</button></div></div>`;
}
function financeMovements(from,to) {
  const start=new Date(from+'T00:00:00').getTime(), end=new Date(to+'T23:59:59').getTime();
  const inRange=value=>{const t=typeof value==='number'?value:new Date(value+'T12:00:00').getTime();return Number.isFinite(t)&&t>=start&&t<=end;};
  const rows=[];
  appState.jobs.forEach(job=>{
    (Array.isArray(job.data?.pagos)?job.data.pagos:[]).forEach(payment=>{
      if(inRange(payment.fecha))rows.push({id:job.id+'_p_'+payment.id,fecha:payment.fecha,tipo:'Ingreso',categoria:'Anticipo de pedido',concepto:'Anticipo · '+(job.data?.nombre||'Trabajo')+' · '+(job.data?.cliente||'Sin cliente'),metodo:payment.metodoPago||'—',monto:Number(payment.monto||0)});
    });
  });
  appState.sales.forEach(s=>{
    if(!inRange(s.fecha))return;
    const job=s.jobId?appState.jobs.find(item=>item.id===s.jobId):null;
    const paidBefore=job?(job.data?.pagos||[]).filter(payment=>Number(payment.fecha||0)<=Number(s.fecha||0)).reduce((sum,p)=>sum+Number(p.monto||0),0):0;
    const remaining=Math.max(0,Number(s.monto||0)-paidBefore);
    if(remaining>0)rows.push({id:s.id,fecha:s.fecha,tipo:'Ingreso',categoria:'Venta',concepto:'Saldo de venta · '+(s.cliente||s.jobNombre||'Sin cliente'),metodo:s.metodoPago||'—',monto:remaining});
  });
  appState.consignments.forEach(c=>{
    const payments=Array.isArray(c.pagos)?c.pagos:[];
    payments.forEach((p,i)=>{if(inRange(p.fecha))rows.push({id:c.id+'_p'+i,fecha:p.fecha,tipo:'Ingreso',categoria:'Consignación',concepto:'Pago · '+(c.tienda||'Tienda')+' · '+(c.productoNombre||''),metodo:p.metodoPago||'—',monto:Number(p.monto||0)});});

  });
  appState.expenses.forEach(x=>{if(inRange(x.fecha))rows.push({id:x.id,fecha:x.fecha,tipo:'Egreso',categoria:x.categoria||'Otros',concepto:x.concepto,metodo:x.metodoPago||'—',monto:Number(x.monto||0)});});
  return rows.sort((a,b)=>Number(b.fecha)-Number(a.fecha));
}
function attachFinance(root) {
  const from=root.querySelector('#finance-from'),to=root.querySelector('#finance-to');
  function refresh(){
    if(from.value>to.value){root.querySelector('#finance-summary').innerHTML='<p class="management-help">La fecha inicial no puede ser posterior a la fecha final.</p>';return;}
    const rows=financeMovements(from.value,to.value);
    const income=rows.filter(x=>x.tipo==='Ingreso').reduce((n,x)=>n+x.monto,0);
    const expense=rows.filter(x=>x.tipo==='Egreso').reduce((n,x)=>n+x.monto,0);
    const sales=rows.filter(x=>x.categoria==='Venta').reduce((n,x)=>n+x.monto,0);
    const cons=rows.filter(x=>x.categoria==='Consignación').reduce((n,x)=>n+x.monto,0);
    root.querySelector('#finance-summary').innerHTML=`<article><span>INGRESOS COBRADOS</span><strong>${money(income)}</strong></article><article><span>EGRESOS</span><strong>${money(expense)}</strong></article><article><span>SALDO NETO</span><strong class="${income-expense>=0?'finance-positive':'finance-negative'}">${money(income-expense)}</strong></article><article><span>VENTAS / CONSIGNACIONES</span><strong>${money(sales)} / ${money(cons)}</strong></article>`;
    const categories=new Map();rows.filter(x=>x.tipo==='Egreso').forEach(x=>categories.set(x.categoria,(categories.get(x.categoria)||0)+x.monto));
    root.querySelector('#finance-breakdown').innerHTML=categories.size?[...categories].sort((a,b)=>b[1]-a[1]).map(([name,value])=>`<div class="summary-row"><b>${esc(name)}</b><span>${money(value)}</span></div>`).join(''):'<p class="management-empty">No hay egresos en este período.</p>';
    root.querySelector('#finance-table').innerHTML=rows.length?`<table class="management-table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Categoría</th><th>Concepto</th><th>Método</th><th>Monto</th><th></th></tr></thead><tbody>${rows.map(x=>`<tr><td>${dateText(x.fecha)}</td><td><b class="${x.tipo==='Ingreso'?'finance-positive':'finance-negative'}">${x.tipo}</b></td><td>${esc(x.categoria)}</td><td>${esc(x.concepto)}</td><td>${esc(x.metodo)}</td><td><b>${money(x.monto)}</b></td><td>${x.tipo==='Egreso'?'<button class="management-link danger" data-expense-delete="'+esc(x.id)+'">Eliminar</button>':'—'}</td></tr>`).join('')}</tbody></table>`:'<p class="management-empty">No hay movimientos en este período.</p>';
    root.querySelector('#finance-csv').onclick=()=>downloadCsv('finanzas.csv',['Fecha','Tipo','Categoría','Concepto','Método','Monto'],rows.map(x=>[dateText(x.fecha),x.tipo,x.categoria,x.concepto,x.metodo,x.monto]));
  }
  from.addEventListener('change',refresh);to.addEventListener('change',refresh);
  root.querySelector('#expense-form').addEventListener('submit',e=>{
    e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget)),amount=Number(d.monto);
    if(!d.concepto.trim()||!Number.isFinite(amount)||amount<=0){alert('Ingresa un concepto y monto válido.');return;}
    appState.expenses.push({id:makeId('egreso'),concepto:d.concepto.trim(),categoria:d.categoria,monto:amount,fecha:new Date(d.fecha+'T12:00:00').getTime(),metodoPago:d.metodoPago,notas:d.notas.trim(),createdAt:Date.now()});
    saveAppState();renderManagementView(root,'finance');notify('Egreso registrado.');
  });
  root.querySelector('#finance-table').addEventListener('click',e=>{
    const del=e.target.closest('[data-expense-delete]');if(!del)return;
    if(!confirm('¿Eliminar este egreso del registro financiero?'))return;
    appState.expenses=appState.expenses.filter(x=>x.id!==del.dataset.expenseDelete);saveAppState();refresh();notify('Egreso eliminado.');
  });
  refresh();
}

export function renderManagementView(container, section='dashboard') {
  active=section;container.innerHTML=shell(section);
  attachBackup(container);
  if(section==='products'){renderProductsTable(container.querySelector('#products-table'));attachProducts(container);}
  if(section==='clients'){renderClientsTable(container.querySelector('#clients-table'));renderClientDuplicates(container.querySelector('#client-duplicates'));attachClients(container);syncHistoricalClientRecords(container);}
  if(section==='sales'){renderSalesTable(container.querySelector('#sales-table'));attachSales(container);}
  if(section==='consignments'){renderConsignments(container.querySelector('#consignments-table'));attachConsignments(container);}
  if(section==='finance')attachFinance(container);
  if(section==='settings')attachSettings(container);
}
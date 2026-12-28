import { saveAppState } from '../../services/app-store.js';
import { inventoryState, recordStockAdjustment } from '../../services/inventory-store.js';
import { normalizePurchaseQuantity, stockValue } from '../../calculations/inventory.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const grams = value => Number(value || 0).toLocaleString('es-BO',{maximumFractionDigits:1})+' g';
const money = value => 'Bs '+Number(value || 0).toLocaleString('es-BO',{minimumFractionDigits:2,maximumFractionDigits:2});
const validHex = value => /^#[0-9a-f]{6}$/i.test(String(value || ''));
const sameFilament = (a,b) => String(a.nombre||'').trim().toLowerCase()===String(b.nombre||'').trim().toLowerCase() &&
  (validHex(a.colorHex)?String(a.colorHex).toLowerCase():'')===(validHex(b.colorHex)?String(b.colorHex).toLowerCase():'');

function getRows(){
  return inventoryState.materials.filter(item=>item.categoria==='Filamento'&&item.unidad==='g').map(item=>{
    const purchases=inventoryState.purchases.filter(p=>p.categoria==='Filamento'&&(p.materialId ? p.materialId===item.id : sameFilament(item,p)));
    const purchased=purchases.reduce((sum,p)=>{try{return sum+normalizePurchaseQuantity(p.cantidad,p.unidad);}catch{return sum;}},0);
    const movements=inventoryState.jobMovements.filter(m=>m.materialId===item.id);
    const used=movements.reduce((sum,m)=>sum+Number(m.grams||0),0);
    const adjustments=inventoryState.stockAdjustments.filter(a=>a.materialId===item.id);
    const adjustmentNet=adjustments.reduce((sum,a)=>sum+Number(a.delta||0),0);
    const stock=Math.max(0,Number(item.stock||0));
    const impliedOpening=Math.max(0,stock-used-adjustmentNet-purchased);
    const totalReference=purchased+impliedOpening;
    const expected=Math.max(0,totalReference-used+adjustmentNet);
    const difference=stock-expected;
    const percent=totalReference>0?Math.max(0,Math.min(100,stock/totalReference*100)):null;
    return {item,purchases,purchased,movements,used,adjustments,adjustmentNet,stock,expected,difference,percent,impliedOpening};
  }).sort((a,b)=>a.item.nombre.localeCompare(b.item.nombre,'es'));
}

export function renderFilamentManagementView(container){
  container.innerHTML=`
  <section class="filament-management">
    <div class="filament-management-intro"><div><p class="eyebrow">CONTROL DE MATERIALES</p><h2>Gestión de filamentos</h2><p>Compras, consumo de trabajos, existencias físicas, ajustes trazables, costos y reposición por color.</p></div><a class="filament-management-link" href="#compras">＋ Registrar compra</a></div>
    <div class="filament-management-stats" id="filamentManagementStats"></div>
    <nav class="filament-management-tabs" aria-label="Secciones de filamentos">
      <button type="button" data-tab="overview" class="is-active">Resumen por color</button>
      <button type="button" data-tab="purchases">Compras</button>
      <button type="button" data-tab="consumption">Consumo por trabajos</button>
      <button type="button" data-tab="adjustments">Ajustes de inventario</button>
    </nav>
    <section class="management-card filament-management-card" data-panel="overview">
      <div class="filament-management-heading"><div><p class="eyebrow">INVENTARIO POR COLOR</p><h3>Resumen de cada filamento</h3></div><span id="filamentManagementCount"></span></div>
      <div class="filament-management-filters"><input id="filamentSearch" type="search" placeholder="Buscar filamento o color"><select id="filamentStockFilter"><option value="all">Todos los estados</option><option value="low">Por reponer (≤ 200 g)</option><option value="critical">Crítico (≤ 100 g)</option><option value="difference">Con diferencias</option></select></div>
      <div id="filamentManagementTable"></div>
      <p class="management-help">Stock esperado = compras + stock inicial inferido − consumos + ajustes. Las diferencias no se corrigen automáticamente: deben revisarse y documentarse.</p>
    </section>
    <section class="management-card filament-management-card" data-panel="purchases" hidden>
      <div class="filament-management-heading"><div><p class="eyebrow">ENTRADAS</p><h3>Historial de compras</h3></div><a href="#compras">Registrar nueva compra ↗</a></div><div id="filamentPurchasesTable"></div>
    </section>
    <section class="management-card filament-management-card" data-panel="consumption" hidden>
      <div class="filament-management-heading"><div><p class="eyebrow">SALIDAS</p><h3>Consumo por trabajos</h3></div><span id="filamentMovementCount"></span></div><div id="filamentManagementMovements"></div>
    </section>
    <section class="management-card filament-management-card" data-panel="adjustments" hidden>
      <div class="filament-management-heading"><div><p class="eyebrow">REGULARIZACIÓN</p><h3>Ajustes y conteos físicos</h3></div></div>
      <form id="filamentAdjustmentForm" class="filament-adjustment-form">
        <label>Filamento<select name="materialId" required><option value="">Selecciona un color</option></select></label>
        <label>Tipo de ajuste<select name="direction"><option value="out">Disminuir stock</option><option value="in">Aumentar stock</option></select></label>
        <label>Cantidad (g)<input name="grams" type="number" min="0.1" step="0.1" required placeholder="Ej. 35"></label>
        <label>Motivo<select name="reasonPreset"><option value="Conteo físico">Conteo físico / pesaje</option><option value="Merma">Merma o desperdicio</option><option value="Bobina inicial">Carga de stock inicial</option><option value="Corrección de registro">Corrección de registro</option><option value="Otro">Otro motivo</option></select></label>
        <label class="filament-adjustment-reason">Detalle del ajuste<input name="reason" type="text" placeholder="Explica el motivo (obligatorio)"></label>
        <button class="management-button" type="submit">Registrar ajuste</button>
      </form>
      <div id="filamentAdjustmentsTable"></div>
    </section>
  </section>`;
  const stats=container.querySelector('#filamentManagementStats');
  const table=container.querySelector('#filamentManagementTable');
  const purchasesRoot=container.querySelector('#filamentPurchasesTable');
  const movementsRoot=container.querySelector('#filamentManagementMovements');
  const adjustmentsRoot=container.querySelector('#filamentAdjustmentsTable');
  const form=container.querySelector('#filamentAdjustmentForm');
  const search=container.querySelector('#filamentSearch');
  const filter=container.querySelector('#filamentStockFilter');

  function activateTab(tab){
    container.querySelectorAll('[data-tab]').forEach(button=>button.classList.toggle('is-active',button.dataset.tab===tab));
    container.querySelectorAll('[data-panel]').forEach(panel=>panel.hidden=panel.dataset.panel!==tab);
  }
  container.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>activateTab(button.dataset.tab)));

  function refresh(){
    const rows=getRows();
    const totalPurchased=rows.reduce((sum,r)=>sum+r.purchased,0);
    const totalUsed=rows.reduce((sum,r)=>sum+r.used,0);
    const totalStock=rows.reduce((sum,r)=>sum+r.stock,0);
    const totalValue=rows.reduce((sum,r)=>sum+stockValue(r.item),0);
    const totalSpend=inventoryState.purchases.filter(p=>p.categoria==='Filamento').reduce((sum,p)=>sum+Number(p.precioTotal||0),0);
    const low=rows.filter(r=>r.stock<=200).length;
    stats.innerHTML=`
      <article><span>TOTAL COMPRADO</span><strong>${grams(totalPurchased)}</strong><small>${inventoryState.purchases.filter(p=>p.categoria==='Filamento').length} compras registradas</small></article>
      <article><span>CONSUMO EN TRABAJOS</span><strong>${grams(totalUsed)}</strong><small>${inventoryState.jobMovements.length} movimientos registrados</small></article>
      <article><span>STOCK FÍSICO</span><strong>${grams(totalStock)}</strong><small>${low} colores con 200 g o menos</small></article>
      <article><span>VALOR ACTUAL EN STOCK</span><strong>${money(totalValue)}</strong><small>Inversión histórica: ${money(totalSpend)}</small></article>`;
    const query=search.value.trim().toLowerCase(), mode=filter.value;
    const visible=rows.filter(r=>(!query||(r.item.nombre+' '+r.item.colorHex).toLowerCase().includes(query))&&
      (mode==='all'||(mode==='low'&&r.stock<=200)||(mode==='critical'&&r.stock<=100)||(mode==='difference'&&Math.abs(r.difference)>0.1)));
    container.querySelector('#filamentManagementCount').textContent=visible.length+' de '+rows.length+' filamentos';
    table.innerHTML=visible.length?`<div class="inventory-table-wrap"><table class="inventory-table filament-management-table">
      <thead><tr><th>Filamento</th><th>Comprado</th><th>Usado</th><th>Stock esperado</th><th>Stock físico</th><th>Diferencia</th><th>Restante</th><th>Valor</th></tr></thead><tbody>
      ${visible.map(r=>{const hex=validHex(r.item.colorHex)?r.item.colorHex:'#c5c9d1';return `<tr>
        <td><span class="filament-management-name"><i style="--filament-color:${hex}"></i><strong>${esc(r.item.nombre)}</strong></span></td>
        <td>${grams(r.purchased)}</td><td>${grams(r.used)}</td><td>${grams(r.expected)}</td><td><strong>${grams(r.stock)}</strong></td>
        <td class="${Math.abs(r.difference)>0.1?'filament-difference':''}">${r.difference>0?'+':''}${grams(r.difference)}</td>
        <td>${r.percent===null?'<span class="filament-no-data">Sin base</span>':`<div class="filament-progress-cell"><div><span style="width:${r.percent.toFixed(1)}%;background:${hex}"></span></div><b>${r.percent.toFixed(1)}%</b></div>`}</td>
        <td>${money(stockValue(r.item))}</td>
      </tr>`;}).join('')}</tbody></table></div>`:'<div class="inventory-empty">No hay filamentos para mostrar con este filtro.</div>';

    const purchases=[...inventoryState.purchases].filter(p=>p.categoria==='Filamento').sort((a,b)=>Number(b.fecha||0)-Number(a.fecha||0));
    purchasesRoot.innerHTML=purchases.length?`<div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Fecha</th><th>Filamento</th><th>Cantidad</th><th>Proveedor</th><th>Precio</th><th>Precio/g</th><th>Notas</th></tr></thead><tbody>
      ${purchases.map(p=>{let amount=0;try{amount=normalizePurchaseQuantity(p.cantidad,p.unidad);}catch{}return `<tr><td>${p.fecha?new Date(p.fecha).toLocaleDateString('es-BO'):'—'}</td><td><strong>${esc(p.nombre)}</strong><small>${esc(p.colorHex||'Sin color')}</small></td><td>${grams(amount)}</td><td>${esc(p.proveedor||'—')}</td><td>${money(p.precioTotal)}</td><td>${money(amount>0?Number(p.precioTotal||0)/amount:0)}</td><td>${esc(p.notas||'—')}</td></tr>`;}).join('')}</tbody></table></div>`:'<div class="inventory-empty">Todavía no hay compras de filamento registradas.</div>';

    const movements=[...inventoryState.jobMovements].filter(m=>Number(m.grams||0)>0).sort((a,b)=>Number(b.fecha||0)-Number(a.fecha||0));
    container.querySelector('#filamentMovementCount').textContent=movements.length+' movimientos';
    movementsRoot.innerHTML=movements.length?`<div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Fecha</th><th>Trabajo</th><th>Filamento</th><th>Gramos</th><th>Costo</th><th>Origen</th></tr></thead><tbody>
      ${movements.map(m=>`<tr><td>${m.fecha?new Date(m.fecha).toLocaleDateString('es-BO'):'—'}</td><td><strong>${esc(m.jobNombre||m.jobId||'Trabajo')}</strong></td><td>${esc(m.materialNombre||'Filamento')}</td><td>${grams(m.grams)}</td><td>${money(m.costoTotal)}</td><td>${esc(m.source||'—')}</td></tr>`).join('')}</tbody></table></div>`:'<div class="inventory-empty">No hay consumos registrados en trabajos.</div>';

    const materialOptions=rows.map(r=>`<option value="${esc(r.item.id)}">${esc(r.item.nombre)} · ${grams(r.stock)} disponibles</option>`).join('');
    form.elements.materialId.innerHTML='<option value="">Selecciona un color</option>'+materialOptions;
    const adjustments=[...inventoryState.stockAdjustments].sort((a,b)=>Number(b.fecha||0)-Number(a.fecha||0));
    adjustmentsRoot.innerHTML=adjustments.length?`<div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Fecha</th><th>Filamento</th><th>Movimiento</th><th>Antes</th><th>Después</th><th>Motivo</th></tr></thead><tbody>
      ${adjustments.map(a=>`<tr><td>${a.fecha?new Date(a.fecha).toLocaleDateString('es-BO'):'—'}</td><td><strong>${esc(a.materialNombre)}</strong></td><td>${a.delta>0?'+':''}${grams(a.delta)}</td><td>${grams(a.stockAntes)}</td><td>${grams(a.stockDespues)}</td><td>${esc(a.motivo)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="inventory-empty">Todavía no hay ajustes registrados.</div>';
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const materialId=form.elements.materialId.value;
    const amount=Number(form.elements.grams.value);
    const direction=form.elements.direction.value==='in'?1:-1;
    const preset=form.elements.reasonPreset.value;
    const detail=form.elements.reason.value.trim();
    const reason=preset==='Otro'?detail:(detail?preset+' — '+detail:preset);
    try{
      recordStockAdjustment(materialId,{delta:amount*direction,reason});
      const persisted=await saveAppState();
      if(persisted===false)throw new Error('Firebase no confirmó el guardado. Mantén esta sesión abierta y revisa la conexión.');
      form.reset();refresh();window.alert('Ajuste registrado y guardado.');
    }catch(error){window.alert(error.message);}
  });
  search.addEventListener('input',refresh);filter.addEventListener('change',refresh);
  window.addEventListener('appstate:loaded',refresh);window.addEventListener('inventory:updated',refresh);
  refresh();
}

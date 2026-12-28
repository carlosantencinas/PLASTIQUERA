import { saveAppState } from '../../services/app-store.js';
import { inventoryState, setMaterialStock } from '../../services/inventory-store.js';
import { normalizePurchaseQuantity, stockValue } from '../../calculations/inventory.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
})[char]);
const grams = value => Number(value || 0).toLocaleString('es-BO',{maximumFractionDigits:1});
const money = value => 'Bs '+Number(value || 0).toLocaleString('es-BO',{minimumFractionDigits:2,maximumFractionDigits:2});
const validHex = value => /^#[0-9a-f]{6}$/i.test(String(value || ''));
const sameFilament = (a,b) =>
  String(a.nombre || '').trim().toLowerCase() === String(b.nombre || '').trim().toLowerCase() &&
  (validHex(a.colorHex) ? String(a.colorHex).toLowerCase() : '') ===
  (validHex(b.colorHex) ? String(b.colorHex).toLowerCase() : '');

function getRows() {
  return inventoryState.materials
    .filter(item => item.categoria === 'Filamento' && item.unidad === 'g')
    .map(item => {
      const purchases = inventoryState.purchases.filter(purchase =>
        purchase.categoria === 'Filamento' && sameFilament(item,purchase));
      const purchased = purchases.reduce((sum,purchase) => {
        try { return sum + normalizePurchaseQuantity(purchase.cantidad,purchase.unidad); }
        catch { return sum; }
      },0);
      const movements = inventoryState.jobMovements.filter(movement => movement.materialId === item.id);
      const used = movements.reduce((sum,movement) => sum + Math.max(0,Number(movement.grams || 0)),0);
      const stock = Math.max(0,Number(item.stock || 0));
      const totalBought = Math.max(purchased,Number(item.totalCompradoGramos || 0),stock+used);
      const percent = totalBought > 0 ? Math.max(0,Math.min(100,stock/totalBought*100)) : 0;
      return {item,purchased:totalBought,used,stock,percent,movements,purchases};
    }).sort((a,b) => a.item.nombre.localeCompare(b.item.nombre,'es'));
}

export function renderFilamentManagementView(container) {
  container.innerHTML = `
    <section class="filament-management">
      <div class="filament-management-intro">
        <div><p class="eyebrow">CONTROL DE MATERIALES</p><h2>Gestión de filamentos</h2>
        <p>Seguimiento de compras, consumo en trabajos realizados, existencias, costos y ajustes de cada color.</p></div>
        <a class="filament-management-link" href="#compras">＋ Registrar compra</a>
      </div>
      <div class="filament-management-stats" id="filamentManagementStats"></div>
      <section class="management-card filament-management-card">
        <div class="filament-management-heading"><div><p class="eyebrow">INVENTARIO POR COLOR</p><h3>Resumen de cada filamento</h3></div><span id="filamentManagementCount"></span></div>
        <div id="filamentManagementTable"></div>
        <p class="management-help">El consumo se suma desde los movimientos asociados a trabajos. El porcentaje restante compara las existencias actuales con las compras registradas y el consumo histórico disponible.</p>
      </section>
      <section class="management-card filament-management-card">
        <div class="filament-management-heading"><div><p class="eyebrow">TRAZABILIDAD</p><h3>Últimos consumos en trabajos</h3></div><a href="#inventario">Ver inventario completo</a></div>
        <div id="filamentManagementMovements"></div>
      </section>
    </section>`;

  const statsRoot=container.querySelector('#filamentManagementStats');
  const tableRoot=container.querySelector('#filamentManagementTable');
  const movementsRoot=container.querySelector('#filamentManagementMovements');

  function refresh() {
    const rows=getRows();
    const totalPurchased=rows.reduce((sum,row)=>sum+row.purchased,0);
    const totalUsed=rows.reduce((sum,row)=>sum+row.used,0);
    const totalStock=rows.reduce((sum,row)=>sum+row.stock,0);
    const low=rows.filter(row=>row.stock<200).length;
    statsRoot.innerHTML=`
      <article><span>FILAMENTO COMPRADO</span><strong>${grams(totalPurchased)} g</strong><small>Acumulado por color</small></article>
      <article><span>CONSUMO EN TRABAJOS</span><strong>${grams(totalUsed)} g</strong><small>Movimientos registrados</small></article>
      <article><span>STOCK DISPONIBLE</span><strong>${grams(totalStock)} g</strong><small>Existencia actual</small></article>
      <article><span>COLORES POR REPONER</span><strong>${low}</strong><small>Menos de 200 g disponibles</small></article>`;
    container.querySelector('#filamentManagementCount').textContent=rows.length+' filamentos';
    tableRoot.innerHTML=rows.length?`<div class="inventory-table-wrap"><table class="inventory-table filament-management-table">
      <thead><tr><th>Filamento</th><th>Comprado</th><th>Usado</th><th>Disponible</th><th>Restante</th><th>Valor en stock</th><th>Estado</th><th></th></tr></thead>
      <tbody>${rows.map(({item,purchased,used,stock,percent})=>{
        const hex=validHex(item.colorHex)?item.colorHex:'#c5c9d1';
        const status=stock<100?'Crítico':stock<200?'Reponer':'Disponible';
        return `<tr>
          <td><span class="filament-management-name"><i style="--filament-color:${hex}"></i><strong>${esc(item.nombre)}</strong></span></td>
          <td>${grams(purchased)} g</td><td>${grams(used)} g</td><td><strong>${grams(stock)} g</strong></td>
          <td><div class="filament-progress-cell"><div><span style="width:${percent.toFixed(1)}%;background:${hex}"></span></div><b>${Math.round(percent)}%</b></div></td>
          <td>${money(stockValue(item))}</td><td><span class="filament-stock-status ${stock<100?'is-critical':stock<200?'is-low':'is-ok'}">${status}</span></td>
          <td><button type="button" data-filament-adjust="${esc(item.id)}">Ajustar stock</button></td>
        </tr>`;
      }).join('')}</tbody></table></div>`:'<div class="inventory-empty"><strong>No hay filamentos registrados</strong><span>Registra una compra desde el apartado Compras para comenzar.</span></div>';

    const recent=[...inventoryState.jobMovements].sort((a,b)=>Number(b.fecha||0)-Number(a.fecha||0)).slice(0,30);
    movementsRoot.innerHTML=recent.length?`<div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Fecha</th><th>Trabajo</th><th>Filamento</th><th>Consumo</th><th>Costo</th></tr></thead><tbody>
      ${recent.map(movement=>`<tr><td>${movement.fecha?new Date(movement.fecha).toLocaleDateString('es-BO'):'—'}</td><td><strong>${esc(movement.jobNombre||movement.jobId||'Trabajo')}</strong></td><td>${esc(movement.materialNombre||'Filamento')}</td><td>${grams(movement.grams)} g</td><td>${money(movement.costoTotal)}</td></tr>`).join('')}
      </tbody></table></div>`:'<div class="inventory-empty"><strong>Sin consumos registrados</strong><span>Los consumos de trabajos aparecerán aquí cuando se registren sus movimientos.</span></div>';
  }

  tableRoot.addEventListener('click',async event=>{
    const button=event.target.closest('[data-filament-adjust]');
    if(!button)return;
    const item=inventoryState.materials.find(material=>material.id===button.dataset.filamentAdjust);
    if(!item)return;
    const answer=window.prompt(`Nuevo stock real para ${item.nombre} (gramos):`,String(Number(item.stock||0)));
    if(answer===null)return;
    const next=Number(answer);
    if(!Number.isFinite(next)||next<0){window.alert('Ingresa una cantidad válida igual o mayor que cero.');return;}
    const difference=next-Number(item.stock||0);
    if(Math.abs(difference)<1e-9)return;
    const reason=window.prompt('Motivo del ajuste (por ejemplo: pesaje de bobina, merma o corrección):','Conteo físico de inventario');
    if(reason===null)return;
    try{
      setMaterialStock(item.id,next);
      item.ultimaActualizacionStock={fecha:Date.now(),diferencia:difference,motivo:String(reason).trim()||'Ajuste manual'};
      await saveAppState();
      refresh();
    }catch(error){window.alert(error.message);}
  });

  window.addEventListener('appstate:loaded',refresh);
  window.addEventListener('inventory:updated',refresh);
  refresh();
}

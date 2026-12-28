import { saveAppState } from '../../services/app-store.js';
import JsBarcode from 'jsbarcode';
import {
  UNIT_INFO,
  formatStock,
  formatUnitCost,
  stockValue,
} from '../../calculations/inventory.js';
import {
  inventoryState,
  recordPurchase,
  deletePurchase,
  updatePurchaseColor,
  setMaterialStock,
  deleteMaterial,
  getInventorySummary,
} from '../../services/inventory-store.js';

const money = value => 'Bs ' + Number(value || 0).toLocaleString('es-BO', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const escapeText = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

function dateInput(timestamp) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function barcodeValue(item) {
  return 'PL' + String(item.id || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
}

function printBarcodeLabels(items) {
  if (!items.length) {
    window.alert('No hay materiales para etiquetar.');
    return;
  }
  const brandLogoUrl = new URL(import.meta.env.BASE_URL + 'imagotipo.svg', window.location.href).href;
  const printWindow = window.open('', '_blank', 'width=900,height=700');
  if (!printWindow) {
    window.alert('El navegador bloqueó la ventana de impresión. Permite las ventanas emergentes para esta página.');
    return;
  }
  printWindow.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas - Agencia de Modelos 3D</title>
    <style>
      @page { size: auto; margin: 8mm; }
      * { box-sizing: border-box; }
      body { margin: 0; padding: 0; font: 10px Arial, sans-serif; color: #111; }
      .print-brand { display:flex; justify-content:center; margin:0 auto 7mm; }
      .print-brand img { display:block; width:58mm; max-height:24mm; object-fit:contain; }
      .labels { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5mm; }
      .label { min-height: 32mm; border: 1px dashed #bbb; padding: 3mm; display: flex; flex-direction: column; align-items: center; justify-content: center; break-inside: avoid; text-align: center; }
      .name { font-size: 11px; font-weight: bold; margin-bottom: 1mm; max-width: 100%; overflow-wrap: anywhere; }
      .meta { font-size: 8px; color: #444; margin-top: 1mm; }
      svg { max-width: 100%; height: auto; }
      @media screen { body { padding: 12px; } .labels { max-width: 800px; margin: auto; } }
    </style></head><body><header class="print-brand"><img src="${brandLogoUrl}" alt="Agencia de Modelos 3D"></header><div class="labels">${items.map((item, index) => `
      <div class="label"><div class="name">${escapeText(item.nombre)}</div>
      <svg id="barcode-${index}"></svg>
      <div class="meta">${escapeText(item.categoria)} · ${escapeText(barcodeValue(item))}</div></div>`).join('')}</div></body></html>`);
  printWindow.document.close();
  items.forEach((item, index) => {
    const svg = printWindow.document.getElementById('barcode-' + index);
    try {
      JsBarcode(svg, barcodeValue(item), { format: 'CODE128', displayValue: true, fontSize: 10, height: 42, margin: 2, width: 1.5 });
    } catch (error) {
      console.error('No se pudo generar el código de barras:', error);
    }
  });
  printWindow.focus();
  printWindow.setTimeout(() => printWindow.print(), 250);
}

function renderMaterials() {
  const materials = inventoryState.materials;
  if (!materials.length) {
    return '<div class="inventory-empty"><strong>Inventario vacío</strong><span>Registra una compra de filamento, resina o insumos para comenzar.</span></div>';
  }

  return `<div class="inventory-table-wrap"><table class="inventory-table">
    <thead><tr><th>Material</th><th>Color</th><th>Categoría</th><th>Stock</th><th>Costo promedio</th><th>Valor en stock</th><th></th></tr></thead>
    <tbody>${materials.map(item => {
      const lowLimit = item.unidad === 'g' || item.unidad === 'ml' ? 200 : 2;
      const low = item.stock < lowLimit;
      const unit = item.unidad === 'g' ? '/kg' : item.unidad === 'ml' ? '/L' : '/u';
      return `<tr>
        <td><strong>${escapeText(item.nombre)}</strong></td>
        <td>${item.categoria==='Filamento'?`<label class="inventory-color-control" title="Color exacto del filamento"><input type="color" value="${/^#[0-9a-f]{6}$/i.test(String(item.colorHex||''))?item.colorHex:'#c5c9d1'}" data-material-color="${escapeText(item.id)}" aria-label="Definir color de ${escapeText(item.nombre)}"></label>`:'—'}</td>
        <td><span class="inventory-category">${escapeText(item.categoria)}</span></td>
        <td><span class="${low ? 'inventory-low' : ''}">${formatStock(item)}</span></td>
        <td>${money(formatUnitCost(item))}${unit}</td>
        <td>${money(stockValue(item))}</td>
        <td><div class="inventory-actions">
          <button type="button" data-adjust="${item.id}">Ajustar</button>
          <button type="button" class="danger" data-remove-material="${item.id}">Eliminar</button>
        </div></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;
}

function renderPurchases() {
  const purchases = [...inventoryState.purchases].sort((a, b) => b.fecha - a.fecha);
  if (!purchases.length) {
    return '<div class="inventory-empty"><strong>Sin compras registradas</strong><span>El historial aparecerá aquí después de guardar la primera compra.</span></div>';
  }
  const filters = ['Fecha','Categoría','Descripción','Color','Comprado por','Proveedor','Cantidad','Total'];
  const values = item => [
    new Date(item.fecha).toLocaleDateString('es-BO'),
    item.categoria || '',
    item.nombre || '',
    item.colorHex || 'Sin color',
    item.compradoPor || '',
    item.proveedor || '',
    String(item.cantidad ?? '')+' '+(UNIT_INFO[item.unidad]?.label || ''),
    String(item.precioTotal ?? '')
  ];
  return `<div class="inventory-table-wrap"><table class="inventory-table inventory-purchases-table">
    <thead><tr>${filters.map(label=>`<th>${label}</th>`).join('')}<th>Acciones</th></tr>
    <tr class="inventory-filter-row">${filters.map((label,index)=>`<th><input type="search" data-purchase-filter="${index}" aria-label="Filtrar por ${label}" placeholder="Filtrar…" autocomplete="off"></th>`).join('')}<th><button type="button" class="inventory-filter-clear" data-clear-purchase-filters>Limpiar</button></th></tr></thead>
    <tbody>${purchases.map(item => {
      const cells=values(item);
      return `<tr data-purchase-row data-filter-values="${escapeText(JSON.stringify(cells))}">
        <td>${cells[0]}</td><td>${escapeText(cells[1])}</td><td><strong>${escapeText(cells[2])}</strong></td>
        <td>${item.colorHex ? `<span title="${escapeText(item.colorHex)}" style="display:inline-block;width:16px;height:16px;border-radius:50%;border:1px solid #999;background:${escapeText(item.colorHex)};vertical-align:middle"></span> ${escapeText(item.colorHex)}` : '—'}</td>
        <td>${escapeText(cells[4] || '—')}</td><td>${escapeText(cells[5] || '—')}</td>
        <td>${escapeText(cells[6])}</td><td>${money(item.precioTotal)}</td>
        <td class="inventory-purchase-actions">${item.categoria==='Filamento'? `<button type="button" class="inventory-action-small" data-edit-purchase-color="${escapeText(item.id)}">${item.colorHex?'Editar color':'Asignar color'}</button>` : ''}<button type="button" class="inventory-icon-danger" data-remove-purchase="${escapeText(item.id)}" aria-label="Eliminar compra">×</button></td>
      </tr>`;
    }).join('')}</tbody>
  </table><p class="inventory-filter-empty" hidden>No hay compras que coincidan con los filtros.</p></div>`;
}

function renderJobMovements() {
  const movements = [...inventoryState.jobMovements].sort((a, b) => b.fecha - a.fecha);
  if (!movements.length) {
    return '<div class="inventory-empty"><strong>Sin consumos registrados</strong><span>Los descuentos de material asociados a trabajos aparecerán aquí.</span></div>';
  }
  return `<div class="inventory-table-wrap"><table class="inventory-table">
    <thead><tr><th>Fecha</th><th>Trabajo</th><th>Material / color</th><th>Consumo</th><th>Costo aplicado</th></tr></thead>
    <tbody>${movements.map(item => `<tr>
      <td>${new Date(item.fecha).toLocaleDateString('es-BO')}</td>
      <td><strong>${escapeText(item.jobNombre || item.jobId)}</strong></td>
      <td><strong>${escapeText(item.materialNombre)}</strong>${item.materialColor ? `<small>${escapeText(item.materialColor)}</small>` : ''}${item.extruder ? `<small>Extrusor ${escapeText(item.extruder)}</small>` : ''}</td>
      <td>${Number(item.grams).toLocaleString('es-BO')} g</td>
      <td>${money(item.costoTotal)}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

export function renderInventoryView(container) {
  container.innerHTML = `
    <section class="inventory-module">
      <div class="inventory-intro">
        <div><p class="eyebrow">ALMACÉN Y ABASTECIMIENTO</p><h2>Inventario de materiales e insumos</h2>
        <p>Control de filamentos, resinas, consumibles, equipos, herramientas, compras, proveedores y movimientos de stock. Los productos terminados para vender se administran en el módulo Productos.</p></div>
        <span class="inventory-local-tag">Sincronización automática · Firestore</span>
      </div>

      <div class="inventory-stats" id="inventoryStats"></div>

      <div class="inventory-layout">
        <form class="inventory-card" id="purchaseForm">
          <div class="inventory-card-heading"><div><p class="eyebrow">ABASTECIMIENTO</p><h3>Registrar compra</h3></div><span>01</span></div>
          <div class="inventory-form-grid">
            <label class="inventory-field"><span>Categoría</span>
              <select name="category">
                <option value="Filamento">Filamento</option>
                <option value="Resina">Resina</option>
                <option value="Insumo">Insumo / otro consumible</option>
                <option value="Equipo">Equipo / herramienta</option>
              </select>
            </label>
            <label class="inventory-field"><span>Nombre del material o equipo *</span><input name="name" required list="inventoryMaterialNames" placeholder="Ej. PLA Rojo 1.75 mm"><datalist id="inventoryMaterialNames"></datalist></label>
            <label class="inventory-field" id="filamentColorField"><span>Color exacto del filamento</span><input name="colorHex" type="color" value="#c5c9d1"></label>
            <label class="inventory-field"><span>Cantidad comprada *</span><input name="quantity" type="number" min="0.01" step="any" required placeholder="1000"></label>
            <label class="inventory-field"><span>Unidad *</span>
              <select name="unit">
                <option value="g">Gramos (g)</option><option value="kg">Kilogramos (kg)</option>
                <option value="ml">Mililitros (ml)</option><option value="l">Litros (L)</option>
                <option value="unidad">Unidades / piezas</option>
              </select>
            </label>
            <label class="inventory-field"><span>Precio total pagado (Bs) *</span><input name="totalPrice" type="number" min="0.01" step="any" required placeholder="95"></label>
            <label class="inventory-field"><span>Comprado por</span><input name="purchasedBy" list="inventoryPurchasedByOptions" autocomplete="off" placeholder="Seleccionar o escribir nombre"><datalist id="inventoryPurchasedByOptions"></datalist></label>
            <label class="inventory-field"><span>Proveedor</span><input name="supplier" list="inventorySupplierOptions" autocomplete="off" placeholder="Seleccionar o escribir proveedor"><datalist id="inventorySupplierOptions"></datalist></label>
            <label class="inventory-field"><span>Fecha</span><input name="date" type="date" required></label>
            <label class="inventory-field inventory-span-2"><span>Notas</span><textarea name="notes" rows="2" placeholder="Detalles de la compra"></textarea></label>
          </div>
          <button class="inventory-primary" type="submit">Guardar compra</button>
          <p class="inventory-help">Los equipos quedan en el historial de compras, pero no incrementan el stock consumible. Las compras, existencias y movimientos se guardan en Firestore al registrar cada cambio.</p>
        </form>

        <section class="inventory-card">
          <div class="inventory-card-heading"><div><p class="eyebrow">EXISTENCIAS</p><h3>Inventario de materiales</h3></div><div class="inventory-heading-actions"><span id="inventoryMaterialCount">0</span></div></div>
          <div id="inventoryMaterials"></div>
          <p class="inventory-help">El costo promedio se expresa por gramo, mililitro o unidad base. Para filamento se muestra también el equivalente por kilogramo. Cada material tiene un código Code 128 estable para imprimir y pegar su etiqueta.</p>
        </section>
      </div>

      <section class="inventory-card inventory-history">
        <div class="inventory-card-heading"><div><p class="eyebrow">MOVIMIENTOS DE COMPRA</p><h3>Historial de compras</h3></div><span id="inventoryPurchaseCount">0</span></div>
        <div id="inventoryPurchases"></div>
      </section>
      <section class="inventory-card inventory-history">
        <div class="inventory-card-heading"><div><p class="eyebrow">PRODUCCIÓN</p><h3>Consumo por trabajos</h3></div><span id="inventoryMovementCount">0</span></div>
        <div id="inventoryJobMovements"></div>
      </section>
      <p class="inventory-warning">Importante: eliminar una compra del historial no revierte el stock, igual que en 3DBoys. Ajusta el inventario por separado si necesitas corregir existencias.</p>
    </section>
  `;

  const form = container.querySelector('#purchaseForm');
  const materialsRoot = container.querySelector('#inventoryMaterials');
  const purchasesRoot = container.querySelector('#inventoryPurchases');
  const statsRoot = container.querySelector('#inventoryStats');
  const movementsRoot = container.querySelector('#inventoryJobMovements');

  function refresh() {
    const summary = getInventorySummary();
    statsRoot.innerHTML = `
      <article><span>INVERSIÓN REGISTRADA</span><strong>${money(summary.totalSpent)}</strong></article>
      <article><span>COMPRAS ESTE MES</span><strong>${money(summary.monthSpent)}</strong></article>
      <article><span>VALOR DEL INVENTARIO</span><strong>${money(summary.stockValue)}</strong></article>
      <article><span>INVERSIÓN EN EQUIPOS</span><strong>${money(summary.equipmentSpent)}</strong></article>
      <article><span>CONSUMO EN TRABAJOS</span><strong>${money(summary.jobConsumption)}</strong></article>`;
    materialsRoot.innerHTML = renderMaterials();
    purchasesRoot.innerHTML = renderPurchases();
    movementsRoot.innerHTML = renderJobMovements();
    container.querySelector('#inventoryMaterialCount').textContent = inventoryState.materials.length + ' materiales';
    container.querySelector('#inventoryPurchaseCount').textContent = inventoryState.purchases.length + ' compras';
    container.querySelector('#inventoryMovementCount').textContent = inventoryState.jobMovements.length + ' consumos';
    window.dispatchEvent(new Event('inventory:updated'));

    const names = [...new Set(inventoryState.materials.map(item => item.nombre))];
    container.querySelector('#inventoryMaterialNames').innerHTML = names.map(name => `<option value="${escapeText(name)}"></option>`).join('');
    const suppliers = [...new Set(inventoryState.purchases.map(item => String(item.proveedor || '').trim()).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'es'));
    const purchasers = [...new Set(inventoryState.purchases.map(item => String(item.compradoPor || '').trim()).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'es'));
    container.querySelector('#inventorySupplierOptions').innerHTML = suppliers.map(name => `<option value="${escapeText(name)}"></option>`).join('');
    container.querySelector('#inventoryPurchasedByOptions').innerHTML = purchasers.map(name => `<option value="${escapeText(name)}"></option>`).join('');
  }

  window.addEventListener('appstate:loaded', refresh);

  form.elements.date.value = dateInput(Date.now());
  container.querySelector('#filamentColorField').hidden = form.elements.category.value !== 'Filamento';
  form.elements.category.addEventListener('change', () => {
    container.querySelector('#filamentColorField').hidden = form.elements.category.value !== 'Filamento';
    const defaults = { Filamento: 'g', Resina: 'ml', Insumo: 'unidad', Equipo: 'unidad' };
    form.elements.unit.value = defaults[form.elements.category.value] || 'unidad';
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    try {
      recordPurchase({
        ...data,
        date: data.date ? new Date(data.date + 'T12:00:00').getTime() : Date.now(),
      });
      saveAppState();
      form.reset();
      form.elements.date.value = dateInput(Date.now());
      const defaults = { Filamento: 'g', Resina: 'ml', Insumo: 'unidad', Equipo: 'unidad' };
      form.elements.unit.value = defaults[form.elements.category.value] || 'unidad';
      refresh();
    } catch (error) {
      window.alert(error.message);
    }
  });

  materialsRoot.addEventListener('change', event => {
    const colorInput = event.target.closest('[data-material-color]');
    if (!colorInput) return;
    const material = inventoryState.materials.find(item => item.id === colorInput.dataset.materialColor);
    if (!material) return;
    material.colorHex = colorInput.value;
    saveAppState();
    refresh();
  });

  materialsRoot.addEventListener('click', event => {
    const label = event.target.closest('[data-print-label]');
    if (label) {
      const material = inventoryState.materials.find(item => item.id === label.dataset.printLabel);
      if (material) printBarcodeLabels([material]);
      return;
    }
    const adjust = event.target.closest('[data-adjust]');
    const remove = event.target.closest('[data-remove-material]');
    if (adjust) {
      const material = inventoryState.materials.find(item => item.id === adjust.dataset.adjust);
      if (!material) return;
      const label = material.unidad === 'g' ? 'gramos' : material.unidad === 'ml' ? 'mililitros' : 'unidades';
      const value = window.prompt(`Nuevo stock de ${material.nombre} (${label}):`, material.stock);
      if (value === null) return;
      try { setMaterialStock(material.id, value); saveAppState(); refresh(); }
      catch (error) { window.alert(error.message); }
    }
    if (remove) {
      const material = inventoryState.materials.find(item => item.id === remove.dataset.removeMaterial);
      if (!material || !window.confirm(`¿Eliminar ${material.nombre} del inventario? El historial de compras se conservará.`)) return;
      try { deleteMaterial(material.id); saveAppState(); refresh(); }
      catch (error) { window.alert(error.message); }
    }
  });

  

  const applyPurchaseFilters = () => {
    const filters = [...purchasesRoot.querySelectorAll('[data-purchase-filter]')].map(input => input.value.trim().toLocaleLowerCase('es'));
    let visible = 0;
    purchasesRoot.querySelectorAll('[data-purchase-row]').forEach(row => {
      const values = JSON.parse(row.dataset.filterValues || '[]');
      const match = filters.every((filter,index) => !filter || String(values[index] || '').toLocaleLowerCase('es').includes(filter));
      row.hidden = !match;
      if (match) visible++;
    });
    const empty = purchasesRoot.querySelector('.inventory-filter-empty');
    if (empty) empty.hidden = visible > 0;
  };
  purchasesRoot.addEventListener('input', event => {
    if (event.target.matches('[data-purchase-filter]')) applyPurchaseFilters();
  });
  purchasesRoot.addEventListener('click', event => {
    if (event.target.closest('[data-clear-purchase-filters]')) {
      purchasesRoot.querySelectorAll('[data-purchase-filter]').forEach(input => { input.value = ''; });
      applyPurchaseFilters();
      return;
    }
    const editColor = event.target.closest('[data-edit-purchase-color]');
    if (editColor) {
      const purchase = inventoryState.purchases.find(item => item.id === editColor.dataset.editPurchaseColor);
      if (!purchase) return;
      const sameName = value => String(value || '').trim().toLowerCase() === String(purchase.nombre || '').trim().toLowerCase();
      const candidates = inventoryState.materials.filter(item => item.categoria === 'Filamento' && sameName(item.nombre));
      const colorSources = [
        ...inventoryState.purchases.filter(item => item.categoria === 'Filamento' && sameName(item.nombre) && /^#[0-9a-f]{6}$/i.test(String(item.colorHex || ''))).map(item => ({hex:item.colorHex, label:item.nombre + (item.proveedor ? ' · ' + item.proveedor : '')})),
        ...candidates.filter(item => /^#[0-9a-f]{6}$/i.test(String(item.colorHex || ''))).map(item => ({hex:item.colorHex, label:item.nombre}))
      ];
      const palette = [...new Map(colorSources.map(item => [String(item.hex).toLowerCase(), {...item,hex:String(item.hex).toLowerCase()}])).values()];
      const modal = document.createElement('div');
      modal.className = 'inventory-color-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(15,23,42,.58);display:flex;align-items:center;justify-content:center;padding:18px;';
      const materialOptions = (candidates.length > 1 ? '<option value="">Selecciona el registro correcto…</option>' : '') + candidates.map(item => '<option value="'+escapeText(item.id)+'">'+escapeText(item.nombre)+' · '+escapeText(item.colorHex || 'sin color')+' · '+escapeText(item.stock)+' g</option>').join('');
      const swatches = palette.map(item => '<button type="button" data-palette-color="'+item.hex+'" aria-pressed="false" title="'+escapeText(item.label)+' · '+item.hex+'" style="display:flex;align-items:center;gap:9px;padding:9px 12px;border:1px solid #d1d5db;border-radius:10px;background:#fff;color:#172033;cursor:pointer;text-align:left;"><span style="width:28px;height:28px;flex:none;border-radius:8px;border:1px solid rgba(0,0,0,.18);background:'+item.hex+'"></span><span><strong>'+escapeText(item.label)+'</strong><small style="display:block;color:#64748b;">'+item.hex+'</small></span></button>').join('');
      modal.innerHTML = '<div role="dialog" aria-modal="true" aria-labelledby="purchaseColorTitle" style="width:min(520px,100%);max-height:85vh;overflow:auto;background:#fff;border-radius:16px;padding:22px;box-shadow:0 20px 60px rgba(0,0,0,.25);color:#172033;">'
        + '<h3 id="purchaseColorTitle" style="margin:0 0 6px;font-size:19px;">Asignar color a la compra</h3>'
        + '<p style="margin:0 0 16px;color:#64748b;">'+escapeText(purchase.nombre)+' · '+escapeText(purchase.cantidad)+' '+escapeText(purchase.unidad || 'g')+'</p>'
        + (candidates.length ? '<label style="display:block;margin:0 0 16px;font-weight:600;">Vincular con material del inventario<select data-material-choice style="display:block;width:100%;margin-top:7px;padding:10px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;">'+materialOptions+'</select></label>' : '<p style="color:#a16207;">No existe un material con este nombre exacto. Se asignará el color a la compra sin vincularla.</p>')
        + '<p style="font-weight:600;margin:0 0 9px;">Colores que ya registraste en compras</p>'
        + (swatches ? '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;" data-palette>'+swatches+'</div>' : '<p style="color:#64748b;">Todavía no hay colores guardados para este material.</p>')
        + '<label style="display:flex;align-items:center;gap:10px;margin-top:16px;padding:10px;border:1px dashed #cbd5e1;border-radius:10px;"><input type="checkbox" data-custom-color> Elegir otro color manualmente <input type="color" data-custom-color-input value="#c5c9d1" disabled style="margin-left:auto;width:42px;height:34px;border:0;background:transparent;"></label>'
        + '<div style="display:flex;justify-content:flex-end;gap:9px;margin-top:20px;"><button type="button" data-cancel-color style="padding:10px 14px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;">Cancelar</button><button type="button" data-save-color disabled style="padding:10px 16px;border:0;border-radius:9px;background:#172033;color:#fff;opacity:.45;">Guardar asignación</button></div>'
        + '</div>';
      container.appendChild(modal);
      let selectedColor = '';
      const saveButton = modal.querySelector('[data-save-color]');
      const enableSave = () => { const needsMaterial = candidates.length > 1; const materialChosen = !needsMaterial || Boolean(modal.querySelector('[data-material-choice]')?.value); const ready = Boolean(selectedColor) && materialChosen; saveButton.disabled = !ready; saveButton.style.opacity = ready ? '1' : '.45'; };
      modal.querySelector('[data-material-choice]')?.addEventListener('change', enableSave);
      modal.querySelector('[data-palette]')?.addEventListener('click', e => {
        const button = e.target.closest('[data-palette-color]');
        if (!button) return;
        selectedColor = button.dataset.paletteColor;
        modal.querySelectorAll('[data-palette-color]').forEach(node => {
          const active = node === button;
          node.setAttribute('aria-pressed', String(active));
          node.style.border = active ? '2px solid #2563eb' : '1px solid #d1d5db';
          node.style.background = active ? '#eff6ff' : '#fff';
        });
        modal.querySelector('[data-custom-color]').checked = false;
        modal.querySelector('[data-custom-color-input]').disabled = true;
        enableSave();
      });
      modal.querySelector('[data-custom-color]').addEventListener('change', e => {
        const input = modal.querySelector('[data-custom-color-input]');
        input.disabled = !e.target.checked;
        if (e.target.checked) { selectedColor = input.value; modal.querySelectorAll('[data-palette-color]').forEach(node => node.setAttribute('aria-pressed','false')); }
        enableSave();
      });
      modal.querySelector('[data-custom-color-input]').addEventListener('input', e => { selectedColor = e.target.value; enableSave(); });
      const closeModal = () => modal.remove();
      modal.querySelector('[data-cancel-color]').addEventListener('click', closeModal);
      modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
      modal.querySelector('[data-save-color]').addEventListener('click', () => {
        const materialId = modal.querySelector('[data-material-choice]')?.value || '';
        try {
          updatePurchaseColor(purchase.id, selectedColor, materialId);
          saveAppState();
          closeModal();
          refresh();
          window.alert('Color asignado y compra vinculada. No se modificó el stock físico ni el consumo histórico.');
        } catch (error) { window.alert(error.message); }
      });
      return;
    }
    const remove = event.target.closest('[data-remove-purchase]');
    if (!remove) return;
    if (!window.confirm('¿Eliminar esta compra del historial? El stock NO se modificará.')) return;
    deletePurchase(remove.dataset.removePurchase);
    saveAppState();
    refresh();
  });

  refresh();
}

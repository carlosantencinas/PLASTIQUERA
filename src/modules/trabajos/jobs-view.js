import { calculateJob } from '../../calculations/jobs.js';
import { getProductVariants } from '../../calculations/product-variants.js';
import JsBarcode from 'jsbarcode';
import { appState, saveAppState } from '../../services/app-store.js';
import { uploadProductImage } from '../../services/product-images.js';
import { inventoryState, getMaterialById, applyJobMaterials, applyHistoricalCompletedJobMaterials, removeJobMaterial } from '../../services/inventory-store.js';

const money = value =>
  'Bs ' + Number(value || 0).toLocaleString('es-BO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const number = value => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const fields = [
  ['nombre', 'Nombre del trabajo', 'text', 'Soporte para celular x3'],
  ['cliente', 'Cliente / solicitado por', 'text', 'Nombre del cliente'],
  ['fecha', 'Fecha del trabajo', 'date', ''],
  ['descripcion', 'Descripción / notas', 'textarea', 'Color, acabado, referencias…'],
];

const printerOptions = [
  ['Anycubic Kobra X (FDM multicolor)', 'Anycubic Kobra X (FDM multicolor)', '1450'],
  ['', 'Seleccionar tipo', ''],
  ['Creality Ender 3 / Ender 3 V2 (FDM)', 'Creality Ender 3 / Ender 3 V2 (FDM)', '220'],
  ['Creality Ender 3 S1 / Neo (FDM)', 'Creality Ender 3 S1 / Neo (FDM)', '350'],
  ['Creality CR-10 (FDM)', 'Creality CR-10 (FDM)', '270'],
  ['Creality K1 (FDM)', 'Creality K1 (FDM)', '350'],
  ['Anycubic Kobra 2 (FDM)', 'Anycubic Kobra 2 (FDM)', '300'],
  ['Prusa i3 MK3S+ (FDM)', 'Prusa i3 MK3S+ (FDM)', '240'],
  ['Bambu Lab P1P / P1S (FDM)', 'Bambu Lab P1P / P1S (FDM)', '350'],
  ['Anycubic Photon (Resina)', 'Anycubic Photon (Resina)', '60'],
  ['Elegoo Mars (Resina)', 'Elegoo Mars (Resina)', '55'],
  ['Otro / Ingresar manualmente', 'Otro / Ingresar manualmente', ''],
];

let jobs = appState.jobs;
let editingId = null;

function input(name, label, type = 'number', placeholder = '', extra = '') {
  return `<label class="job-field"><span>${label}</span><input name="${name}" type="${type}" ${type === 'number' ? 'min="0" step="any"' : ''} placeholder="${placeholder}" ${extra}></label>`;
}

function readForm(form) {
  const fd = new FormData(form);
  const horasImp = number(fd.get('horasImp'));
  const minImp = number(fd.get('minImp'));
  const piezas = Math.max(1, Math.round(number(fd.get('piezas')) || 1));
  const piezasFallidas = Math.max(0, Math.round(number(fd.get('piezasFallidas'))));
  const fecha = fd.get('fecha')
    ? new Date(`${fd.get('fecha')}T12:00:00`).getTime()
    : Date.now();
  const materiales = [...form.querySelectorAll('[data-filament-row]')].map(row => ({
    materialId: String(row.querySelector('[data-filament-material]')?.value || 'manual'),
    gramos: number(row.querySelector('[data-filament-grams]')?.value),
    color: String(row.querySelector('[data-filament-color]')?.value || '').trim(),
    precioGramo: number(row.querySelector('[data-filament-price]')?.value),
    costoReferenciaGramo: Number(row.querySelector('[data-filament-reference]')?.value || 0),
    extruder: row.dataset.extruder || '',
    source: row.dataset.source || 'manual',
  })).filter(row => row.gramos > 0);
  const gramosTotal = materiales.reduce((sum, row) => sum + row.gramos, 0);
  const costoMaterialTotal = materiales.reduce((sum, row) => sum + row.gramos * row.precioGramo, 0);
  const precioKg = gramosTotal > 0 ? costoMaterialTotal * 1000 / gramosTotal : number(fd.get('precioKg'));
  const materialId = materiales.find(row => row.materialId !== 'manual')?.materialId || 'manual';
  const selectedNames = [...new Set(materiales.map(row => getMaterialById(row.materialId)?.nombre).filter(Boolean))];

  return {
    nombre: String(fd.get('nombre') || '').trim(),
    cliente: String(fd.get('cliente') || '').trim(),
    clientId: null,
    fecha,
    descripcion: String(fd.get('descripcion') || '').trim(),
    estadoTrabajo: String(fd.get('estadoTrabajo') || 'cotizacion'),
    productoId: String(fd.get('productoId') || '') || null,
    variantId: String(fd.get('variantId') || '') || null,
    fechaEntrega: fd.get('fechaEntrega') ? new Date(`${fd.get('fechaEntrega')}T12:00:00`).getTime() : null,
    estadoPedido: String(fd.get('estadoPedido') || 'cotizacion'),
    materialId,
    materialNombre: selectedNames.join(', '),
    materiales,
    gramos: gramosTotal,
    precioKg,
    horasImp,
    minImp,
    horasImpresion: horasImp + minImp / 60,
    tipoImpresora: String(fd.get('tipoImpresora') || ''),
    watts: number(fd.get('watts')),
    precioKwh: number(fd.get('precioKwh')),
    mantenimiento: number(fd.get('mantenimiento')),
    horasTrabajo: number(fd.get('horasTrabajo')),
    tarifaHora: number(fd.get('tarifaHora')),
    otros: number(fd.get('otros')),
    fallas: number(fd.get('fallas')),
    piezas,
    piezasFallidas,
    piezasVendibles: Math.max(piezas - piezasFallidas, 0),
    imagenReferencia: '',
    reservaFilamentoPct: 20,
    margen: number(fd.get('margen')),
  };
}

function parseSlicerGcode(content) {
  const findValues = pattern => {
    const match = content.match(pattern);
    return match ? match[1].split(/[;,|]/).map(value => value.trim()).filter(Boolean) : [];
  };
  const grams = findValues(/^\s*;\s*(?:filament used|filament weight|filament_usage)\s*\[?g\]?\s*[:=]\s*([^\r\n]+)/im)
    .map(value => Number.parseFloat(value.replace(',', '.'))).filter(value => Number.isFinite(value) && value > 0);
  const colors = findValues(/^\s*;\s*(?:filament_colour|filament_color|extruder_colour|extruder_color)\s*[:=]\s*([^\r\n]+)/im);
  const types = findValues(/^\s*;\s*filament_type\s*[:=]\s*([^\r\n]+)/im);
  return grams.map((value, index) => ({
    materialId: 'manual', gramos: value,
    color: [types[index], colors[index]].filter(Boolean).join(' · '),
    extruder: String(index + 1), source: 'Anycubic Slicer / G-code',
  }));
}

function renderPreview(data, calc) {
  const segments = [
    ['Filamento', calc.costoMaterial, '#ff783f'],
    ['Reserva para recompra de filamento (20%)', calc.reservaReposicionFilamento, '#f0a13a'],
    ['Energía', calc.costoEnergia, '#e8b83f'],
    ['Mantenimiento', calc.costoMantenimiento, '#8b93a0'],
    ['Mano de obra', calc.costoManoObra, '#c9a9e0'],
    ['Otros costos', calc.costoOtros, '#6fa8dc'],
    ['Colchón por fallas', calc.costoFallas, '#e8595a'],
    ['Ganancia', calc.ganancia, '#4ecdc4'],
  ];
  const total = calc.precioVenta || 1;
  return `
    <div class="job-price-preview">
      <span>PRECIO DE VENTA SUGERIDO</span>
      <strong>${money(calc.precioVenta)}</strong>
      <small>Ganancia estimada: <b>${money(calc.ganancia)}</b></small>
    </div>
    <div class="job-bar" aria-label="Composición del precio">
      ${segments.map(([label, value, color]) => value > 0
        ? `<span title="${label}: ${money(value)}" style="width:${Math.max(0, value / total * 100)}%;background:${color}"></span>`
        : '').join('')}
    </div>
    <div class="job-breakdown">
      ${segments.map(([label, value, color]) => `
        <div><i style="background:${color}"></i><span>${label}</span><b>${money(value)}</b></div>
      `).join('')}
      <div class="job-breakdown-total"><span>Costo total</span><b>${money(calc.costoTotal)}</b></div>
      ${data.piezas > 1 ? `<div class="job-breakdown-unit"><span>Precio por pieza vendible (${data.piezasVendibles})</span><b>${money(calc.precioUnitario)}</b></div>` : ''}
    </div>
    ${data.piezasFallidas > 0 ? `<p class="job-note">Piezas vendibles: ${data.piezasVendibles} de ${data.piezas}.</p>` : ''}
  `;
}

function printProductionLabels(selectedJobs) {
  const labels=selectedJobs.flatMap(job=>{const quantity=Math.max(0,Number(job.data.piezas!==undefined?Number(job.data.piezas)-Number(job.data.piezasFallidas||0):job.data.piezasVendibles??1));return Array.from({length:quantity},(_,index)=>({job,piece:index+1,quantity,code:'PLJ'+String(job.id||'').replace(/[^a-z0-9]/gi,'').toUpperCase()+'P'+String(index+1).padStart(3,'0')}));});
  if(!labels.length){window.alert('No hay piezas vendibles para generar etiquetas de producción.');return;}
  const ns='http://www.w3.org/2000/svg',columns=3,labelWidth=70,labelHeight=40,rows=Math.ceil(labels.length/columns),svg=document.createElementNS(ns,'svg');
  svg.setAttribute('xmlns',ns);svg.setAttribute('width',(columns*labelWidth)+'mm');svg.setAttribute('height',(rows*labelHeight)+'mm');svg.setAttribute('viewBox',`0 0 ${columns*labelWidth} ${rows*labelHeight}`);svg.setAttribute('version','1.1');
  const addText=(group,x,y,value,size,weight='normal')=>{const node=document.createElementNS(ns,'text');node.setAttribute('x',x);node.setAttribute('y',y);node.setAttribute('text-anchor','middle');node.setAttribute('font-family','Arial,sans-serif');node.setAttribute('font-size',size);node.setAttribute('font-weight',weight);node.setAttribute('fill','#111');node.textContent=value;group.append(node);};
  labels.forEach((item,index)=>{
    const x=(index%columns)*labelWidth,y=Math.floor(index/columns)*labelHeight,group=document.createElementNS(ns,'g');group.setAttribute('transform',`translate(${x} ${y})`);
    const border=document.createElementNS(ns,'rect');border.setAttribute('x','1');border.setAttribute('y','1');border.setAttribute('width','68');border.setAttribute('height','38');border.setAttribute('rx','.8');border.setAttribute('fill','#fff');border.setAttribute('stroke','#999');border.setAttribute('stroke-width','.25');group.append(border);
    addText(group,35,7,String(item.job.data.nombre||'Producto').slice(0,48),3.4,'bold');
    const barcode=document.createElementNS(ns,'svg');JsBarcode(barcode,item.code,{format:'CODE128',displayValue:false,margin:5,height:70,width:1.5});
    const vb=barcode.getAttribute('viewBox');barcode.setAttribute('x','6');barcode.setAttribute('y','10');barcode.setAttribute('width','58');barcode.setAttribute('height','15');if(vb)barcode.setAttribute('viewBox',vb);barcode.setAttribute('preserveAspectRatio','xMidYMid meet');barcode.setAttribute('overflow','visible');group.append(barcode);
    addText(group,35,32,String(item.job.data.cliente||'Producción AM3D').slice(0,48),2.6);addText(group,35,36,`Pieza ${item.piece} de ${item.quantity} · ${item.code}`,2.5);svg.append(group);
  });
  const serialized=new XMLSerializer().serializeToString(svg),blob=new Blob(['<?xml version="1.0" encoding="UTF-8"?>'+serialized],{type:'image/svg+xml;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download='etiquetas-produccion-AM3D.svg';document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),3000);
}

function renderHistory(filters = {}) {
  if (!jobs.length) {
    return '<div class="job-empty"><strong>Aún no hay trabajos</strong><span>Completa el formulario para registrar el primero.</span></div>';
  }
  const colorNames = {
    rojo:'#e53935', red:'#e53935', amarillo:'#fdd835', yellow:'#fdd835',
    negro:'#202124', black:'#202124', blanco:'#ffffff', white:'#ffffff',
    azul:'#2878d0', blue:'#2878d0', verde:'#269b62', green:'#269b62',
    naranja:'#f28c28', orange:'#f28c28', morado:'#8e55b8', purple:'#8e55b8',
    rosa:'#e879a8', pink:'#e879a8', gris:'#8b929e', gray:'#8b929e', grey:'#8b929e',
    plateado:'#b9c0ca', silver:'#b9c0ca', dorado:'#c9a227', gold:'#c9a227',
  };
  const statusLabels = { cotizacion:'Cotización', pendiente:'Pendiente de producción', realizado:'Producción realizada' };
  const orderLabels = { cotizacion:'Cotización sin confirmar', recibido:'Pedido recibido', en_produccion:'En producción', listo_entrega:'Listo para entregar', entregado:'Entregado', cancelado:'Cancelado' };
  const normalized = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const matches = (value, filter) => !filter || normalized(value).includes(normalized(filter));
  const searchableMoney = value => {
    const amount = Number(value || 0);
    return [money(amount), amount.toFixed(2), amount.toFixed(0), String(amount)].join(' ');
  };
  const filteredJobs = jobs.filter(job => {
    const data = job.data || {};
    const materials = Array.isArray(data.materiales) ? data.materiales : [];
    const filamentText = materials.map(item => {
      const linked = getMaterialById(item.materialId);
      return [item.color, linked?.nombre, linked?.colorHex, item.materialId].filter(Boolean).join(' ');
    }).join(' ') + ' ' + String(data.materialNombre || '');
    const date = new Date(data.fecha || job.createdAt || 0);
    const dateValue = Number.isNaN(date.getTime()) ? '' : dateInput(date.getTime());
    const statusValue = data.estadoTrabajo || 'realizado';
    return matches([data.nombre, data.cliente].join(' '), filters.trabajo)
      && matches([statusValue, statusLabels[statusValue] || '', data.estadoPedido || 'recibido', orderLabels[data.estadoPedido || 'recibido'] || ''].join(' '), filters.estado)
      && matches(dateValue, filters.fecha)
      && matches(filamentText, filters.filamento)
      && matches(searchableMoney(job.calc?.precioVenta), filters.precio)
      && matches(searchableMoney((data.pagos || []).reduce((sum,p)=>sum+Number(p.monto||0),0)), filters.pagado)
      && matches(searchableMoney(Math.max(0,Number(job.calc?.precioVenta||0)-(data.pagos||[]).reduce((sum,p)=>sum+Number(p.monto||0),0))), filters.saldo);
  });
  const filterInput = (key, placeholder, type = 'search') =>
    '<input class="job-history-filter" type="' + type + '" data-history-filter="' + key + '" value="' + escapeText(filters[key] || '') + '" placeholder="' + placeholder + '" aria-label="Filtrar por ' + placeholder + '">';
  return `
    <div class="job-table-scroll"><table class="job-table">
      <thead>
        <tr><th>Trabajo / producto</th><th>Estado</th><th>Entrega</th><th>Filamento</th><th>Precio</th><th>Pagado</th><th>Saldo</th><th></th></tr>
        <tr class="job-history-filter-row">
          <th>${filterInput('trabajo','Trabajo o cliente')}</th>
          <th><select class="job-history-filter" data-history-filter="estado" aria-label="Filtrar por estado">
            <option value="">Todos</option>
            <option value="cotizacion" ${filters.estado === 'cotizacion' ? 'selected' : ''}>Cotización</option>
            <option value="pendiente" ${filters.estado === 'pendiente' ? 'selected' : ''}>Pendiente</option>
            <option value="realizado" ${filters.estado === 'realizado' ? 'selected' : ''}>Producción realizada</option><option value="recibido" ${filters.estado === 'recibido' ? 'selected' : ''}>Pedido recibido</option><option value="en_produccion" ${filters.estado === 'en_produccion' ? 'selected' : ''}>En producción</option><option value="listo_entrega" ${filters.estado === 'listo_entrega' ? 'selected' : ''}>Listo para entregar</option><option value="entregado" ${filters.estado === 'entregado' ? 'selected' : ''}>Entregado</option>
          </select></th>
          <th>${filterInput('fecha','Fecha','date')}</th>
          <th>${filterInput('filamento','Color o material')}</th>
          <th>${filterInput('precio','Precio')}</th>
          <th>${filterInput('pagado','Pagado')}</th>
          <th>${filterInput('saldo','Saldo')}</th>
          <th><button type="button" class="job-action" data-clear-history-filters>Limpiar</button></th>
        </tr>
      </thead>
      <tbody>${[...filteredJobs].sort((a,b) => Number(b.createdAt || b.updatedAt || b.data.fecha || 0) - Number(a.createdAt || a.updatedAt || a.data.fecha || 0)).map(job => {
        const materials = Array.isArray(job.data.materiales) && job.data.materiales.length
          ? job.data.materiales.filter(item => Number(item.gramos) > 0)
          : (Number(job.data.gramos) > 0 ? [{ gramos:job.data.gramos, color:job.data.materialNombre || '', materialId:job.data.materialId }] : []);
        const totalGrams = Number(job.data.gramos) || materials.reduce((sum,item) => sum + Number(item.gramos || 0),0);
        const uniqueColors = [];
        materials.forEach(item => {
          const linkedMaterial = getMaterialById(item.materialId);
          const label = String(linkedMaterial?.nombre || item.color || '').trim();
          const key = String(item.materialId || label).toLowerCase();
          if (label && !uniqueColors.some(color => color.key === key)) {
            const inventoryHex = /^#[0-9a-f]{6}$/i.test(String(linkedMaterial?.colorHex || '')) ? linkedMaterial.colorHex : '';
            const hex = inventoryHex || label.match(/#[0-9a-f]{3,8}\b/i)?.[0];
            const namedColor = colorNames[label.toLowerCase()];
            uniqueColors.push({key,label,swatch:hex || namedColor || '#d5dbe5'});
          }
        });
        const activeProductionBatches = (Array.isArray(job.data.productionBatches) ? job.data.productionBatches : []).filter(batch => batch.status !== 'reversed');
        const productionExecutions = (job.data.estadoTrabajo || 'realizado') === 'realizado' ? 1 + activeProductionBatches.length : 0;
        return `
        <tr>
          <td><strong>${escapeText(job.data.nombre)}</strong><small>${escapeText(job.data.codigoCatalogo || 'Código pendiente')} · ${escapeText(job.data.cliente || 'Sin cliente')} · ${escapeText(appState.products.find(p=>p.id===job.data.productoId)?.nombre || 'Sin producto vinculado')}</small>${productionExecutions ? `<small class="job-production-counter">Producciones registradas: <b>${productionExecutions}</b> · Repeticiones adicionales: ${activeProductionBatches.length}</small>` : ''}</td>
          <td><span class="job-status job-status-${escapeText(job.data.estadoTrabajo || 'realizado')}">${statusLabels[job.data.estadoTrabajo || 'realizado'] || job.data.estadoTrabajo}</span><small>${orderLabels[job.data.estadoPedido || 'recibido'] || 'Pedido recibido'}</small></td>
          <td>${job.data.fechaEntrega ? new Date(job.data.fechaEntrega).toLocaleDateString('es-BO') : 'Sin plazo'}</td>
          <td><div class="job-filament-summary"><strong>${totalGrams > 0 ? totalGrams.toLocaleString('es-BO',{maximumFractionDigits:1}) + ' g' : '—'}</strong>
            <div class="job-filament-colors" aria-label="Colores de filamento">${uniqueColors.length ? uniqueColors.map(color => `<span class="job-filament-color" style="--filament-color:${color.swatch}" title="${escapeText(color.label)}" aria-label="${escapeText(color.label)}"></span>`).join('') : '<span class="job-filament-no-color">Sin color indicado</span>'}</div>
          </div></td>
          <td class="job-highlight">${money(job.calc.precioVenta)}</td>
          <td>${money((job.data.pagos||[]).reduce((sum,p)=>sum+Number(p.monto||0),0))}</td>
          <td>${money(Math.max(0,Number(job.calc.precioVenta||0)-(job.data.pagos||[]).reduce((sum,p)=>sum+Number(p.monto||0),0)))}</td>
          <td><div class="job-actions">
            <button type="button" data-quote="${job.id}" class="job-action">Descargar PDF</button>
            ${((job.data.estadoTrabajo || "realizado") === "realizado" && job.data.productoId && appState.products.some(product=>product.id===job.data.productoId)) ? `<button type="button" data-add-production="${job.id}" class="job-action">Registrar repetición</button>` : ""}
            <button type="button" data-job-payment="${job.id}" class="job-action">Registrar pago</button>
            ${job.data.estadoTrabajo !== 'realizado' ? `<button type="button" data-mark-realized="${job.id}" class="job-action">Marcar realizado</button>` : `<button type="button" data-duplicate="${job.id}" class="job-action">Copiar a nueva cotización</button>`}
            <button type="button" data-edit="${job.id}" class="job-action">Editar</button>
            <button type="button" data-delete="${job.id}" class="job-action danger">Eliminar</button>
          </div></td>
        </tr>`;
      }).join('') || '<tr><td colspan="8" class="job-history-empty">No hay registros que coincidan con estos filtros.</td></tr>'}</tbody>
    </table></div>
  `;
}
function filamentColorDescription(item) {
  const name = String(item?.nombre || '').trim();
  const hex = /^#[0-9a-f]{6}$/i.test(String(item?.colorHex || '')) ? item.colorHex.toUpperCase() : '';
  const named = [
    ['rojo', '#e53935', '🔴'], ['azul', '#2878d0', '🔵'], ['amarillo', '#fdd835', '🟡'],
    ['verde', '#269b62', '🟢'], ['negro', '#202124', '⚫'], ['blanco', '#ffffff', '⚪'],
    ['naranja', '#f28c28', '🟠'], ['morado', '#8e55b8', '🟣'], ['rosa', '#e879a8', '🩷'],
    ['marrón', '#795548', '🟤'], ['cafe', '#795548', '🟤'], ['gris', '#8b929e', '⚙️'],
  ];
  if (hex) {
    const rgb = [1,3,5].map(index => parseInt(hex.slice(index,index+2),16));
    const nearest = named.map(entry => ({ entry, distance: Math.sqrt(entry[1].slice(1).match(/../g).map((v,i) => (parseInt(v,16)-rgb[i])**2).reduce((a,b)=>a+b,0)) })).sort((a,b)=>a.distance-b.distance)[0];
    if (nearest && nearest.distance < 105) return { label: nearest.entry[0][0].toUpperCase()+nearest.entry[0].slice(1), emoji: nearest.entry[2], hex };
    return { label: hex, emoji: '🎨', hex };
  }
  const fromName = named.find(([label]) => new RegExp('\b' + label + '\b','i').test(name));
  if (fromName) return { label: fromName[0][0].toUpperCase() + fromName[0].slice(1), emoji: fromName[2], hex: '' };
  return { label: 'Color no definido', emoji: '🎨', hex: '' };
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function dateInput(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

async function loadImageAsPng(url) {
  if (!url) return null;
  return new Promise(resolve => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const sourceWidth = image.naturalWidth || image.width;
        const sourceHeight = image.naturalHeight || image.height;
        const scale = Math.min(1, 1400 / Math.max(sourceWidth, sourceHeight));
        canvas.width = Math.max(1, Math.round(sourceWidth * scale));
        canvas.height = Math.max(1, Math.round(sourceHeight * scale));
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve({ data: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height });
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

function colorNameFromHex(value) {
  const hex = String(value || '').trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(hex)) return '';
  const palette = [
    ['Blanco','#ffffff'],['Negro','#202124'],['Rojo','#e53935'],['Azul','#2878d0'],
    ['Amarillo','#fdd835'],['Verde','#269b62'],['Naranja','#f28c28'],['Morado','#8e55b8'],
    ['Rosa','#e879a8'],['Marrón','#795548'],['Gris','#8b929e'],['Plateado','#b9c0ca'],
    ['Dorado','#c9a227'],['Celeste','#87ceeb'],['Turquesa','#40bfc1'],['Violeta','#7f3fbf'],
    ['Beige','#d8c3a5']
  ];
  const rgb = hex.slice(1).match(/../g).map(part => parseInt(part,16));
  const nearest = palette.map(([name,color]) => ({
    name, distance: color.slice(1).match(/../g).reduce((sum,part,index)=>sum+(parseInt(part,16)-rgb[index])**2,0)
  })).sort((a,b)=>a.distance-b.distance)[0];
  return nearest && nearest.distance < 42000 ? nearest.name : 'Color personalizado';
}

async function openQuote(job) {
  const JsPDF = window.jspdf?.jsPDF;
  if (!JsPDF) {
    window.alert('No se pudo cargar el generador PDF. Actualiza la aplicación e inténtalo nuevamente.');
    return;
  }

  const { data, calc } = job;
  const quantity = Math.max(0, Number(data.piezasVendibles ?? 1));
  const unitPrice = quantity > 1 ? calc.precioUnitario : calc.precioVenta;
  const date = new Date(data.fecha || Date.now()).toLocaleDateString('es-BO');
  const reference = `COT-${new Date(data.fecha || Date.now()).getFullYear()}-${String(job.id).slice(-8).toUpperCase()}`;
  const brandLogoUrl = new URL(import.meta.env.BASE_URL + 'imagotipo.svg', window.location.href).href;
  const [logo, referenceImage] = await Promise.all([
    loadImageAsPng(brandLogoUrl),
    loadImageAsPng(data.imagenReferencia || ''),
  ]);

  const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 10;
  const contentWidth = pageWidth - margin * 2;
  const right = pageWidth - margin;
  let y = 8;

  const setText = (value, x, top, options = {}) => {
    doc.setFont(options.font || 'helvetica', options.style || 'normal');
    doc.setFontSize(options.size || 9);
    doc.setTextColor(...(options.color || [35, 35, 35]));
    doc.text(Array.isArray(value) ? value : String(value ?? ''), x, top, options.align ? { align: options.align } : undefined);
  };
  const ensureSpace = (height) => {
    if (y + height > pageHeight - 13) {
      doc.addPage();
      y = 12;
    }
  };
  const sectionTitle = (label) => {
    ensureSpace(7);
    setText(label.toUpperCase(), margin, y + 2.5, { size: 8, style: 'bold', color: [65, 65, 65] });
    doc.setDrawColor(218, 218, 218);
    doc.setLineWidth(0.2);
    doc.line(margin, y + 4, right, y + 4);
    y += 7;
  };
  const wrapped = (value, width, size = 8.5) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(size);
    return doc.splitTextToSize(String(value ?? ''), width);
  };

  // Encabezado: marca y datos de control en una sola franja.
  if (logo) {
    const ratio = logo.width / logo.height;
    const w = Math.min(47, 17 * ratio);
    doc.addImage(logo.data, 'PNG', margin, y, w, w / ratio);
  } else {
    setText('AM3D', margin, y + 10, { size: 20, style: 'bold', color: [220, 20, 35] });
  }
  setText(reference, right, y + 5, { size: 8.5, style: 'bold', align: 'right' });
  setText(date, right, y + 10, { size: 7.5, color: [110, 110, 110], align: 'right' });
  y += 20;

  // Título y total: agrupados para que el importe no quede flotando.
  doc.setDrawColor(220, 20, 35);
  doc.setLineWidth(0.7);
  doc.line(margin, y, right, y);
  y += 5;
  setText('COTIZACIÓN', margin, y + 7, { size: 15, style: 'bold', color: [35, 35, 35] });
  const totalBoxW = 54;
  const totalBoxH = 17;
  const totalBoxX = right - totalBoxW;
  doc.setFillColor(255, 245, 245);
  doc.roundedRect(totalBoxX, y, totalBoxW, totalBoxH, 1.5, 1.5, 'F');
  setText('TOTAL A PAGAR', totalBoxX + 3, y + 5, { size: 6, style: 'bold', color: [130, 75, 75] });
  setText(money(calc.precioVenta), right - 3, y + 12, { size: 13, style: 'bold', color: [205, 25, 38], align: 'right' });
  y += totalBoxH + 4;

  // Cliente y trabajo: tarjetas de una sola línea cuando el contenido lo permite.
  const gap = 4;
  const cardW = (contentWidth - gap) / 2;
  const clientLines = wrapped(data.cliente || 'Cliente', cardW - 6, 8);
  const jobLines = wrapped(data.nombre || 'Trabajo', cardW - 6, 8);
  const cardH = Math.max(13, 8 + Math.max(clientLines.length, jobLines.length) * 3.6);
  ensureSpace(cardH + 3);
  doc.setFillColor(249, 249, 248);
  doc.setDrawColor(230, 230, 228);
  doc.setLineWidth(0.25);
  doc.roundedRect(margin, y, cardW, cardH, 1.2, 1.2, 'FD');
  doc.roundedRect(margin + cardW + gap, y, cardW, cardH, 1.2, 1.2, 'FD');
  setText('CLIENTE', margin + 3, y + 4, { size: 5.8, style: 'bold', color: [115, 115, 115] });
  setText(clientLines, margin + 3, y + 9, { size: 8, style: 'bold' });
  setText('TRABAJO', margin + cardW + gap + 3, y + 4, { size: 5.8, style: 'bold', color: [115, 115, 115] });
  setText(jobLines, margin + cardW + gap + 3, y + 9, { size: 8, style: 'bold' });
  y += cardH + 3;

  // Descripción e imagen comparten una misma fila compacta.
  if (data.descripcion || referenceImage) {
    sectionTitle(referenceImage ? 'Descripción y referencia' : 'Descripción');
    const imageMaxW = referenceImage ? 43 : 0;
    const imageMaxH = referenceImage ? 35 : 0;
    const descW = contentWidth - (referenceImage ? imageMaxW + 5 : 0);
    const descLines = wrapped(data.descripcion || 'Sin descripción adicional.', descW, 8.5);
    const descH = Math.max(5, descLines.length * 3.8);
    let imageW = 0;
    let imageH = 0;
    if (referenceImage) {
      const scale = Math.min(imageMaxW / referenceImage.width, imageMaxH / referenceImage.height);
      imageW = referenceImage.width * scale;
      imageH = referenceImage.height * scale;
    }
    const rowH = Math.max(descH, imageH);
    ensureSpace(rowH + 3);
    setText(descLines, margin, y + 3, { size: 8.5, color: [65, 75, 90] });
    if (referenceImage) {
      doc.setDrawColor(230, 230, 230);
      doc.roundedRect(right - imageW, y, imageW, imageH, 1, 1, 'S');
      doc.addImage(referenceImage.data, 'PNG', right - imageW, y, imageW, imageH);
    }
    y += rowH + 4;
  }

  // Materiales: tabla liviana, sin bandas altas ni separadores gruesos.
  const materialRows = (Array.isArray(data.materiales) ? data.materiales : []).map(row => {
    const material = getMaterialById(row.materialId);
    const materialName = material?.nombre || 'Material manual';
    const materialType = materialName.match(/\b(PLA\+?|PETG\+?|TPU|ABS|ASA|PVA|HIPS|PC|NYLON|PA|PET)\b/i)?.[0]?.toUpperCase() || materialName;
    const colorName = material ? (colorNameFromHex(material.colorHex) || String(material.nombre || row.color || 'Color no definido').trim()) : (row.color || 'Color no especificado');
    return { materialType, colorName };
  }).filter(row => row.materialType || row.colorName);

  if (materialRows.length) {
    sectionTitle('Materiales y colores');
    const col1 = contentWidth * 0.42;
    doc.setFillColor(247, 247, 245);
    doc.rect(margin, y, contentWidth, 6, 'F');
    setText('MATERIAL', margin + 2, y + 4, { size: 6.3, style: 'bold', color: [100, 100, 100] });
    setText('COLOR', margin + col1 + 2, y + 4, { size: 6.3, style: 'bold', color: [100, 100, 100] });
    y += 6;
    materialRows.forEach(row => {
      const leftLines = wrapped(row.materialType, col1 - 5, 7.5);
      const rightLines = wrapped(row.colorName, contentWidth - col1 - 5, 7.5);
      const rowH = Math.max(5.5, Math.max(leftLines.length, rightLines.length) * 3.4 + 1.5);
      ensureSpace(rowH);
      setText(leftLines, margin + 2, y + 3.5, { size: 7.5 });
      setText(rightLines, margin + col1 + 2, y + 3.5, { size: 7.5 });
      doc.setDrawColor(232, 232, 230);
      doc.setLineWidth(0.15);
      doc.line(margin, y + rowH, right, y + rowH);
      y += rowH;
    });
    y += 3;
  }

  // Detalle económico con columnas alineadas y altura mínima.
  sectionTitle('Detalle de la cotización');
  const widths = [contentWidth * 0.46, contentWidth * 0.12, contentWidth * 0.21, contentWidth * 0.21];
  const starts = [margin, margin + widths[0], margin + widths[0] + widths[1], margin + widths[0] + widths[1] + widths[2]];
  doc.setFillColor(247, 247, 245);
  doc.rect(margin, y, contentWidth, 6, 'F');
  setText('CONCEPTO', starts[0] + 2, y + 4, { size: 6, style: 'bold', color: [100, 100, 100] });
  setText('CANT.', starts[1] + widths[1] / 2, y + 4, { size: 6, style: 'bold', color: [100, 100, 100], align: 'center' });
  setText('PRECIO UNIT.', starts[2] + widths[2] - 2, y + 4, { size: 6, style: 'bold', color: [100, 100, 100], align: 'right' });
  setText('TOTAL', starts[3] + widths[3] - 2, y + 4, { size: 6, style: 'bold', color: [100, 100, 100], align: 'right' });
  y += 6;
  const itemLines = wrapped(data.nombre || 'Trabajo', widths[0] - 5, 7.5);
  const itemH = Math.max(7, itemLines.length * 3.5 + 2);
  ensureSpace(itemH + 2);
  setText(itemLines, starts[0] + 2, y + 3.8, { size: 7.5, style: 'bold' });
  setText(String(quantity), starts[1] + widths[1] / 2, y + 3.8, { size: 7.5, align: 'center' });
  setText(money(unitPrice), starts[2] + widths[2] - 2, y + 3.8, { size: 7.5, align: 'right' });
  setText(money(calc.precioVenta), starts[3] + widths[3] - 2, y + 3.8, { size: 7.5, align: 'right' });
  y += itemH;
  doc.setDrawColor(220, 220, 218);
  doc.setLineWidth(0.2);
  doc.line(margin, y, right, y);

  // Pie discreto, únicamente al final del contenido.
  y += 8;
  if (y < pageHeight - 12) {
    doc.setDrawColor(235, 235, 233);
    doc.line(margin, y, right, y);
    setText('AGENCIA DE MODELOS 3D  ·  Gracias por tu preferencia.', pageWidth / 2, y + 5, { size: 6.5, color: [125, 125, 125], align: 'center' });
  }

  const safeName = String(data.nombre || 'cotizacion').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'cotizacion';
  const fileName = `${reference}-${safeName}.pdf`;
  const previewUrl = doc.output('bloburl');
  const dialog = document.createElement('dialog');
  dialog.className = 'quote-preview-dialog';
  dialog.innerHTML = `
    <div class="quote-preview-toolbar">
      <div><strong>Vista previa de cotización</strong><small>${escapeText(reference)} · Revisa el documento antes de descargarlo.</small></div>
      <div class="quote-preview-actions">
        <button type="button" class="job-action" data-quote-download>Descargar PDF</button>
        <button type="button" class="job-action" data-quote-close>Cerrar</button>
      </div>
    </div>
    <iframe title="Vista previa de cotización PDF" src="${previewUrl}"></iframe>`;
  const closePreview = () => { URL.revokeObjectURL(previewUrl); dialog.remove(); };
  dialog.querySelector('[data-quote-download]').addEventListener('click', () => doc.save(fileName));
  dialog.querySelector('[data-quote-close]').addEventListener('click', closePreview);
  dialog.addEventListener('cancel', event => { event.preventDefault(); closePreview(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) closePreview(); });
  document.body.append(dialog);
  dialog.showModal();
}
export function renderJobsView(container) {
  container.innerHTML = `
    <section class="jobs-module">
      <div class="jobs-intro">
        <div><p class="eyebrow">PRODUCCIÓN</p><h2>Trabajos de impresión</h2><p>Registra pedidos y calcula el costo real estimado de cada lote.</p></div>
        <div class="jobs-intro-actions"><button type="button" class="job-action" id="backfillCompletedJobs">Descontar trabajos realizados anteriores</button><span class="jobs-local-tag">Sincronizado en Firestore</span></div>
      </div>
      <div class="jobs-stats" id="jobsStats"></div>
      <div class="jobs-layout">
        <form class="jobs-card" id="jobForm">
          <div class="jobs-card-heading"><div><p class="eyebrow">NUEVO REGISTRO</p><h3 id="jobFormTitle">Nuevo trabajo o cotización</h3></div><span class="jobs-step">01</span></div>
          <div class="jobs-form-grid">
            <label class="job-field job-span-2"><span>Nombre del trabajo *</span><input name="nombre" required placeholder="Ej. Soporte para celular x3"></label>
            <label class="job-field"><span>Cliente / solicitado por</span><input name="cliente" list="job-client-list" placeholder="Busca o escribe un cliente"><datalist id="job-client-list">${[...new Map([...appState.clients.filter(c=>c.tipo!=='Tienda').map(c=>[String(c.nombre||'').trim().toLocaleLowerCase('es'),{nombre:c.nombre,quoteCount:appState.jobs.filter(job=>job.data?.clientId===c.id&&(job.data?.estadoTrabajo==='cotizacion'||job.data?.estadoPedido==='cotizacion')).length}]),...appState.jobs.filter(job=>job.data?.cliente).map(job=>[String(job.data.cliente).trim().toLocaleLowerCase('es'),{nombre:job.data.cliente,quoteCount:1}])].filter(([key])=>key)).values()].sort((a,b)=>Number(b.quoteCount||0)-Number(a.quoteCount||0)||String(a.nombre).localeCompare(String(b.nombre),'es')).map(c=>`<option value="${escapeText(c.nombre)}"></option>`).join('')}</datalist><small class="job-help">Si es un cliente nuevo, se registrará automáticamente al guardar la cotización o el trabajo.</small></label>
            <label class="job-field"><span>Fecha del trabajo</span><input name="fecha" type="date"></label>
            <label class="job-field job-span-2"><span>Descripción / notas</span><textarea name="descripcion" rows="2" placeholder="Color, acabado, referencias…"></textarea></label>
          <div class="job-field job-span-2 quote-reference-upload"><span>Imagen de referencia (opcional)</span><label class="quote-reference-drop" id="quoteReferenceDrop"><input type="file" id="quoteReferenceFile" accept="image/*" hidden><strong>Pega una imagen con Ctrl + V o haz clic para seleccionarla</strong><small>Se adjuntará al reporte PDF de cotización.</small></label><div class="quote-reference-preview" id="quoteReferencePreview" hidden></div></div>
          </div>
          <div class="jobs-subheading">Pedido, producto y entrega</div>\n          <div class="jobs-form-grid">\n            <label class="job-field"><span>Producto del catálogo</span><select name="productoId" id="jobProduct"><option value="">Sin producto vinculado</option>${[...appState.products].sort((a,b)=>Number(b.createdAt||b.updatedAt||0)-Number(a.createdAt||a.updatedAt||0)).map(p=>`<option value="${escapeText(p.id)}">${escapeText(p.codigo)} · ${escapeText(p.nombre)}</option>`).join('')}</select></label>\n            <label class="job-field"><span>Variante / color</span><select name="variantId" id="jobVariant"><option value="">Selecciona producto primero</option></select></label>\n            <label class="job-field"><span>Fecha comprometida de entrega</span><input name="fechaEntrega" type="date"></label>\n            <label class="job-field"><span>Seguimiento del pedido</span><select name="estadoPedido"><option value="cotizacion" selected>Cotización sin confirmar</option><option value="recibido">Pedido recibido</option><option value="en_produccion">En producción</option><option value="listo_entrega">Listo para entregar</option><option value="entregado">Entregado</option><option value="cancelado">Cancelado</option></select></label>\n          </div>\n          <p class="job-help">Vincula aquí el producto y su variante para que producción, stock y ventas compartan el mismo registro. La fecha comprometida aparecerá en el seguimiento de entregas.</p>\n          <div class="jobs-subheading">Tipo de registro</div>
          <div class="jobs-form-grid">
            <label class="job-field job-span-2"><span>Estado del trabajo</span><select name="estadoTrabajo"><option value="cotizacion" selected>Cotización (no descuenta inventario)</option><option value="pendiente">Aceptado / pendiente de producción</option><option value="realizado">Realizado (descuenta filamento)</option></select></label>
          </div>
          <p class="job-help">Una cotización o pedido pendiente no modifica el stock. Solo al marcarlo como realizado se registra el consumo.</p>
          <div class="jobs-subheading">Filamentos y colores</div>
          <div class="jobs-form-grid">
            <label class="job-field job-span-2"><span>Precio manual de referencia (Bs/kg)</span><input name="precioKg" type="number" min="0" step="any" placeholder="95"></label>
            <div class="job-span-2 filament-toolbar">
              <button type="button" class="job-action" id="addFilamentRow">+ Agregar filamento</button>
              <label class="job-action filament-import">Importar consumo del slicer (.gcode)<input type="file" id="slicerGcodeFile" accept=".gcode,.gco,.gc,.txt" hidden></label>
            </div>
            <div class="job-span-2" id="jobFilaments"></div>
            <p class="job-help job-span-2" id="jobMaterialHelp">Agrega una fila por cada color/material. Puedes importar los gramos estimados desde un archivo G-code si Anycubic Slicer los incluye.</p>
          </div>
          <div class="jobs-subheading">Impresión</div>
          <div class="jobs-form-grid">
            ${input('horasImp','Horas de impresión','number','4')}
            ${input('minImp','Minutos de impresión','number','30','max="59"')}
            <label class="job-field job-span-2"><span>Tipo de impresora</span><select name="tipoImpresora">${printerOptions.map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
            ${input('watts','Potencia de cálculo (W)','number','1450')}
            ${input('precioKwh','Energía (Bs/kWh)','number','0.7')}
            <p class="job-help job-span-2">Kobra X: potencia nominal máxima de referencia 1450 W a 220 V / 50 Hz. El consumo real varía según la temperatura de cama y boquilla, el material y la fase de impresión. Ajusta los W si dispones de una medición con vatímetro.</p>
            ${input('mantenimiento','Mantenimiento (Bs/hora)','number','1.5')}
          </div>
          <div class="jobs-subheading">Mano de obra y otros costos</div>
          <div class="jobs-form-grid">
            ${input('horasTrabajo','Horas de trabajo','number','0.5')}
            ${input('tarifaHora','Tarifa (Bs/hora)','number','20')}
            ${input('otros','Otros costos (Bs)','number','0')}
            ${input('fallas','Colchón por fallas (%)','number','10')}
          </div>
          <div class="jobs-subheading">Precio de venta</div>
          <div class="jobs-form-grid">
            ${input('piezas','Piezas impresas','number','1','min="1" step="1"')}
            ${input('piezasFallidas','Piezas no vendibles','number','0','step="1"')}
            ${input('margen','Ganancia sobre costo (%)','number','40')}
          </div>
          <div class="jobs-form-actions">
            <button class="job-save" type="submit" id="jobSaveButton">Guardar registro</button>
            <button class="job-reset" type="submit" data-action="quote">Guardar y cotizar</button>
            <button class="job-reset" type="button" id="jobResetButton">Limpiar</button>
          </div>
          <p class="job-help">Los trabajos y sus consumos se guardan automáticamente en la nube (Firestore).</p>
        </form>
        <section class="jobs-card jobs-preview-card">
          <div class="jobs-card-heading"><div><p class="eyebrow">ANÁLISIS DE COSTOS</p><h3>Vista previa</h3></div><span class="jobs-step">02</span></div>
          <div id="jobPreview"></div>
        </section>
      </div>
      <section class="jobs-card jobs-history-card">
        <div class="jobs-card-heading"><div><p class="eyebrow">HISTORIAL</p><h3>Trabajos registrados</h3></div><div class="jobs-history-actions"><button type="button" class="job-action" data-print-production-all>Etiquetas de toda la producción</button><span class="jobs-count" id="jobsCount">0 registros</span></div></div>
        <div id="jobHistory"></div>
      </section>
    </section>
  `;

  const form = container.querySelector('#jobForm');
  let quoteReferenceFile = null;
  let quoteReferenceUrl = '';
  const preview = container.querySelector('#jobPreview');
  const history = container.querySelector('#jobHistory');
  const stats = container.querySelector('#jobsStats');
  const materialPrice = form.elements.precioKg;
  const filamentRoot = container.querySelector('#jobFilaments');
  const materialHelp = container.querySelector('#jobMaterialHelp');
  const historyFilters = { trabajo:'', estado:'', fecha:'', filamento:'', precio:'', pagado:'', saldo:'' };
  const productSelect=form.elements.productoId;
  const variantSelect=form.elements.variantId;
  function refreshJobVariants(selected='') { const product=appState.products.find(item=>item.id===productSelect.value); const variants=getProductVariants(product); variantSelect.innerHTML='<option value="">'+(variants.length?'Selecciona variante':'Sin variante')+'</option>'+variants.map(v=>`<option value="${escapeText(v.id)}">${escapeText(v.nombre)} · ${escapeText(v.codigo)}</option>`).join(''); variantSelect.required=variants.length>0; if(selected && variants.some(v=>v.id===selected)) variantSelect.value=selected; }
  productSelect.addEventListener('change',()=>refreshJobVariants());
  form.elements.estadoTrabajo.addEventListener('change',()=>{if(form.elements.estadoTrabajo.value==='cotizacion')form.elements.estadoPedido.value='cotizacion';else if(form.elements.estadoTrabajo.value==='pendiente'&&form.elements.estadoPedido.value==='cotizacion')form.elements.estadoPedido.value='recibido';});

  function filamentRowMarkup(row = {}) {
    const options = ['<option value="manual">Costo manual / sin descuento</option>', ...inventoryState.materials
      .filter(item => item.categoria === 'Filamento' && item.unidad === 'g')
      .map(item => {
        const color = filamentColorDescription(item);
        const colorText = color.hex ? color.label + ' · ' + color.hex : color.label;
        return `<option value="${escapeText(item.id)}">${color.emoji} ${escapeText(item.nombre)} · ${escapeText(colorText)} · ${Number(item.stock).toLocaleString('es-BO')} g · Bs ${(item.costoPromedio * 1000).toFixed(2)}/kg</option>`;
      })];
    const material = inventoryState.materials.find(item => item.id === row.materialId);
    const color = /^#[0-9a-f]{6}$/i.test(String(material?.colorHex || '')) ? material.colorHex : '';
    return `<div class="filament-row" data-filament-row data-extruder="${escapeText(row.extruder || '')}" data-source="${escapeText(row.source || 'manual')}">
      <label class="job-field"><span>Material / bobina</span><select data-filament-material>${options.join('')}</select></label>
      <div class="job-field filament-color-display"><span>Color del inventario</span><div class="filament-color-value"><i data-filament-swatch style="--filament-color:${color || '#d5dbe5'}"></i><b data-filament-color-label>${escapeText(material?.nombre ? (color || 'Color no definido') : (row.color || 'Selecciona una bobina'))}</b></div><input data-filament-color type="hidden" value="${escapeText(row.color || '')}"></div>
      <label class="job-field"><span>Consumo (g)</span><input data-filament-grams type="number" min="0" step="0.01" value="${Number(row.gramos || 0) || ''}" placeholder="35"></label>
      <label class="job-field"><span>Precio aplicado (Bs/g)</span><input data-filament-price type="number" min="0" step="0.0001" value="${Number(row.precioGramo ?? material?.costoPromedio ?? (number(form.elements.precioKg?.value || 95) / 1000)).toFixed(4)}" required><small>Referencia de compra: Bs ${Number(row.costoReferenciaGramo ?? material?.costoPromedio ?? 0).toFixed(4)}/g</small><input data-filament-reference type="hidden" value="${Number(row.costoReferenciaGramo ?? material?.costoPromedio ?? 0)}"></label>
      <button type="button" class="job-action danger" data-remove-filament title="Quitar filamento">Quitar</button>
      <small>${row.extruder ? `Extrusor ${escapeText(row.extruder)} · Importado del slicer` : 'Consumo previsto / confirmado'}</small>
    </div>`;
  }

  function syncFilamentColor(row) {
    const materialId = row.querySelector('[data-filament-material]')?.value || 'manual';
    const material = materialId !== 'manual' ? getMaterialById(materialId) : null;
    const hex = /^#[0-9a-f]{6}$/i.test(String(material?.colorHex || '')) ? material.colorHex : '';
    const swatch = row.querySelector('[data-filament-swatch]');
    const label = row.querySelector('[data-filament-color-label]');
    const storedColor = row.querySelector('[data-filament-color]');
    if (swatch) swatch.style.setProperty('--filament-color', hex || '#d5dbe5');
    if (label) {
      const description = material ? filamentColorDescription(material) : null;
      label.textContent = material ? (description.hex ? description.label + ' · ' + description.hex : description.label) : (storedColor?.value || 'Sin color asignado');
    }
    if (storedColor && material) storedColor.value = hex || material.nombre;
  }

  function syncFilamentPrice(row) {
    const materialId = row.querySelector('[data-filament-material]')?.value || 'manual';
    const material = materialId !== 'manual' ? getMaterialById(materialId) : null;
    const price = row.querySelector('[data-filament-price]');
    const reference = row.querySelector('[data-filament-reference]');
    if (price) price.value = Number(material?.costoPromedio ?? (number(form.elements.precioKg?.value || 95) / 1000)).toFixed(4);
    if (reference) reference.value = Number(material?.costoPromedio || 0);
  }

  function setFilamentRows(rows = [{}]) {
    filamentRoot.innerHTML = rows.length
      ? rows.map(filamentRowMarkup).join('')
      : '<p class="job-help filament-empty">No hay filamentos agregados a este trabajo. Usa “+ Agregar filamento” para añadir uno.</p>';
    [...filamentRoot.querySelectorAll('[data-filament-row]')].forEach((row, index) => {
      row.querySelector('[data-filament-material]').value = rows[index]?.materialId || 'manual';
    });
  }

  function refreshMaterialOptions() {
    const rows = [...filamentRoot.querySelectorAll('[data-filament-row]')];
    rows.forEach(row => {
      const select = row.querySelector('[data-filament-material]');
      const selected = select.value || 'manual';
      const options = ['<option value="manual">Costo manual / sin descuento</option>', ...inventoryState.materials
        .filter(item => item.categoria === 'Filamento' && item.unidad === 'g')
        .map(item => {
          const color = filamentColorDescription(item);
          const colorText = color.hex ? color.label + ' · ' + color.hex : color.label;
          return `<option value="${escapeText(item.id)}">${color.emoji} ${escapeText(item.nombre)} · ${escapeText(colorText)} · ${Number(item.stock).toLocaleString('es-BO')} g · Bs ${(item.costoPromedio * 1000).toFixed(2)}/kg</option>`;
        })];
      select.innerHTML = options.join('');
      select.value = inventoryState.materials.some(item => item.id === selected && item.categoria === 'Filamento' && item.unidad === 'g') ? selected : 'manual';
      syncFilamentColor(row);
    });
    const linked = rows.filter(row => row.querySelector('[data-filament-material]').value !== 'manual').length;
    materialPrice.readOnly = linked > 0 && linked === rows.length;
    materialHelp.textContent = linked
      ? 'Cada filamento tiene un Bs/g editable. La referencia es el costo promedio de compra; si no lo cambias, se aplica ese valor. El precio guardado no cambia aunque compres después a otro costo.'
      : 'Define el Bs/g para cada filamento manual. Los materiales manuales no descuentan inventario.';
  }

  function values() {
    const data = readForm(form);
    return { data, calc: calculateJob(data) };
  }

  function refresh() {
    refreshMaterialOptions();
    const { data, calc } = values();
    preview.innerHTML = renderPreview(data, calc);
    const count = jobs.length;
    const revenue = jobs.filter(job => (job.data.estadoTrabajo || 'realizado') === 'realizado').reduce((sum, job) => sum + job.calc.precioVenta, 0);
    const profit = jobs.filter(job => (job.data.estadoTrabajo || 'realizado') === 'realizado').reduce((sum, job) => sum + job.calc.ganancia, 0);
    const quotes = jobs.filter(job => job.data.estadoTrabajo === 'cotizacion').length;
    const completed = jobs.filter(job => (job.data.estadoTrabajo || 'realizado') === 'realizado').length;
    stats.innerHTML = `
      <article><span>REGISTROS</span><strong>${count}</strong></article>
      <article><span>COTIZACIONES</span><strong>${quotes}</strong></article>
      <article><span>REALIZADOS</span><strong>${completed}</strong></article>
      <article><span>VENTAS REALIZADAS</span><strong>${money(revenue)}</strong></article>
      <article><span>GANANCIA PROYECTADA</span><strong>${money(profit)}</strong></article>
    `;
    history.innerHTML = renderHistory(historyFilters);
    const visibleCount = [...history.querySelectorAll('tbody tr')].filter(row => !row.querySelector('.job-history-empty')).length;
    container.querySelector('#jobsCount').textContent = visibleCount === count ? `${count} ${count === 1 ? 'registro' : 'registros'}` : `${visibleCount} de ${count} registros`;
  }

  window.addEventListener('appstate:loaded', refresh);

  function reset() {
    editingId = null;
    form.reset();
    form.elements.fecha.value = dateInput(Date.now());
    form.elements.fechaEntrega.value = '';
    form.elements.estadoPedido.value = 'cotizacion';
    productSelect.value = ''; refreshJobVariants();
    const settings = appState.settings || {};
    form.elements.precioKwh.value = String(settings.precioKwh ?? 0.70);
    form.elements.tipoImpresora.value = 'Anycubic Kobra X (FDM multicolor)';
    form.elements.precioKg.value = String(settings.precioFilamentoKg ?? 95);
    setFilamentRows([{}]);
    form.elements.watts.value = String(settings.potenciaW ?? 1450);
    form.elements.mantenimiento.value = String(settings.mantenimientoHora ?? 1.50);
    form.elements.horasTrabajo.value = String(settings.horasTrabajo ?? 0.5);
    form.elements.tarifaHora.value = String(settings.tarifaHora ?? 20);
    form.elements.fallas.value = String(settings.fallas ?? 10);
    form.elements.margen.value = String(settings.margen ?? 40);
    quoteReferenceFile = null; quoteReferenceUrl = '';
    const referencePreview = container.querySelector('#quoteReferencePreview');
    referencePreview.hidden = true; referencePreview.innerHTML = '';
    container.querySelector('#quoteReferenceFile').value = '';
    container.querySelector('#jobFormTitle').textContent = 'Nuevo trabajo o cotización';
    container.querySelector('#jobSaveButton').textContent = 'Guardar registro';
    refresh();
  }

  const referenceInput = container.querySelector('#quoteReferenceFile');
  const referenceDrop = container.querySelector('#quoteReferenceDrop');
  const referencePreview = container.querySelector('#quoteReferencePreview');
  function showReference(file, existingUrl = '') {
    if (file && !file.type.startsWith('image/')) { window.alert('Selecciona una imagen válida.'); return; }
    quoteReferenceFile = file || null;
    quoteReferenceUrl = existingUrl;
    const url = file ? URL.createObjectURL(file) : existingUrl;
    referencePreview.hidden = !url;
    referencePreview.innerHTML = url ? `<img src="${url}" alt="Vista previa de referencia"><button type="button" class="job-action danger" id="removeQuoteReference">Quitar imagen</button>` : '';
    referencePreview.querySelector('#removeQuoteReference')?.addEventListener('click', () => { quoteReferenceFile = null; quoteReferenceUrl = ''; referenceInput.value = ''; referencePreview.hidden = true; referencePreview.innerHTML = ''; });
  }
  referenceInput.addEventListener('change', () => { const file = referenceInput.files?.[0]; if (file) showReference(file); });
  referenceDrop.addEventListener('click', event => { if (event.target.closest('input')) return; referenceInput.click(); });
  form.addEventListener('paste', event => { const imageItem = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith('image/')); if (!imageItem) return; const file = imageItem.getAsFile(); if (file) { event.preventDefault(); showReference(file); } });
  form.addEventListener('input', refresh);
  filamentRoot.addEventListener('change', event => {
    if (event.target.matches('[data-filament-material]')) {
      const row = event.target.closest('[data-filament-row]');
      syncFilamentColor(row);
      syncFilamentPrice(row);
    }
    refresh();
  });
  filamentRoot.addEventListener('click', event => {
    const removeButton = event.target.closest('[data-remove-filament]');
    if (!removeButton) return;
    event.preventDefault();
    event.stopPropagation();
    const row = removeButton.closest('[data-filament-row]');
    if (!row) return;
    row.remove();
    if (!filamentRoot.querySelector('[data-filament-row]')) {
      filamentRoot.innerHTML = '<p class="job-help filament-empty">No hay filamentos agregados a este trabajo. Usa “+ Agregar filamento” para añadir uno.</p>';
    }
    refresh();
  });
  container.querySelector('#addFilamentRow').addEventListener('click', () => {
    const rows = [...filamentRoot.querySelectorAll('[data-filament-row]')].map(row => ({ materialId: row.querySelector('[data-filament-material]').value, gramos: row.querySelector('[data-filament-grams]').value, color: row.querySelector('[data-filament-color]').value, precioGramo: row.querySelector('[data-filament-price]').value }));
    rows.push({}); setFilamentRows(rows); refresh();
  });
  container.querySelector('#slicerGcodeFile').addEventListener('change', async event => {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      const parsed = parseSlicerGcode(await file.text());
      if (!parsed.length) throw new Error('No encontré gramos por filamento en los metadatos del G-code. Exporta el G-code desde la vista previa de Anycubic Slicer después de laminar.');
      const existing = [...filamentRoot.querySelectorAll('[data-filament-row]')].map(row => ({ materialId: row.querySelector('[data-filament-material]').value, gramos: row.querySelector('[data-filament-grams]').value, color: row.querySelector('[data-filament-color]').value, precioGramo: row.querySelector('[data-filament-price]').value })).filter(row => Number(row.gramos) > 0);
      setFilamentRows([...existing, ...parsed]); refresh();
      window.alert(`Se importaron ${parsed.length} extrusor(es) con consumo estimado. Asigna cada uno a su bobina del inventario antes de guardar.`);
    } catch (error) { window.alert(error.message); }
    event.target.value = '';
  });
  window.addEventListener('inventory:updated', refresh);
  form.elements.tipoImpresora.addEventListener('change', () => {
    const selected = printerOptions.find(option => option[0] === form.elements.tipoImpresora.value);
    if (selected?.[2]) form.elements.watts.value = selected[2];
    refresh();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const makeQuote = event.submitter?.dataset.action === 'quote';
    const { data } = values();
    if (makeQuote) data.estadoTrabajo = 'cotizacion';
    if (!data.nombre) return;
    const clientName=String(data.cliente||'').trim();
    if(clientName){
      let client=appState.clients.find(item=>String(item.nombre||'').trim().toLocaleLowerCase('es')===clientName.toLocaleLowerCase('es')&&item.tipo!=='Tienda');
      if(!client){
        client={id:globalThis.crypto?.randomUUID?.()??'cli_'+Date.now()+'_'+Math.random().toString(36).slice(2,8),tipo:'Cliente',nombre:clientName,telefono:'',contacto:'',direccion:'',notas:'',createdAt:Date.now(),source:'job-form'};
        appState.clients.push(client);
      }
      data.clientId=client.id;
    }
    const linkedProduct=appState.products.find(product=>product.id===data.productoId);
    const linkedVariants=getProductVariants(linkedProduct);
    if(linkedVariants.length&&!data.variantId){window.alert('Selecciona la variante del producto para vincular correctamente el trabajo.');return;}
    if(data.variantId&&!linkedVariants.some(variant=>variant.id===data.variantId)){window.alert('La variante seleccionada no corresponde al producto.');return;}
    if (editingId) {
      const sold = appState.sales.filter(sale => sale.jobId === editingId).reduce((sum, sale) => sum + Number(sale.cantidad || 1), 0);
      if (data.piezasVendibles < sold) {
        window.alert(`No puedes reducir las piezas vendibles a ${data.piezasVendibles}: ya existen ${sold} piezas vendidas para este trabajo.`);
        return;
      }
    }
    const jobId = editingId || (globalThis.crypto?.randomUUID?.() ?? `job_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    const previousJob = editingId ? jobs.find(job => job.id === editingId) : null;
    // No alterar cotizaciones antiguas al editarlas: la reserva aplica a los trabajos nuevos.
    if (previousJob) { data.reservaFilamentoPct = Number(previousJob.data.reservaFilamentoPct) || 0; data.pagos = Array.isArray(previousJob.data.pagos) ? previousJob.data.pagos : []; } else data.pagos = [];
    const paidTotal = data.pagos.reduce((sum,payment)=>sum+Number(payment.monto||0),0);
    const projectedTotal = calculateJob(data).precioVenta;
    if(paidTotal>projectedTotal+0.01){window.alert('El nuevo precio del trabajo no puede ser inferior a los pagos que ya recibiste ('+money(paidTotal)+').');return;}
    if(previousJob && appState.sales.some(sale=>sale.jobId===jobId) && (previousJob.data.productoId!==data.productoId || previousJob.data.variantId!==data.variantId)){window.alert('No puedes cambiar el producto o variante de un trabajo que ya tiene ventas vinculadas. Edita o reasigna primero esas ventas para conservar la trazabilidad.');return;}
    data.imagenReferencia = quoteReferenceFile ? await uploadProductImage(quoteReferenceFile, 'cotizacion-' + jobId) : (quoteReferenceUrl || previousJob?.data?.imagenReferencia || '');
    data.codigoCatalogo = previousJob?.data?.codigoCatalogo || ('TR-' + String(jobId).replace(/[^a-z0-9]/gi, '').slice(-8).toUpperCase());
    try {
      if (data.estadoTrabajo === 'realizado') {
        applyJobMaterials(jobId, data);
      } else {
        removeJobMaterial(jobId);
      }
      const calc = calculateJob(data);
      if (editingId) {
        const index = jobs.findIndex(job => job.id === editingId);
        if (index !== -1) jobs[index] = { ...jobs[index], data, calc, updatedAt: Date.now() };
      } else {
        jobs.push({ id: jobId, createdAt: Date.now(), data, calc });
      }
      saveAppState();
      window.dispatchEvent(new Event('inventory:updated'));
      const savedJob = { id: jobId, data: { ...data }, calc };
      reset();
      if (makeQuote) openQuote(savedJob);
    } catch (error) {
      window.alert(error.message);
    }
  });

  container.querySelector('#jobResetButton').addEventListener('click', reset);

  container.querySelector('#backfillCompletedJobs').addEventListener('click', () => {
    const eligible = jobs.filter(job => (job.data.estadoTrabajo || 'realizado') === 'realizado' &&
      !inventoryState.jobMovements.some(movement => movement.jobId === job.id));
    if (!eligible.length) {
      window.alert('No hay trabajos realizados pendientes de descontar. Los trabajos que ya tienen movimientos de inventario se consideran procesados.');
      return;
    }
    const preview = eligible.map(job => {
      const rows = Array.isArray(job.data.materiales) && job.data.materiales.length
        ? job.data.materiales : [{ materialId: job.data.materialId || 'manual', gramos: job.data.gramos }];
      return { name: job.data.nombre || 'Trabajo sin nombre', grams: rows.filter(row => row.materialId !== 'manual').reduce((sum,row) => sum + Number(row.gramos || 0),0) };
    }).filter(row => row.grams > 0);
    const total = preview.reduce((sum,row) => sum + row.grams,0);
    const detail = preview.slice(0,12).map(row => '• '+row.name+': '+row.grams.toFixed(1)+' g').join('\n');
    const more = preview.length > 12 ? '\n… y '+(preview.length-12)+' trabajos más.' : '';
    if (!window.confirm('Se descontarán los consumos de '+preview.length+' trabajos realizados sin movimientos previos.\nTotal estimado: '+total.toFixed(1)+' g.\n\n'+detail+more+'\n\nNo se tocarán trabajos que ya tengan movimientos. Si el stock no alcanza, no se aplicará ningún descuento. ¿Continuar?')) return;
    try {
      const result = applyHistoricalCompletedJobMaterials(jobs);
      saveAppState();
      window.dispatchEvent(new Event('inventory:updated'));
      refresh();
      window.alert('Regularización completada: '+result.jobsProcessed+' trabajos y '+result.movements.length+' movimientos. El descuento quedó registrado y no se repetirá al volver a ejecutar esta acción.');
    } catch (error) {
      window.alert(error.message);
    }
  });

  history.addEventListener('input', event => {
    const field = event.target.closest('[data-history-filter]');
    if (!field) return;
    historyFilters[field.dataset.historyFilter] = field.value;
    const key = field.dataset.historyFilter;
    const selectionStart = field.type === 'search' ? field.selectionStart : null;
    history.innerHTML = renderHistory(historyFilters);
    const replacementField = history.querySelector('[data-history-filter="' + key + '"]');
    replacementField?.focus();
    if (replacementField && typeof selectionStart === 'number') replacementField.setSelectionRange(selectionStart, selectionStart);
    const visibleCount = [...history.querySelectorAll('tbody tr')].filter(row => !row.querySelector('.job-history-empty')).length;
    container.querySelector('#jobsCount').textContent = `${visibleCount} de ${jobs.length} registros`;
  });
  history.addEventListener('change', event => {
    const field = event.target.closest('[data-history-filter]');
    if (!field) return;
    historyFilters[field.dataset.historyFilter] = field.value;
    history.innerHTML = renderHistory(historyFilters);
    const visibleCount = [...history.querySelectorAll('tbody tr')].filter(row => !row.querySelector('.job-history-empty')).length;
    container.querySelector('#jobsCount').textContent = `${visibleCount} de ${jobs.length} registros`;
  });
  history.addEventListener('click', event => {
    if (event.target.closest('[data-clear-history-filters]')) {
      Object.keys(historyFilters).forEach(key => historyFilters[key] = '');
      refresh();
      return;
    }
    const quoteButton = event.target.closest('[data-quote]');
    const addProductionButton = event.target.closest('[data-add-production]');
    const productionLabel = event.target.closest('[data-production-label]');
    const printAllLabels = event.target.closest('[data-print-production-all]');
    const editButton = event.target.closest('[data-edit]');
    const duplicateButton = event.target.closest('[data-duplicate]');
    const markRealized = event.target.closest('[data-mark-realized]');
    const deleteButton = event.target.closest('[data-delete]');
    const paymentButton = event.target.closest('[data-job-payment]');
    if (paymentButton) {
      const job=jobs.find(item=>item.id===paymentButton.dataset.jobPayment);
      if(!job)return;
      const paid=(job.data.pagos||[]).reduce((sum,p)=>sum+Number(p.monto||0),0);
      const balance=Math.max(0,Number(job.calc?.precioVenta||0)-paid);
      if(balance<=0){window.alert('Este pedido no tiene saldo pendiente.');return;}
      const amountText=window.prompt('Saldo pendiente: '+money(balance)+'\\nMonto recibido (Bs):',balance.toFixed(2));
      if(amountText===null)return;
      const amount=number(amountText);
      if(!Number.isFinite(amount)||amount<=0||amount>balance){window.alert('Ingresa un monto mayor que cero y no superior al saldo pendiente.');return;}
      const method=window.prompt('Método de pago (Efectivo, QR, Transferencia u Otro):','QR');
      if(method===null)return;
      const payment={id:globalThis.crypto?.randomUUID?.()||'pago_'+Date.now(),monto:amount,fecha:Date.now(),metodoPago:method.trim()||'No especificado',createdAt:Date.now()};
      if(!Array.isArray(job.data.pagos))job.data.pagos=[];
      job.data.pagos.push(payment);
      job.updatedAt=Date.now();
      paymentButton.disabled=true;
      saveAppState().then(ok=>{if(!ok)throw new Error('Firestore no confirmó el pago.');refresh();}).catch(error=>{
        job.data.pagos=job.data.pagos.filter(item=>item.id!==payment.id);
        paymentButton.disabled=false;
        window.alert('No se pudo guardar el pago: '+error.message);
      });
      return;
    }
    if (addProductionButton) {
      window.dispatchEvent(new CustomEvent('plastiqueria:add-production-request',{detail:{jobId:addProductionButton.dataset.addProduction}}));
      return;
    }
    if (productionLabel) {
      const job = jobs.find(item => item.id === productionLabel.dataset.productionLabel);
      if (job) printProductionLabels([job]);
    }
    if (printAllLabels) printProductionLabels(jobs.filter(job => (job.data.estadoTrabajo || 'realizado') === 'realizado'));
    if (quoteButton) {
      const job = jobs.find(item => item.id === quoteButton.dataset.quote);
      if (job) openQuote(job);
    }
    if (markRealized) {
      const job = jobs.find(item => item.id === markRealized.dataset.markRealized);
      if (!job || job.data.estadoTrabajo === 'realizado') return;
      if (!window.confirm(`¿Confirmas que el trabajo "${job.data.nombre}" fue realizado? Se descontará el filamento registrado del inventario.`)) return;
      try {
        applyJobMaterials(job.id, job.data);
        job.data.estadoTrabajo = 'realizado';
        if(job.data.estadoPedido!=='entregado')job.data.estadoPedido='listo_entrega';
        job.updatedAt = Date.now();
        saveAppState();
        window.dispatchEvent(new Event('inventory:updated'));
        refresh();
      } catch (error) { window.alert(error.message); }
    }
    if (duplicateButton) {
      const source = jobs.find(item => item.id === duplicateButton.dataset.duplicate);
      if (!source || (source.data.estadoTrabajo || 'realizado') !== 'realizado') return;
      // La copia es una cotización independiente: nunca reutiliza el ID ni modifica el trabajo original.
      editingId = null;
      form.reset();
      showReference(null, source.data.imagenReferencia || '');
      Object.entries(source.data || {}).forEach(([key, value]) => {
        if (key === 'materiales' || key === 'clientId' || !form.elements[key]) return;
        form.elements[key].value = key === 'fecha' ? dateInput(Date.now()) : value ?? '';
      });
      form.elements.nombre.value = String(source.data.nombre || '') + ' (copia)';
      form.elements.estadoTrabajo.value = 'cotizacion';
      const sourceMaterials = Array.isArray(source.data.materiales) && source.data.materiales.length
        ? source.data.materiales.map(item => ({ ...item, precioGramo: item.precioGramo ?? (Number(source.data.precioKg || 0) / 1000) }))
        : [{ materialId: source.data.materialId || 'manual', gramos: source.data.gramos || 0, color: source.data.materialNombre || '', precioGramo: Number(source.data.precioKg || 0) / 1000 }];
      setFilamentRows(sourceMaterials);
      container.querySelector('#jobFormTitle').textContent = 'Nueva cotización basada en trabajo realizado';
      container.querySelector('#jobSaveButton').textContent = 'Guardar nueva cotización';
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
      form.elements.nombre.focus();
      refresh();
      return;
    }
    if (editButton) {
      const job = jobs.find(item => item.id === editButton.dataset.edit);
      if (!job) return;
      editingId = job.id;
      showReference(null, job.data.imagenReferencia || '');
      Object.entries(job.data).forEach(([key, value]) => {
        if (form.elements[key]) {
          if (key === 'materiales') return;
          form.elements[key].value = key === 'fecha' ? dateInput(value) : value;
        }
      });
      productSelect.value=job.data.productoId||''; refreshJobVariants(job.data.variantId||'');
      if(job.data.fechaEntrega)form.elements.fechaEntrega.value=dateInput(job.data.fechaEntrega);
      form.elements.estadoPedido.value=job.data.estadoPedido||'recibido';
      setFilamentRows(Array.isArray(job.data.materiales) && job.data.materiales.length
        ? job.data.materiales.map(item => ({ ...item, precioGramo: item.precioGramo ?? (Number(job.data.precioKg || 0) / 1000) }))
        : [{ materialId: job.data.materialId || 'manual', gramos: job.data.gramos, color: '', precioGramo: Number(job.data.precioKg || 0) / 1000 }]);
      container.querySelector('#jobFormTitle').textContent = 'Editar trabajo';
      container.querySelector('#jobSaveButton').textContent = 'Guardar cambios';
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
      refresh();
    }
    if (deleteButton) {
      const job = jobs.find(item => item.id === deleteButton.dataset.delete);
      if (!job) return;
      if (appState.sales.some(sale => sale.jobId === job.id)) {
        window.alert('No se puede eliminar este trabajo porque tiene ventas registradas. Elimina o reasigna primero esas ventas para conservar el historial.');
        return;
      }
      if (!window.confirm(`¿Eliminar el trabajo "${job.data.nombre}"? Esta acción no se puede deshacer.`)) return;
      removeJobMaterial(job.id);
      jobs.splice(jobs.findIndex(item => item.id === job.id), 1);
      saveAppState();
      window.dispatchEvent(new Event('inventory:updated'));
      if (editingId === job.id) reset();
      else refresh();
    }
  });

  reset();
}

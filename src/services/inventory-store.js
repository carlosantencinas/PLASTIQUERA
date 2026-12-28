import {
  UNIT_INFO,
  normalizePurchaseQuantity,
  weightedAverageEntry,
} from '../calculations/inventory.js';

export const inventoryState = {
  materials: [],
  purchases: [],
  jobMovements: [],
  stockAdjustments: [],
};

const makeId = prefix =>
  globalThis.crypto?.randomUUID?.() ?? `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

export function loadInventorySnapshot(snapshot = {}) {
  inventoryState.materials = Array.isArray(snapshot.materials) ? structuredClone(snapshot.materials) : [];
  inventoryState.purchases = Array.isArray(snapshot.purchases) ? structuredClone(snapshot.purchases) : [];
  inventoryState.jobMovements = Array.isArray(snapshot.jobMovements) ? structuredClone(snapshot.jobMovements) : [];
  inventoryState.stockAdjustments = Array.isArray(snapshot.stockAdjustments) ? structuredClone(snapshot.stockAdjustments) : [];
}

export function getMaterialById(id) {
  return inventoryState.materials.find(item => item.id === id) || null;
}

export function recordPurchase(data) {
  const category = String(data.category || '').trim();
  const name = String(data.name || '').trim();
  const quantity = Number(data.quantity);
  const unit = data.unit;
  const totalPrice = Number(data.totalPrice);
  const purchaseColorHex = category === 'Filamento' && /^#[0-9a-f]{6}$/i.test(String(data.colorHex || ''))
    ? String(data.colorHex).toLowerCase()
    : '';

  if (!category || !name) throw new Error('Completa la categoría y el nombre.');
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('La cantidad debe ser mayor que cero.');
  if (!Number.isFinite(totalPrice) || totalPrice <= 0) throw new Error('El precio total debe ser mayor que cero.');
  if (!UNIT_INFO[unit]) throw new Error('Selecciona una unidad válida.');

  const purchase = {
    id: makeId('compra'),
    categoria: category,
    nombre: name,
    cantidad: quantity,
    unidad: unit,
    ...(purchaseColorHex ? { colorHex: purchaseColorHex } : {}),
    precioTotal: totalPrice,
    proveedor: String(data.supplier || '').trim(),
    compradoPor: String(data.purchasedBy || '').trim(),
    notas: String(data.notes || '').trim(),
    fecha: Number(data.date) || Date.now(),
    createdAt: Date.now(),
  };

  inventoryState.purchases.push(purchase);

  if (category !== 'Equipo') {
    const baseUnit = UNIT_INFO[unit].base;
    const colorHex = purchaseColorHex;
    let material = inventoryState.materials.find(item => {
      const sameBaseMaterial = item.categoria === category &&
        item.unidad === baseUnit &&
        String(item.nombre || '').trim().toLowerCase() === name.toLowerCase();
      if (!sameBaseMaterial) return false;
      if (category !== 'Filamento') return true;
      // El color forma parte de la identidad del filamento. Los registros históricos
      // sin color se mantienen separados y no se reasignan automáticamente.
      const existingColor = /^#[0-9a-f]{6}$/i.test(String(item.colorHex || ''))
        ? String(item.colorHex).toLowerCase()
        : '';
      return existingColor === colorHex;
    });

    if (!material) {
      material = {
        id: makeId('mat'),
        nombre: name,
        categoria: category,
        unidad: baseUnit,
        stock: 0,
        costoPromedio: 0,
        ...(colorHex ? { colorHex } : {}),
      };
      inventoryState.materials.push(material);
    }

    purchase.materialId = material.id;
    const quantityBase = normalizePurchaseQuantity(quantity, unit);
    const updated = weightedAverageEntry(material, quantityBase, totalPrice);
    Object.assign(material, updated);
    if (category === 'Filamento') {
      const samePurchaseMaterial = entry =>
        entry.id !== purchase.id &&
        entry.categoria === 'Filamento' &&
        String(entry.nombre || '').trim().toLowerCase() === name.toLowerCase() &&
        (/^#[0-9a-f]{6}$/i.test(String(entry.colorHex || '')) ? String(entry.colorHex).toLowerCase() : '') === colorHex;
      const historicalPurchased = inventoryState.purchases
        .filter(samePurchaseMaterial)
        .reduce((sum, entry) => {
          try { return sum + normalizePurchaseQuantity(entry.cantidad, entry.unidad); }
          catch { return sum; }
        }, 0);
      const previousPurchased = Number.isFinite(Number(material.totalCompradoGramos)) &&
        material.totalCompradoGramos !== undefined
        ? Number(material.totalCompradoGramos)
        : historicalPurchased;
      material.totalCompradoGramos = previousPurchased + quantityBase;
    }
  }

  return purchase;
}

/** El historial se elimina sin revertir la entrada de stock, por compatibilidad con 3DBoys. */
export function updatePurchaseColor(id, colorHex, materialId = '') {
  const purchase = inventoryState.purchases.find(item => item.id === id);
  if (!purchase) throw new Error('No se encontró la compra.');
  if (purchase.categoria !== 'Filamento') throw new Error('Solo se puede asignar color a compras de filamento.');
  const color = String(colorHex || '').trim().toLowerCase();
  if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Introduce un color hexadecimal válido, por ejemplo #fafafa.');
  if (color) purchase.colorHex = color;
  else delete purchase.colorHex;
  if (materialId) {
    const material = getMaterialById(materialId);
    if (!material || material.categoria !== 'Filamento' || String(material.nombre||'').trim().toLowerCase() !== String(purchase.nombre||'').trim().toLowerCase()) throw new Error('El material seleccionado no corresponde a esta compra.');
    purchase.materialId = material.id;
    if (color && /^#[0-9a-f]{6}$/i.test(String(material.colorHex||'')) && String(material.colorHex).toLowerCase() !== color) throw new Error('El color de la compra no coincide con el color del material seleccionado.');
    if (color && !/^#[0-9a-f]{6}$/i.test(String(material.colorHex||''))) material.colorHex = color;
  } else {
    delete purchase.materialId;
  }
  return purchase;
}

export function deletePurchase(id) {
  inventoryState.purchases = inventoryState.purchases.filter(item => item.id !== id);
}

export function recordStockAdjustment(id, data = {}) {
  const material = getMaterialById(id);
  if (!material) throw new Error('No se encontró el material.');
  if (material.categoria !== 'Filamento' || material.unidad !== 'g') throw new Error('El ajuste especializado solo admite filamentos expresados en gramos.');
  const delta = Number(data.delta);
  const reason = String(data.reason || '').trim();
  if (!Number.isFinite(delta) || Math.abs(delta) < 1e-9) throw new Error('El ajuste debe ser distinto de cero.');
  if (!reason) throw new Error('Indica el motivo del ajuste.');
  const before = Number(material.stock || 0);
  const after = before + delta;
  if (after < -1e-9) throw new Error('El ajuste no puede dejar el stock por debajo de cero.');
  const adjustment = {
    id: makeId('ajuste-filamento'),
    materialId: material.id,
    materialNombre: material.nombre,
    materialColor: material.colorHex || '',
    delta,
    stockAntes: before,
    stockDespues: Math.max(0, after),
    motivo: reason,
    fecha: Number(data.date) || Date.now(),
    tipo: delta > 0 ? 'entrada-ajuste' : 'salida-ajuste',
  };
  material.stock = Math.max(0, after);
  inventoryState.stockAdjustments.push(adjustment);
  return adjustment;
}

export function setMaterialStock(id, stock) {
  const material = getMaterialById(id);
  if (!material) throw new Error('No se encontró el material.');
  const value = Number(stock);
  if (!Number.isFinite(value) || value < 0) throw new Error('El stock debe ser un número igual o mayor que cero.');
  material.stock = value;
  return material;
}

export function deleteMaterial(id) {
  if (inventoryState.jobMovements.some(movement => movement.materialId === id)) {
    throw new Error('No se puede eliminar un material que está asociado a trabajos. Revisa primero los movimientos.');
  }
  inventoryState.materials = inventoryState.materials.filter(item => item.id !== id);
}

/**
 * Aplica el consumo de material de un trabajo de forma idempotente.
 * Al editar, primero revierte el movimiento anterior y luego registra el nuevo.
 * Si el nuevo consumo no es válido, restaura el movimiento previo.
 */
export function applyJobMaterials(jobId, jobData) {
  const previous = inventoryState.jobMovements.filter(item => item.jobId === jobId);
  const restorePrevious = () => {
    for (const movement of previous) {
      const material = getMaterialById(movement.materialId);
      if (material) material.stock += Number(movement.grams || 0);
    }
  };
  restorePrevious();
  inventoryState.jobMovements = inventoryState.jobMovements.filter(item => item.jobId !== jobId);
  try {
    const rows = Array.isArray(jobData.materiales) && jobData.materiales.length
      ? jobData.materiales
      : [{ materialId: jobData.materialId || 'manual', gramos: jobData.gramos, color: '' }];
    const requested = rows.map(row => ({
      materialId: String(row.materialId || 'manual'),
      grams: Number(row.gramos ?? row.grams ?? 0),
      color: String(row.color || '').trim(),
      extruder: row.extruder || null,
      source: row.source || jobData.fuenteConsumo || 'manual',
    })).filter(row => row.grams > 0 && row.materialId !== 'manual');
    for (const row of requested) {
      if (!Number.isFinite(row.grams) || row.grams <= 0) throw new Error('Cada consumo debe tener gramos mayores que cero.');
      const material = getMaterialById(row.materialId);
      if (!material) throw new Error('Uno de los filamentos seleccionados ya no existe en el inventario.');
      if (material.unidad !== 'g') throw new Error(`El material ${material.nombre} no está expresado en gramos.`);
    }
    const totals = new Map();
    for (const row of requested) totals.set(row.materialId, (totals.get(row.materialId) || 0) + row.grams);
    for (const [materialId, grams] of totals) {
      const material = getMaterialById(materialId);
      if (grams > material.stock + 1e-9) throw new Error(`Stock insuficiente de ${material.nombre}. Disponible: ${material.stock.toFixed(2)} g; solicitado: ${grams.toFixed(2)} g.`);
    }
    const movements = requested.map(row => {
      const material = getMaterialById(row.materialId);
      material.stock = Math.max(0, material.stock - row.grams);
      const movement = {
        id: makeId('consumo'), jobId, jobNombre: String(jobData.nombre || ''),
        materialId: material.id, materialNombre: material.nombre, materialColor: row.color,
        extruder: row.extruder, source: row.source, grams: row.grams,
        costoUnitario: material.costoPromedio, costoTotal: row.grams * material.costoPromedio,
        fecha: Date.now(),
      };
      inventoryState.jobMovements.push(movement);
      return movement;
    });
    return movements.length ? movements : null;
  } catch (error) {
    for (const movement of previous) {
      const material = getMaterialById(movement.materialId);
      if (material) material.stock = Math.max(0, material.stock - Number(movement.grams || 0));
    }
    inventoryState.jobMovements.push(...previous);
    throw error;
  }
}

/**
 * Regulariza consumos de trabajos históricos realizados que todavía no tienen
 * movimientos de inventario. Valida todos los stocks antes de descontar nada.
 * Es idempotente: cualquier trabajo con movimientos existentes se omite.
 */
export function applyHistoricalCompletedJobMaterials(jobs = []) {
  const candidates = (Array.isArray(jobs) ? jobs : []).filter(job =>
    job?.id && (job.data?.estadoTrabajo || 'realizado') === 'realizado' &&
    !inventoryState.jobMovements.some(movement => movement.jobId === job.id)
  );
  const prepared = [];
  const totals = new Map();
  for (const job of candidates) {
    const rows = Array.isArray(job.data?.materiales) && job.data.materiales.length
      ? job.data.materiales
      : [{ materialId: job.data?.materialId || 'manual', gramos: job.data?.gramos }];
    const requested = rows.map(row => ({
      materialId: String(row.materialId || 'manual'),
      grams: Number(row.gramos ?? row.grams ?? 0),
      color: String(row.color || '').trim(),
      extruder: row.extruder || null,
      source: 'historical-completed-job-backfill',
    })).filter(row => row.grams > 0 && row.materialId !== 'manual');
    if (!requested.length) continue;
    let valid = true;
    for (const row of requested) {
      const material = getMaterialById(row.materialId);
      if (!Number.isFinite(row.grams) || !material || material.unidad !== 'g') { valid = false; break; }
    }
    if (!valid) continue;
    prepared.push({ job, requested });
    for (const row of requested) totals.set(row.materialId, (totals.get(row.materialId) || 0) + row.grams);
  }
  for (const [materialId, grams] of totals) {
    const material = getMaterialById(materialId);
    if (grams > Number(material.stock || 0) + 1e-9) {
      throw new Error(`Stock insuficiente de ${material.nombre}. Disponible: ${Number(material.stock || 0).toFixed(2)} g; requerido para regularizar: ${grams.toFixed(2)} g. No se modificó ningún stock.`);
    }
  }
  const movements = [];
  for (const { job, requested } of prepared) {
    for (const row of requested) {
      const material = getMaterialById(row.materialId);
      material.stock = Math.max(0, Number(material.stock || 0) - row.grams);
      const movement = {
        id: makeId('consumo-historico'), jobId: job.id, jobNombre: String(job.data.nombre || ''),
        materialId: material.id, materialNombre: material.nombre, materialColor: row.color,
        extruder: row.extruder, source: row.source, movementType: 'historical-completed-job-consumption',
        grams: row.grams, costoUnitario: Number(material.costoPromedio || 0),
        costoTotal: row.grams * Number(material.costoPromedio || 0), fecha: Date.now(),
      };
      inventoryState.jobMovements.push(movement);
      movements.push(movement);
    }
  }
  return { jobsProcessed: prepared.length, movements, gramsByMaterial: Object.fromEntries(totals) };
}

/** Compatibilidad con trabajos históricos que utilizaban un solo filamento. */
export function applyJobMaterial(jobId, jobData) {
  const movements = applyJobMaterials(jobId, jobData);
  return movements?.[0] || null;
}

/** Devuelve al stock el consumo de un trabajo antes de eliminarlo. */
export function removeJobMaterial(jobId) {
  const movements = inventoryState.jobMovements.filter(item => item.jobId === jobId);
  if (!movements.length) return false;
  for (const movement of movements) {
    const material = getMaterialById(movement.materialId);
    if (material) material.stock += Number(movement.grams || 0);
  }
  inventoryState.jobMovements = inventoryState.jobMovements.filter(item => item.jobId !== jobId);
  return true;
}

export function getInventorySummary(now = new Date()) {
  const monthPurchases = inventoryState.purchases
    .filter(item => {
      const date = new Date(item.fecha);
      return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
    })
    .reduce((sum, item) => sum + item.precioTotal, 0);

  return {
    totalSpent: inventoryState.purchases.reduce((sum, item) => sum + item.precioTotal, 0),
    monthSpent: monthPurchases,
    stockValue: inventoryState.materials.reduce((sum, item) => sum + item.stock * item.costoPromedio, 0),
    equipmentSpent: inventoryState.purchases
      .filter(item => item.categoria === 'Equipo')
      .reduce((sum, item) => sum + item.precioTotal, 0),
    jobConsumption: inventoryState.jobMovements.reduce((sum, item) => sum + item.costoTotal, 0),
  };
}


/**
 * Registra el consumo adicional de un lote sin tocar los movimientos del trabajo
 * original. La clave del lote hace que los reintentos sean idempotentes.
 */
export function applyProductionBatchMaterials(job, batch) {
  if (!job?.id || !batch?.id || batch.jobId !== job.id) throw new Error('El lote no corresponde a un trabajo válido.');
  if (batch.status !== 'active') throw new Error('Solo se puede consumir material para un lote activo.');
  const existing = inventoryState.jobMovements.filter(item => item.productionBatchId === batch.id);
  if (existing.length) {
    const expected = Array.isArray(batch.materialConsumptions) ? batch.materialConsumptions : [];
    const actual = new Map();
    for (const movement of existing) {
      if (movement.movementType !== 'production-batch-consumption') throw new Error('El lote tiene movimientos incompatibles; requiere revisión.');
      actual.set(movement.materialId, (actual.get(movement.materialId) || 0) + Number(movement.grams || 0));
    }
    const requested = new Map();
    for (const row of expected) requested.set(row.materialId, (requested.get(row.materialId) || 0) + Number(row.grams || 0));
    if (actual.size !== requested.size || [...requested].some(([id, grams]) => Math.abs((actual.get(id) || 0) - grams) > 1e-9)) {
      throw new Error('El lote ya tiene movimientos distintos a su consumo registrado.');
    }
    return existing;
  }

  const rows = Array.isArray(batch.materialConsumptions) ? batch.materialConsumptions : [];
  const totals = new Map();
  for (const row of rows) {
    const materialId = String(row?.materialId || '').trim();
    const grams = Number(row?.grams);
    if (!materialId || !Number.isFinite(grams) || grams <= 0) throw new Error('Cada consumo del lote requiere material y gramos mayores que cero.');
    totals.set(materialId, (totals.get(materialId) || 0) + grams);
  }
  for (const [materialId, grams] of totals) {
    const material = getMaterialById(materialId);
    if (!material) throw new Error('No se encontró uno de los materiales del lote.');
    if (material.unidad !== 'g') throw new Error(`El material ${material.nombre} no está expresado en gramos.`);
    if (grams > Number(material.stock || 0) + 1e-9) throw new Error(`Stock insuficiente de ${material.nombre}. Disponible: ${Number(material.stock || 0).toFixed(2)} g; solicitado: ${grams.toFixed(2)} g.`);
  }

  const movements = [];
  for (const [materialId, grams] of totals) {
    const material = getMaterialById(materialId);
    material.stock = Math.max(0, Number(material.stock || 0) - grams);
    const movement = {
      id: makeId('lote-consumo'), jobId: job.id, jobNombre: String(job.data?.nombre || ''),
      productionBatchId: batch.id, movementType: 'production-batch-consumption',
      materialId, materialNombre: material.nombre, materialColor: '',
      source: 'production-batch', grams, costoUnitario: Number(material.costoPromedio || 0),
      costoTotal: grams * Number(material.costoPromedio || 0), fecha: Number(batch.date) || Date.now(),
    };
    inventoryState.jobMovements.push(movement);
    movements.push(movement);
  }
  return movements;
}

/**
 * Revierte solo el consumo del lote indicado mediante movimientos compensatorios.
 * No elimina movimientos y no cambia el estado/cantidad vendible del lote: el
 * llamador debe comprobar antes que las unidades adicionales no estén comprometidas.
 */
export function reverseProductionBatchMaterials(batch, reversalId) {
  if (!batch?.id) throw new Error('Selecciona un lote válido.');
  const id = String(reversalId || '').trim();
  if (!id) throw new Error('La reversión requiere un identificador.');
  const original = inventoryState.jobMovements.filter(item =>
    item.productionBatchId === batch.id && item.movementType === 'production-batch-consumption'
  );
  if (!original.length && (batch.materialConsumptions || []).length) throw new Error('No se encontraron los consumos originales del lote.');
  if (inventoryState.jobMovements.some(item => item.productionBatchReversalId === id)) {
    throw new Error('El identificador de reversión ya fue utilizado.');
  }
  const alreadyReversed = inventoryState.jobMovements.some(item =>
    item.productionBatchReversalOf === batch.id
  );
  if (alreadyReversed) throw new Error('El consumo de este lote ya fue revertido.');
  const restored = [];
  for (const movement of original) {
    const material = getMaterialById(movement.materialId);
    if (!material) throw new Error('No se encontró un material necesario para revertir el lote.');
    if (!Number.isFinite(Number(movement.grams)) || Number(movement.grams) <= 0) throw new Error('El movimiento original del lote no es válido.');
  }
  for (const movement of original) {
    const material = getMaterialById(movement.materialId);
    const grams = Number(movement.grams);
    material.stock = Number(material.stock || 0) + grams;
    const compensation = {
      id: makeId('lote-reversion'), jobId: movement.jobId, jobNombre: movement.jobNombre,
      productionBatchId: batch.id, productionBatchReversalId: id,
      productionBatchReversalOf: batch.id, movementType: 'production-batch-consumption-reversal',
      materialId: material.id, materialNombre: material.nombre, materialColor: movement.materialColor || '',
      source: 'production-batch-reversal', grams: -grams,
      costoUnitario: Number(movement.costoUnitario || 0), costoTotal: -Number(movement.costoTotal || 0),
      fecha: Date.now(),
    };
    inventoryState.jobMovements.push(compensation);
    restored.push(compensation);
  }
  return restored;
}

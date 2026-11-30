const COLOR_CODE_MAP = [
  [/\bNEGRO\b/i,'NEG'],[/\bBLANCO\b/i,'BLA'],[/\bROJO\b/i,'ROJ'],[/\bAZUL\b/i,'AZU'],
  [/\bVERDE\b/i,'VER'],[/\bAMARILLO\b/i,'AMA'],[/\bNARANJA\b/i,'NAR'],[/\bMORADO\b/i,'MOR'],
  [/\bVIOLETA\b/i,'VIO'],[/\bROSA\b/i,'ROS'],[/\bGRIS\b/i,'GRI'],[/\bPLATA\b/i,'PLT'],
  [/\bDORADO\b/i,'DOR'],[/\bMARRON\b|\bCAF[EÉ]\b/i,'CAF'],[/\bTRANSPARENTE\b|\bCLEAR\b/i,'TRA'],
];

export function filamentColorCode(material) {
  const name = String(material?.nombre || '');
  const match = COLOR_CODE_MAP.find(([pattern]) => pattern.test(name));
  if (match) return match[1];
  const hex = String(material?.colorHex || '').match(/^#?([0-9a-f]{6})$/i)?.[1];
  return hex ? 'HEX' + hex.toUpperCase() : 'SIN';
}

export function getMostUsedFilament(materials = [], movements = []) {
  const filaments = materials.filter(item => item.categoria === 'Filamento');
  if (!filaments.length) return null;
  const consumed = new Map();
  movements.forEach(movement => {
    const material = filaments.find(item => item.id === movement.materialId);
    if (!material) return;
    consumed.set(material.id, (consumed.get(material.id) || 0) + Math.max(0, Number(movement.grams || 0)));
  });
  const ranked = [...filaments].sort((a, b) =>
    (consumed.get(b.id) || 0) - (consumed.get(a.id) || 0) ||
    String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es')
  );
  return (consumed.get(ranked[0]?.id) || 0) > 0 ? ranked[0] : null;
}

export function buildProductCode(type, colorCode = 'SIN', products = []) {
  const prefix = String(type || 'ACC').trim().toUpperCase();
  const color = String(colorCode || 'SIN').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '') || 'SIN';
  const pattern = new RegExp('^AM3D-' + prefix + '-' + color + '-(\\d+)$', 'i');
  const max = products.reduce((highest, product) => {
    const match = String(product.codigo || '').match(pattern);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  let sequence = max + 1;
  let code = '';
  do {
    code = 'AM3D-' + prefix + '-' + color + '-' + String(sequence++).padStart(4, '0');
  } while (products.some(product =>
    String(product.codigo || '').trim().toUpperCase() === code ||
    (Array.isArray(product.variantes) && product.variantes.some(variant => String(variant.codigo || '').trim().toUpperCase() === code))
  ));
  return code;
}

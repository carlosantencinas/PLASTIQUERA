import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProductCode, filamentColorCode, getMostUsedFilament } from '../src/calculations/product-codes.js';

test('suggests the filament with the greatest recorded gram consumption', () => {
  const materials = [
    { id: 'red', categoria: 'Filamento', nombre: 'PLA Rojo', colorHex: '#ff0000' },
    { id: 'black', categoria: 'Filamento', nombre: 'PLA Negro', colorHex: '#111111' },
  ];
  const movements = [
    { materialId: 'red', grams: 120 },
    { materialId: 'black', grams: 350 },
    { materialId: 'black', grams: 25 },
  ];
  assert.equal(getMostUsedFilament(materials, movements).id, 'black');
});

test('uses a readable short color code from the filament name', () => {
  assert.equal(filamentColorCode({ nombre: 'PLA Negro 1.75 mm', colorHex: '#111111' }), 'NEG');
  assert.equal(filamentColorCode({ nombre: 'PETG especial', colorHex: '#12abef' }), 'HEX12ABEF');
  assert.equal(filamentColorCode(null), 'SIN');
});

test('generates hyphen-separated product codes with independent sequences by color', () => {
  const products = [
    { codigo: 'AM3D-DEC-NEG-0001' },
    { codigo: 'AM3D-DEC-NEG-0003' },
    { codigo: 'AM3D-DEC-BLA-0001' },
    { codigo: 'AM3D-DEC-NEG-0004', variantes: [{ codigo: 'AM3D-DEC-NEG-0004-ROJO' }] },
  ];
  assert.equal(buildProductCode('DEC', 'NEG', products), 'AM3D-DEC-NEG-0005');
  assert.equal(buildProductCode('DEC', 'BLA', products), 'AM3D-DEC-BLA-0002');
  assert.match(buildProductCode('REP', 'SIN', products), /^AM3D-REP-SIN-0001$/);
});

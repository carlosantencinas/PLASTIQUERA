import './styles/main.css';
import { getFirebaseStatus, isFirebaseConfigured, auth } from './services/firebase.js';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { replaceAppStateFromCloud } from './services/app-store.js';
import { readSharedState, writeSharedState, subscribeSharedState, markSharedStateDirty, getPublicCatalogSyncError } from './services/cloud-store.js';
import { renderJobsView } from './modules/trabajos/jobs-view.js';
import { renderInventoryView } from './modules/inventario/inventory-view.js';
import { renderFilamentManagementView } from './modules/inventario/filament-management-view.js';
import { renderDuplicateReviewView } from './modules/inventario/duplicate-review-view.js';
import { renderManagementView } from './modules/gestion/management-view.js';
import { renderPublicCatalog } from './modules/catalogo/public-catalog.js';
import { renderCatalogManagement } from './modules/catalogo/catalog-management.js';

const brandLogoUrl = import.meta.env.BASE_URL + 'imagotipo.svg';
const brandIconUrl = import.meta.env.BASE_URL + 'isotipo.svg';
const app = document.querySelector('#app');
app.innerHTML = `
  <section id="auth-screen" class="auth-screen" hidden>
    <form id="login-form" class="auth-card">
      <img class="auth-logo" src="${brandLogoUrl}" alt="Agencia de Modelos 3D" /><p class="eyebrow">ACCESO AL TALLER</p><h1>Iniciar sesión</h1>
      <p class="auth-description">Inicia sesión con la cuenta autorizada del taller.</p>
      <label>Correo electrónico<input name="email" type="email" autocomplete="username" required></label>
      <label>Contraseña<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="management-button" type="submit" id="login-submit">Ingresar</button>
      <p id="login-error" class="auth-error" role="alert"></p>
      <small>El registro público está deshabilitado. Solicita al administrador que cree tu usuario.</small>
    </form>
  </section>
  <div class="app-shell" id="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#inicio" aria-label="Agencia de Modelos 3D inicio"><img class="brand-logo" src="${brandLogoUrl}" alt="Agencia de Modelos 3D" /></a>
      <p class="nav-caption">GESTIÓN</p>
      <nav class="navigation" aria-label="Navegación principal">
        <a class="nav-link" href="#inicio"><span>▦</span> Panel principal</a>
        <a class="nav-link" href="#trabajos"><span>▤</span> Trabajos</a>
        <a class="nav-link" href="#productos"><span>◇</span> Productos</a>
        <a class="nav-link" href="#catalogo-gestion"><span>▣</span> Gestionar catálogo</a>
        <a class="nav-link" href="#inventario"><span>▥</span> Inventario</a>
        <div class="nav-group">
          <a class="nav-link" href="#filamentos"><span>◉</span> Filamentos</a>
          <a class="nav-link nav-sub-link" href="#duplicados"><span>↳</span> Revisión de duplicados</a>
        </div>
        <a class="nav-link" href="#compras"><span>＋</span> Compras</a>
        <a class="nav-link" href="#ventas"><span>↗</span> Ventas</a>
        <a class="nav-link" href="#clientes"><span>♙</span> Clientes</a>
        <a class="nav-link" href="#consignaciones"><span>⇄</span> Consignaciones</a>
        <a class="nav-link" href="#finanzas"><span>▣</span> Finanzas</a>
        <a class="nav-link" href="#configuracion"><span>⚙</span> Configuración</a>
      </nav>
      <div class="sidebar-footer"><a class="public-catalog-shortcut" href="${import.meta.env.BASE_URL}#catalogo" target="_blank" rel="noopener">↗ Ver catálogo público</a><span class="status-dot"></span><span id="save-status">Esperando conexión a Firebase</span></div>
    </aside>
    <main class="main-content">
      <header class="topbar">
        <div><p class="eyebrow">AGENCIA DE MODELOS 3D</p><h1>Panel principal</h1></div>
        <div class="user-chip"><img class="avatar-logo" src="${brandIconUrl}" alt="" /><span id="user-email">AM3D</span><button id="logout-button" class="management-link" hidden type="button">Cerrar sesión</button></div>
      </header>
      <section id="jobs-root" hidden></section>
      <section id="inventory-root" hidden></section>
      <section id="filament-root" hidden></section>
      <section id="duplicates-root" hidden></section>
      <section id="management-root"></section>
      <section id="catalog-management-root" hidden></section>
      <section class="connection-panel"><div><p class="eyebrow">SERVICIOS</p><h2>Estado de almacenamiento</h2><p id="firebase-status"></p></div><span id="firebase-indicator" class="connection-indicator"></span></section>
      <footer class="page-footer">Agencia de Modelos 3D <span>·</span> Sistema de gestión para impresión 3D</footer>
    </main>
  </div>`;
const authScreen=document.querySelector('#auth-screen');
const appShell=document.querySelector('#app-shell');
const jobsRoot=document.querySelector('#jobs-root');
const inventoryRoot=document.querySelector('#inventory-root');
const filamentRoot=document.querySelector('#filament-root');
const duplicatesRoot=document.querySelector('#duplicates-root');
const managementRoot=document.querySelector('#management-root');
const catalogManagementRoot=document.querySelector('#catalog-management-root');
const statusText=document.querySelector('#firebase-status');
const statusBadge=document.querySelector('#firebase-indicator');
let cloudSyncEnabled=false;
let authGeneration=0;
let unsubscribeCloud=null;
let cloudQueue=Promise.resolve();
let currentRoute='inicio';
let modulesMounted=false;

function setStatus(message,label='Local',ready=false) {
  statusText.textContent=message;
  statusBadge.textContent=label;
  statusBadge.className='connection-indicator '+(ready?'is-ready':'is-pending');
}
function navigate(hash) {
  const key=(hash||'inicio').replace(/^#/,'');
  const routes={
    filamentos:['filaments',null,'Gestión de filamentos'],
    duplicados:['duplicates',null,'Revisión de duplicados'],
    inicio:['management','dashboard','Panel principal'],
    trabajos:['jobs',null,'Trabajos'],
    productos:['management','products','Productos'],
    inventario:['inventory',null,'Inventario'],
    compras:['inventory',null,'Compras'],
    ventas:['management','sales','Ventas'],
    clientes:['management','clients','Clientes'],
    consignaciones:['management','consignments','Consignaciones'],
    finanzas:['management','finance','Finanzas'],
    configuracion:['management','settings','Configuración'],
    'catalogo-gestion':['catalog',null,'Gestionar catálogo'],
  };
  const route=routes[key]||routes.inicio;
  currentRoute=key;
  jobsRoot.hidden=route[0]!=='jobs';
  inventoryRoot.hidden=route[0]!=='inventory';
  filamentRoot.hidden=route[0]!=='filaments';
  duplicatesRoot.hidden=route[0]!=='duplicates';
  if(route[0]==='duplicates') {
    try { renderDuplicateReviewView(duplicatesRoot); }
    catch(error) { showModuleError(duplicatesRoot,'Revisión de duplicados',error); }
  }
  if(route[0]==='filaments') {
    try { renderFilamentManagementView(filamentRoot); }
    catch(error) { showModuleError(filamentRoot,'Gestión de filamentos',error); }
  }
  managementRoot.hidden=route[0]!=='management';
  catalogManagementRoot.hidden=route[0]!=='catalog';
  filamentRoot.hidden=route[0]!=='filaments';
  if(route[0]==='catalog') {
    renderCatalogManagement(catalogManagementRoot).catch(error=>showModuleError(catalogManagementRoot,'Catálogo',error));
  }
  if(route[0]==='management') {
    try {
      renderManagementView(managementRoot,route[1]);
    } catch(error) {
      showModuleError(managementRoot,'Gestión',error);
    }
  }
  document.querySelector('.topbar h1').textContent=route[2];
  document.querySelectorAll('.nav-link').forEach(link=>{ const href=link.getAttribute('href'); const active=href==='#'+key || (href==='#filamentos'&&key==='duplicados'); link.classList.toggle('active',active); });
  document.querySelector('.nav-group')?.classList.toggle('is-expanded',key==='filamentos'||key==='duplicados');
}
function showModuleError(root,moduleName,error) {
  console.error(`Error al inicializar el módulo ${moduleName}:`,error);
  const panel=document.createElement('section');
  panel.className='management-card';
  const heading=document.createElement('h2');
  heading.textContent=`No se pudo iniciar el módulo ${moduleName}`;
  const description=document.createElement('p');
  description.textContent='La sesión y la conexión con Firestore siguen activas. Este error pertenece a la interfaz del módulo, no demuestra un fallo de la base de datos.';
  const detail=document.createElement('pre');
  detail.className='auth-error';
  detail.style.whiteSpace='pre-wrap';
  detail.textContent=error?.stack||error?.message||String(error);
  panel.append(heading,description,detail);
  root.replaceChildren(panel);
}
function mountModules() {
  if(!modulesMounted) {
    try { renderJobsView(jobsRoot); }
    catch(error) { showModuleError(jobsRoot,'Trabajos',error); }
    try { renderInventoryView(inventoryRoot); }
    catch(error) { showModuleError(inventoryRoot,'Inventario',error); }
    modulesMounted=true;
  }
  navigate(location.hash||'#inicio');
}
async function syncCloud() {
  const generation=authGeneration;
  cloudQueue=cloudQueue.catch(()=>{}).then(()=>{
    if(!cloudSyncEnabled || generation!==authGeneration) return false;
    return writeSharedState();
  });
  try {
    const saved=await cloudQueue;
    if(!saved) return false;
    const el=document.querySelector('#save-status');
    const catalogError=getPublicCatalogSyncError();
    if(catalogError) {
      if(el)el.textContent='Datos guardados · catálogo público pendiente';
      setStatus('Los datos del taller sí están guardados. La actualización del catálogo público falló y se reintentará en el próximo cambio.','Catálogo pendiente',false);
    } else {
      if(el)el.textContent='Guardado en Firebase';
      setStatus('Todos los cambios están guardados en Firestore.','Tiempo real activo',true);
    }
    return true;
  } catch(error) {
    // Mantener la sincronización habilitada permite reintentar en el siguiente cambio.
    console.error(error);
    setStatus(error.message||'No se pudo guardar en Firebase. Se volverá a intentar al próximo cambio.','Error de guardado',false);
    const el=document.querySelector('#save-status');
    if(el)el.textContent='Error: no guardado en Firebase';
    window.alert('No se pudo guardar en Firebase. No cierres ni recargues esta pestaña si necesitas recuperar los cambios que aún están en memoria.\n\n'+(error.message||'Error de sincronización'));
    return false;
  }
}
async function initializeUserSession(user,generation) {
  if(unsubscribeCloud) { unsubscribeCloud(); unsubscribeCloud=null; }
  cloudSyncEnabled=false;
  document.querySelector('#user-email').textContent=user.email||'Usuario autorizado';
  document.querySelector('#logout-button').hidden=false;
  appShell.hidden=true;
  authScreen.hidden=false;
  document.querySelector('#login-error').textContent='';
  document.querySelector('.auth-description').textContent='Conectando con los datos del taller en Firebase…';
  let remote;
  try {
    remote=await readSharedState();
  } catch(error) {
    if(generation!==authGeneration || auth.currentUser?.uid!==user.uid) return;
    cloudSyncEnabled=false;
    console.error('Error real al leer los datos de Firestore:',error);
    document.querySelector('.auth-description').textContent='No se pudo leer la base de datos de Agencia de Modelos 3D.';
    document.querySelector('#login-error').textContent=error.message||'Error al leer Firestore. Comprueba la conexión y las reglas.';
    appShell.hidden=true;
    authScreen.hidden=false;
    return;
  }
  if(generation!==authGeneration || auth.currentUser?.uid!==user.uid) return;

  try {
    replaceAppStateFromCloud(remote.data);
  } catch(error) {
    showModuleError(managementRoot,'Preparación de datos',error);
  }
  cloudSyncEnabled=true;
  setStatus(remote.exists
    ? 'Conectado. Los cambios de otros dispositivos se reflejarán automáticamente.'
    : 'Base de Agencia de Modelos 3D creada en Firestore. Sincronización en tiempo real activa.',
    'Tiempo real activo',true);

  try {
    unsubscribeCloud=subscribeSharedState(({data})=>{
      if(!cloudSyncEnabled) return;
      try {
        replaceAppStateFromCloud(data);
        const el=document.querySelector('#save-status');
        if(el)el.textContent='Sincronizado en tiempo real';
        setStatus('Los cambios de los demás dispositivos se reciben automáticamente.','Tiempo real activo',true);
      } catch(error) {
        showModuleError(managementRoot,'Actualización de datos',error);
      }
    },error=>{
      console.error('Se perdió la escucha en tiempo real de Firestore:',error);
      setStatus('No se reciben cambios en tiempo real. Los guardados se seguirán intentando.','Escucha desconectada',false);
      const el=document.querySelector('#save-status');
      if(el)el.textContent='Escucha en tiempo real desconectada';
    }, conflict=>{
      cloudSyncEnabled=false;
      const message='CONFLICTO_NUBE: otro administrador modificó los datos. Se detuvieron los guardados para proteger la información. No recargues esta pestaña si tienes cambios pendientes; conserva esta sesión y coordina la recuperación antes de continuar.';
      console.error(message, conflict);
      setStatus('Conflicto de edición detectado. Guardado bloqueado para proteger los datos.','Conflicto',false);
      const el=document.querySelector('#save-status');
      if(el)el.textContent='Conflicto: cambios no guardados';
      window.alert(message);
    });
  } catch(error) {
    console.error('No se pudo iniciar la escucha en tiempo real de Firestore:',error);
    setStatus('Lectura inicial correcta; escucha en tiempo real no disponible.','Escucha desconectada',false);
  }

  mountModules();
  appShell.hidden=false;
  authScreen.hidden=true;
  document.querySelector('.auth-description').textContent='Inicia sesión con la cuenta autorizada del taller.';
}
document.querySelectorAll('.nav-link').forEach(link=>link.addEventListener('click',event=>{
  event.preventDefault();
  const hash=link.getAttribute('href');
  if(location.hash!==hash)history.pushState(null,'',hash);
  navigate(hash);
  window.scrollTo({top:0,behavior:'smooth'});
}));
window.addEventListener('popstate',()=>navigate(location.hash));
window.addEventListener('hashchange',()=>navigate(location.hash));
window.addEventListener('plastiqueria:saved',event=>{
  markSharedStateDirty();
  const el=document.querySelector('#save-status');
  if(el)el.textContent='Guardando en Firebase…';
  if(cloudSyncEnabled) event.detail.persistence=syncCloud();
  else {
    if(el)el.textContent='Sin conexión a Firebase: cambio no guardado';
    event.detail.persistence=Promise.resolve(false);
  }
});
window.addEventListener('plastiqueria:add-production-request',event=>{
  const jobId=event.detail?.jobId;
  if(!jobId)return;
  if(location.hash!=='#productos')history.pushState(null,'','#productos');
  navigate('#productos');
  const button=managementRoot.querySelector('[data-production-batch="'+CSS.escape(String(jobId))+'"]');
  if(button)button.click();
  else window.alert('No se encontró la acción de producción para este trabajo. Verifica que esté realizado y vinculado a un producto.');
});
window.addEventListener('plastiqueria:edit-job-request',event=>{
  const jobId=event.detail?.jobId;
  if(!jobId)return;
  if(location.hash!=='#trabajos')history.pushState(null,'','#trabajos');
  navigate('#trabajos');
  const button=jobsRoot.querySelector('[data-edit="'+CSS.escape(String(jobId))+'"]');
  if(button)button.click();
  else window.alert('No se encontró el trabajo en el historial. Actualiza la pantalla e inténtalo nuevamente.');
});
window.addEventListener('appstate:loaded',()=>{
  if(modulesMounted) {
    window.dispatchEvent(new Event('inventory:updated'));
    navigate('#'+currentRoute);
  }
});

if(location.hash==='#catalogo') {
  renderPublicCatalog(app);
} else if(isFirebaseConfigured) {
  appShell.hidden=true;
  authScreen.hidden=false;
  document.querySelector('#login-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const button=document.querySelector('#login-submit');
    const error=document.querySelector('#login-error');
    button.disabled=true;button.textContent='Ingresando…';error.textContent='';
    try {
      await signInWithEmailAndPassword(auth,form.elements.email.value.trim(),form.elements.password.value);
    } catch(err) {
      error.textContent=err.code==='auth/invalid-credential'?'Correo o contraseña incorrectos.':err.message;
    } finally {
      button.disabled=false;button.textContent='Ingresar';
    }
  });
  document.querySelector('#logout-button').addEventListener('click',async()=>{
    authGeneration++;
    cloudSyncEnabled=false;
    if(unsubscribeCloud) { unsubscribeCloud(); unsubscribeCloud=null; }
    await signOut(auth);
  });
  onAuthStateChanged(auth,user=>{
    const generation=++authGeneration;
    if(user)initializeUserSession(user,generation);
    else {
      cloudSyncEnabled=false;
      if(unsubscribeCloud) { unsubscribeCloud(); unsubscribeCloud=null; }
      appShell.hidden=true;
      authScreen.hidden=false;
      document.querySelector('#logout-button').hidden=true;
      document.querySelector('#user-email').textContent='AM3D';
    }
  });
} else {
  cloudSyncEnabled=false;
  appShell.hidden=true;
  authScreen.hidden=false;
  document.querySelector('#login-form').hidden=true;
  document.querySelector('.auth-description').textContent='Firebase es obligatorio para utilizar Agencia de Modelos 3D. Configura las credenciales de conexión para continuar.';
  document.querySelector('#login-error').textContent=getFirebaseStatus().message;
}

if('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register(import.meta.env.BASE_URL+'sw.js').catch(error=>{
      console.warn('No se pudo activar el modo instalable/offline de Agencia de Modelos 3D:',error);
    });
  });
}


// Ordenamiento común de tablas.
const tableSortOriginalRows = new WeakMap();
const tableSortState = new WeakMap();

function sortableCellValue(cell) {
  const raw = String(cell?.dataset?.sort ?? cell?.innerText ?? '').replace(/\s+/g, ' ').trim();
  if (!raw || /^(?:—|-|n\/?a)$/i.test(raw)) return { type: 'empty', value: '' };

  // Fechas ISO y fechas habituales DD/MM/YYYY o DD-MM-YYYY.
  const isoDate = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  const localDate = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (isoDate || localDate) {
    const parts = isoDate
      ? [Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3])]
      : [Number(localDate[3]) < 100 ? 2000 + Number(localDate[3]) : Number(localDate[3]), Number(localDate[2]) - 1, Number(localDate[1])];
    const date = new Date(parts[0], parts[1], parts[2]).getTime();
    if (Number.isFinite(date)) return { type: 'number', value: date };
  }

  // Admite formatos locales 1.234,56 y 1234,56, además de 1234.56.
  const numeric = raw
    .replace(/^(?:Bs\.?|BOB|USD|US\$|\$|€)\s*/i, '')
    .replace(/\s*(?:Bs\.?|BOB|USD|US\$|\$|€|kg|g|mm|cm|m|%)$/i, '')
    .replace(/\s/g, '');
  if (/^-?\d[\d.,]*$/.test(numeric)) {
    let normalized = numeric;
    if (numeric.includes(',') && numeric.includes('.')) {
      normalized = numeric.lastIndexOf(',') > numeric.lastIndexOf('.')
        ? numeric.replace(/\./g, '').replace(',', '.')
        : numeric.replace(/,/g, '');
    } else if (numeric.includes(',')) {
      normalized = numeric.replace(',', '.');
    } else if ((numeric.match(/\./g) || []).length > 1) {
      normalized = numeric.replace(/\./g, '');
    } else if (/^-?\d{1,3}\.\d{3}$/.test(numeric)) {
      normalized = numeric.replace('.', '');
    }
    const number = Number(normalized);
    if (Number.isFinite(number)) return { type: 'number', value: number };
  }
  return { type: 'text', value: raw.toLocaleLowerCase('es') };
}

// Devuelve la celda que ocupa una columna lógica, respetando colspan.
function cellAtLogicalColumn(row, targetColumn) {
  let column = 0;
  for (const cell of [...(row?.cells || [])]) {
    const span = Math.max(1, Number(cell.colSpan) || 1);
    if (targetColumn >= column && targetColumn < column + span) return cell;
    column += span;
  }
  return null;
}

function logicalColumnIndex(row, targetCell) {
  let column = 0;
  for (const cell of [...(row?.cells || [])]) {
    if (cell === targetCell) return column;
    column += Math.max(1, Number(cell.colSpan) || 1);
  }
  return -1;
}

function getTableDataHeaderRow(table) {
  if (!table?.tHead?.rows?.length) return null;
  // Algunas tablas incluyen filas superiores de agrupación. Elegir la fila
  // que contiene las cabeceras de datos individuales, no asumir siempre la primera.
  const rows = [...table.tHead.rows];
  return rows.find(row => [...row.cells].some(cell => {
    const label = String(cell.dataset.sortLabel || cell.innerText || '').replace(/\s+/g, ' ').trim();
    return cell.colSpan === 1 && label && !/^(?:acción|acciones|opción|opciones)$/i.test(label);
  })) || rows[0];
}

function sortTableByHeader(header) {
  if (!(header instanceof HTMLTableCellElement) || header.tagName !== 'TH') return;
  const headerLabel = String(header.dataset.sortLabel || header.innerText || '').replace(/\s+/g, ' ').trim();
  if (header.dataset.sortable !== 'true' || header.classList.contains('no-sort')) return;
  // Las columnas de acciones o sin título no contienen datos comparables.
  if (!headerLabel || /^(?:acción|acciones|opción|opciones)$/i.test(headerLabel)) return;
  const table = header.closest('table');
  const headerRow = header.parentElement;
  if (!table?.tBodies.length || headerRow !== getTableDataHeaderRow(table) || header.colSpan > 1) return;
  const columnIndex = logicalColumnIndex(headerRow, header);
  if (columnIndex < 0) return;

  const allRows = [...table.tBodies].flatMap(body => [...body.rows])
    .filter(row => !row.classList.contains('global-table-filter-row'));
  if (allRows.length < 2) return;

  if (!tableSortOriginalRows.has(table)) {
    tableSortOriginalRows.set(table, new Map(allRows.map((row, index) => [row, index])));
  }
  const original = tableSortOriginalRows.get(table);
  let nextOriginalIndex = original.size;
  allRows.forEach(row => {
    if (!original.has(row)) original.set(row, nextOriginalIndex++);
  });
  const previous = tableSortState.get(table);
  const direction = previous?.column === columnIndex
    ? (previous.direction === 'asc' ? 'desc' : previous.direction === 'desc' ? 'original' : 'asc')
    : 'asc';

  // Mantiene separados los grupos definidos por cada tbody; ordena cada grupo.
  [...table.tBodies].forEach(body => {
    const rows = [...body.rows].filter(row => !row.classList.contains('global-table-filter-row'));
    if (rows.length < 2) return;
    if (direction === 'original') {
      rows.sort((a, b) => (original.get(a) ?? 0) - (original.get(b) ?? 0));
    } else {
      const factor = direction === 'asc' ? 1 : -1;
      rows.sort((a, b) => {
        const av = sortableCellValue(cellAtLogicalColumn(a, columnIndex));
        const bv = sortableCellValue(cellAtLogicalColumn(b, columnIndex));
        if (av.type === 'empty' || bv.type === 'empty') {
          if (av.type === bv.type) return (original.get(a) ?? 0) - (original.get(b) ?? 0);
          return av.type === 'empty' ? 1 : -1;
        }
        // No mezcla arbitrariamente textos y números; los números van antes.
        if (av.type !== bv.type) return av.type === 'number' ? -1 : 1;
        const cmp = av.type === 'number'
          ? av.value - bv.value
          : av.value.localeCompare(bv.value, 'es', { numeric: true, sensitivity: 'base' });
        return (cmp * factor) || (original.get(a) ?? 0) - (original.get(b) ?? 0);
      });
    }
    const fragment = document.createDocumentFragment();
    rows.forEach(row => fragment.appendChild(row));
    body.appendChild(fragment);
  });

  if (direction === 'original') tableSortState.delete(table);
  else tableSortState.set(table, { column: columnIndex, direction });

  table.querySelectorAll('thead tr:first-child th').forEach(th => {
    th.removeAttribute('aria-sort');
    th.classList.remove('is-sort-ascending', 'is-sort-descending');
  });
  if (direction !== 'original') {
    header.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
    header.classList.add(direction === 'asc' ? 'is-sort-ascending' : 'is-sort-descending');
  }
}

document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target : event.target?.parentElement;
  const header = target?.closest('table thead th[data-sortable="true"]');
  // No ordenar si el usuario pulsa un control; sí permitir clic en el texto/cabecera.
  if (!header || target.closest('button,input,select,a,textarea,[role="button"]')) return;
  sortTableByHeader(header);
}, true);

document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const header = event.target instanceof Element ? event.target.closest('table thead th[data-sortable="true"]') : null;
  if (!header || header.dataset.sortable === 'false' || header.classList.contains('no-sort')) return;
  if (event.target.closest('button,input,select,a,textarea,[role="button"]')) return;
  event.preventDefault();
  sortTableByHeader(header);
});
// Filtros por columna comunes para las tablas que aún no tienen filtros propios.
// Las tablas con filtros específicos conservan su implementación actual.
function enhanceTableColumnFilters(root = document) {
  const tables = [];
  if (root instanceof HTMLTableElement) tables.push(root);
  if (root.querySelectorAll) tables.push(...root.querySelectorAll('table'));
  tables.forEach(table => {
    if (!table.tHead?.rows.length) return;
    // Prepara las cabeceras reales de datos, incluso si hay filas superiores agrupadas.
    const dataHeaderRow = getTableDataHeaderRow(table);
    if (!dataHeaderRow) return;
    [...dataHeaderRow.cells].forEach(header => {
      const label = String(header.dataset.sortLabel || header.innerText || '').replace(/\s+/g, ' ').trim();
      const nonDataColumn = !label || /^(?:acción|acciones|opción|opciones)$/i.test(label);
      if (nonDataColumn || header.colSpan > 1 || header.dataset.sortable === 'false' || header.classList.contains('no-sort')) {
        header.dataset.sortable = 'false';
        header.removeAttribute('tabindex');
        header.removeAttribute('aria-label');
      } else {
        header.dataset.sortable = 'true';
        header.tabIndex = 0;
        header.setAttribute('aria-label', 'Ordenar por ' + label);
      }
    });
    if (table.dataset.globalColumnFilters === 'ready') return;
    if (table.tHead.querySelector('input,select')) {
      table.dataset.globalColumnFilters = 'existing';
      return;
    }
    const headerRow = dataHeaderRow;
    const headers = [...headerRow.cells];
    if (!headers.length) return;
    const filterRow = document.createElement('tr');
    filterRow.className = 'global-table-filter-row';
    headers.forEach((header, index) => {
      const cell = document.createElement('th');
      const label = String(header.dataset.sortLabel || header.innerText || '').replace(/\s+/g, ' ').trim();
      const actionColumn = !label || /^(?:acción|acciones|opción|opciones)$/i.test(label);
      const hasControls = Boolean(header.querySelector('button,input,select,a,textarea,[role="button"]'));
      if (header.colSpan > 1) {
        cell.colSpan = header.colSpan;
      } else if (!actionColumn && !hasControls && header.dataset.sortable !== 'false' && !header.classList.contains('no-sort')) {
        const input = document.createElement('input');
        input.type = 'search';
        input.placeholder = 'Filtrar…';
        input.setAttribute('aria-label', 'Filtrar columna ' + label);
        input.dataset.globalTableFilter = String(index);
        cell.appendChild(input);
      }
      filterRow.appendChild(cell);
    });
    table.tHead.appendChild(filterRow);
    table.dataset.globalColumnFilters = 'ready';
  });
}

document.addEventListener('input', event => {
  const input = event.target.closest('input[data-global-table-filter]');
  if (!input) return;
  const table = input.closest('table');
  if (!table) return;
  const filters = [...table.querySelectorAll('input[data-global-table-filter]')];
  [...table.tBodies].forEach(body => [...body.rows].forEach(row => {
    const matches = filters.every(filter => {
      const query = filter.value.trim().toLocaleLowerCase('es');
      if (!query) return true;
      const value = String(row.cells[Number(filter.dataset.globalTableFilter)]?.innerText || '').toLocaleLowerCase('es');
      return value.includes(query);
    });
    row.hidden = !matches;
  }));
});

enhanceTableColumnFilters();
const tableEnhancerObserver = new MutationObserver(records => {
  const pendingTables = new Set();
  records.forEach(record => {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    const ownerTable = target?.closest('table');
    if (ownerTable) pendingTables.add(ownerTable);
    record.addedNodes.forEach(node => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches?.('table')) pendingTables.add(node);
      node.querySelectorAll?.('table').forEach(table => pendingTables.add(table));
      node.closest?.('table') && pendingTables.add(node.closest('table'));
    });
  });
  pendingTables.forEach(table => enhanceTableColumnFilters(table));
});
tableEnhancerObserver.observe(document.body, { childList: true, subtree: true });

import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../../services/firebase.js';

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const money = value => 'Bs ' + Number(value || 0).toLocaleString('es-BO', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const imageUrlsFor = item => {
  const values = Array.isArray(item.imagenesUrl) ? item.imagenesUrl : [];
  const urls = [...new Set([...values, item.imagenUrl].map(value => String(value || '').trim()).filter(value => /^https:\/\//i.test(value)))];
  return urls.slice(0, 5);
};
const whatsappUrl = (name = '', code = '') => {
  const detail = name ? ` sobre ${name}${code ? ` (código ${code})` : ''}` : '';
  const message = `Hola, vi${detail} en el catálogo de PLASTIQUERA y quisiera consultar disponibilidad y realizar una compra.`;
  return `https://wa.me/59175433912?text=${encodeURIComponent(message)}`;
};

export function renderPublicCatalog(root) {
  root.innerHTML = `
    <main class="public-catalog-page">
      <header class="public-catalog-header">
        <a href="${import.meta.env.BASE_URL}" class="public-catalog-brand"><img src="${import.meta.env.BASE_URL}imagotipo.svg" alt="AM3D"></a>
        <div><p class="eyebrow">AGENCIA DE MODELOS 3D</p><h1>Catálogo de productos y trabajos</h1><p>Productos y trabajos de impresión 3D disponibles en nuestro taller.</p><a class="public-catalog-whatsapp public-catalog-whatsapp-header" href="${whatsappUrl()}" target="_blank" rel="noopener noreferrer" aria-label="Consultar o comprar por WhatsApp">Consultar o comprar por WhatsApp</a></div>
      </header>
      <section class="public-catalog-toolbar">
        <label><span>Buscar trabajos</span><input id="publicCatalogSearch" type="search" placeholder="Nombre, código o detalle…"></label>
        <span id="publicCatalogCount" class="public-catalog-count">Cargando publicaciones…</span>
      </section>
      <section id="publicCatalogGrid" class="public-catalog-grid" aria-live="polite">
        <div class="public-catalog-empty">Cargando productos y trabajos publicados…</div>
      </section>
      <div id="publicCatalogLightbox" class="public-catalog-lightbox" aria-hidden="true">
        <button type="button" class="public-catalog-lightbox-close" aria-label="Cerrar galería">×</button>
        <div class="public-catalog-lightbox-scroll" tabindex="0" aria-label="Galería de imágenes"></div>
        <div class="public-catalog-lightbox-caption" aria-live="polite"><strong></strong><b></b></div>
      </div>
      <footer class="public-catalog-footer">Agencia de Modelos 3D · Catálogo público</footer>
      <a class="public-catalog-whatsapp-float" href="${whatsappUrl()}" target="_blank" rel="noopener noreferrer" aria-label="Contactar por WhatsApp"><span class="public-catalog-whatsapp-icon" aria-hidden="true">◉</span><span>¿Consultas o compras?</span><strong>Escríbenos</strong></a>
    </main>`;
  if (!db) {
    root.querySelector('#publicCatalogGrid').innerHTML = '<p class="public-catalog-empty">Firebase no está configurado en esta versión de la aplicación.</p>';
    return;
  }
  let records = [];
  const grid = root.querySelector('#publicCatalogGrid');
  const search = root.querySelector('#publicCatalogSearch');
  const count = root.querySelector('#publicCatalogCount');
  const lightbox = root.querySelector('#publicCatalogLightbox');
  const lightboxScroll = lightbox.querySelector('.public-catalog-lightbox-scroll');
  const lightboxCaption = lightbox.querySelector('.public-catalog-lightbox-caption');
  let galleryObserver = null;
  let weeklyExpiryTimer = null;
  const closeLightbox = () => {
    lightbox.classList.remove('is-open');
    lightbox.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('public-catalog-lightbox-open');
    if (galleryObserver) galleryObserver.disconnect();
    galleryObserver = null;
    lightboxScroll.innerHTML = '';
  };
  lightbox.querySelector('.public-catalog-lightbox-close').addEventListener('click', closeLightbox);
  lightbox.addEventListener('click', event => {
    if (event.target === lightbox) closeLightbox();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && lightbox.classList.contains('is-open')) closeLightbox();
  });
  const openLightbox = (items, index) => {
    if (galleryObserver) galleryObserver.disconnect();
    lightboxScroll.innerHTML = items.map(item => {
      const promo = item.productoSemana;
      const promoActive = Boolean(promo && Date.parse(promo.fin) > Date.now());
      const collection = item.coleccionCatalogo;
      const displayPrice = promoActive ? promo.precioOferta : item.precioVenta;
      return `
      <figure class="public-catalog-lightbox-item" data-product-name="${escapeHtml(item.nombre || 'Trabajo')}" data-product-price="${escapeHtml(money(displayPrice))}">
        ${collection?.id ? `<div class="public-catalog-lightbox-collection-mark">${collection.iconUrl ? `<img src="${escapeHtml(collection.iconUrl)}" alt="">` : ''}<span>${escapeHtml(collection.nombre || 'Colección')}</span></div>` : ''}
        ${promoActive ? `<div class="public-catalog-lightbox-weekly-badge"><span>★ PRODUCTO DE LA SEMANA</span><strong>-${escapeHtml(promo.descuentoPorcentaje)}%</strong></div>` : ''}
        <div class="public-catalog-lightbox-photo">
          ${item.imagenUrl ? `<img src="${escapeHtml(item.imagenUrl)}" alt="${escapeHtml(item.nombre || 'Producto')}" loading="lazy">` : '<div class="public-catalog-lightbox-no-image">Imagen no disponible</div>'}
          ${collection?.overlayUrl ? `<img class="public-catalog-lightbox-collection-logo" src="${escapeHtml(collection.overlayUrl)}" alt="" aria-hidden="true">` : ''}
        </div>
      </figure>`;
    }).join('');
    const initialItem = items[index];
    lightboxCaption.querySelector('strong').textContent = initialItem?.nombre || 'Trabajo';
    const initialPromo=initialItem?.productoSemana;
    const initialPromoActive=Boolean(initialPromo&&Date.parse(initialPromo.fin)>Date.now());
    lightboxCaption.querySelector('b').textContent = money(initialPromoActive?initialPromo.precioOferta:initialItem?.precioVenta);
    galleryObserver = new IntersectionObserver(entries => {
      const active = entries.filter(entry => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!active) return;
      lightboxCaption.querySelector('strong').textContent = active.target.dataset.productName || 'Trabajo';
      lightboxCaption.querySelector('b').textContent = active.target.dataset.productPrice || money(0);
    }, { root: lightboxScroll, threshold: [0.55, 0.7] });
    [...lightboxScroll.children].forEach(item => galleryObserver.observe(item));
    lightbox.classList.add('is-open');
    lightbox.setAttribute('aria-hidden', 'false');
    document.body.classList.add('public-catalog-lightbox-open');
    requestAnimationFrame(() => {
      const target = lightboxScroll.children[index];
      if (target) lightboxScroll.scrollTop = target.offsetTop - lightboxScroll.offsetTop;
      lightboxScroll.focus({ preventScroll: true });
    });
  };
  const render = () => {
    const term = search.value.trim().toLocaleLowerCase('es');
    const filtered = records.filter(item => [item.nombre, item.codigo, item.descripcion, ...(Array.isArray(item.colores)?item.colores:[])]
      .join(' ').toLocaleLowerCase('es').includes(term));
    count.textContent = filtered.length + (filtered.length === 1 ? ' publicación' : ' publicaciones');
    grid.innerHTML = filtered.length ? filtered.map(item => {
      const photos = imageUrlsFor(item);
      const cover = photos[0] || '';
      const promo=item.productoSemana;
      const promoActive=Boolean(promo&&Date.parse(promo.fin)>Date.now());
      const promoEnd=promoActive?new Date(promo.fin).toLocaleDateString('es-BO',{day:'2-digit',month:'2-digit'}):'';
      const priceMarkup=promoActive?`<div class="public-catalog-weekly-price"><span class="public-catalog-old-price">${money(promo.precioAnterior??item.precioVenta)}</span><strong class="public-catalog-price public-catalog-sale-price">${money(promo.precioOferta)}</strong><span class="public-catalog-cost-reference">Descuento: ${money(promo.montoDescuento??0)} (calculado sobre el costo)</span><small>Oferta hasta ${promoEnd}</small></div>`:`<strong class="public-catalog-price">${money(item.precioVenta)}</strong>`;
      return `
      <article class="public-catalog-card ${promoActive?'is-weekly-product':''}">
        <div class="public-catalog-image">
          ${cover ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(item.nombre)}" loading="lazy">` : '<div class="public-catalog-no-image">AM3D</div>'}
          ${promoActive ? `<div class="public-catalog-weekly-badge"><span>★ PRODUCTO DE LA SEMANA</span><strong>-${escapeHtml(promo.descuentoPorcentaje)}%</strong></div>` : ''}
          ${item.coleccionCatalogo?.id ? `<div class="public-catalog-collection-mark">${item.coleccionCatalogo.iconUrl ? `<img src="${escapeHtml(item.coleccionCatalogo.iconUrl)}" alt="">` : ''}<span>${escapeHtml(item.coleccionCatalogo.nombre||'Colección')}</span></div>` : ''}
          ${cover ? `<button type="button" class="public-catalog-zoom" data-zoom-id="${escapeHtml(item.id)}" aria-label="Ampliar galería de ${escapeHtml(item.nombre || 'producto')}" title="Ver fotografías">${photos.length>1?'<span>⌕</span><small>'+photos.length+'</small>':'⌕'}</button>` : ''}
        </div>
        <div class="public-catalog-card-body">
          <div class="public-catalog-code">${escapeHtml(item.codigo || '')}</div>
          <h2>${escapeHtml(item.nombre || 'Trabajo')}</h2>
          <p>${escapeHtml(item.descripcion || 'Trabajo de impresión 3D.')}</p>
          ${Array.isArray(item.colores)&&item.colores.length?'<div class="public-catalog-colors" aria-label="Colores disponibles">'+item.colores.map(color=>'<span>'+escapeHtml(color)+'</span>').join('')+'</div>':''}
          ${item.otrosColoresPedido?'<p class="public-catalog-other-colors">Otros colores disponibles a pedido</p>':''}
          ${priceMarkup}
          <a class="public-catalog-whatsapp public-catalog-whatsapp-card" href="${escapeHtml(whatsappUrl(item.nombre, item.codigo))}" target="_blank" rel="noopener noreferrer">Consultar o comprar</a>
        </div>
      </article>`;
    }).join('') : '<p class="public-catalog-empty">No hay productos o trabajos publicados que coincidan con la búsqueda.</p>';
    grid.querySelectorAll('.public-catalog-zoom').forEach(button => button.addEventListener('click', () => {
      const galleryItems = filtered.flatMap(item => imageUrlsFor(item).map((url, photoIndex) => ({...item, imagenUrl:url, photoIndex})));
      const index = galleryItems.findIndex(item => item.id === button.dataset.zoomId);
      if (index >= 0) openLightbox(galleryItems, index);
    }));
    grid.querySelectorAll('.public-catalog-image img').forEach(image => image.addEventListener('error', () => {
      const frame = image.closest('.public-catalog-image');
      if (frame) frame.innerHTML = '<div class="public-catalog-no-image">Imagen no disponible</div>';
    }, { once: true }));
  };
  const scheduleWeeklyExpiry = () => {
    if(weeklyExpiryTimer) clearTimeout(weeklyExpiryTimer);
    const nextExpiry=records.map(item=>Date.parse(item.productoSemana?.fin||'')).filter(value=>Number.isFinite(value)&&value>Date.now()).sort((a,b)=>a-b)[0];
    if(nextExpiry) weeklyExpiryTimer=setTimeout(()=>{render();scheduleWeeklyExpiry();},Math.max(0,nextExpiry-Date.now()+1000));
  };
  search.addEventListener('input', render);
  onSnapshot(collection(db, 'catalogo_publico'), snapshot => {
    records = snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => {
        const aWeekly=Boolean(a.productoSemana&&Date.parse(a.productoSemana.fin)>Date.now());
        const bWeekly=Boolean(b.productoSemana&&Date.parse(b.productoSemana.fin)>Date.now());
        if(aWeekly!==bWeekly)return aWeekly?-1:1;
        const aSeason=Boolean(a.coleccionCatalogo?.id),bSeason=Boolean(b.coleccionCatalogo?.id);
        if(aSeason!==bSeason)return aSeason?-1:1;
        const seasonOrder=String(a.coleccionCatalogo?.nombre||'').localeCompare(String(b.coleccionCatalogo?.nombre||''),'es');
        return seasonOrder||String(a.nombre||'').localeCompare(String(b.nombre||''),'es');
      });
    render();
    scheduleWeeklyExpiry();
  }, error => {
    console.error('Error de lectura Firestore en catalogo_publico:', {
      code: error.code, message: error.message, projectId: db.app?.options?.projectId,
    });
    count.textContent = 'Error de conexión';
    const permissionDenied = error.code === 'permission-denied';
    const explanation = permissionDenied
      ? 'Firestore rechazó la lectura pública. En Firebase Console → Firestore Database → Reglas, publica una regla que permita read en /catalogo_publico/{trabajoId}.'
      : 'No se pudo completar la lectura desde Firestore. Comprueba la conexión, el proyecto Firebase configurado y la consola del navegador.';
    grid.innerHTML = `<div class="public-catalog-empty">
      <strong>No se pudo cargar el catálogo.</strong>
      <p>${escapeHtml(explanation)}</p>
      <small>Código: ${escapeHtml(error.code || 'desconocido')} · Proyecto: ${escapeHtml(db.app?.options?.projectId || 'no identificado')}</small>
    </div>`;
  });
}

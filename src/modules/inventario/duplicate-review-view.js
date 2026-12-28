import { saveAppState } from '../../services/app-store.js';
import { inventoryState } from '../../services/inventory-store.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hex = value => /^#[0-9a-f]{6}$/i.test(String(value||'')) ? String(value).toLowerCase() : '';
const normalize = value => String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const colorDistance = (a,b) => {
  const x=hex(a), y=hex(b); if(!x||!y)return null;
  const rgb=v=>[1,3,5].map(i=>parseInt(v.slice(i,i+2),16));
  const A=rgb(x),B=rgb(y);
  return Math.sqrt(A.reduce((sum,n,i)=>sum+(n-B[i])**2,0));
};
const statusFor = (a,b) => a.duplicateReview?.[b.id] || b.duplicateReview?.[a.id] || '';
function candidates(){
  const items=inventoryState.materials.filter(m=>m.categoria==='Filamento'&&m.unidad==='g');
  const out=[];
  for(let i=0;i<items.length;i++) for(let j=i+1;j<items.length;j++){
    const a=items[i],b=items[j],na=normalize(a.nombre),nb=normalize(b.nombre),d=colorDistance(a.colorHex,b.colorHex);
    const exactName=na===nb, exactColor=hex(a.colorHex)===hex(b.colorHex);
    const exact=exactName&&exactColor;
    const blackNames=/negro|black|carbon|carb[oó]n/.test(na)&&/negro|black|carbon|carb[oó]n/.test(nb);
    const similar=exact || (d!==null&&d<=48) || (blackNames&&d!==null&&d<=95);
    const wordsA=new Set(na.split(' ')),wordsB=new Set(nb.split(' '));
    const common=[...wordsA].filter(w=>w.length>2&&wordsB.has(w)).length;
    const nameSimilarity=Math.max(0,Math.min(1,common/Math.max(1,Math.max(wordsA.size,wordsB.size))));
    if(!exact&&!similar&&!(nameSimilarity>=.65&&d!==null&&d<=90))continue;
    const kind=exact?'Exacto':(blackNames||d!==null&&d<=48?'Color similar':'Nombre similar');
    const score=exact?100:Math.round(Math.max(nameSimilarity*75,d===null?0:(1-d/442)*100));
    out.push({a,b,d,kind,score,status:statusFor(a,b)});
  }
  return out.sort((x,y)=>y.score-x.score||x.a.nombre.localeCompare(y.a.nombre,'es'));
}
export function renderDuplicateReviewView(container){
  container.innerHTML=`
  <section class="duplicate-review">
    <header class="duplicate-review-intro"><div><p class="eyebrow">CALIDAD DE DATOS · INVENTARIO</p><h2>Revisión de duplicados</h2><p>Encuentra filamentos que podrían estar registrados más de una vez. La detección es orientativa: los colores parecidos no necesariamente son el mismo producto.</p></div><button type="button" class="management-button management-button-secondary" data-refresh-duplicates>Volver a analizar</button></header>
    <div class="duplicate-review-stats" id="duplicateReviewStats"></div>
    <div class="duplicate-review-toolbar"><label>Mostrar <select id="duplicateReviewFilter"><option value="pending">Pendientes</option><option value="all">Todos</option><option value="exact">Duplicados exactos</option><option value="similar">Colores / nombres similares</option><option value="separate">Marcados separados</option></select></label><span id="duplicateReviewCount"></span></div>
    <div id="duplicateReviewList"></div>
    <aside class="duplicate-review-note"><strong>Antes de unir registros</strong><p>Esta revisión no modifica el stock ni fusiona materiales. Una unión real debe reasignar compras, consumos, ajustes y referencias de trabajos al material principal, recalcular existencias y preservar el historial. Por seguridad, primero clasifica los casos aquí.</p></aside>
  </section>`;
  const stats=container.querySelector('#duplicateReviewStats'),list=container.querySelector('#duplicateReviewList'),filter=container.querySelector('#duplicateReviewFilter');
  const persist=async(a,b,status)=>{
    a.duplicateReview={...(a.duplicateReview||{}),[b.id]:status};
    b.duplicateReview={...(b.duplicateReview||{}),[a.id]:status};
    const saved=await saveAppState();
    if(saved===false)throw new Error('Firebase no confirmó el guardado. Mantén la sesión abierta y revisa la conexión.');
  };
  function refresh(){
    const rows=candidates(),pending=rows.filter(r=>!r.status).length,exact=rows.filter(r=>r.kind==='Exacto').length,separate=rows.filter(r=>r.status==='separate').length;
    stats.innerHTML=`<article><span>POSIBLES COINCIDENCIAS</span><strong>${rows.length}</strong></article><article><span>PENDIENTES</span><strong>${pending}</strong></article><article><span>COINCIDENCIAS EXACTAS</span><strong>${exact}</strong></article><article><span>MANTENER SEPARADOS</span><strong>${separate}</strong></article>`;
    const mode=filter.value;
    const visible=rows.filter(r=>mode==='all'||mode==='pending'&&!r.status||mode==='exact'&&r.kind==='Exacto'||mode==='similar'&&r.kind!=='Exacto'||mode==='separate'&&r.status==='separate');
    container.querySelector('#duplicateReviewCount').textContent=visible.length+' casos';
    list.innerHTML=visible.length?visible.map((r,index)=>`<article class="duplicate-review-card">
      <div class="duplicate-review-card-head"><span class="duplicate-review-type ${r.kind==='Exacto'?'is-exact':''}">${r.kind}</span><span class="duplicate-review-score">Coincidencia orientativa: ${r.score}%</span><span class="duplicate-review-state">${r.status==='separate'?'Marcados separados':r.status==='later'?'Revisar después':'Pendiente'}</span></div>
      <div class="duplicate-review-pair">${[r.a,r.b].map(m=>`<div class="duplicate-review-item"><span class="duplicate-review-swatch" style="background:${hex(m.colorHex)||'#c5c9d1'}"></span><div><strong>${esc(m.nombre)}</strong><small>${esc(m.colorHex||'Sin HEX')} · Stock: ${Number(m.stock||0).toLocaleString('es-BO',{maximumFractionDigits:1})} g</small><small>ID: ${esc(m.id)}</small></div></div>`).join('<span class="duplicate-review-versus">VS</span>')}</div>
      <p class="duplicate-review-reason">${r.kind==='Exacto'?'Mismo nombre normalizado y mismo color HEX. Verifica si son registros repetidos.':r.d===null?'Los nombres tienen similitudes; compara fabricante y referencia.':`Distancia RGB aproximada: ${r.d.toFixed(0)} puntos. Compara también acabado, fabricante y referencia.`}</p>
      <div class="duplicate-review-actions"><button type="button" data-review="separate" data-a="${esc(r.a.id)}" data-b="${esc(r.b.id)}">Mantener separados</button><button type="button" data-review="later" data-a="${esc(r.a.id)}" data-b="${esc(r.b.id)}">Revisar después</button><button type="button" class="duplicate-review-reset" data-review="clear" data-a="${esc(r.a.id)}" data-b="${esc(r.b.id)}">Quitar marca</button></div>
    </article>`).join(''):'<div class="inventory-empty"><strong>No hay coincidencias en esta vista</strong><span>Prueba otro filtro o vuelve a analizar después de actualizar los filamentos.</span></div>';
  }
  filter.addEventListener('change',refresh);
  container.querySelector('[data-refresh-duplicates]').addEventListener('click',refresh);
  list.addEventListener('click',async event=>{
    const button=event.target.closest('[data-review]');if(!button)return;
    const a=inventoryState.materials.find(m=>m.id===button.dataset.a),b=inventoryState.materials.find(m=>m.id===button.dataset.b);if(!a||!b)return;
    try{
      const status=button.dataset.review;
      if(status==='clear'){if(a.duplicateReview)delete a.duplicateReview[b.id];if(b.duplicateReview)delete b.duplicateReview[a.id];const saved=await saveAppState();if(saved===false)throw new Error('Firebase no confirmó el guardado.');}
      else await persist(a,b,status);
      refresh();
    }catch(error){window.alert(error.message);}
  });
  window.addEventListener('appstate:loaded',refresh);
  window.addEventListener('inventory:updated',refresh);
  refresh();
}

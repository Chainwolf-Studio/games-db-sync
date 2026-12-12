import {appstoreId,lookupApple} from './appstore-discovery.js';

export function planAppStore(rows,{limit=0,newOnly=false,targets=null}={}){
  if(!Number.isInteger(limit)||limit<0)throw new Error('invalid_limit');
  const headers=(rows[0]||[]).map(h=>String(h).trim());
  if(!headers.includes('appstore_id'))throw new Error('missing_appstore_id');
  const selected=new Map();
  for(let r=1;r<rows.length;r++){
    const id=appstoreId(rows[r][headers.indexOf('appstore_id')])||appstoreId(rows[r][headers.indexOf('url')]);
    if(!id||(targets&&!targets.has(id))||(newOnly&&String(rows[r][headers.indexOf('name')]||'').trim()))continue;
    if(!selected.has(id)){
      if(limit&&selected.size>=limit)continue;
      selected.set(id,[]);
    }
    selected.get(id).push(r);
  }
  return {headers,selected};
}

export async function lookupAppBatch(ids,{fetcher=fetch,wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const unique=[...new Set(ids.map(appstoreId).filter(Boolean))];
  if(!unique.length||unique.length>50)throw new Error('invalid_batch_size');
  for(let attempt=0;attempt<2;attempt++){
    try{
      const results=await lookupApple(unique,{fetcher,timeoutMs:15000});
      const found=new Map();
      for(const app of results){
        const id=appstoreId(app.trackId);
        if(app.wrapperType==='software'&&unique.includes(id)&&app.trackName)found.set(id,app);
      }
      return found;
    }catch(error){
      const retryable=!error.status||error.status===429||error.status>=500;
      if(attempt||!retryable||error.retryAfterMs>30000)throw error;
      await wait(Math.max(3500,error.retryAfterMs||0));
    }
  }
}

export function appleValues(app){
  const icon=app.artworkUrl512||app.artworkUrl100||app.artworkUrl60||undefined;
  const date=new Date(app.releaseDate||NaN);
  const isFree=app.price===0||/free|gratis/i.test(app.formattedPrice||'');
  const category=Array.isArray(app.genres)?app.genres.filter(x=>x&&x.toLowerCase()!=='games').join(', '):'';
  return {
    appstore_id:appstoreId(app.trackId),name:app.trackName,icon,capsule_image:icon,
    url:app.trackViewUrl||`https://apps.apple.com/de/app/id${app.trackId}`,
    publisher:app.artistName||app.sellerName||undefined,developer:app.artistName||app.sellerName||undefined,
    release_date:Number.isNaN(date.getTime())?undefined:date.toISOString().slice(0,10),
    price:isFree?'Free':app.currency==='EUR'?(app.formattedPrice||(Number.isFinite(app.price)?`${app.price.toFixed(2).replace('.',',')} €`:undefined)):undefined,
    rating_count:Number.isSafeInteger(app.userRatingCount)&&app.userRatingCount>=0?app.userRatingCount:undefined,
    rating_score:Number.isFinite(app.averageUserRating)&&app.averageUserRating>=0&&app.averageUserRating<=5?Math.round(app.averageUserRating*10)/10:undefined,
    category:category||app.primaryGenreName||undefined,
    // Keep the existing IAP behavior; never replace a manual IAP cell.
    in_app_purchases:isFree?'TRUE':undefined,
  };
}

export function rowValues(values,headers,row){
  return Object.fromEntries(Object.entries(values).filter(([key,value])=>{
    const c=headers.indexOf(key);
    return c>=0&&value!==undefined&&value!==null&&(!['developer','in_app_purchases'].includes(key)||!String(row[c]??'').trim());
  }));
}

export async function syncAppStoreBatches({rows,protectedRows=rows,limit=0,newOnly=false,targets=null,lookup=lookupAppBatch,save,wait=ms=>new Promise(r=>setTimeout(r,ms)),progress=()=>{},timestamp=()=>new Date().toLocaleString('ro-RO',{timeZone:'Europe/Bucharest'})}){
  const {headers,selected}=planAppStore(rows,{limit,newOnly,targets});
  const ids=[...selected.keys()],total=ids.length;
  let processed=0,unavailable=0,failedBatches=0;
  for(let offset=0;offset<total;offset+=50){
    if(offset)await wait(3500);
    const batch=ids.slice(offset,offset+50);
    let found,error;
    try{found=await lookup(batch);}catch(e){error=e;failedBatches++;found=new Map();}
    const updates=[];
    const now=timestamp();
    for(const id of batch){
      const app=found.get(id);
      if(!app)unavailable++;
      for(const r of selected.get(id)){
        const data=app?{...appleValues(app),sync_status:'OK',last_synced:now}:{sync_status:error?'Eroare temporara Apple; valorile existente pastrate':'Indisponibil in magazinul DE; valorile existente pastrate'};
        updates.push({row:r+1,values:rowValues(data,headers,protectedRows[r]||rows[r])});
      }
    }
    // A Sheet failure propagates immediately. Finished earlier batches stay saved.
    await save(updates,headers);
    processed+=batch.length;
    progress({batch:offset/50+1,batches:Math.ceil(total/50),processed,total,unavailable,failedBatches});
    if(error?.status===429)break;
  }
  return {processed,total,unavailable,failedBatches};
}

import gplay from 'google-play-scraper';
import {google} from 'googleapis';
import {packageId,parseDeveloperUrl} from './playstore-discovery.js';
import {fetchRatedApp,appRatings,completeRatings} from './playstore-ratings.js';
import {trackingValues} from './mobile-tracking.js';

const spreadsheetId='1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const sheetName='PlayStore';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const column=index=>{let s='';for(let n=index+1;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};

function developerUrl(app){
  if(!app.developerId)return '';
  try{return parseDeveloperUrl('https://play.google.com/store/apps/developer?id='+String(app.developerId)).url;}catch{return '';}
}

async function fetchGame(pkg){
  const {app:g,metrics,country}=await fetchRatedApp(pkg,{api:gplay});
  if(!g)return null;
  return {
    sourceUrl:developerUrl(g),
    values:{
      package_id:pkg,name:g.title,publisher:g.developer||'',
      price:g.free?'Free':g.currency==='EUR'&&Number.isFinite(g.price)?`${g.price.toFixed(2).replace('.',',')} €`:undefined,
      is_free:!!g.free,
      rating:metrics.rating,rating_score:metrics.rating,rating_count:metrics.rating_count,
      installs:g.installs||'',min_installs:Number.isFinite(g.minInstalls)?g.minInstalls:'',
      category:g.genre||'',release_date:g.released||'',icon:g.icon||'',capsule_image:g.headerImage||g.icon||'',
      in_app_purchases:g.offersIAP?'TRUE':'FALSE',contains_ads:g.adSupported?'TRUE':'FALSE',version:g.version||'',
      url:g.url||`https://play.google.com/store/apps/details?id=${pkg}`,
      sync_status:completeRatings(metrics)?country==='de'?'OK':`OK — rating ${country.toUpperCase()}`:'Partial — rating indisponibil dupa reincercari; valorile anterioare pastrate',
    },
  };
}

async function main(){
  const limit=Number(process.env.LIMIT||0);
  if(!Number.isInteger(limit)||limit<0)throw new Error('invalid_limit');
  const targets=process.env.TARGET_PACKAGES?new Set(JSON.parse(process.env.TARGET_PACKAGES).map(packageId).filter(Boolean)):null;
  const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_CREDENTIALS),scopes:['https://www.googleapis.com/auth/spreadsheets']});
  const sheets=google.sheets({version:'v4',auth});
  const rows=(await sheets.spreadsheets.values.get({spreadsheetId,range:sheetName,valueRenderOption:'UNFORMATTED_VALUE'})).data.values||[];
  const headers=(rows[0]||[]).map(h=>String(h).trim());
  const col=Object.fromEntries(headers.map((h,i)=>[h,i]));
  if(col.package_id===undefined)throw new Error('missing_package_id');
  const updates=[];
  const add=(row,values)=>{
    for(const [key,value]of Object.entries(values))if(col[key]!==undefined&&value!==undefined&&value!==null)updates.push({range:`${sheetName}!${column(col[key])}${row}`,values:[[value]]});
  };
  const flush=async()=>{
    if(!updates.length)return;
    await sheets.spreadsheets.values.batchUpdate({spreadsheetId,requestBody:{valueInputOption:'RAW',data:updates}});
    updates.length=0;
  };
  const now=new Date().toLocaleString('ro-RO',{timeZone:'Europe/Bucharest'});
  let attempted=0,failed=0;
  for(let r=1;r<rows.length;r++){
    if(limit&&attempted>=limit)break;
    const pkg=packageId(rows[r][col.package_id])||packageId(rows[r][col.url]);
    if(!pkg)continue;
    const track=sourceUrl=>trackingValues({headers,row:rows[r],sourceUrl,timestamp:()=>now,flag:'in_main_playstore'});
    const saved=appRatings({score:rows[r][col.rating]||rows[r][col.rating_score],ratings:rows[r][col.rating_count]});
    if((targets&&!targets.has(pkg))||(process.env.NEW_ONLY==='1'&&String(rows[r][col.name]||'').trim())||(process.env.MISSING_RATINGS_ONLY==='1'&&completeRatings(saved))){
      add(r+1,track(''));
      if(updates.length>=500)await flush();
      continue;
    }
    attempted++;
    let result;
    try{result=await fetchGame(pkg);}catch{result=null;}
    if(result){
      add(r+1,{...result.values,...track(result.sourceUrl),last_synced:now});
      console.log('Intrare Play Store actualizata.');
    }else{
      failed++;
      add(r+1,{...track(''),sync_status:'Eroare — preluare indisponibila; valorile anterioare pastrate'});
      console.log('Preluare indisponibila; valorile existente sunt pastrate.');
    }
    // Commit each completed item so a later network timeout cannot discard it.
    await flush();
    await sleep(1500);
  }
  await flush();
  console.log('Sincronizarea Play Store s-a incheiat; detaliile sunt in sync_status.');
  if(failed)process.exitCode=1;
}

main().catch(()=>{console.error('Sincronizarea Play Store a esuat.');process.exitCode=1;});

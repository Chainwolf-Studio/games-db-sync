import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {google} from 'googleapis';
import {packageId} from './playstore-discovery.js';

const file=path.join(process.env.RUNNER_TEMP,'playstore-repair-baseline.json');
const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_CREDENTIALS),scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
const sheets=google.sheets({version:'v4',auth});
const read=async()=>{
  const r=await sheets.spreadsheets.values.batchGet({spreadsheetId:'1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k',ranges:["'PlayStore'","'PlayStore Developers'","'AppStore Developers'"]});
  return r.data.valueRanges.map(x=>x.values||[]);
};
try{
  if(process.argv[2]==='capture'){
    await fs.writeFile(file,JSON.stringify(await read()));
    console.log('Baseline captured without publishing spreadsheet contents.');
  }else{
    const before=JSON.parse(await fs.readFile(file,'utf8')),after=await read();
    assert.deepEqual(after.map(x=>x[0]),before.map(x=>x[0]));
    const old=before[0],rows=after[0],headers=old[0].map(String);
    const owned=new Set(['package_id','url','name','publisher','price','is_free','rating','rating_score','rating_count','installs','min_installs','category','release_date','icon','capsule_image','in_app_purchases','contains_ads','version','sync_status','last_synced','source_developer_url','discovered_at','in_main_playstore']);
    for(let i=1;i<old.length;i++)for(let c=0;c<headers.length;c++){
      const key=headers[c].trim(),value=String(old[i][c]??'');
      if(!owned.has(key)||(['discovered_at','source_developer_url'].includes(key)&&value))assert.equal(String(rows[i]?.[c]??''),value);
      if(['rating','rating_score','rating_count'].includes(key)&&value.trim())assert(String(rows[i]?.[c]??'').trim());
    }
    for(const row of rows.slice(1)){
      if(!packageId(row[headers.indexOf('package_id')])&&!packageId(row[headers.indexOf('url')]))continue;
      if(headers.includes('in_main_playstore'))assert.equal(String(row[headers.indexOf('in_main_playstore')]).toUpperCase(),'TRUE');
      if(headers.includes('discovered_at'))assert(String(row[headers.indexOf('discovered_at')]||'').trim());
    }
    for(const source of after.slice(1)){
      const h=source[0].map(String);
      if(!h.includes('name'))continue;
      for(const row of source.slice(1))if(!['0','false','no','nu'].includes(String(row[h.indexOf('enabled')]??'').trim().toLowerCase())&&String(row[h.indexOf('sync_status')]||'')==='OK'&&Number(row[h.indexOf('games_found')])>0)assert(String(row[h.indexOf('name')]||'').trim());
    }
    console.log('Verified: existing columns tracked, developer names populated, dates and manual values preserved, no saved ratings erased.');
    await fs.unlink(file);
  }
}catch{console.error('Play Store repair verification failed; no private data has been printed.');process.exitCode=1;}

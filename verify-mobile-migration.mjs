import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {google} from 'googleapis';
import {packageId} from './playstore-discovery.js';
import {appstoreId,discoverApple} from './appstore-discovery.js';

const filename=path.join(process.env.RUNNER_TEMP,'mobile-migration-baseline.json');
const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_CREDENTIALS),scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
const sheets=google.sheets({version:'v4',auth});
const configs=[['PlayStore','package_id',packageId],['AppStore','appstore_id',appstoreId]];
const owned=new Set(['package_id','appstore_id','url','name','publisher','price','is_free','rating','rating_count','rating_score','installs','min_installs','category','release_date','icon','capsule_image','in_app_purchases','contains_ads','version','sync_status','last_synced']);
const read=async()=>{
  const response=await sheets.spreadsheets.values.batchGet({spreadsheetId:'1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k',ranges:configs.map(([title])=>`'${title}'`)});
  return response.data.valueRanges.map(x=>x.values||[]);
};
try{
  if(process.argv[2]==='capture'){
    const apple=await discoverApple('1481830022');
    assert(apple.ids.length>0);
    assert.equal(apple.capped,false);
    // The catalog count comes from the fixed public Apple developer, not the Sheet.
    console.log('Apple public developer catalog: '+apple.ids.length+' entries.');
    await fs.writeFile(filename,JSON.stringify({rows:await read(),appleIds:apple.ids}));
    console.log('Baseline captured without publishing spreadsheet contents.');
  }else{
    const before=JSON.parse(await fs.readFile(filename,'utf8')), after=await read();
    for(let s=0;s<configs.length;s++){
      const [title,key,parseId]=configs[s], old=before.rows[s], rows=after[s], headers=old[0];
      assert.deepEqual(rows[0],headers);
      const counts=list=>{
        const out=new Map();
        for(const row of list.slice(1)){
          const id=parseId(row[headers.indexOf(key)])||parseId(row[headers.indexOf('url')]);
          if(id)out.set(id,(out.get(id)||0)+1);
        }
        return out;
      };
      const oldCounts=counts(old),newCounts=counts(rows);
      for(const [id,n] of newCounts)assert(n<=Math.max(1,oldCounts.get(id)||0));
      for(let r=1;r<old.length;r++)for(let c=0;c<headers.length;c++){
        if(String(headers[c]).trim()==='developer' && !String(old[r]?.[c]||'').trim()) continue;
        if(!owned.has(String(headers[c]).trim())) assert.equal(String(rows[r]?.[c]||''),String(old[r]?.[c]||''));
      }
      for(let r=old.length;r<rows.length;r++)assert(String(rows[r][headers.indexOf('name')]||'').trim());
      if(title==='AppStore')for(const id of before.appleIds)assert(newCounts.has(id));
    }
    console.log('Verified: main schemas and manual cells preserved, new entries populated, no new duplicates, Apple catalog present.');
    await fs.unlink(filename);
  }
}catch{
  console.error('Mobile migration verification failed; no private data has been printed.');
  process.exitCode=1;
}

import {google} from 'googleapis';
import {appstoreId} from './appstore-discovery.js';
import {syncAppStoreBatches} from './appstore-sync.js';

const spreadsheetId='1BSMwXovXJxuX8XyfQA5kxZJPT54Kgkpzg4APXDTZb7k';
const column=index=>{let s='';for(let n=index+1;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};

async function main(){
  const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_CREDENTIALS),scopes:['https://www.googleapis.com/auth/spreadsheets']});
  const sheets=google.sheets({version:'v4',auth});
  const [values,formulas]=await Promise.all([
    sheets.spreadsheets.values.get({spreadsheetId,range:'AppStore',valueRenderOption:'UNFORMATTED_VALUE'}),
    sheets.spreadsheets.values.get({spreadsheetId,range:'AppStore',valueRenderOption:'FORMULA'}),
  ]);
  const rows=values.data.values||[],protectedRows=formulas.data.values||[];
  const targets=process.env.TARGET_PACKAGES?new Set(JSON.parse(process.env.TARGET_PACKAGES).map(appstoreId).filter(Boolean)):null;
  const result=await syncAppStoreBatches({rows,protectedRows,targets,limit:Number(process.env.LIMIT||0),newOnly:process.env.NEW_ONLY==='1',
    save:async(updates,headers)=>{
      const data=updates.flatMap(({row,values})=>Object.entries(values).map(([key,value])=>({range:`AppStore!${column(headers.indexOf(key))}${row}`,values:[[value]]})));
      if(data.length)await sheets.spreadsheets.values.batchUpdate({spreadsheetId,requestBody:{valueInputOption:'RAW',data}});
    },
    progress:({batch,batches,processed,total,unavailable})=>console.log(`App Store: lot ${batch}/${batches} salvat; ${processed}/${total} ID-uri verificate; indisponibile: ${unavailable}.`),
  });
  if(!result.total)console.log('App Store: nicio intrare de actualizat pentru optiunile selectate.');
  if(result.failedBatches)process.exitCode=1;
}

main().catch(()=>{console.error('Sincronizarea App Store a esuat; loturile deja salvate sunt pastrate.');process.exitCode=1;});

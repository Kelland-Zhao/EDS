import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const day='2026-12-24';
const first='[A班] 检查 | 【设备维修】：调整 (维修15分钟)';
const added='[B班][早班补录] 漏油 | 【设备维修】：更换油封 (维修60分钟)';
function fixture() {
  const top=[['日期','车间','机型','标准机台号','UPDT','MDT / SPL / PM / CO','周期报警记录','交班记录 (含维修时间)','SDM 会议跟进','⏱️ MDT 对账结论'],
    [day,'TB1','HIM','H1','15%','MDT: 1.50h','无',first,'保留','']];
  const shift=[], writes=[];
  const sheet=grid=>({
    getLastRow:()=>grid.length,getLastColumn:()=>grid[0].length,
    getRange:(r,c,n=1,m=1)=>{
      const values=()=>grid.slice(r-1,r-1+n).map(row=>row.slice(c-1,c-1+m));
      function put(value){writes.push([r,c]);grid[r-1][c-1]=value;}
      return {getValues:values,getDisplayValues:values,getValue:()=>grid[r-1][c-1],
        getFormula:()=>String(grid[r-1][c-1]).startsWith('=')?grid[r-1][c-1]:'',
        setValue:put,createTextFinder:original=>({
          matchEntireCell(){return this;},matchCase(){return this;},matchFormulaText(){return this;},
          useRegularExpression(){return this;},
          replaceAllWith(value){
            if(grid[r-1][c-1]!==original)return 0;
            put(value);return 1;
          }
        })};
    }
  });
  const ctx={console,ScriptApp:{AuthMode:{FULL:{}}},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    SpreadsheetApp:{flush(){},openById:()=>({getSheetByName:name=>sheet(name==='Sheet1'?top:shift)})}};
  for (const file of ['UpdtTop5BackfillBackend.js','UpdtTop5Preview.js','UpdtTop5Sync.js'])
    vm.runInNewContext(fs.readFileSync(new URL(file,import.meta.url),'utf8'),ctx);
  shift.push(Array.from(ctx.UPDT_RECORD_FIELDS),ctx.buildShiftRecordRow_({date:day,workshop:'TB1',machineType:'HIM',
    machineNo:'H1',shift:'B班',problemDesc:'漏油',processDesc:'更换油封',category:'设备维修',minutes:60},'季勇','20261225080000-P-abc12345-B'));
  const run=()=>ctx.syncUpdtPreviewBackfills({triggerUid:'1',authMode:ctx.ScriptApp.AuthMode.FULL});
  return {ctx,run,top,shift,writes};
}
test('late Retool batch, safe repeated runs and second Retool refresh',()=>{
  const {run,top,shift,writes}=fixture();
  const row=top.pop();
  run();assert.equal(writes.length,0);
  top.push(row);run();run();
  assert.equal(row[7],first+'\n'+added);
  assert.match(row[9],/1.25 小时/);
  assert.deepEqual(writes,[[2,8],[2,10]]);
  row[7]='无';run();
  assert.equal(row[7],added);
  assert.equal(row[8],'保留');
  assert.equal(shift.length,2);
});
test('Retool already included the event without a marker, only J needs updating',()=>{
  const {run,top,writes}=fixture();
  const raw=added.replace('[早班补录]','');
  top[1][7]=raw;run();run();
  assert.equal(top[1][7],raw);
  assert.deepEqual(writes,[[2,10]]);
  assert.match(top[1][9],/1.00 小时/);
});
test('ignores regular backfills, ambiguous targets, formulas and manual J',()=>{
  for(const change of [
    f=>f.shift[1][0]='20261225080000-abc12345-B', f=>f.top.push(f.top[1].slice()),
    f=>f.top[1][7]='=A1',f=>f.top[1][9]='人工备注',f=>f.top[1][5]='无',
    f=>f.top[1][1]='TB2',f=>f.top[1][2]='ENG',f=>f.top[1][0]='2026-12-23']){
    const f=fixture();change(f);f.run();assert.equal(f.writes.length,0);
  }
});
test('multiple shifts, duplicate source, stale J after partial failure',()=>{
  const {run,top,shift,writes}=fixture();
  shift.push(shift[1].slice(),shift[1].slice());
  shift[3][0]='20261225080100-P-ff123456-B';shift[3][1]='C班';
  top[1][7]='';run();run();
  assert.equal(top[1][7],added+'\n'+added.replace('B班','C班'));
  top[1][9]='';run();assert.match(top[1][9],/2.00 小时/);
  assert.deepEqual(writes,[[2,8],[2,10],[2,10]]);
});
test('rejects unauthenticated invocation and moved columns',()=>{
  const f=fixture();
  assert.throws(()=>f.ctx.syncUpdtPreviewBackfills());
  assert.throws(()=>f.ctx.syncUpdtPreviewBackfills({triggerUid:'1',authMode:'FULL'}));
  f.top[0].reverse();
  assert.throws(f.run);assert.equal(f.writes.length,0);
});
test('if Retool changes the row during a check, do not replace new text',()=>{
  const f=fixture();
  const plan=f.ctx.updtSyncPlan_;
  f.ctx.updtSyncPlan_=(...args)=>{
    const result=plan(...args);
    f.top[1][7]='[C班] 其他处理 (维修15分钟)';
    return result;
  };
  assert.equal(f.run().conflicts,1);
  assert.equal(f.writes.length,0);
});
test('timer honors changed MDT without appending, and protects J formulas',()=>{
  const f=fixture();
  f.run();
  f.top[1][5]='MDT: 3.50h';
  f.run();
  assert.deepEqual(f.writes,[[2,8],[2,10],[2,10]]);
  assert.match(f.top[1][9],/漏报异常/);
  f.top[1][9]='=A1';
  f.top[1][7]='无';
  f.run();
  assert.equal(f.writes.length,3);
});
test('Retool machine prefix and decimal minutes do not produce a second event',()=>{
  const f=fixture();
  const plain='[B班] 【H1】 漏油 | 【设备维修】：更换油封 (维修60.0分钟)';
  f.top[1][7]=plain;
  f.run();
  assert.equal(f.top[1][7],plain);
  assert.match(f.top[1][9],/1.00 小时/);
});
test('conflicting duplicate master IDs and indistinguishable partial lines are left for review',()=>{
  const f=fixture();
  const copy=f.shift[1].slice();
  copy[3]='另一问题';
  f.shift.push(copy);
  assert.equal(f.run().conflicts,1);
  assert.equal(f.writes.length,0);
  f.shift.pop();
  f.top[1][7]='[B班] 漏油 | 【设备维修】：更换油封';
  assert.equal(f.run().conflicts,1);
  assert.equal(f.writes.length,0);
});

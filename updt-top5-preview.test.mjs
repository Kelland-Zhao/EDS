import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = name => fs.readFileSync(new URL(name, import.meta.url),'utf8');
const day = '2026-12-23';
const aem = [1,2,3].map(Shift => ({
  Shift, Workcenter:'H1', WorkcenterGroup:'HIM', process:'IM', FocusFactory:1111,
  Period:202612, ProdDate:day, PlantAvailableTime:8, Prod_Hours:6, NetRuntime:5, MDT:0.5, PM:1, CO:1
}));
const shifts = [{工序:'INJ', 提交日期:day, 机台号:'V1', 班次:'A班', 编号:'123-B',
  问题描述:'检查', 处理过程:'【设备维修】：调整\n【模具维修】：', 维修时间:60}];
const plan = [{Workcenter:'V1', 'New Formed Cell':'', 'HIM/Auto':'H1'}];
const top = [['日期','车间','机型','标准机台号','UPDT','MDT / SPL / PM / CO','交班记录 (含维修时间)','⏱️ MDT 对账结论']];
function setup(rows=aem, original=top, email='yong_ji@colpal.com') {
  const grid = list => [Object.keys(list[0]),...list.map(Object.values)];
  const data = {SourceData:grid(rows),Shift_Records:grid(shifts),Workcenter:grid(plan),Sheet1:original};
  const ctx = {
    NPI_WORKCENTER_SS_ID:'plan', Session:{getActiveUser:()=>({getEmail:()=>email})},
    Utilities:{formatDate:()=> '2026-12-25'},
    DriveApp:{getFileById:()=>({getLastUpdated:()=>new Date(0)})},
    SpreadsheetApp:{openById:()=>({getSheetByName:name=>{
      const a=data[name];
      return {appendRow:row=>a.push(row),getLastRow:()=>a.length,getLastColumn:()=>a[0].length,
        getRange:(r,c,n,m)=>{
          const get=()=>a.slice(r-1,r-1+n).map(row=>row.slice(c-1,c-1+m));
          return {getValues:get,getDisplayValues:get,setValue:v=>{a[r-1][c-1]=v;}};
        }};
    }})}
  };
  vm.runInNewContext(read('UpdtTop5BackfillBackend.js')+read('UpdtTop5Preview.js'),ctx);
  ctx.tables=data;
  ctx.LockService={getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})};
  ctx.SpreadsheetApp.flush=()=>{};
  ctx.Utilities.getUuid=()=>String(data.Shift_Records.length);
  return ctx;
}
function run(ctx) {return JSON.parse(ctx.previewUpdtTop5('季勇',day));}
test('independent date, weighted totals, mapped shifts, no writable row',()=>{
  const res=run(setup());
  assert.equal(res.rows.length,1);
  const r=res.rows[0];
  assert.equal(r.updt,'12.50%');
  assert.equal(r.standard,'16.67%');
  assert.equal(r.mdtSummary,'MDT: 1.50h, SPL: 1.50h, PM: 12.50%, CO: 12.50%');
  assert.equal(r.handover,'[A班][早班补录] 【V1】 检查 | 【设备维修】：调整 (维修60分钟)');
  assert.match(r.reconciliation,/相符/);
  assert.equal(r.rowNumber,undefined);
  assert.equal(res.originalCount,0);
});
test('top five per group, zero production and excluded groups do not rank',()=>{
  const rows=Array.from({length:7},(_,i)=>aem.map(r=>({...r,Workcenter:'M'+i,NetRuntime:i}))).flat();
  rows.push(...['DEC','OPK','Dummy'].map(WorkcenterGroup=>({...aem[0],WorkcenterGroup})),
    {...aem[0],Prod_Hours:0},{...aem[0],WorkcenterGroup:'6AX',NetRuntime:5.9});
  const res=run(setup(rows));
  assert.equal(res.rows.map(r=>r.machineNo).join(','),'M0,M1,M2,M3,M4');
});
test('shows original-only and changed rows without falling back to latest day',()=>{
  const res=run(setup(aem,[...top,[day,'TB1','HIM','H1','10%','','',''],[day,'TB1','HIM','H2'],['2026-12-22','TB1','HIM','H3']]));
  assert.equal(res.originalCount,2);
  assert.match(res.rows[0].difference,/UPDT/);
  assert.equal(res.onlyOriginal[0].machineNo,'H2');
});
test('reject impersonation, bad dates, incomplete shifts and bad numeric inputs',()=>{
  assert.equal(run(setup(aem,top,'unknown@colpal.com')).ok,false);
  assert.equal(JSON.parse(setup().previewUpdtTop5('季勇','2026-02-30')).ok,false);
  assert.equal(run(setup(aem.slice(1))).ok,false);
  assert.equal(run(setup(aem.map(r=>({...r,MDT:''})))).ok,false);
  assert.equal(run(setup(aem.map(({CO,...r})=>r))).ok,false);
});
test('preview UI is isolated and escapes source text',()=>{
  const ctx={$:()=>({ready:()=>{}}),document:{}};
  vm.runInNewContext(read('UpdtTop5Backfill-js.html').replace(/<\/?script>/g,''),ctx);
  const html=ctx.renderUpdtPreview({date:day,rows:[{machineNo:'<img>',handover:'<b>'}],onlyOriginal:[],originalCount:0});
  assert.match(html,/&lt;img&gt;/);
  assert.doesNotMatch(html,/btn-open-backfill|<b>/);
  assert.match(read('UpdtTop5Backfill.html'),/id="updtPreviewDate"/);
});
test('date serials, shuffled columns and archived months',()=>{
  const ctx=setup(aem.map(({ProdDate,...r})=>({ProdDate:46379,...r})));
  assert.equal(run(ctx).rows.length,1);
  assert.notEqual(ctx.updtPreviewSource_('2026-11-30','2026-12-25'),ctx.updtPreviewSource_(day,'2026-12-25'));
});
test('reject duplicate original and changing source version',()=>{
  const row=[day,'TB1','HIM','H1'];
  assert.equal(run(setup(aem,[...top,row,row])).ok,false);
  const ctx=setup();
  let i=0;
  ctx.DriveApp.getFileById=()=>({getLastUpdated:()=>new Date(i++)});
  assert.match(run(ctx).error,/读取期间/);
});
test('tie at position five uses machine number and is flagged',()=>{
  const rows=['F','E','D','C','B','A'].flatMap(w=>aem.map(r=>({...r,Workcenter:w})));
  const result=run(setup(rows));
  assert.equal(result.rows.map(r=>r.machineNo).join(''),'ABCDE');
  assert.ok(result.rows.every(r=>r.tie));
});

const headers=["编号","班次","机台号","问题描述","处理过程","状态","维修人","维修时间","故障代码","工单号","交接人","提交日期","是否转保养","填写人","车间","工序","参与人数","机型","是否已安排PM跟进","是否需要填写故障报告","是否跟随","判断是否最后","直接原因","建议措施"];
function writable() {
  const ctx=setup(aem,[top[0]]);
  ctx.tables.Shift_Records=[headers.slice()];
  return ctx;
}
const payload={preview:true,date:day,workshop:'TB1',machineType:'HIM',machineNo:'H1',
  shift:'B班',category:'设备维修',problemDesc:'漏油',processDesc:'更换油封',status:'已解决/ Solved',minutes:60};
function save(ctx,patch={}) {return JSON.parse(ctx.submitUpdtTop5Backfill('季勇',{...payload,...patch}));}
function load(ctx){return JSON.parse(ctx.getUpdtTop5BackfillData('季勇',day));}
function retool(ctx,text='无',machine='H1'){
  ctx.tables.Sheet1.push([day,'TB1','HIM',machine,'12.50%','MDT: 1.50h',text,'旧结论']);
}
test('missing date: commit to master only, retry once, permit another shift',()=>{
  const c=writable();
  const r=save(c);
  assert.equal(r.ok,true,r.error);
  assert.ok(r.masterOnly);
  assert.match(r.updatedRow.reconciliation,/相符/);
  assert.equal(save(c).duplicate,true);
  assert.equal(c.tables.Shift_Records.length,2);
  assert.equal(c.tables.Shift_Records[1][11],'2026/12/23');
  assert.match(c.tables.Shift_Records[1][0],/-B$/);
  assert.equal(save(c,{shift:'C班'}).ok,true);
  assert.equal(c.tables.Shift_Records.length,3);
  assert.equal(c.tables.Sheet1.length,1);
  assert.equal(run(c).rows[0].handover.split('早班补录').length,3);
});
test('Retool replay with missing, plain or repeated tagged line counts once and preserves original',()=>{
  for(const variant of ['missing','plain','twice']){
    const c=writable();
    assert.ok(save(c).ok);
    const line=c.formatHandoverAppendLine_(payload);
    const orig='[A班] 检查 (维修15分钟)';
    const text=[orig,...(variant==='missing'?[]:variant==='plain'?[line.replace('[早班补录]','')]:[line,line])].join('\n');
    retool(c,text);
    const row=load(c).rows[0];
    assert.equal(row.handover,orig+'\n'+line);
    assert.match(row.reconciliation,/1.25 小时/);
    assert.equal(c.tables.Sheet1[1][6],text);
    assert.equal(save(c,{preview:false,rowNumber:2}).duplicate,true);
    assert.equal(c.tables.Shift_Records.length,2);
  }
});
test('Retool arriving during form entry, stale candidate, invalid identity and schema fail closed',()=>{
  const c=writable();
  assert.equal(save(c,{machineNo:'X'}).ok,false);
  c.Session.getActiveUser=()=>({getEmail:()=>''});
  assert.equal(save(c).ok,false);
  c.Session.getActiveUser=()=>({getEmail:()=>'yong_ji@colpal.com'});
  c.tables.Shift_Records[0].reverse();
  assert.equal(save(c).ok,false);
  c.tables.Shift_Records[0].reverse();
  retool(c);
  assert.equal(save(c).ok,false);
  assert.equal(c.tables.Shift_Records.length,1);
});
test('a backfilled machine outside later ranking stays visible without inventing a Top5 row',()=>{
  const c=writable();
  assert.ok(save(c).ok);
  retool(c,'无','H2');
  const r=load(c);
  assert.equal(r.rows.length,1);
  assert.equal(r.unlisted[0].machineNo,'H1');
  assert.match(r.unlisted[0].handover,/漏油/);
});
test('preview action only for dates with zero original rows',()=>{
  const ctx={$:()=>({ready:()=>{}}),document:{}};
  vm.runInNewContext(read('UpdtTop5Backfill-js.html').replace(/<\/?script>/g,''),ctx);
  const c=writable();
  assert.match(ctx.renderUpdtPreview(run(c)),/btn-preview-backfill/);
  retool(c);
  assert.doesNotMatch(ctx.renderUpdtPreview(run(c)),/btn-preview-backfill/);
});
test('repeated Retool batch displays one machine, flags conflict, leaves source untouched',()=>{
  const c=writable();
  assert.ok(save(c).ok);
  retool(c); retool(c);
  const result=load(c);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].duplicateSource,true);
  assert.equal(result.rows[0].handover.match(/漏油/g).length,1);
  assert.equal(c.tables.Sheet1.length,3);
  assert.equal(save(c,{preview:false,shift:'A班'}).ok,false);
});
test('lost response after append: retry cannot add another record',()=>{
  const c=writable();
  c.SpreadsheetApp.flush=()=>{throw new Error('timeout');};
  assert.equal(save(c).ok,false);
  c.SpreadsheetApp.flush=()=>{};
  assert.equal(save(c).duplicate,true);
  assert.equal(c.tables.Shift_Records.length,2);
});
test('same shift different work remains separate and replay does not write to Sheet1',()=>{
  const c=writable();
  assert.ok(save(c).ok);
  assert.ok(save(c,{problemDesc:'温度异常'}).ok);
  retool(c);
  const before=JSON.stringify(c.tables.Sheet1);
  assert.equal(save(c,{preview:false}).duplicate,true);
  assert.equal(JSON.stringify(c.tables.Sheet1),before);
  assert.match(load(c).rows[0].reconciliation,/合计 2.00/);
});
test('preserve URLs and multiline process details when merging master records',()=>{
  const c=writable();
  assert.ok(save(c,{processDesc:'检查：\n更换油封'}).ok);
  retool(c);
  assert.match(load(c).rows[0].handover,/检查：\n更换油封/);
  assert.match(run(c).rows[0].handover,/检查：\n更换油封/);
});
test('only preview saves carry the timer marker, with the standard -B suffix',()=>{
  const c=writable();
  assert.match(save(c).recordId,/-P-[^-]+-B$/);
  retool(c);
  assert.doesNotMatch(save(c,{preview:false,shift:'A班'}).recordId,/-P-/);
});

// Install as a time-driven trigger (every 15 minutes) in the Apps Script
// editor only after approval. No doGet hook: /dev and /exec share the sheets.
function syncUpdtPreviewBackfills(e) {
  if (!e || !e.triggerUid || e.authMode !== ScriptApp.AuthMode.FULL) {
    throw new Error('仅允许已安装的定时触发器调用');
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return {busy:true};
  try {
    var shift = SpreadsheetApp.openById(UPDT_TOP5_SHIFT_SS_ID).getSheetByName(UPDT_TOP5_SHIFT_SHEET_NAME);
    var top = SpreadsheetApp.openById(UPDT_TOP5_SS_ID).getSheetByName(UPDT_TOP5_SHEET_NAME);
    var groups = updtSyncGroups_(shift);
    var stats = {machines:groups.size,waiting:0,conflicts:0,updated:0,unchanged:0};
    if (groups.size) {
      var index = updtSyncIndex_(top);
      groups.forEach(function(group,key) {
        if (!index.has(key)) {stats.waiting++;return;}
        var row = index.get(key);
        if (!row || group.invalid || group.type !== row.type) {
          stats.conflicts++;
          return;
        }
        stats[updtSyncOne_(top,row,group)]++;
      });
    }
    console.log(JSON.stringify(stats));
    return stats;
  } finally {
    lock.releaseLock();
  }
}

function updtSyncKey_(day,workshop,machine) {
  return JSON.stringify([normalizeUpdtDateYmd_(day),workshop,machine]);
}

// Keep the master as the durable queue. Include older dates so a delayed or
// repeated Retool refresh can be repaired without a second copy of the data.
function updtSyncGroups_(sheet) {
  var headers = sheet.getRange(1,1,1,UPDT_RECORD_FIELDS.length).getValues()[0];
  if (UPDT_RECORD_FIELDS.some(function(f,i){return f!==headers[i];})) throw new Error('交班主库 A:X 表头异常');
  var map = buildUpdtHeaderMap_(headers);
  var groups = new Map(), count = sheet.getLastRow()-1;
  if (count<=0) return groups;
  var records=new Map();
  var marker = /^\d{14}-P-[0-9a-f]{8}-B$/i;
  var ids = sheet.getRange(2,map['编号']+1,count,1).getValues();
  for (var start=0;start<count;start+=1000) {
    var end=Math.min(start+1000,count);
    if (!ids.slice(start,end).some(function(r){return marker.test(r[0]);})) continue;
    sheet.getRange(start+2,1,end-start,headers.length).getValues().forEach(function(r) {
      function field(name){return r[map[name]];}
      if (!marker.test(field('编号')) || field('工序')!=='INJ') return;
      var day=normalizeUpdtDateYmd_(field('提交日期'));
      if (!day || !field('机台号') || !['TB1','TB2'].includes(field('车间'))) return;
      var key=updtSyncKey_(day,field('车间'),field('机台号'));
      if (!groups.has(key)) groups.set(key,{type:field('机型'),machine:field('机台号'),lines:new Map()});
      var group=groups.get(key);
      var action=updtActionText_(field('处理过程')), minutes=Number(field('维修时间'));
      if (!group.type || group.type!==field('机型') || !UPDT_VALID_SHIFTS.includes(field('班次')) ||
          !field('问题描述') || !action || !Number.isInteger(minutes) || minutes<1 || minutes>1440) {
        group.invalid=true;
        return;
      }
      var line='['+field('班次')+'][早班补录] '+field('问题描述')+' | '+action+' (维修'+minutes+'分钟)';
      var eventKey=updtLineKey_(line,group.machine);
      var previous=records.get(field('编号'));
      if (previous && (previous.group!==group || previous.eventKey!==eventKey)) {
        previous.group.invalid=group.invalid=true;
      }
      records.set(field('编号'),{group:group,eventKey:eventKey});
      group.lines.set(eventKey,line);
    });
  }
  return groups;
}

function updtSyncIndex_(sheet) {
  var values=sheet.getRange(1,1,sheet.getLastRow(),10).getValues();
  var headers=values[0];
  var expected=['日期','车间','机型','标准机台号','UPDT','MDT / SPL / PM / CO','周期报警记录','交班记录 (含维修时间)','SDM 会议跟进','⏱️ MDT 对账结论'];
  if (expected.some(function(f,i){return headers[i]!==f;})) throw new Error('Top5 原表 A:J 表头异常');
  var index=new Map();
  values.slice(1).forEach(function(r,i) {
    var key=updtSyncKey_(r[0],r[1],r[3]);
    index.set(key,index.has(key)?null:{key:key,type:r[2],number:i+2,summary:r[5],text:r[7],result:r[9]});
  });
  return index;
}

// Preserve the original H byte-for-byte, including non-tagged Retool lines.
// Only append missing events. Never rewrite an existing event to add a tag.
function updtSyncPlan_(row,group) {
  var mdt=parseSystemMdtHours_(row.summary);
  if (mdt===null || typeof row.text!=='string' || typeof row.result!=='string') return null;
  if (row.result && !/^【核对】：系统 [\d.]+ 小时 vs 交班合计 [\d.]+ 小时。\r?\n【结论】：(MDT与维修时间相符|漏报异常：系统时长远大于交班维修！|多报异常：交班合计报修远大于系统记录！)$/.test(row.result)) return null;
  var text=row.text.trim()==='无'?'':row.text;
  var seen=new Set();
  var lines=text.trim()?text.split(/\r?\n(?=\[[ABC]班\])/):[];
  for (var i=0;i<lines.length;i++) {
    var key=updtLineKey_(lines[i],group.machine);
    // An incomplete or edited event may already be the requested backfill.
    // Never infer that it is safe to append or recalculate in that case.
    if (!/^\[[ABC]班\].*\(维修\d+(?:\.\d+)?分钟\)$/.test(key)) return null;
    var description=key.replace(/\(维修[\d.]+分钟\)$/,'');
    if (!group.lines.has(key) && Array.from(group.lines.keys()).some(function(k){
      return k.replace(/\(维修[\d.]+分钟\)$/,'')===description;
    })) return null;
    if (group.lines.has(key) && seen.has(key)) return null;
    seen.add(key);
  }
  group.lines.forEach(function(line,key){
    if (!seen.has(key)) text+=(text && !text.endsWith('\n')?'\n':'')+line;
  });
  return {text:text,result:recomputeMdtReconciliation_(mdt,sumShiftMinutesFromHandover_(text))};
}

function updtSyncReplace_(cell,oldValue,newValue) {
  if (cell.getFormula() || cell.getValue()!==oldValue) return false;
  if (!oldValue) {
    cell.setValue(newValue);
  } else {
    // The script lock cannot block Retool. Require an exact old value at replacement.
    var changed=cell.createTextFinder(oldValue).matchEntireCell(true).matchCase(true)
      .matchFormulaText(true).useRegularExpression(false).replaceAllWith(newValue);
    if (changed!==1) return false;
  }
  SpreadsheetApp.flush();
  return cell.getValue()===newValue;
}

function updtSyncOne_(sheet,row,group) {
  var plan=updtSyncPlan_(row,group);
  if (!plan) return 'conflicts';
  if (row.text===plan.text && row.result===plan.result) return 'unchanged';
  var h=sheet.getRange(row.number,8), j=sheet.getRange(row.number,10);
  function stillCurrent(expectedH) {
    var current=sheet.getRange(row.number,1,1,10).getValues()[0];
    return updtSyncKey_(current[0],current[1],current[3])===row.key && current[2]===row.type &&
      current[5]===row.summary && current[7]===expectedH && current[9]===row.result &&
      !h.getFormula() && !j.getFormula();
  }
  if (!stillCurrent(row.text)) return 'conflicts';
  if (row.text!==plan.text && !updtSyncReplace_(h,row.text,plan.text)) return 'conflicts';
  if (row.result!==plan.result && (!stillCurrent(plan.text) || !updtSyncReplace_(j,row.result,plan.result))) return 'conflicts';
  return 'updated';
}

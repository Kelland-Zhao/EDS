// Read-only simulation. Never pass a candidate to the Sheet1 submission path.
function updtPreviewSource_(date, today) {
  var archives = [
    '1_vWImIpjTvUfDVY-s9Ij5Ajg5h-ayQ8XUbGcN5sEO68',
    '1yTkY1yz4zwiXCzSI8DiHSxWYu4CmBkzsQcKH1_2_Fv8',
    '10o2yG9Fzvlo54e0l71KeAM-QobNvUVC3xPcBZHIinC4',
    '1oqAUPihd5NzksKMigORCeYkns_7-QNIqBhCp7nuHPB4'
  ];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date || date >= today) {
    throw new Error('请选择今天之前的有效生产日期');
  }
  return date.slice(0,7) === today.slice(0,7) ? '1pKLCZfh8sKv6EcWuEsxH6jAIsjbWHU5_aAusEODnJ_o'
    : archives[Math.floor((Number(date.slice(5,7))-1)/3)];
}

// Read the date column first. AEM dates may recur in non-adjacent blocks.
function updtPreviewRead_(id, tab, fields, dateField, date) {
  var sheet = SpreadsheetApp.openById(id).getSheetByName(tab);
  if (!sheet) throw new Error('找不到工作表 ' + tab);
  var width = sheet.getLastColumn(), last = sheet.getLastRow();
  var headers = sheet.getRange(1,1,1,width).getValues()[0].map(function(h){ return String(h).trim(); });
  var map = buildUpdtHeaderMap_(headers);
  fields.forEach(function(f) {
    if (map[f] === undefined || headers.lastIndexOf(f) !== map[f]) throw new Error(tab + ' 表头缺失或重复 ' + f);
  });
  var rows = [];
  if (last < 2) return rows;
  var days = dateField && sheet.getRange(2,map[dateField]+1,last-1,1).getValues();
  var cache = new Map();
  function matches(i) {
    if (!days) return true;
    var value = days[i][0];
    var key = value instanceof Date ? value.getTime() : value;
    if (!cache.has(key)) {
      // Sheets returns a serial number when the cell has no date format.
      var ymd = typeof value === 'number' && value>0 && value<2958466
        ? new Date((Math.floor(value)-25569)*86400000).toISOString().slice(0,10)
        : normalizeUpdtDateYmd_(value);
      cache.set(key,ymd === date);
    }
    return cache.get(key);
  }
  for (var start=0; start<last-1; start+=1500) {
    var end = Math.min(start+1500,last-1), first=start, stop=end;
    while (first<end && !matches(first)) first++;
    if (first===end) continue;
    while (!matches(stop-1)) stop--;
    sheet.getRange(first+2,1,stop-first,width).getValues().forEach(function(row,i) {
      if (!matches(first+i)) return;
      var item = {};
      fields.forEach(function(f){ item[f]=row[map[f]]; });
      rows.push(item);
    });
  }
  return rows;
}

function updtPreviewNumber_(value, field) {
  if (value == null || String(value).trim()==='' || !isFinite(Number(value))) {
    throw new Error(field + ' 数值缺失或无效，请核对源数据');
  }
  return Number(value);
}

function updtPreviewShifts_(plan, shifts) {
  var machines = new Map(), byMachine = new Map();
  plan.forEach(function(r) {
    var id = r.Workcenter;
    if (!id) return;
    var main = r['New Formed Cell'] || r['HIM/Auto'] || id;
    if (machines.has(id) && machines.get(id)!==main) throw new Error('机台映射冲突 ' + id);
    machines.set(id,main);
  });
  shifts.forEach(function(r) {
    if (r['工序'] !== 'INJ') return;
    var id=r['机台号'], main=machines.get(id) || id;
    if (!byMachine.has(main)) byMachine.set(main,{lines:[],minutes:0});
    var entry=byMachine.get(main);
    var minutes=updtPreviewNumber_(r['维修时间'],'维修时间');
    var action=updtActionText_(r['处理过程']);
    var label='['+r['班次']+']'+(String(r['编号']).endsWith('-B')?'[早班补录]':'');
    entry.lines.push(label+' '+(id===main?'':'【'+id+'】 ')+r['问题描述']+' | '+action+' (维修'+minutes+'分钟)');
    entry.minutes+=minutes;
  });
  return byMachine;
}

function updtPreviewRank_(date, records, handovers) {
  var grouped=new Map(), shifts=new Set(), period=date.slice(0,7).replace('-','');
  var metrics=['Prod_Hours','NetRuntime','PlantAvailableTime','MDT','PM','CO'];
  records.forEach(function(r) {
    if (String(r.Period)!==period) throw new Error('Period 与生产日期不一致');
    if (r.process!=='IM' || !['3AX','6AX','FCS','ENG','HIM'].includes(r.WorkcenterGroup)) return;
    var workshop=({'1111':'TB1','1112':'TB2'})[r.FocusFactory];
    if (!workshop) return;
    if (!r.Workcenter) throw new Error('SourceData 缺少机台号');
    shifts.add(Number(r.Shift));
    var key=[workshop,r.WorkcenterGroup,r.Workcenter].join('|');
    if (!grouped.has(key)) grouped.set(key,{workshop:workshop,machineType:r.WorkcenterGroup,machineNo:r.Workcenter});
    var m=grouped.get(key);
    metrics.forEach(function(f){m[f]=(m[f] || 0)+updtPreviewNumber_(r[f],f);});
  });
  if (![1,2,3].every(function(n){return shifts.has(n);})) throw new Error('该生产日 AEM 未覆盖三个班次，请检查数据是否已更新');
  var groups=new Map();
  function percent(n){return (100*n).toFixed(2)+'%';}
  grouped.forEach(function(m) {
    var p=m.Prod_Hours, a=m.PlantAvailableTime;
    if (p<=0 || a<=0) return;
    var loss=p-m.NetRuntime, score=loss/a;
    // Experimental Retool compatibility rule only. Keep the official KPI separate.
    if (m.machineType==='6AX' && score<0.045) return;
    var key=m.workshop+'|'+m.machineType;
    if (!groups.has(key)) groups.set(key,[]);
    var h=handovers.get(m.machineNo);
    groups.get(key).push({
      workshop:m.workshop,machineType:m.machineType,machineNo:m.machineNo,
      score:score,updt:percent(score),standard:percent(loss/p),
      mdtSummary:'MDT: '+m.MDT.toFixed(2)+'h, SPL: '+(loss-m.MDT).toFixed(2)+'h, PM: '+percent(m.PM/a)+', CO: '+percent(m.CO/a),
      handover:h?h.lines.join('\n'):'无',
      reconciliation:recomputeMdtReconciliation_(m.MDT,h?h.minutes:0)
    });
  });
  var rows=[];
  Array.from(groups.keys()).sort().forEach(function(key) {
    var list=groups.get(key).sort(function(a,b){return b.score-a.score || a.machineNo.localeCompare(b.machineNo);});
    list.slice(0,5).forEach(function(r) {
      r.tie=!!list[5] && Math.abs(list[5].score-r.score)<1e-10;
      rows.push(r);
    });
  });
  return rows;
}

function compareUpdtPreview_(date, rows, original) {
  function key(r){return [r.workshop,r.machineType,r.machineNo].join('|');}
  var index=new Map();
  original.forEach(function(r) {
    if (index.has(key(r))) throw new Error('原表机台重复 '+r.machineNo);
    index.set(key(r),r);
  });
  rows.forEach(function(r) {
    var old=index.get(key(r));
    if (!old) {r.difference=original.length?'仅试算':'原表无当日记录';return;}
    index.delete(key(r));
    var diffs=[];
    if (r.updt!==old.updt) diffs.push('UPDT '+old.updt);
    if (r.mdtSummary!==old.mdtSummary) diffs.push(old.mdtSummary);
    if (r.handover!==old.handover) diffs.push('交班文本不同');
    if (r.reconciliation!==old.reconciliation) diffs.push('对账文本不同');
    r.difference=diffs.join(' · ') || '一致';
  });
  return {ok:true,date:date,rows:rows,originalCount:original.length,
    onlyOriginal:Array.from(index.values()).map(function(r){
      return {workshop:r.workshop,machineType:r.machineType,machineNo:r.machineNo,updt:r.updt};
    })};
}

function previewUpdtTop5(edsName,date) {
  try {
    var email=getActiveUpdtSessionEmail_();
    var actor=resolveUpdtTop5UserAccess_('',email);
    if (!actor.allowed || actor.displayName!==resolveUpdtTop5UserAccess_(edsName,email).displayName) {
      throw new Error('请使用本人授权的公司账号试算');
    }
    var source=updtPreviewSource_(date,Utilities.formatDate(new Date(),'Asia/Shanghai','yyyy-MM-dd'));
    var ids=[source,NPI_WORKCENTER_SS_ID,UPDT_TOP5_SHIFT_SS_ID,UPDT_TOP5_SS_ID];
    function modified(id){return DriveApp.getFileById(id).getLastUpdated().getTime();}
    var before=ids.map(modified);
    var aem=updtPreviewRead_(source,'SourceData',
      ['Period','ProdDate','Shift','FocusFactory','WorkcenterGroup','Workcenter','process','Prod_Hours','NetRuntime','PlantAvailableTime','MDT','PM','CO'],'ProdDate',date);
    var plan=updtPreviewRead_(NPI_WORKCENTER_SS_ID,'Workcenter',['Workcenter','New Formed Cell','HIM/Auto']);
    var shifts=updtPreviewRead_(UPDT_TOP5_SHIFT_SS_ID,UPDT_TOP5_SHIFT_SHEET_NAME,
      ['提交日期','工序','机台号','编号','班次','问题描述','处理过程','维修时间'],'提交日期',date);
    var rows=updtPreviewRank_(date,aem,updtPreviewShifts_(plan,shifts));
    var sheet=SpreadsheetApp.openById(UPDT_TOP5_SS_ID).getSheetByName(UPDT_TOP5_SHEET_NAME);
    var parsed=readUpdtSheetRowObjects_(sheet);
    ['date','workshop','machineType','machineNo','updt','mdtSummary','handover','reconciliation'].forEach(function(f){
      if (!(parsed.cols[f]>=0)) throw new Error('Top5 原表表头异常 '+f);
    });
    if (ids.some(function(id,i){return modified(id)!==before[i];})) throw new Error('读取期间数据已更新，请重新试算');
    return JSON.stringify(compareUpdtPreview_(date,rows,parsed.rows.filter(function(r){return r.date===date;})));
  } catch (err) {
    return JSON.stringify({ok:false,error:err.message});
  }
}

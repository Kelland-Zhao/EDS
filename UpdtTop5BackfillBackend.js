// ============================================================
//  UPDT Top5 交班补录后端 / UPDT Top5 Shift Backfill Backend
// ============================================================

var UPDT_TOP5_SS_ID = '1bB4uQ8-BPNkhgJIqhcoqs7ExwZoDmZ7Fv5UV9a6KAdo';
var UPDT_TOP5_SHEET_NAME = 'Sheet1';
var UPDT_TOP5_SHIFT_SS_ID = '10Fnrqc1AUiPqOi-b2UsKgR-Ww-BNdIla_HB_HjVdI0w';
var UPDT_TOP5_SHIFT_SHEET_NAME = 'Shift_Records';

var UPDT_TOP5_ALLOWED_USERS = [
  {
    displayName: '卢少辉',
    defaultWorkshop: 'TB2',
    emails: ['andy_lu@colpal.com'],
    names: ['卢少辉', 'andy lu', 'andy_lu']
  },
  {
    displayName: '季勇',
    defaultWorkshop: 'TB1',
    emails: ['yong_ji@colpal.com'],
    names: ['季勇', 'yong ji', 'yong_ji']
  },
  {
    displayName: 'Kelland',
    defaultWorkshop: 'ALL',
    emails: ['kelland_zhao@colpal.com'],
    names: ['赵阳', 'kelland', 'kelland zhao', 'kelland_zhao']
  }
];

var UPDT_VALID_SHIFTS = ['A班', 'B班', 'C班'];
var UPDT_VALID_CATEGORIES = ['设备维修', '模具维修', '自动化维修', '工艺调整'];
var UPDT_VALID_STATUSES = ['已解决/ Solved', '未解决/ Unsolved'];

// ==================== 纯辅助函数（支持 Node vm 单测） ====================

/**
 * 解析 EDS 登录人或 Google Session 邮箱权限（优先 EDS 登录人姓名）。
 */
function resolveUpdtTop5UserAccess_(edsName, sessionEmail) {
  var nameNorm = String(edsName || '').trim().toLowerCase();
  var emailNorm = String(sessionEmail || '').trim().toLowerCase();

  function matchByName(norm) {
    if (!norm) return null;
    for (var i = 0; i < UPDT_TOP5_ALLOWED_USERS.length; i++) {
      var u = UPDT_TOP5_ALLOWED_USERS[i];
      if (u.names.indexOf(norm) !== -1) {
        return {
          allowed: true,
          displayName: u.displayName,
          defaultWorkshop: u.defaultWorkshop
        };
      }
    }
    return null;
  }

  function matchByEmail(norm) {
    if (!norm) return null;
    for (var i = 0; i < UPDT_TOP5_ALLOWED_USERS.length; i++) {
      var u = UPDT_TOP5_ALLOWED_USERS[i];
      if (u.emails.indexOf(norm) !== -1) {
        return {
          allowed: true,
          displayName: u.displayName,
          defaultWorkshop: u.defaultWorkshop
        };
      }
    }
    return null;
  }

  if (nameNorm) {
    var byName = matchByName(nameNorm);
    if (byName) return byName;
    // 若明确传了非空但未授权的 EDS 用户名，仅当与邮箱均不匹配时拒绝（防止共享账号绕过）
    return { allowed: false, displayName: String(edsName || '').trim(), defaultWorkshop: '' };
  }

  var byEmail = matchByEmail(emailNorm);
  if (byEmail) return byEmail;

  return { allowed: false, displayName: '', defaultWorkshop: '' };
}

/**
 * 将日期值标准化为 yyyy-MM-dd（支持 Date、yyyy-MM-dd、yyyy/MM/dd 及表格序列值字符串）。
 */
function normalizeUpdtDateYmd_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(val, 'Asia/Shanghai', 'yyyy-MM-dd');
    }
    var y = val.getFullYear();
    var m = String(val.getMonth() + 1).padStart(2, '0');
    var d = String(val.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  var s = String(val == null ? '' : val).trim();
  if (!s) return '';
  var mYmd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mYmd) {
    return mYmd[1] + '-' + String(Number(mYmd[2])).padStart(2, '0') + '-' + String(Number(mYmd[3])).padStart(2, '0');
  }
  return '';
}

/**
 * 将 yyyy-MM-dd 转为 Shift_Records 的 yyyy/MM/dd 格式。
 */
function toShiftSlashDate_(ymd) {
  var norm = normalizeUpdtDateYmd_(ymd);
  return norm ? norm.replace(/-/g, '/') : '';
}

/**
 * 从 F 列文本提取系统 MDT 小时数，例如 "MDT: 7.42h, SPL: ..." -> 7.42。
 */
function parseSystemMdtHours_(mdtText) {
  var m = String(mdtText || '').match(/MDT\s*[:：]\s*([\d.]+)\s*h/i);
  if (!m) return null;
  var n = Number(m[1]);
  return isNaN(n) || !isFinite(n) ? null : n;
}

/**
 * 从交班记录文本累计所有 "(维修XX分钟)" 的分钟数。
 */
function sumShiftMinutesFromHandover_(handoverText) {
  var text = String(handoverText || '');
  var re = /维修\s*([\d.]+)\s*分钟/g;
  var total = 0;
  var match;
  while ((match = re.exec(text)) !== null) {
    var n = Number(match[1]);
    if (!isNaN(n) && isFinite(n) && n > 0) {
      total += n;
    }
  }
  return total;
}

/**
 * 重算 Sheet1 J 列 "⏱️ MDT 对账结论"（阈值 ±0.50h，严格对齐原表逻辑）。
 */
function recomputeMdtReconciliation_(sysMdtHours, totalShiftMinutes) {
  var sys = Number(sysMdtHours);
  var shiftHours = Number(totalShiftMinutes || 0) / 60;
  var diff = sys - shiftHours;
  var conclusion = 'MDT与维修时间相符';
  if (diff > 0.500001) {
    conclusion = '漏报异常：系统时长远大于交班维修！';
  } else if (diff < -0.500001) {
    conclusion = '多报异常：交班合计报修远大于系统记录！';
  }
  return '【核对】：系统 ' + sys.toFixed(2) + ' 小时 vs 交班合计 ' + shiftHours.toFixed(2) + ' 小时。\n【结论】：' + conclusion;
}

/**
 * 生成追加到 Sheet1 H 列的单条补录文本。
 */
function formatHandoverAppendLine_(payload) {
  var shift = String(payload.shift || '').trim();
  var problemDesc = String(payload.problemDesc || '').trim();
  var category = String(payload.category || '').trim();
  var processDesc = String(payload.processDesc || '').trim();
  var minutes = Number(payload.minutes);
  return '[' + shift + '][早班补录] ' + problemDesc + ' | 【' + category + '】：' + processDesc + ' (维修' + minutes + '分钟)';
}

/**
 * 将新行合并进 Sheet1 H 列原文本：原值为空或 "无" 时直接替换，否则换行追加。
 */
function mergeHandoverCellText_(existingText, newLine) {
  var cur = String(existingText == null ? '' : existingText).trim();
  if (!cur || cur === '无') {
    return newLine;
  }
  return cur + '\n' + newLine;
}

/**
 * 生成 Shift_Records E 列四段式处理过程文本。
 */
function formatShiftProcessBlock_(category, processDesc) {
  var desc = String(processDesc || '').trim();
  return UPDT_VALID_CATEGORIES.map(function (cat) {
    return '【' + cat + '】：' + (cat === category ? desc : '');
  }).join('\n');
}

/**
 * 校验补录提交参数；状态严格必填（无默认值）。
 */
function validateUpdtBackfillPayload_(payload) {
  var p = payload || {};
  var date = normalizeUpdtDateYmd_(p.date);
  var workshop = String(p.workshop || '').trim().toUpperCase();
  var machineNo = String(p.machineNo || '').trim();
  var shift = String(p.shift || '').trim();
  var category = String(p.category || '').trim();
  var status = String(p.status || '').trim();
  var problemDesc = String(p.problemDesc || '').trim();
  var processDesc = String(p.processDesc || '').trim();
  var minutes = Number(p.minutes);

  if (!date) return { ok: false, error: '缺少有效生产日期' };
  if (workshop !== 'TB1' && workshop !== 'TB2') return { ok: false, error: '车间必须为 TB1 或 TB2' };
  if (!machineNo) return { ok: false, error: '缺少标准机台号' };
  if (UPDT_VALID_SHIFTS.indexOf(shift) === -1) return { ok: false, error: '请选择有效的漏报班次（A班/B班/C班）' };
  if (UPDT_VALID_CATEGORIES.indexOf(category) === -1) return { ok: false, error: '请选择有效的维修分类' };
  if (UPDT_VALID_STATUSES.indexOf(status) === -1) return { ok: false, error: '请明确选择当前处理状态（已解决或未解决）' };
  if (!problemDesc) return { ok: false, error: '请填写问题描述' };
  if (!processDesc) return { ok: false, error: '请填写处理过程' };
  if (isNaN(minutes) || !isFinite(minutes) || minutes <= 0 || minutes > 1440) {
    return { ok: false, error: '维修时间（分钟）必须为大于 0 且不超过 1440 的数字' };
  }

  return {
    ok: true,
    clean: {
      rowNumber: p.rowNumber ? Number(p.rowNumber) : 0,
      date: date,
      workshop: workshop,
      machineType: String(p.machineType || '').trim(),
      machineNo: machineNo,
      shift: shift,
      category: category,
      status: status,
      problemDesc: problemDesc,
      processDesc: processDesc,
      minutes: Math.round(minutes * 100) / 100,
      repairer: String(p.repairer || '').trim(),
      directCause: String(p.directCause || '').trim(),
      suggestion: String(p.suggestion || '').trim()
    }
  };
}

/**
 * 构造写入 Database_Shift -> Shift_Records 的 24 列数据（与 Code.js submitFailure A:X 列完全对齐）。
 */
function buildShiftRecordRow_(payload, operatorName, recordId) {
  var minutes = Number(payload.minutes);
  var needFailureReport = minutes < 240 ? '否' : '';
  return [
    String(recordId || ''),
    payload.shift,
    payload.machineNo,
    payload.problemDesc,
    formatShiftProcessBlock_(payload.category, payload.processDesc),
    payload.status,
    payload.repairer || '',
    String(minutes),
    '',
    '',
    '',
    toShiftSlashDate_(payload.date),
    '',
    String(operatorName || ''),
    payload.workshop,
    'INJ',
    '',
    payload.machineType || '',
    '',
    needFailureReport,
    '否',
    '',
    payload.directCause || '',
    payload.suggestion || ''
  ];
}

function buildUpdtHeaderMap_(headers) {
  var map = Object.create(null);
  (headers || []).forEach(function (h, idx) {
    var key = String(h == null ? '' : h).replace(/\s+/g, ' ').trim();
    if (key && map[key] === undefined) map[key] = idx;
  });
  return map;
}

function findUpdtColIndex_(headerMap, candidates) {
  for (var i = 0; i < candidates.length; i++) {
    if (headerMap[candidates[i]] !== undefined) return headerMap[candidates[i]];
  }
  return -1;
}

function getUpdtCellStr_(row, idx) {
  if (idx < 0 || idx >= row.length) return '';
  return String(row[idx] == null ? '' : row[idx]).trim();
}

// ==================== GAS 服务端接口 ====================

function getActiveUpdtSessionEmail_() {
  try {
    return String(Session.getActiveUser().getEmail() || '').trim();
  } catch (e) {
    return '';
  }
}

function generateUpdtShiftRecordId_(preview) {
  return Utilities.formatDate(new Date(), 'Asia/Shanghai', 'yyyyMMddHHmmss') + (preview ? '-P-' : '-') + Utilities.getUuid().slice(0,8) + '-B';
}

function checkUpdtTop5BackfillPermission(edsName) {
  var access = resolveUpdtTop5UserAccess_(edsName, getActiveUpdtSessionEmail_());
  return JSON.stringify(access);
}

function readUpdtSheetRowObjects_(ws) {
  var lastRow = ws.getLastRow();
  var lastCol = ws.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headerMap: {}, cols: {}, rows: [] };

  var displayValues = ws.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  var rawValues = ws.getRange(1, 1, lastRow, lastCol).getValues();
  var headerMap = buildUpdtHeaderMap_(displayValues[0]);

  var cols = {
    date: findUpdtColIndex_(headerMap, ['日期']),
    workshop: findUpdtColIndex_(headerMap, ['车间']),
    machineType: findUpdtColIndex_(headerMap, ['机型']),
    machineNo: findUpdtColIndex_(headerMap, ['标准机台号']),
    updt: findUpdtColIndex_(headerMap, ['UPDT']),
    mdtSummary: findUpdtColIndex_(headerMap, ['MDT / SPL / PM / CO']),
    cycleAlarm: findUpdtColIndex_(headerMap, ['周期报警记录']),
    handover: findUpdtColIndex_(headerMap, ['交班记录 (含维修时间)']),
    sdmFollowup: findUpdtColIndex_(headerMap, ['SDM 会议跟进']),
    reconciliation: findUpdtColIndex_(headerMap, ['⏱️ MDT 对账结论'])
  };

  var rows = [];
  for (var r = 1; r < displayValues.length; r++) {
    var dispRow = displayValues[r];
    var rawRow = rawValues[r];
    var dateYmd = normalizeUpdtDateYmd_(rawRow[cols.date]) || normalizeUpdtDateYmd_(dispRow[cols.date]);
    var machineNo = getUpdtCellStr_(dispRow, cols.machineNo);
    if (!dateYmd || !machineNo) continue;

    var handover = getUpdtCellStr_(dispRow, cols.handover);
    var reconciliation = getUpdtCellStr_(dispRow, cols.reconciliation);
    rows.push({
      rowNumber: r + 1,
      date: dateYmd,
      workshop: getUpdtCellStr_(dispRow, cols.workshop).toUpperCase(),
      machineType: getUpdtCellStr_(dispRow, cols.machineType),
      machineNo: machineNo,
      updt: getUpdtCellStr_(dispRow, cols.updt),
      mdtSummary: getUpdtCellStr_(dispRow, cols.mdtSummary),
      cycleAlarm: getUpdtCellStr_(dispRow, cols.cycleAlarm),
      handover: handover,
      sdmFollowup: getUpdtCellStr_(dispRow, cols.sdmFollowup),
      reconciliation: reconciliation,
      isLeak: reconciliation.indexOf('漏报') !== -1,
      hasBackfill: handover.indexOf('[早班补录]') !== -1
    });
  }

  return { headerMap: headerMap, cols: cols, rows: rows };
}

// A:X is shared with the shift entry form. Refuse to append if its schema moves.
var UPDT_RECORD_FIELDS = ["编号","班次","机台号","问题描述","处理过程","状态","维修人","维修时间","故障代码","工单号","交接人","提交日期","是否转保养","填写人","车间","工序","参与人数","机型","是否已安排PM跟进","是否需要填写故障报告","是否跟随","判断是否最后","直接原因","建议措施"];

function updtActionText_(value) {
  return String(value || '').split(/\r?\n/).map(function(x){return x.trim();})
    .filter(function(x){return x && !/^【[^】]+】：$/.test(x);}).join('\n');
}

function updtMasterBackfills_(date) {
  if (!date) return [];
  var rows = updtPreviewRead_(UPDT_TOP5_SHIFT_SS_ID, UPDT_TOP5_SHIFT_SHEET_NAME,
    UPDT_RECORD_FIELDS, '提交日期', date);
  return rows.filter(function(r) {
    return r['工序'] === 'INJ' && String(r['编号']).endsWith('-B');
  }).map(function(r) {
    var action = updtActionText_(r['处理过程']);
    return {
      recordId: String(r['编号']), machineNo: r['机台号'], workshop: r['车间'], machineType: r['机型'],
      handover: '['+r['班次']+'][早班补录] '+r['问题描述']+' | '+action+' (维修'+Number(r['维修时间'])+'分钟)'
    };
  });
}

function updtSameMachine_(a,b) {
  return a.workshop === b.workshop && a.machineNo === b.machineNo;
}

function updtLineKey_(line,machine) {
  return line.replace(/^(\[[ABC]班\])\s*\[早班补录\]/,'$1')
    .replace(/^(\[[ABC]班\])\s*【([^】]+)】\s*/,function(all,label,id){
      return id===machine ? label+' ' : all;
    })
    .replace(/\(维修(\d+)\.0+分钟\)$/, '(维修$1分钟)').replace(/\s+/g,' ').trim();
}

// Retool may return the same event without [早班补录]. Only collapse lines
// that match a structured master record. Leave unrelated shift text intact.
function updtWithMaster_(row, records) {
  var pending = new Map();
  records.forEach(function(r) {
    if (updtSameMachine_(row,r)) pending.set(updtLineKey_(r.handover,row.machineNo),r.handover);
  });
  if (!pending.size) return row;
  var lines = !row.handover || row.handover==='无' ? [] : row.handover.split(/\r?\n(?=\[[ABC]班\])/);
  var result = [];
  lines.forEach(function(line) {
    var key = updtLineKey_(line,row.machineNo);
    if (!pending.has(key)) result.push(line);
    else if (pending.get(key)) {
      result.push(pending.get(key));
      pending.set(key,null);
    }
  });
  pending.forEach(function(line){if (line) result.push(line);});
  var merged = Object.assign({},row,{handover:result.join('\n'),hasBackfill:true});
  var hours = parseSystemMdtHours_(row.mdtSummary);
  if (hours !== null) {
    merged.reconciliation = recomputeMdtReconciliation_(hours,sumShiftMinutesFromHandover_(merged.handover));
    merged.isLeak = merged.reconciliation.indexOf('漏报')!==-1;
  }
  return merged;
}

function updtActor_(edsName) {
  var email=getActiveUpdtSessionEmail_();
  var actor=resolveUpdtTop5UserAccess_('',email);
  if (!actor.allowed || actor.displayName!==resolveUpdtTop5UserAccess_(edsName,email).displayName) {
    throw new Error('请使用本人授权的公司账号操作');
  }
  return actor;
}

function getUpdtTop5BackfillData(edsName, targetDate) {
  try {
    var access = updtActor_(edsName);

    var ss = SpreadsheetApp.openById(UPDT_TOP5_SS_ID);
    var ws = ss.getSheetByName(UPDT_TOP5_SHEET_NAME);
    if (!ws) {
      return JSON.stringify({ ok: false, error: '未找到工作表 ' + UPDT_TOP5_SHEET_NAME });
    }

    var parsed = readUpdtSheetRowObjects_(ws);
    var dateSet = Object.create(null);
    parsed.rows.forEach(function (item) {
      dateSet[item.date] = true;
    });
    var availableDates = Object.keys(dateSet).sort().reverse();
    var reqDate = normalizeUpdtDateYmd_(targetDate);
    var activeDate = (reqDate && dateSet[reqDate]) ? reqDate : (availableDates[0] || '');

    var records = updtMasterBackfills_(activeDate);
    // Duplicate source rows are ambiguous. Display the last physical row once
    // and disallow writes until the original is reconciled.
    var unique = new Map();
    parsed.rows.forEach(function(item) {
      if (item.date !== activeDate) return;
      var key = item.workshop + '|' + item.machineNo;
      if (unique.has(key)) item.duplicateSource = true;
      unique.set(key,item);
    });
    var filtered = Array.from(unique.values());

    return JSON.stringify({
      ok: true,
      user: access,
      targetDate: activeDate,
      availableDates: availableDates,
      rows: filtered.map(function(row){return updtWithMaster_(row,records);}),
      unlisted: records.filter(function(r){
        return !filtered.some(function(row){return updtSameMachine_(row,r);});
      })
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '读取数据失败：' + e.toString() });
  }
}

function submitUpdtTop5Backfill(edsName, payload) {
  var lock = LockService.getScriptLock();
  var locked = false;
  var savedId = '';
  try {
    var access = updtActor_(edsName);
    var check = validateUpdtBackfillPayload_(payload);
    if (!check.ok) throw new Error(check.error);
    var clean = check.clean;
    if (!Number.isInteger(clean.minutes) || clean.minutes < 1) throw new Error('请输入整数分钟');
    if ([clean.problemDesc,clean.processDesc,clean.repairer,clean.directCause,clean.suggestion]
        .some(function(s){return s.startsWith('=');})) throw new Error('文本不能以等号开头');
    var preview = payload.preview === true;
    var target;
    // Never accept a client-supplied preview ranking or MDT value.
    if (preview) {
      var snapshot = JSON.parse(previewUpdtTop5(edsName,clean.date));
      if (!snapshot.ok) throw new Error(snapshot.error);
      target = snapshot.rows.find(function(r){return updtSameMachine_(clean,r) && r.machineType===clean.machineType;});
      if (!target) throw new Error('机台已不在试算名单，请重新试算');
      target.date = clean.date;
      target.preview = true;
    }

    locked = lock.tryLock(15000);
    if (!locked) throw new Error('系统正忙，请稍后重试');
    var shifts = SpreadsheetApp.openById(UPDT_TOP5_SHIFT_SS_ID).getSheetByName(UPDT_TOP5_SHIFT_SHEET_NAME);
    var headers = shifts.getRange(1,1,1,UPDT_RECORD_FIELDS.length).getValues()[0];
    if (UPDT_RECORD_FIELDS.some(function(f,i){return headers[i]!==f;})) throw new Error('交班主库 A:X 表头已变化，已停止写入');
    var records = updtMasterBackfills_(clean.date);
    var line = formatHandoverAppendLine_(clean);
    var existing = records.find(function(r){
      return updtSameMachine_(clean,r) && updtLineKey_(r.handover)===updtLineKey_(line);
    });
    var ws = SpreadsheetApp.openById(UPDT_TOP5_SS_ID).getSheetByName(UPDT_TOP5_SHEET_NAME);
    var parsed = readUpdtSheetRowObjects_(ws);
    var cols = parsed.cols;
    if ([cols.date,cols.machineNo,cols.machineType,cols.workshop,cols.handover,cols.reconciliation,cols.mdtSummary]
        .some(function(n){return !(n>=0);})) throw new Error('Top5 原表缺少必要表头');
    var today = parsed.rows.filter(function(r){return r.date===clean.date;});
    if (preview) {
      if (today.length || snapshot.originalCount) throw new Error('Retool 已生成当日名单，请刷新原表查看已有补录');
    } else {
      var matches = today.filter(function(r){return updtSameMachine_(clean,r);});
      if (matches.length!==1) throw new Error('原表缺行或存在重复机台，请刷新后核对');
      target = matches[0];
      if (clean.machineType && target.machineType!==clean.machineType) throw new Error('机型已变化，请刷新核对');
      clean.machineType = target.machineType;
    }
    if (!existing) {
      var recordId = generateUpdtShiftRecordId_(preview);
      shifts.appendRow(buildShiftRecordRow_(clean,access.displayName,recordId));
      savedId = recordId;
      SpreadsheetApp.flush();
      records.push({workshop:clean.workshop,machineNo:clean.machineNo,handover:line});
    }
    var updated = updtWithMaster_(target,records);
    if (!preview && !existing) {
      // Retool does not share the Apps Script lock. Check the current row before a dual write.
      var current = readUpdtSheetRowObjects_(ws).rows.find(function(r){return r.rowNumber===target.rowNumber;});
      if (!current || current.date!==target.date || !updtSameMachine_(current,target) ||
          current.machineType!==target.machineType || current.handover!==target.handover ||
          current.mdtSummary!==target.mdtSummary) throw new Error('原表已变化，请刷新核对');
      if (updated.handover!==target.handover) ws.getRange(target.rowNumber,cols.handover+1).setValue(updated.handover);
      if (updated.reconciliation!==target.reconciliation) ws.getRange(target.rowNumber,cols.reconciliation+1).setValue(updated.reconciliation);
      SpreadsheetApp.flush();
    }
    return JSON.stringify({ok:true,masterOnly:preview,duplicate:!!existing,
      recordId:existing?existing.recordId:savedId,updatedRow:updated});
  } catch (e) {
    return JSON.stringify({ok:false,error:(savedId?'主库已接收补录，请刷新核对，勿重复提交。':'')+e.message});
  } finally {
    if (locked) lock.releaseLock();
  }
}

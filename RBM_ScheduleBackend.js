// ============================================================================
//  RBM 保养排程与审批后端 / RBM Schedule & Approval Backend
//  所有全局常量与辅助函数均使用 RBM_WEB_ / rbmWeb 前缀，避免与 Code.js 冲突。
//  纯函数通过底部 module.exports 导出供 Node 单元测试使用。
// ============================================================================

var RBM_WEB_USERID_SS_ID = '1F7G3WOY5xM4fEYZ1s5RKulY4kJhqCZ9HefthmiVkraM';
var RBM_WEB_USERID_SHEET_NAME = 'userID';

// 支持多工序扩展：后续 TF/PK 接入时仅需在此登记对应 V2 表 ID
var RBM_WEB_PROCESS_SHEETS = {
  INJ: {
    code: 'INJ',
    label: '注塑 / IM',
    ssId: '1e4SsQqnGEeJNsrbTMc1QO0pCqmz5sIMuZmmeM-JiD0I'
  }
};

var RBM_WEB_SHEETS = {
  DEVICES: '设备对象配置',
  STATUS: 'RBM实时状态',
  LEDGER: '提醒与排程台账',
  CONFIG: '系统与邮件配置',
  LOG: '运行日志'
};

var RBM_WEB_LEDGER_HEADERS = [
  '轮次ID', '配置键', '行角色', '机台/资产号', '配套对象号', '轮次',
  '保养层级', '策略机型', '推荐保养时长', '调整大小轮', '执行保养时长',
  '设备类型1', '设备类型2', '自动化类型', '触发日期', '触发原因',
  '原始应保养日D0', '计划PM日(3周后)', '是否需调整', '调整日期',
  '累计延期天数', '审批人及原因(超30天/连续小轮)', '轮次状态', '是否逾期',
  '逾期天数', '预警等级', '动态提醒标记', '实际完工日期', '主计划同步状态',
  '取消/处理备注', '本轮执行范围', '实际写入类型'
];

var RBM_WEB_ACTIVE_STATUSES = ['待确认', '已排程'];
var RBM_WEB_VALID_ADJUST_SCALES = ['', '不调整', '改大轮', '改小轮'];
var RBM_WEB_PENDING_APPROVAL_TAG = '待经理审批';
var RBM_WEB_MOLD_TYPE_HINTS = [
  '冷流道', '热流道', '3AX模具保养',
  '自动模动模年度保养', '自动模定模年度保养',
  '海天自动模动模年度保养', '海天自动模定模年度保养',
  'Engel自动模月度保养', 'Mid Tier Whitening双周保养', 'NA'
];

function rbmWebNormalizeMoldTypeArr_(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  function normTok(v) {
    var s = String(v || '').trim();
    return (!s || s.toUpperCase() === 'NULL') ? 'NA' : s;
  }
  return [normTok(arr[0]), normTok(arr[1]), normTok(arr[2])];
}

function rbmWebParseMoldInfoMap_(values) {
  var map = {};
  if (!values || values.length <= 1) return map;
  var h = rbmWebHeaderMap_(values[0] || []);
  var noIdx = h['模具编号'];
  if (noIdx === undefined) return map;
  var stIdx = h['状态'];
  var t1Idx = h['设备类型1'];
  var t2Idx = h['设备类型2'];
  var autoIdx = h['自动化类型'];
  var modeIdx = h['大小轮匹配模式'];
  for (var i = 1; i < values.length; i++) {
    var row = values[i] || [];
    var moldNo = String(row[noIdx] || '').trim().toUpperCase();
    if (!moldNo || map[moldNo]) continue;
    map[moldNo] = {
      moldNo: moldNo,
      status: stIdx !== undefined ? String(row[stIdx] || '').trim() : '在用',
      type1: t1Idx !== undefined ? String(row[t1Idx] || '').trim() : 'NA',
      type2: t2Idx !== undefined ? String(row[t2Idx] || '').trim() : 'NA',
      autoType: autoIdx !== undefined ? String(row[autoIdx] || '').trim() : 'NA',
      scaleMode: modeIdx !== undefined ? (String(row[modeIdx] || '').trim() || '固定合并') : '固定合并'
    };
  }
  return map;
}

function rbmWebResolveMoldTypesForRound_(moldInfo, roundMeta, isMajor) {
  var rm = roundMeta || {};
  var level = String(rm.level || '').trim();
  function normTok(v) {
    var s = String(v || '').trim();
    return (!s || s.toUpperCase() === 'NULL') ? 'NA' : s;
  }
  if (level === '月保') {
    var wc = String(rm.machine || '').trim();
    var hostType1 = String(rm.hostType1 || '').trim().toUpperCase();
    var isEngel = /^E0EN/i.test(wc) || hostType1 === 'ENG';
    if (isEngel && (!moldInfo || String(moldInfo.status || '').trim() !== '停用')) {
      return ['Engel自动模月度保养', 'NA', 'NA'];
    }
    return ['NA', 'NA', 'NA'];
  }
  if (!moldInfo || String(moldInfo.status || '').trim() === '停用') {
    return ['NA', 'NA', 'NA'];
  }
  var t1 = normTok(moldInfo.type1);
  var t2 = normTok(moldInfo.type2);
  var auto = normTok(moldInfo.autoType);
  var mode = String(moldInfo.scaleMode || '固定合并').trim();
  if (mode === '按主机大小轮切换') {
    return isMajor ? [t2, 'NA', auto] : [t1, 'NA', auto];
  }
  if (mode === '按奇偶轮交替') {
    var rno = Number(rm.roundNo || 0);
    if (rno > 0 && rno % 2 === 0) {
      return [t2, 'NA', auto];
    }
    return [t1, 'NA', auto];
  }
  return [t1, t2, auto];
}

function rbmWebParseMachineMasterTypeMap_(values) {
  var map = {};
  if (!values || values.length <= 1) return map;
  var h = rbmWebHeaderMap_(values[0] || []);
  var wcIdx = h['Workcenter'];
  var t1Idx = h['设备类型1'];
  var t2Idx = h['设备类型2'];
  var autoIdx = h['自动化类型'];
  if (wcIdx === undefined || t1Idx === undefined || t2Idx === undefined || autoIdx === undefined) {
    return map;
  }
  function normTok(v) {
    var s = String(v || '').trim();
    return (!s || s.toUpperCase() === 'NULL') ? 'NA' : s;
  }
  for (var i = 1; i < values.length; i++) {
    var row = values[i] || [];
    var wc = String(row[wcIdx] || '').trim();
    if (!wc || map[wc]) continue; // 重复机台保留首行，与 INJ_MachineMaster / RBM_Engine_V2 一致
    var raw1 = String(row[t1Idx] || '').trim();
    var raw2 = String(row[t2Idx] || '').trim();
    var rawA = String(row[autoIdx] || '').trim();
    if (raw1 || raw2 || rawA) {
      map[wc] = [normTok(raw1), normTok(raw2), normTok(rawA)];
    }
  }
  return map;
}

function rbmWebRefreshPendingMoldRows_(ledgerRows, configsMap, moldInfoMap, machineMasterMap) {
  var list = (ledgerRows || []).map(function (r) { return Object.assign({}, r); });
  var molds = moldInfoMap || {};
  var machines = machineMasterMap || {};
  var hasMolds = Object.keys(molds).length > 0;
  var hasMachines = Object.keys(machines).length > 0;
  if (!hasMolds && !hasMachines) return list;

  function normTok(v) {
    var s = String(v || '').trim();
    return (!s || s.toUpperCase() === 'NULL') ? 'NA' : s;
  }
  function isRowSafe(row) {
    return (
      row.status === '待确认' &&
      !String(row.syncStatus || '').trim() &&
      !String(row.execScope || '').trim() &&
      !String(row.actualTypes || '').trim() &&
      String(row.cancelNote || '').indexOf(RBM_WEB_PENDING_CHANGE_PREFIX) === -1 &&
      String(row.status || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) === -1 &&
      String(row.approvalNote || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) === -1 &&
      String(row.cancelNote || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) === -1
    );
  }
  function isHostContextSafe(host) {
    return (
      host.status === '待确认' &&
      !String(host.syncStatus || '').trim() &&
      String(host.cancelNote || '').indexOf(RBM_WEB_PENDING_CHANGE_PREFIX) === -1 &&
      String(host.status || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) === -1 &&
      String(host.approvalNote || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) === -1 &&
      String(host.cancelNote || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) === -1
    );
  }

  // 第一遍：5重守卫刷新主机行（优先读 11 表 Workcenter 并剥离主机冗余 VIM）
  var hostByRound = {};
  for (var i = 0; i < list.length; i++) {
    if (list[i].rowRole === '主机') {
      var hRow = list[i];
      if (hasMachines && isRowSafe(hRow) && machines[hRow.assetNo]) {
        var liveH = machines[hRow.assetNo];
        var cleanH = rbmWebSanitizeHostTypes_('主机', liveH[0], liveH[1], liveH[2]);
        hRow.type1 = cleanH[0];
        hRow.type2 = cleanH[1];
        hRow.autoType = cleanH[2];
      }
      hostByRound[hRow.roundId] = hRow;
    }
  }

  // 第二遍：5重守卫刷新模具行与配套小机行（严禁小机回退继承主机）
  for (var j = 0; j < list.length; j++) {
    var r = list[j];
    if (r.rowRole !== '模具' && r.rowRole !== '配套小机') continue;
    var host = hostByRound[r.roundId];
    if (!host || !isHostContextSafe(host) || !isRowSafe(r)) continue;

    if (r.rowRole === '配套小机') {
      if (hasMachines && machines[r.auxObjNo]) {
        var liveA = machines[r.auxObjNo];
        r.type1 = normTok(liveA[0]);
        r.type2 = normTok(liveA[1]);
        r.autoType = normTok(liveA[2]);
      }
      continue;
    }

    if (!hasMolds) continue;
    var moldKey = String(r.auxObjNo || r.assetNo || '').trim().toUpperCase();
    var mInfo = molds[moldKey] || null;
    var isMonthly = String(host.level || r.level || '').trim() === '月保';
    if (!mInfo && !isMonthly) continue;

    var conf = (configsMap && configsMap[host.configKey]) || null;
    var effConf = conf || rbmWebInferFallbackScaleConfig_(host);
    var effRes = rbmWebResolveEffectiveDur_(effConf, host.duration, host.adjustScale);
    var hostEffDur = (host.effectiveDuration !== '' && host.effectiveDuration !== undefined && Number(host.effectiveDuration) > 0)
      ? Number(host.effectiveDuration) : effRes.duration;
    var isMajor = rbmWebIsDurationMajor_(effConf, hostEffDur);

    var resolved = rbmWebResolveMoldTypesForRound_(mInfo, {
      level: host.level || r.level,
      machine: host.assetNo,
      hostType1: host.type1,
      roundNo: Number(host.roundNo || r.roundNo || 0)
    }, isMajor);
    r.type1 = resolved[0];
    r.type2 = resolved[1];
    r.autoType = resolved[2];
  }
  return list;
}

function rbmWebLoadActiveMasterBundle_(cfg) {
  var bundle = { machineMasterMap: {}, moldInfoMap: {} };
  if (!cfg || !cfg.ACTIVE_MACHINE_SS_ID) return bundle;
  try {
    var activeSs = SpreadsheetApp.openById(cfg.ACTIVE_MACHINE_SS_ID);
    var wcWs = activeSs.getSheetByName('Workcenter');
    if (wcWs) bundle.machineMasterMap = rbmWebParseMachineMasterTypeMap_(wcWs.getDataRange().getDisplayValues());
    var moldWs = activeSs.getSheetByName('Mold');
    if (moldWs) bundle.moldInfoMap = rbmWebParseMoldInfoMap_(moldWs.getDataRange().getDisplayValues());
  } catch (err) {
    console.warn('RBM_WEB 读取 11 表 Workcenter/Mold 失败:', err);
  }
  return bundle;
}

function rbmWebLoadMoldInfoMap_(cfg) {
  return rbmWebLoadActiveMasterBundle_(cfg).moldInfoMap;
}

// ==================== 纯辅助函数 ====================

function rbmWebPad2_(n) {
  return n < 10 ? '0' + n : String(n);
}

function rbmWebIsTrueFlag_(val) {
  return String(val || '').trim().toUpperCase() === 'TRUE';
}

function rbmWebParseJsonSafe_(str, fallback) {
  try {
    var parsed = JSON.parse(String(str || ''));
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch (e) {
    return fallback;
  }
}

function rbmWebParseYmd_(val) {
  if (!val) return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(val, 'Asia/Shanghai', 'yyyy-MM-dd');
    }
    return val.getFullYear() + '-' + rbmWebPad2_(val.getMonth() + 1) + '-' + rbmWebPad2_(val.getDate());
  }
  var s = String(val).trim();
  if (!s) return '';
  var m = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (m) {
    return m[1] + '-' + rbmWebPad2_(Number(m[2])) + '-' + rbmWebPad2_(Number(m[3]));
  }
  var mUs = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (mUs) {
    return mUs[3] + '-' + rbmWebPad2_(Number(mUs[1])) + '-' + rbmWebPad2_(Number(mUs[2]));
  }
  var m8 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m8) {
    return m8[1] + '-' + m8[2] + '-' + m8[3];
  }
  return '';
}

function rbmWebYmdToUtc_(ymd) {
  var norm = rbmWebParseYmd_(ymd);
  if (!norm) return null;
  var p = norm.split('-');
  return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
}

function rbmWebDiffDays_(ymdA, ymdB) {
  var a = rbmWebYmdToUtc_(ymdA);
  var b = rbmWebYmdToUtc_(ymdB);
  if (!a || !b) return null;
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}

function rbmWebNowStr_() {
  if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
    return Utilities.formatDate(new Date(), 'Asia/Shanghai', 'yyyy-MM-dd HH:mm:ss');
  }
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function rbmWebTodayYmd_() {
  return rbmWebParseYmd_(new Date());
}

function rbmWebAddDaysYmd_(ymd, deltaDays) {
  var dt = rbmWebYmdToUtc_(ymd);
  if (!dt) return '';
  dt.setUTCDate(dt.getUTCDate() + Number(deltaDays || 0));
  return dt.getUTCFullYear() + '-' + rbmWebPad2_(dt.getUTCMonth() + 1) + '-' + rbmWebPad2_(dt.getUTCDate());
}

function rbmWebParseTimeMinutes_(timeVal) {
  if (timeVal instanceof Date && !isNaN(timeVal.getTime())) {
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      var hm = Utilities.formatDate(timeVal, 'Asia/Shanghai', 'HH:mm');
      var pd = hm.split(':');
      return Number(pd[0]) * 60 + Number(pd[1]);
    }
    return timeVal.getHours() * 60 + timeVal.getMinutes();
  }
  var s = String(timeVal || '').trim();
  if (!s) return 480;
  var m = s.match(/(\d{1,2}):(\d{2})/);
  if (!m) return 480;
  var hh = Number(m[1]);
  var mm = Number(m[2]);
  if (isNaN(hh) || isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return 480;
  return hh * 60 + mm;
}

function rbmWebFormatMinutesHm_(totalMins) {
  var mins = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  return rbmWebPad2_(Math.floor(mins / 60)) + ':' + rbmWebPad2_(mins % 60);
}

/**
 * 按连续运行小时计算保养停机时间窗口（默认早班 08:00 开始）。
 * 例如：8h -> 当天 08:00~16:00（占1天）；24h -> 当天 08:00 至次日 08:00（占1天，不阻塞次日 08:00）；
 * 32h -> 当天 08:00 至次日 16:00（占2天）；80h -> 当天 08:00 至第4天 16:00（占4天）。
 */
function rbmWebComputePmWindow_(startDate, startTime, durationHours) {
  var normDate = rbmWebParseYmd_(startDate);
  if (!normDate) return null;
  var baseUtc = rbmWebYmdToUtc_(normDate);
  if (!baseUtc) return null;
  var baseMs = baseUtc.getTime();
  var startMins = rbmWebParseTimeMinutes_(startTime);
  var dur = Number(durationHours);
  if (isNaN(dur) || dur <= 0) dur = 8;

  var startMs = baseMs + startMins * 60000;
  var endMs = startMs + dur * 3600000;
  var endDt = new Date(endMs);
  var endDate = endDt.getUTCFullYear() + '-' + rbmWebPad2_(endDt.getUTCMonth() + 1) + '-' + rbmWebPad2_(endDt.getUTCDate());
  var startHm = rbmWebFormatMinutesHm_(startMins);
  var endHm = rbmWebPad2_(endDt.getUTCHours()) + ':' + rbmWebPad2_(endDt.getUTCMinutes());

  var occupiedDates = [];
  var kStart = startMins < 480 ? -1 : 0;
  for (var k = kStart; k <= 30; k++) {
    var dayStartMs = baseMs + k * 86400000 + 480 * 60000;
    var dayEndMs = dayStartMs + 86400000;
    if (startMs < dayEndMs && dayStartMs < endMs) {
      occupiedDates.push(rbmWebAddDaysYmd_(normDate, k));
    }
  }
  if (occupiedDates.length === 0) occupiedDates.push(normDate);

  var windowText = endDate === normDate
    ? (normDate.slice(5) + ' ' + startHm + '~' + endHm)
    : (normDate.slice(5) + ' ' + startHm + ' ~ ' + endDate.slice(5) + ' ' + endHm);

  return {
    startDate: normDate,
    startTime: startHm,
    endDate: endDate,
    endTime: endHm,
    duration: dur,
    startMs: startMs,
    endMs: endMs,
    occupiedDates: occupiedDates,
    spanDays: occupiedDates.length,
    windowText: windowText
  };
}

/**
 * 解析 PmPlan 车间页签（TB1 INJ / TB2 INJ）为统一排程事件列表。
 * 规则：排除状态含「取消」的行；同车间同日期配套模具行折回主机项避免重复计数；
 * dur <= 2 或 S1DP / UV 标记为 isMinor: true。
 */
function rbmWebParsePmPlanEvents_(sheetValues, workshop, windowStartYmd, windowEndYmd) {
  if (!sheetValues || sheetValues.length <= 1) return [];
  var h = rbmWebHeaderMap_(sheetValues[0]);
  var iDate = h['开始日期'];
  var iTime = h['开始时间'];
  var iAem = h['AEM #'];
  var iDur = h['保养时间'];
  var iPmType = h['保养类型'];
  var iModel = h['机型'];
  var iCat = h['类别'];
  var iStatus = h['状态'];
  var iSel = h['选择机台'];
  if (iDate === undefined || iAem === undefined) return [];

  var ws = String(workshop || '').trim().toUpperCase();
  var hostsByDate = {};
  var hostItems = [];
  var moldItems = [];

  for (var i = 1; i < sheetValues.length; i++) {
    var r = sheetValues[i];
    if (!r) continue;
    var status = iStatus !== undefined ? String(r[iStatus] || '').trim() : '';
    if (status.indexOf('取消') !== -1) continue;

    var startDate = rbmWebParseYmd_(r[iDate]);
    var aem = String(r[iAem] || '').trim();
    if (!startDate || !aem) continue;

    var startTimeVal = iTime !== undefined ? r[iTime] : '08:00:00';
    var durRaw = iDur !== undefined ? Number(r[iDur] || 0) : 0;
    var dur = (!isNaN(durRaw) && durRaw > 0) ? durRaw : 8;
    var win = rbmWebComputePmWindow_(startDate, startTimeVal, dur);
    if (!win) continue;

    if (windowEndYmd && startDate > windowEndYmd) continue;
    if (windowStartYmd && win.endDate < windowStartYmd) continue;

    var model = iModel !== undefined ? String(r[iModel] || '').trim() : '';
    var pmType = iPmType !== undefined ? String(r[iPmType] || '').trim() : '';
    var cat = iCat !== undefined ? String(r[iCat] || '').trim() : '';
    var sel = iSel !== undefined ? String(r[iSel] || '').trim() : '';
    var isMold = model === 'Mod' || /^M[123]/i.test(aem);
    var isMinor = (!isNaN(durRaw) && durRaw > 0 && durRaw <= 2) || /^S1DP/i.test(aem) || model.toUpperCase() === 'UV';

    var ev = {
      eventId: 'PMPLAN|' + ws + '|' + startDate + '|' + aem + '|' + (i + 1),
      source: 'PMPLAN',
      sourceLabel: '已入PmPlan',
      workshop: ws,
      machine: aem,
      roundId: '',
      level: '',
      strategyType: model,
      pmType: pmType || cat || '',
      moldCode: '',
      selectedMachines: sel,
      startDate: win.startDate,
      startTime: win.startTime,
      endDate: win.endDate,
      endTime: win.endTime,
      duration: win.duration,
      startMs: win.startMs,
      endMs: win.endMs,
      spanDays: win.spanDays,
      occupiedDates: win.occupiedDates,
      windowText: win.windowText,
      isMinor: isMinor,
      needsApproval: false
    };

    if (isMold) {
      moldItems.push(ev);
    } else {
      hostItems.push(ev);
      if (!hostsByDate[startDate]) hostsByDate[startDate] = [];
      hostsByDate[startDate].push(ev);
    }
  }

  var standaloneMolds = [];
  for (var m = 0; m < moldItems.length; m++) {
    var mold = moldItems[m];
    var sameDayHosts = hostsByDate[mold.startDate];
    if (sameDayHosts && sameDayHosts.length > 0) {
      var targetHost = null;
      for (var hIdx = 0; hIdx < sameDayHosts.length; hIdx++) {
        if (sameDayHosts[hIdx].duration === mold.duration && !sameDayHosts[hIdx].moldCode) {
          targetHost = sameDayHosts[hIdx];
          break;
        }
      }
      if (!targetHost) {
        for (var hIdx2 = 0; hIdx2 < sameDayHosts.length; hIdx2++) {
          if (sameDayHosts[hIdx2].duration === mold.duration) {
            targetHost = sameDayHosts[hIdx2];
            break;
          }
        }
      }
      if (!targetHost) targetHost = sameDayHosts[0];
      targetHost.moldCode = targetHost.moldCode
        ? (targetHost.moldCode + '/' + mold.machine)
        : mold.machine;
    } else {
      standaloneMolds.push(mold);
    }
  }

  return hostItems.concat(standaloneMolds);
}

/**
 * 合并 PmPlan 事件与 V2 活跃排程（已填日期的待确认、已排程），按 workshop|machine|startDate 去重。
 */
function rbmWebBuildScheduleCalendar_(pmPlanEvents, pendingRounds, historyRounds) {
  var events = [];
  var byKey = {};

  var baseList = pmPlanEvents || [];
  for (var i = 0; i < baseList.length; i++) {
    var copy = Object.assign({}, baseList[i], {
      occupiedDates: (baseList[i].occupiedDates || []).slice()
    });
    events.push(copy);
    var k = copy.workshop + '|' + copy.machine + '|' + copy.startDate;
    if (!byKey[k]) byKey[k] = copy;
  }

  var activeRounds = [];
  var pList = pendingRounds || [];
  for (var p = 0; p < pList.length; p++) {
    if (pList[p] && pList[p].targetDate) activeRounds.push(pList[p]);
  }
  var hList = historyRounds || [];
  for (var h = 0; h < hList.length; h++) {
    if (hList[h] && hList[h].status === '已排程' && (hList[h].targetDate || hList[h].planDate)) {
      activeRounds.push(hList[h]);
    }
  }

  for (var a = 0; a < activeRounds.length; a++) {
    var it = activeRounds[a];
    var startDate = rbmWebParseYmd_(it.targetDate || it.planDate);
    var ws = String(it.workshop || '').trim().toUpperCase();
    var machine = String(it.machine || '').trim();
    if (!startDate || !ws || !machine) continue;

    var key = ws + '|' + machine + '|' + startDate;
    if (byKey[key]) {
      var ex = byKey[key];
      if (!ex.roundId) ex.roundId = it.roundId || '';
      if (!ex.level) ex.level = it.level || '';
      if (!ex.strategyType) ex.strategyType = it.strategyType || '';
      if (it.hasPendingFlag) ex.needsApproval = true;
      continue;
    }

    var dur = Number(it.effectiveDuration || it.recommendedDur || 8);
    if (isNaN(dur) || dur <= 0) dur = 8;
    var win = rbmWebComputePmWindow_(startDate, '08:00', dur);
    if (!win) continue;

    var src = 'V2_CONFIRMED';
    var srcLabel = '已确认·待同步';
    if (it.hasPendingFlag) {
      src = 'V2_APPROVAL';
      srcLabel = '待经理审批';
    } else if (it.status === '已排程') {
      src = 'V2_SCHEDULED';
      srcLabel = 'V2已排程';
    }

    var ev = {
      eventId: 'V2|' + (it.roundId || key),
      source: src,
      sourceLabel: srcLabel,
      workshop: ws,
      machine: machine,
      roundId: it.roundId || '',
      level: it.level || '',
      strategyType: it.strategyType || '',
      pmType: it.level || '',
      moldCode: '',
      selectedMachines: machine,
      startDate: win.startDate,
      startTime: win.startTime,
      endDate: win.endDate,
      endTime: win.endTime,
      duration: win.duration,
      startMs: win.startMs,
      endMs: win.endMs,
      spanDays: win.spanDays,
      occupiedDates: win.occupiedDates,
      windowText: win.windowText,
      isMinor: false,
      needsApproval: Boolean(it.hasPendingFlag)
    };
    events.push(ev);
    byKey[key] = ev;
  }

  events.sort(function (x, y) {
    if (x.startDate !== y.startDate) return x.startDate < y.startDate ? -1 : 1;
    if (x.workshop !== y.workshop) return x.workshop < y.workshop ? -1 : 1;
    if (y.duration !== x.duration) return y.duration - x.duration;
    return x.machine < y.machine ? -1 : (x.machine > y.machine ? 1 : 0);
  });

  return events;
}

/**
 * 按同车间精确双向时间区间查找与目标拟排窗口重叠的保养事件。
 */
function rbmWebFindScheduleOverlaps_(calendarEvents, query) {
  var q = query || {};
  var win = rbmWebComputePmWindow_(q.startDate, q.startTime || '08:00', q.duration || 8);
  if (!win) return { window: null, overlaps: [] };

  var ws = String(q.workshop || '').trim().toUpperCase();
  var exRid = String(q.excludeRoundId || '').trim();
  var includeMinor = Boolean(q.includeMinor);
  var overlaps = [];

  var list = calendarEvents || [];
  for (var i = 0; i < list.length; i++) {
    var ev = list[i];
    if (!ev) continue;
    if (ws && String(ev.workshop || '').trim().toUpperCase() !== ws) continue;
    if (!includeMinor && ev.isMinor) continue;
    if (exRid && ev.roundId && ev.roundId === exRid) continue;
    if (win.startMs < ev.endMs && ev.startMs < win.endMs) {
      overlaps.push(ev);
    }
  }
  return { window: win, overlaps: overlaps };
}

function rbmWebCalcWeekNum_(ymd) {
  var dt = rbmWebYmdToUtc_(ymd);
  if (!dt) return '';
  var day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + (4 - day));
  var yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  var week = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return week > 0 ? ('WK' + rbmWebPad2_(week)) : '';
}

function rbmWebGetWorkshop_(wcOrRoundId) {
  var s = String(wcOrRoundId || '').trim();
  var flag = s.substring(1, 2);
  if (flag === '0' || flag === '1') return 'TB1';
  if (flag === '2') return 'TB2';
  return '';
}

function rbmWebHeaderMap_(headers) {
  var map = {};
  for (var i = 0; i < (headers || []).length; i++) {
    var k = String(headers[i] || '').trim();
    if (k && map[k] === undefined) map[k] = i;
  }
  return map;
}

function rbmWebAppendTag_(existing, tag) {
  var cur = String(existing || '').trim();
  if (!tag) return cur;
  var parts = cur ? cur.split(';').map(function (s) { return s.trim(); }).filter(Boolean) : [];
  if (parts.indexOf(tag) === -1) parts.push(tag);
  return parts.join('; ');
}

function rbmWebRemoveTags_(existing, tagsToRemove) {
  var removeSet = {};
  for (var i = 0; i < (tagsToRemove || []).length; i++) {
    removeSet[tagsToRemove[i]] = true;
  }
  var cur = String(existing || '').trim();
  if (!cur) return '';
  return cur.split(';')
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s && !removeSet[s]; })
    .join('; ');
}

// ==================== 大小轮与保养时长规则（与 RBM_Engine_V2 保持一致） ====================

function rbmWebResolveRoundDur_(configItem, targetRound) {
  var durRaw = String((configItem && configItem.durConfig) || '').trim();
  var oeRaw = String((configItem && configItem.oddEvenConfig) || '').trim();
  var durParsed = rbmWebParseJsonSafe_(durRaw, null);
  var oeParsed = rbmWebParseJsonSafe_(oeRaw, null);
  if (Array.isArray(durParsed) && Array.isArray(oeParsed) && durParsed.length === oeParsed.length) {
    var oddEven = (Number(targetRound) % 2 === 0) ? 2 : 1;
    var idx = oeParsed.indexOf(oddEven);
    if (idx !== -1) return Number(durParsed[idx]) || 8;
    return Number(durParsed[0]) || 8;
  }
  var num = Number(durRaw);
  return !isNaN(num) && num > 0 ? num : 8;
}

function rbmWebGetMajorMinor_(configItem) {
  var durRaw = String((configItem && configItem.durConfig) || '').trim();
  var durParsed = rbmWebParseJsonSafe_(durRaw, null);
  if (Array.isArray(durParsed) && durParsed.length === 2) {
    var a = Number(durParsed[0]);
    var b = Number(durParsed[1]);
    if (!isNaN(a) && !isNaN(b) && a > 0 && b > 0 && a !== b) {
      return {
        hasAlternating: true,
        majorDur: Math.max(a, b),
        minorDur: Math.min(a, b)
      };
    }
  }
  return {
    hasAlternating: false,
    fixedDur: rbmWebResolveRoundDur_(configItem || {}, 1)
  };
}

function rbmWebIsDurationMajor_(configItem, duration) {
  if (!configItem || configItem.level === '月保') return false;
  var mt = configItem.strategyType;
  var dur = Number(duration || 0);
  if (mt === 'FCS & ENG') return dur >= 56;
  if (mt === '3AX') return dur >= 32;
  if (mt === 'HIM Auto' || mt === 'HIM W Servo' || mt === 'HIM/VIM') return true;
  return false;
}

function rbmWebInferFallbackScaleConfig_(hostRow) {
  var st = String((hostRow && hostRow.strategyType) || '').trim();
  if (st === 'FCS & ENG') {
    return { level: hostRow.level || '常规保养', strategyType: st, durConfig: '[80,32]' };
  }
  if (st === '3AX') {
    return { level: hostRow.level || '常规保养', strategyType: st, durConfig: '[8,32]' };
  }
  return { level: (hostRow && hostRow.level) || '常规保养', strategyType: st, durConfig: String((hostRow && hostRow.duration) || '') };
}

function rbmWebResolveEffectiveDur_(configItem, recommendedDur, adjustScale) {
  var adj = String(adjustScale || '').trim();
  var mm = rbmWebGetMajorMinor_(configItem);
  var rec = Number(recommendedDur || 0);
  if (!mm.hasAlternating) {
    return {
      duration: rec > 0 ? rec : mm.fixedDur,
      ignored: (adj === '改大轮' || adj === '改小轮'),
      changed: false
    };
  }
  if (adj === '改大轮') {
    return { duration: mm.majorDur, ignored: false, changed: mm.majorDur !== rec };
  }
  if (adj === '改小轮') {
    return { duration: mm.minorDur, ignored: false, changed: mm.minorDur !== rec };
  }
  return { duration: rec > 0 ? rec : mm.minorDur, ignored: false, changed: false };
}

function rbmWebNeedsMinorRepeatApproval_(configItem, hostRow, completedHostsDesc) {
  if (!rbmWebGetMajorMinor_(configItem).hasAlternating) return false;
  if (String((hostRow && hostRow.adjustScale) || '').trim() !== '改小轮') return false;
  var execDur = Number((hostRow && (hostRow.effectiveDuration || hostRow.duration)) || 0);
  if (rbmWebIsDurationMajor_(configItem, execDur)) return false;
  if (!completedHostsDesc || completedHostsDesc.length === 0) return false;

  var prev0 = completedHostsDesc[0];
  if (String(prev0.adjustScale || '').trim() === '改小轮') return true;
  if (completedHostsDesc.length >= 2) {
    var prev1 = completedHostsDesc[1];
    var d0 = Number(prev0.effectiveDuration || prev0.duration || 0);
    var d1 = Number(prev1.effectiveDuration || prev1.duration || 0);
    if (!rbmWebIsDurationMajor_(configItem, d0) && !rbmWebIsDurationMajor_(configItem, d1)) {
      return true;
    }
  }
  return false;
}

function rbmWebHasConsecutiveSmallRisk_(configItem, completedHostsDesc) {
  if (!rbmWebGetMajorMinor_(configItem).hasAlternating) return false;
  var mm = rbmWebGetMajorMinor_(configItem);
  return rbmWebNeedsMinorRepeatApproval_(
    configItem,
    { adjustScale: '改小轮', effectiveDuration: mm.minorDur, duration: mm.minorDur },
    completedHostsDesc || []
  );
}

// ==================== 主计划合并去重工具 ====================

function rbmWebMergeEquipmentTypes_(oldTypesArr, newTypesArr) {
  var combined = (oldTypesArr || []).concat(newTypesArr || []);
  var seen = {};
  var uniq = [];
  for (var i = 0; i < combined.length; i++) {
    var s = String(combined[i] || '').trim();
    if (s && s.toUpperCase() !== 'NA' && s.toUpperCase() !== 'NULL' && !seen[s]) {
      seen[s] = true;
      uniq.push(s);
    }
  }
  if (uniq.length === 0) return ['NA', 'NA', 'NA'];
  if (uniq.length === 1) return [uniq[0], 'NA', 'NA'];
  if (uniq.length === 2) return [uniq[0], uniq[1], 'NA'];
  if (uniq.length === 3) return [uniq[0], uniq[1], uniq[2]];
  return [uniq[0], uniq[1], uniq.slice(2).join(' ')];
}

function rbmWebMergeSelectedMachines_(oldVal, newVal) {
  var combined = String(oldVal || '').split('/').concat(String(newVal || '').split('/'));
  var seen = {};
  var uniq = [];
  for (var i = 0; i < combined.length; i++) {
    var s = String(combined[i] || '').trim();
    if (s && !seen[s]) {
      seen[s] = true;
      uniq.push(s);
    }
  }
  return uniq.join('/');
}

// ==================== 方案 B 组件级范围、H/N 列合成与连续跳过工具 ====================

var RBM_WEB_PENDING_CHANGE_PREFIX = '[待审变更JSON:';

function rbmWebNormTypeTok_(val) {
  var s = String(val || '').trim();
  if (!s || s.toUpperCase() === 'NULL') return 'NA';
  return s;
}

function rbmWebSanitizeHostTypes_(rowRole, t1, t2, autoType) {
  var a = rbmWebNormTypeTok_(t1);
  var b = rbmWebNormTypeTok_(t2);
  var c = rbmWebNormTypeTok_(autoType);
  if (String(rowRole || '').trim() === '主机') {
    if (a.toUpperCase() === 'VIM') a = 'NA';
    if (b.toUpperCase() === 'VIM') b = 'NA';
  }
  return [a, b, c];
}

function rbmWebParseActualTypes_(str) {
  var raw = String(str || '').trim();
  if (!raw) return null;
  var p = raw.split('|');
  return [rbmWebNormTypeTok_(p[0]), rbmWebNormTypeTok_(p[1]), rbmWebNormTypeTok_(p[2])];
}

function rbmWebFormatActualTypes_(arr) {
  if (!Array.isArray(arr)) return '';
  return [rbmWebNormTypeTok_(arr[0]), rbmWebNormTypeTok_(arr[1]), rbmWebNormTypeTok_(arr[2])].join('|');
}

function rbmWebGetEffectiveTypes_(row) {
  if (!row) return ['NA', 'NA', 'NA'];
  var parsed = rbmWebParseActualTypes_(row.actualTypes);
  if (parsed) return parsed;
  return rbmWebSanitizeHostTypes_(row.rowRole, row.type1, row.type2, row.autoType);
}

function rbmWebIsBodyTok_(t) {
  var u = String(t || '').trim().toUpperCase();
  return u === 'HIM' || u === 'VIM' || u === 'FCS' || u === 'ENG' || u === 'ADEC';
}

function rbmWebIsAutoTok_(t) {
  var u = String(t || '').trim().toUpperCase();
  return u === '6AX' || u === '5AX' || u === '3AX' || u === 'V3AX' || t === '模内机械手';
}

function rbmWebBuildPmTypeLabel_(level, strategyType, effectiveTypesArr, rowRole) {
  if (String(rowRole || '').trim() === '模具') return '模具预防性保养';
  var toks = (effectiveTypesArr || []).map(rbmWebNormTypeTok_).filter(function (x) {
    return x && x.toUpperCase() !== 'NA';
  });
  var upperToks = toks.map(function (x) { return x.toUpperCase(); });
  if (String(level || '').trim() === '月保' || (toks.length === 1 && toks[0] === '模内机械手')) {
    return '模内机械手月保养';
  }
  var hasMain = upperToks.some(function (t) {
    return t === 'HIM' || t === 'VIM' || t === 'FCS' || t === 'ENG' || t === 'ADEC';
  });
  var has6ax = upperToks.some(function (t) { return t === '6AX' || t === '5AX'; });
  var has3ax = upperToks.some(function (t) { return t === '3AX' || t === 'V3AX'; });
  var hasInMold = toks.indexOf('模内机械手') !== -1;
  var parts = [];
  if (hasMain) parts.push('主设备年保养');
  if (has6ax) parts.push('机械手自动化半年度保养');
  else if (has3ax) parts.push('机械手自动化季度保养');
  if (hasInMold) parts.push('模内机械手月保养');
  if (parts.length > 0) return parts.join('&');
  if (toks.length > 0 || String(strategyType || '').trim()) return '设备预防性保养';
  return '';
}

function rbmWebBuildPmRemark_(execItems, skippedItems) {
  var ex = (execItems || []).filter(Boolean);
  var sk = (skippedItems || []).filter(Boolean);
  var parts = [];
  if (ex.length > 0) parts.push('执行：' + ex.join(', '));
  if (sk.length > 0) parts.push('延至下轮：' + sk.join(', '));
  return parts.join('｜');
}

function rbmWebGetRowComponentSkipMap_(row) {
  var res = {};
  if (!row) return res;
  var scope = String(row.execScope || '').trim();
  var role = String(row.rowRole || '').trim();
  var asset = String(row.assetNo || '').trim();
  var aux = String(row.auxObjNo || asset).trim();
  if (role === '模具') {
    res['mold:' + (asset || aux)] = (scope === '延至下轮');
    return res;
  }
  var orig = rbmWebSanitizeHostTypes_(role, row.type1, row.type2, row.autoType);
  var hasOrigBody = rbmWebIsBodyTok_(orig[0]) || rbmWebIsBodyTok_(orig[1]);
  var hasOrigAuto = rbmWebIsAutoTok_(orig[1]) || rbmWebIsAutoTok_(orig[2]);
  var eff = rbmWebGetEffectiveTypes_(row);
  var hasEffBody = scope !== '延至下轮' && (rbmWebIsBodyTok_(eff[0]) || rbmWebIsBodyTok_(eff[1]));
  var hasEffAuto = scope !== '延至下轮' && (rbmWebIsAutoTok_(eff[1]) || rbmWebIsAutoTok_(eff[2]));
  if (role === '主机') {
    if (hasOrigBody) res['host_body:' + asset] = (scope === '延至下轮' || scope === '仅做自动化' || !hasEffBody);
    if (hasOrigAuto) res['host_auto:' + asset] = (scope === '延至下轮' || scope === '仅做本体' || !hasEffAuto);
  } else {
    if (hasOrigBody) res['aux_body:' + aux] = (scope === '延至下轮' || scope === '仅做自动化' || !hasEffBody);
    if (hasOrigAuto) res['aux_auto:' + aux] = (scope === '延至下轮' || scope === '仅做本体' || !hasEffAuto);
    if (!hasOrigBody && !hasOrigAuto) res['aux_body:' + aux] = (scope === '延至下轮');
  }
  return res;
}

function rbmWebComputePriorSkipCounts_(ledgerRows, configKey, currentRoundNo) {
  var roundsMap = {};
  var roundNums = [];
  for (var i = 0; i < (ledgerRows || []).length; i++) {
    var r = ledgerRows[i];
    if (!r || r.configKey !== configKey) continue;
    var rno = Number(r.roundNo || 0);
    if (!(rno > 0) || (currentRoundNo > 0 && rno >= currentRoundNo)) continue;
    if (!roundsMap[rno]) {
      roundsMap[rno] = { hostStatus: '', rows: [] };
      roundNums.push(rno);
    }
    roundsMap[rno].rows.push(r);
    if (r.rowRole === '主机') roundsMap[rno].hostStatus = r.status;
  }
  roundNums = roundNums.filter(function (rn) {
    return roundsMap[rn].hostStatus === '已完工';
  }).sort(function (a, b) { return b - a; });

  var counts = {};
  var stopped = {};
  for (var ri = 0; ri < roundNums.length; ri++) {
    var rows = roundsMap[roundNums[ri]].rows;
    for (var j = 0; j < rows.length; j++) {
      var sm = rbmWebGetRowComponentSkipMap_(rows[j]);
      var keys = Object.keys(sm);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        if (stopped[key]) continue;
        if (sm[key]) counts[key] = (counts[key] || 0) + 1;
        else {
          if (counts[key] === undefined) counts[key] = 0;
          stopped[key] = true;
        }
      }
    }
  }
  return counts;
}

function rbmWebExtractPendingChange_(noteStr) {
  var s = String(noteStr || '');
  var start = s.indexOf(RBM_WEB_PENDING_CHANGE_PREFIX);
  if (start === -1) return null;
  var jsonStart = start + RBM_WEB_PENDING_CHANGE_PREFIX.length;
  var depth = 0, inStr = false, escaped = false;
  for (var i = jsonStart; i < s.length; i++) {
    var ch = s[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (!inStr) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return rbmWebParseJsonSafe_(s.slice(jsonStart, i + 1), null);
      }
    }
  }
  return null;
}

function rbmWebStripPendingChange_(noteStr) {
  var s = String(noteStr || '');
  var start = s.indexOf(RBM_WEB_PENDING_CHANGE_PREFIX);
  if (start === -1) return s.trim();
  var jsonStart = start + RBM_WEB_PENDING_CHANGE_PREFIX.length;
  var depth = 0, inStr = false, escaped = false, endIdx = -1;
  for (var i = jsonStart; i < s.length; i++) {
    var ch = s[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (!inStr) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          endIdx = s[i + 1] === ']' ? i + 2 : i + 1;
          break;
        }
      }
    }
  }
  if (endIdx === -1) return s.trim();
  var before = s.slice(0, start).replace(/\s*\|\s*$/, '').trim();
  var after = s.slice(endIdx).replace(/^\s*\|\s*/, '').trim();
  if (before && after) return before + ' | ' + after;
  return before || after;
}

function rbmWebMonthsBetween_(oldYmd, newYmd) {
  var d = rbmWebDiffDays_(newYmd, oldYmd);
  if (d === null || d < 0) return null;
  return Math.round((d / 30.4375) * 10) / 10;
}

function rbmWebBuildLatestEamDoneMap_(woRows, headerMap, eqToTagMap, todayYmd) {
  var map = {};
  if (!woRows || woRows.length === 0) return map;
  var typeIdx = headerMap['订单类型'];
  var stIdx = headerMap['系统状态'];
  var eqIdx = headerMap['设备'];
  var descIdx = headerMap['描述'];
  var actStartIdx = headerMap['实际开始日期'];
  var actEndIdx = headerMap['实际完成日期'];
  if (typeIdx === undefined || stIdx === undefined || actEndIdx === undefined) return map;
  var eqMap = eqToTagMap || {};
  for (var i = 0; i < woRows.length; i++) {
    var r = woRows[i];
    if (!r) continue;
    if (String(r[typeIdx] || '').trim().toUpperCase() !== 'PM10') continue;
    var st = String(r[stIdx] || '').trim().toUpperCase();
    if (st.indexOf('TECO') === -1 || st.indexOf('CNF') === -1) continue;
    var tecoDate = rbmWebParseYmd_(r[actEndIdx]);
    if (!tecoDate || (todayYmd && tecoDate > todayYmd)) continue;
    var desc = descIdx !== undefined ? String(r[descIdx] || '').trim() : '';
    if (/test|测试/i.test(desc)) continue;
    var effDate = (actStartIdx !== undefined ? rbmWebParseYmd_(r[actStartIdx]) : '') || tecoDate;
    if (!effDate || (todayYmd && effDate > todayYmd)) continue;

    var wcs = [];
    var mMulti = desc.match(/^([A-Z]\d[A-Z]{2,3})(\d{3,4})\/(\d{3,4})/i);
    if (mMulti) wcs = [(mMulti[1] + mMulti[2]).toUpperCase(), (mMulti[1] + mMulti[3]).toUpperCase()];
    else {
      var mSingle = desc.match(/^([A-Z]\d[A-Z]{2,3}\d{3,4})/i);
      if (mSingle) wcs = [mSingle[1].toUpperCase()];
    }
    if (wcs.length === 0 && eqIdx !== undefined) {
      var mapped = eqMap[String(r[eqIdx] || '').trim()];
      if (mapped) wcs = [String(mapped).trim()];
    }
    if (wcs.length === 0) continue;

    var isMain = /主设备/.test(desc);
    var isAuto = /机械手自动化|模内机械手/.test(desc);
    for (var w = 0; w < wcs.length; w++) {
      var wc = wcs[w];
      if (!map[wc]) map[wc] = { mainDate: '', autoDate: '', anyDate: '' };
      if (!map[wc].anyDate || effDate > map[wc].anyDate) map[wc].anyDate = effDate;
      if (isMain && (!map[wc].mainDate || effDate > map[wc].mainDate)) map[wc].mainDate = effDate;
      if (isAuto && (!map[wc].autoDate || effDate > map[wc].autoDate)) map[wc].autoDate = effDate;
    }
  }
  return map;
}

/**
 * 将轮次台账行拆解为前端组件级勾选项（主机拆分 本体+自动化；带 V3AX 小机拆分 VIM+V3AX）。
 */
function rbmWebBuildRoundComponents_(roundRows, priorSkipCounts, eamDoneMap, todayYmd, hostTargetDate, moldInfoMap) {
  var comps = [];
  var skips = priorSkipCounts || {};
  var eamMap = eamDoneMap || {};
  var molds = moldInfoMap || {};
  var today = todayYmd || rbmWebTodayYmd_();

  function eamInfoFor(wc, kind) {
    var rec = eamMap[wc];
    if (!rec) return { lastEamDate: '', monthsAgo: null, overdue12m: false };
    var dt = kind === 'auto' ? (rec.autoDate || rec.anyDate) : (rec.mainDate || rec.anyDate);
    if (!dt) return { lastEamDate: '', monthsAgo: null, overdue12m: false };
    var mo = rbmWebMonthsBetween_(dt, today);
    return { lastEamDate: dt, monthsAgo: mo, overdue12m: mo !== null && mo >= 11.5 };
  }

  for (var i = 0; i < (roundRows || []).length; i++) {
    var r = roundRows[i];
    var role = String(r.rowRole || '').trim();
    var asset = String(r.assetNo || '').trim();
    var aux = String(r.auxObjNo || asset).trim();
    var scope = String(r.execScope || '').trim();
    var orig = rbmWebSanitizeHostTypes_(role, r.type1, r.type2, r.autoType);
    var eff = rbmWebGetEffectiveTypes_(r);
    var bodyToks = [orig[0], orig[1]].filter(function (t) { return rbmWebIsBodyTok_(t); });
    var autoToks = [orig[1], orig[2]].filter(function (t) { return rbmWebIsAutoTok_(t); });
    var effBody = scope !== '延至下轮' && (rbmWebIsBodyTok_(eff[0]) || rbmWebIsBodyTok_(eff[1]));
    var effAuto = scope !== '延至下轮' && (rbmWebIsAutoTok_(eff[1]) || rbmWebIsAutoTok_(eff[2]));
    var rowDate = r.needAdjust === '是' ? (r.adjustDate || '') : (r.needAdjust === '否' ? (r.planDate || '') : '');
    var overrideDate = (role !== '主机' && rowDate && hostTargetDate && rowDate !== hostTargetDate) ? rowDate : '';

    if (role === '模具') {
      var mKey = 'mold:' + (asset || aux);
      var mInfo = molds[String(asset || aux).trim().toUpperCase()] || null;
      var origMoldToks = orig.filter(function (t) { return t && t.toUpperCase() !== 'NA'; });
      var effMoldToks = eff.filter(function (t) { return t && t.toUpperCase() !== 'NA'; });
      var moldTag = effMoldToks.length ? effMoldToks.join('/') : (origMoldToks.length ? origMoldToks.join('/') : '未配置类型');
      var mCandidateTypes = [];
      if (mInfo) {
        [mInfo.type1, mInfo.type2, mInfo.autoType].forEach(function (t) {
          var s = String(t || '').trim();
          if (s && s.toUpperCase() !== 'NA' && mCandidateTypes.indexOf(s) === -1) mCandidateTypes.push(s);
        });
      }
      if (String(r.level || '').trim() === '月保' && mCandidateTypes.indexOf('Engel自动模月度保养') === -1) {
        mCandidateTypes.push('Engel自动模月度保养');
      }
      var isManualOverride = Boolean(r.actualTypes && eff.join('|') !== orig.join('|'));
      comps.push({
        id: mKey,
        group: 'mold',
        rowRole: role,
        assetNo: asset,
        auxObjNo: aux,
        label: asset + ' 机上模具',
        codeTag: moldTag,
        origTypes: orig,
        effectiveTypes: eff,
        overrideTypes: isManualOverride ? eff : null,
        moldScaleMode: mInfo ? mInfo.scaleMode : '',
        moldStatus: mInfo ? mInfo.status : '',
        moldBaseTypes: mInfo ? [mInfo.type1 || 'NA', mInfo.type2 || 'NA', mInfo.autoType || 'NA'] : orig,
        moldCandidateTypes: mCandidateTypes,
        moldUnconfigured: moldTag === '未配置类型',
        checked: scope !== '延至下轮',
        alwaysRecommended: false,
        priorSkipCount: skips[mKey] || 0,
        lastEamDate: '',
        monthsAgo: null,
        overdue12m: false,
        overrideDate: overrideDate
      });
      continue;
    }

    if (role === '主机') {
      if (autoToks.length > 0) {
        var haKey = 'host_auto:' + asset;
        var haEam = eamInfoFor(asset, 'auto');
        comps.push({
          id: haKey,
          group: 'auto',
          rowRole: role,
          assetNo: asset,
          auxObjNo: aux,
          label: autoToks.join('/') + ' 机械手自动化',
          codeTag: autoToks.join('/'),
          checked: scope === '' ? true : effAuto,
          alwaysRecommended: true,
          priorSkipCount: skips[haKey] || 0,
          lastEamDate: haEam.lastEamDate,
          monthsAgo: haEam.monthsAgo,
          overdue12m: haEam.overdue12m,
          overrideDate: ''
        });
      }
      if (bodyToks.length > 0) {
        var hbKey = 'host_body:' + asset;
        var hbEam = eamInfoFor(asset, 'main');
        comps.push({
          id: hbKey,
          group: 'host',
          rowRole: role,
          assetNo: asset,
          auxObjNo: aux,
          label: asset + ' 主机本体（大机）',
          codeTag: bodyToks.join('/'),
          checked: scope === '' ? true : effBody,
          alwaysRecommended: false,
          priorSkipCount: skips[hbKey] || 0,
          lastEamDate: hbEam.lastEamDate,
          monthsAgo: hbEam.monthsAgo,
          overdue12m: hbEam.overdue12m,
          overrideDate: ''
        });
      }
      continue;
    }

    // 配套小机
    if (autoToks.length > 0) {
      var aaKey = 'aux_auto:' + aux;
      var aaEam = eamInfoFor(aux, 'auto');
      comps.push({
        id: aaKey,
        group: 'auto',
        rowRole: role,
        assetNo: asset,
        auxObjNo: aux,
        label: aux + ' 小机机械手',
        codeTag: autoToks.join('/'),
        checked: scope === '' ? true : effAuto,
        alwaysRecommended: true,
        priorSkipCount: skips[aaKey] || 0,
        lastEamDate: aaEam.lastEamDate,
        monthsAgo: aaEam.monthsAgo,
        overdue12m: aaEam.overdue12m,
        overrideDate: overrideDate,
        parentAux: aux
      });
    }
    var abKey = 'aux_body:' + aux;
    var abEam = eamInfoFor(aux, 'main');
    comps.push({
      id: abKey,
      group: 'aux',
      rowRole: role,
      assetNo: asset,
      auxObjNo: aux,
      label: aux + ' 小机本体',
      codeTag: bodyToks.length ? bodyToks.join('/') : 'VIM',
      checked: scope === '' ? true : (bodyToks.length ? effBody : (scope !== '延至下轮')),
      alwaysRecommended: false,
      priorSkipCount: skips[abKey] || 0,
      lastEamDate: abEam.lastEamDate,
      monthsAgo: abEam.monthsAgo,
      overdue12m: abEam.overdue12m,
      overrideDate: overrideDate,
      pairedAutoId: autoToks.length > 0 ? ('aux_auto:' + aux) : ''
    });
  }
  return comps;
}

function rbmWebSummarizeScope_(components) {
  var list = components || [];
  var total = list.length;
  var checked = list.filter(function (c) { return !!c.checked; });
  var skipped = list.filter(function (c) { return !c.checked; });
  if (total === 0) return { checkedCount: 0, totalCount: 0, isPartial: false, summaryText: '-' };
  if (skipped.length === 0) {
    return { checkedCount: checked.length, totalCount: total, isPartial: false, summaryText: '全选 ' + checked.length + '/' + total };
  }
  var parts = [];
  var skAuto = skipped.filter(function (c) { return c.group === 'auto'; }).length;
  var skHost = skipped.filter(function (c) { return c.group === 'host'; }).length;
  var skAux = skipped.filter(function (c) { return c.group === 'aux'; }).length;
  var skMold = skipped.filter(function (c) { return c.group === 'mold'; }).length;
  if (skAuto) parts.push(skAuto + '自动化');
  if (skHost) parts.push('主机');
  if (skAux) parts.push(skAux + '小机');
  if (skMold) parts.push('模具');
  return {
    checkedCount: checked.length,
    totalCount: total,
    isPartial: true,
    summaryText: '部分 ' + checked.length + '/' + total + '（延 ' + parts.join('+') + '）'
  };
}

function rbmWebBuildRowsPatchFromComponents_(roundRows, compSelections) {
  var selMap = {};
  (compSelections || []).forEach(function (c) {
    if (c && c.id) {
      selMap[c.id] = {
        checked: !!c.checked,
        overrideDate: rbmWebParseYmd_(c.overrideDate || ''),
        overrideTypes: rbmWebNormalizeMoldTypeArr_(c.overrideTypes)
      };
    }
  });
  var patches = [];
  var execLabels = [];
  var skipLabels = [];

  for (var i = 0; i < (roundRows || []).length; i++) {
    var r = roundRows[i];
    var role = String(r.rowRole || '').trim();
    var asset = String(r.assetNo || '').trim();
    var aux = String(r.auxObjNo || asset).trim();
    var orig = rbmWebSanitizeHostTypes_(role, r.type1, r.type2, r.autoType);

    if (role === '模具') {
      var mKey = 'mold:' + (asset || aux);
      var mSel = selMap[mKey];
      var mChecked = mSel ? mSel.checked : true;
      var mScope = mChecked ? '本次执行' : '延至下轮';
      var mTypes = (mSel && mSel.overrideTypes) ? mSel.overrideTypes : orig;
      var mToks = mTypes.filter(function (t) { return t && t.toUpperCase() !== 'NA'; });
      patches.push({
        rowRole: role, assetNo: asset, auxObjNo: aux,
        execScope: mScope,
        actualTypes: mChecked ? rbmWebFormatActualTypes_(mTypes) : '',
        overrideDate: mChecked && mSel ? mSel.overrideDate : ''
      });
      if (mChecked) execLabels.push(mToks.length ? (asset + '(' + mToks.join('/') + ')') : asset);
      else skipLabels.push(asset);
      continue;
    }

    var bodyKey = role === '主机' ? ('host_body:' + asset) : ('aux_body:' + aux);
    var autoKey = role === '主机' ? ('host_auto:' + asset) : ('aux_auto:' + aux);
    var hasOrigBody = rbmWebIsBodyTok_(orig[0]) || rbmWebIsBodyTok_(orig[1]);
    var hasOrigAuto = rbmWebIsAutoTok_(orig[1]) || rbmWebIsAutoTok_(orig[2]);

    var bodyChecked = hasOrigBody ? (selMap[bodyKey] ? selMap[bodyKey].checked : true) : false;
    var autoChecked = hasOrigAuto ? (selMap[autoKey] ? selMap[autoKey].checked : true) : false;
    if (!hasOrigBody && !hasOrigAuto) {
      bodyChecked = selMap[bodyKey] ? selMap[bodyKey].checked : true;
    }
    var overrideDate = '';
    if (selMap[bodyKey] && selMap[bodyKey].overrideDate) overrideDate = selMap[bodyKey].overrideDate;
    else if (selMap[autoKey] && selMap[autoKey].overrideDate) overrideDate = selMap[autoKey].overrideDate;

    var eff = [
      rbmWebIsBodyTok_(orig[0]) ? (bodyChecked ? orig[0] : 'NA') : (rbmWebIsAutoTok_(orig[0]) ? (autoChecked ? orig[0] : 'NA') : orig[0]),
      rbmWebIsBodyTok_(orig[1]) ? (bodyChecked ? orig[1] : 'NA') : (rbmWebIsAutoTok_(orig[1]) ? (autoChecked ? orig[1] : 'NA') : orig[1]),
      rbmWebIsAutoTok_(orig[2]) ? (autoChecked ? orig[2] : 'NA') : orig[2]
    ];

    var execScope = '本次执行';
    if (!bodyChecked && !autoChecked) execScope = '延至下轮';
    else if (hasOrigBody && hasOrigAuto && autoChecked && !bodyChecked) execScope = '仅做自动化';
    else if (hasOrigBody && hasOrigAuto && bodyChecked && !autoChecked) execScope = '仅做本体';

    patches.push({
      rowRole: role, assetNo: asset, auxObjNo: aux,
      execScope: execScope,
      actualTypes: (execScope === '延至下轮') ? '' : rbmWebFormatActualTypes_(eff),
      overrideDate: (execScope === '延至下轮') ? '' : overrideDate
    });

    var lbl = aux || asset;
    var effToks = eff.filter(function (t) { return t && t.toUpperCase() !== 'NA'; });
    if (execScope === '延至下轮') skipLabels.push(lbl);
    else execLabels.push(effToks.length ? (lbl + '(' + effToks.join('/') + ')') : lbl);
    if (execScope === '仅做自动化' || execScope === '仅做本体') {
      var skippedToks = orig.filter(function (t) { return t && t.toUpperCase() !== 'NA' && effToks.indexOf(t) === -1; });
      if (skippedToks.length) skipLabels.push(lbl + '(' + skippedToks.join('/') + ')');
    }
  }

  return {
    patches: patches,
    execLabels: execLabels,
    skipLabels: skipLabels,
    checkedTotal: (compSelections || []).filter(function (c) { return c && c.checked; }).length
  };
}

function rbmWebScopeSignature_(roundRows) {
  return (roundRows || []).map(function (r) {
    var sc = String(r.execScope || '').trim() || '本次执行';
    var at = r.actualTypes || rbmWebFormatActualTypes_(rbmWebGetEffectiveTypes_(r));
    return r.rowRole + ':' + r.auxObjNo + '=' + sc + '@' + (sc === '延至下轮' ? '' : at);
  }).sort().join(';');
}

// ==================== 权限解析（严格基于 UserID 表） ====================

/**
 * 解析 EDS 用户对 RBM 模块的访问权限与角色。
 * 规则：
 *   1) 严格按第1行==='EDS' && 第2行==='工序' 定位 EDS 工序列（防止与其它工序列混淆）；
 *   2) 严格按第2行==='RBM提醒角色' 定位角色列；
 *   3) 绝不读取密码列（C列）；
 *   4) 若传入非空 edsId 或 edsName，仅按 edsId / edsName 匹配（未命中或无角色直接拒绝，绝不回退共享浏览器邮箱）；
 *      仅当 edsId 与 edsName 均为空时才回退 sessionEmail。
 */
function rbmWebResolveUserAccess_(userIdRows, edsId, edsName, sessionEmail, processCode) {
  var denied = function (msg, nameStr) {
    return {
      allowed: false,
      sapId: String(edsId || '').trim(),
      name: String(nameStr || edsName || '').trim(),
      email: '',
      role: '',
      processTokens: [],
      allowedProcesses: [],
      activeProcess: '',
      isPlanner: false,
      isEngineer: false,
      isManager: false,
      isMoldCc: false,
      canConfirm: false,
      canApprove: false,
      canCancel: false,
      canActivate: false,
      canSync: false,
      error: msg || '当前账号未配置 RBM 角色权限，请联系管理员在 UserID 表「RBM提醒角色」列配置'
    };
  };

  if (!userIdRows || userIdRows.length <= 2) {
    return denied('UserID 表数据为空或无法读取');
  }

  var h1 = userIdRows[0] || [];
  var h2 = userIdRows[1] || [];
  var idIdx = -1;
  var nameIdx = -1;
  var emailIdx = -1;
  var edsProcIdx = -1;
  var roleIdx = -1;

  for (var c = 0; c < Math.max(h1.length, h2.length); c++) {
    var g = String(h1[c] || '').trim();
    var f = String(h2[c] || '').trim();
    if (idIdx === -1 && (f === 'SAPID' || f === 'SAP ID' || f === 'ID' || f === '工号')) idIdx = c;
    if (nameIdx === -1 && (f === 'NAME' || f === 'Name' || f === '姓名')) nameIdx = c;
    if (emailIdx === -1 && f === 'GMail') emailIdx = c;
    if (edsProcIdx === -1 && g === 'EDS' && f === '工序') edsProcIdx = c;
    if (roleIdx === -1 && f === 'RBM提醒角色') roleIdx = c;
  }
  if (idIdx === -1) idIdx = 0;
  if (nameIdx === -1) nameIdx = 1;
  if (emailIdx === -1) emailIdx = 9;
  if (edsProcIdx === -1) edsProcIdx = 14;
  if (roleIdx === -1) {
    return denied('UserID 表缺少「RBM提醒角色」列');
  }

  var idNorm = String(edsId || '').trim();
  var nameNorm = String(edsName || '').trim().toLowerCase();
  var emailNorm = String(sessionEmail || '').trim().toLowerCase();

  var matchedRow = null;
  if (idNorm || nameNorm) {
    // 优先级：先精确匹配工号，再按姓名匹配；未命中绝不回退 sessionEmail
    if (idNorm) {
      for (var i = 2; i < userIdRows.length; i++) {
        var rId = String((userIdRows[i] || [])[idIdx] || '').trim();
        if (rId && rId === idNorm) {
          matchedRow = userIdRows[i];
          break;
        }
      }
    }
    if (!matchedRow && nameNorm) {
      for (var j = 2; j < userIdRows.length; j++) {
        var rName = String((userIdRows[j] || [])[nameIdx] || '').trim().toLowerCase();
        if (rName && rName === nameNorm) {
          matchedRow = userIdRows[j];
          break;
        }
      }
    }
    if (!matchedRow) {
      return denied('当前 EDS 登录账号（' + (idNorm || edsName) + '）未在 UserID 表命中，无权访问 RBM 排程模块');
    }
  } else if (emailNorm) {
    for (var k = 2; k < userIdRows.length; k++) {
      var rEmail = String((userIdRows[k] || [])[emailIdx] || '').trim().toLowerCase();
      if (rEmail && rEmail === emailNorm) {
        matchedRow = userIdRows[k];
        break;
      }
    }
    if (!matchedRow) {
      return denied('当前浏览器邮箱（' + emailNorm + '）未在 UserID 表命中，请先从 EDS 登录进入');
    }
  } else {
    return denied('未识别到登录信息，请先从 EDS 登录进入');
  }

  var role = String(matchedRow[roleIdx] || '').trim();
  var sapId = String(matchedRow[idIdx] || '').trim();
  var name = String(matchedRow[nameIdx] || '').trim();
  var email = String(matchedRow[emailIdx] || '').trim();
  if (!role) {
    return denied('账号 ' + (name || sapId) + ' 未配置「RBM提醒角色」，无权访问 RBM 排程模块', name);
  }

  var procRaw = String(matchedRow[edsProcIdx] || '').trim().toUpperCase();
  var procTokens = procRaw.split(/[,，\/]/).map(function (s) { return s.trim(); }).filter(Boolean);
  var allProcKeys = Object.keys(RBM_WEB_PROCESS_SHEETS);
  var allowedProcesses = [];
  for (var p = 0; p < allProcKeys.length; p++) {
    var pk = allProcKeys[p];
    if (procTokens.indexOf('ALL') !== -1 || procTokens.indexOf(pk) !== -1) {
      allowedProcesses.push({
        code: pk,
        label: RBM_WEB_PROCESS_SHEETS[pk].label
      });
    }
  }

  if (allowedProcesses.length === 0) {
    return denied('账号 ' + (name || sapId) + ' 所属 EDS 工序（' + (procRaw || '空') + '）暂未开通 RBM 排程模块', name);
  }

  var reqProc = String(processCode || '').trim().toUpperCase();
  var allowedCodes = allowedProcesses.map(function (x) { return x.code; });
  var activeProcess = allowedCodes[0];
  if (reqProc) {
    if (allowedCodes.indexOf(reqProc) === -1) {
      return denied('当前账号无权访问工序 ' + reqProc + ' 的 RBM 数据', name);
    }
    activeProcess = reqProc;
  }

  var isPlanner = role === '计划员';
  var isEngineer = role === '工程师';
  var isManager = role === '经理';
  var isMoldCc = role === '模具抄送';

  return {
    allowed: true,
    sapId: sapId,
    name: name,
    email: email,
    role: role,
    processTokens: procTokens,
    allowedProcesses: allowedProcesses,
    activeProcess: activeProcess,
    isPlanner: isPlanner,
    isEngineer: isEngineer,
    isManager: isManager,
    isMoldCc: isMoldCc,
    canConfirm: isPlanner || isManager,
    canApprove: isManager,
    canCancel: isPlanner || isManager,
    canActivate: isPlanner || isEngineer || isManager,
    canSync: isPlanner || isManager,
    error: ''
  };
}

// ==================== Sheet 解析与序列化 ====================

function rbmWebParseDevices_(values) {
  if (!values || values.length <= 1) return [];
  var h = rbmWebHeaderMap_(values[0]);
  var baseIdx = h['计时基准日期班次'] !== undefined ? h['计时基准日期班次'] : h['初始化基准日期班次'];
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r || !String(r[h['配置键']] || '').trim()) continue;
    out.push({
      rowNum: i + 1,
      configKey: String(r[h['配置键']] || '').trim(),
      machine: String(r[h['机台号']] || '').trim(),
      workshop: String(r[h['车间']] || '').trim(),
      level: String(r[h['保养层级']] || '').trim(),
      strategyType: String(r[h['策略机型']] || '').trim(),
      status: String(r[h['设备状态']] || '在用').trim(),
      remInterval: Number(r[h['提醒间隔(h)']] || 0),
      fullInterval: Number(r[h['完整保养间隔(h)']] || 0),
      mandMonths: Number(r[h['强制保养月数']] || 0),
      durConfig: String(r[h['保养时长配置']] || '').trim(),
      oddEvenConfig: String(r[h['奇偶配置']] || '').trim(),
      bigObjects: String(r[h['大轮校验对象']] || '').trim(),
      smallObjects: String(r[h['小轮校验对象']] || '').trim(),
      initBaseDateShift: baseIdx !== undefined ? String(r[baseIdx] || '').trim() : '',
      note: String(r[h['备注']] || '').trim(),
      baseRoundNo: h['历史已完轮次'] !== undefined ? Number(r[h['历史已完轮次']] || 0) : 0
    });
  }
  return out;
}

function rbmWebParseStatus_(values) {
  if (!values || values.length <= 1) return [];
  var h = rbmWebHeaderMap_(values[0]);
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r || !String(r[h['配置键']] || '').trim()) continue;
    out.push({
      configKey: String(r[h['配置键']] || '').trim(),
      machine: String(r[h['机台号']] || '').trim(),
      workshop: String(r[h['车间']] || '').trim(),
      level: String(r[h['保养层级']] || '').trim(),
      strategyType: String(r[h['策略机型']] || '').trim(),
      lastDoneDateShift: String(r[h['上次有效完工日期班次']] || '').trim(),
      completionSource: String(r[h['完工来源']] || '').trim(),
      cumHours: r[h['累计运行小时']] === '' ? '' : Number(r[h['累计运行小时']] || 0),
      remInterval: Number(r[h['提醒间隔(h)']] || 0),
      fullInterval: Number(r[h['完整保养间隔(h)']] || 0),
      hitFullInterval: String(r[h['是否跑满完整间隔']] || '否').trim(),
      mandatoryDue: rbmWebParseYmd_(r[h['强制到期日']]),
      daysToMandatory: r[h['距强制到期天数']] === '' ? '' : Number(r[h['距强制到期天数']]),
      currentRound: r[h['当前轮次']] === '' ? '' : String(r[h['当前轮次']] || '').trim(),
      roundStatus: String(r[h['轮次状态']] || '').trim(),
      d0: rbmWebParseYmd_(r[h['原始应保养日D0']]),
      overdueDays: r[h['逾期天数']] === '' ? 0 : Number(r[h['逾期天数']] || 0),
      alertLevel: String(r[h['预警等级']] || '').trim(),
      anomalyNote: String(r[h['异常提示']] || '').trim()
    });
  }
  return out;
}

function rbmWebParseLedger_(values) {
  if (!values || values.length <= 1) return [];
  var h = rbmWebHeaderMap_(values[0]);
  var recIdx = h['推荐保养时长'] !== undefined ? h['推荐保养时长'] : h['保养时长'];
  var adjIdx = h['调整大小轮'];
  var effIdx = h['执行保养时长'];
  var appIdx = h['审批人及原因(超30天/连续小轮)'] !== undefined ? h['审批人及原因(超30天/连续小轮)'] : h['超30天审批人及原因'];
  var scopeIdx = h['本轮执行范围'];
  var actTypeIdx = h['实际写入类型'];
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r || !String(r[h['轮次ID']] || '').trim()) continue;
    var recVal = recIdx !== undefined ? r[recIdx] : '';
    var effVal = effIdx !== undefined ? r[effIdx] : '';
    out.push({
      rowIndex: i - 1,
      sheetRow: i + 1,
      roundId: String(r[h['轮次ID']] || '').trim(),
      configKey: String(r[h['配置键']] || '').trim(),
      rowRole: String(r[h['行角色']] || '').trim(),
      assetNo: String(r[h['机台/资产号']] || '').trim(),
      auxObjNo: String(r[h['配套对象号']] || '').trim(),
      roundNo: Number(r[h['轮次']] || 0),
      level: String(r[h['保养层级']] || '').trim(),
      strategyType: String(r[h['策略机型']] || '').trim(),
      duration: recVal === '' ? '' : Number(recVal),
      adjustScale: adjIdx !== undefined ? String(r[adjIdx] || '').trim() : '',
      effectiveDuration: effVal !== '' && effVal !== undefined ? Number(effVal) : (recVal === '' ? '' : Number(recVal)),
      type1: String(r[h['设备类型1']] || '').trim(),
      type2: String(r[h['设备类型2']] || '').trim(),
      autoType: String(r[h['自动化类型']] || '').trim(),
      triggerDate: rbmWebParseYmd_(r[h['触发日期']]),
      triggerReason: String(r[h['触发原因']] || '').trim(),
      d0: rbmWebParseYmd_(r[h['原始应保养日D0']]),
      planDate: rbmWebParseYmd_(r[h['计划PM日(3周后)']]),
      needAdjust: String(r[h['是否需调整']] || '').trim(),
      adjustDate: rbmWebParseYmd_(r[h['调整日期']]),
      cumDelayDays: r[h['累计延期天数']] === '' || r[h['累计延期天数']] === undefined ? '' : Number(r[h['累计延期天数']]),
      approvalNote: appIdx !== undefined ? String(r[appIdx] || '').trim() : '',
      status: String(r[h['轮次状态']] || '待确认').trim(),
      isOverdue: String(r[h['是否逾期']] || '否').trim(),
      overdueDays: Number(r[h['逾期天数']] || 0),
      alertLevel: String(r[h['预警等级']] || '').trim(),
      dynamicFlag: String(r[h['动态提醒标记']] || '').trim(),
      actualDoneDate: rbmWebParseYmd_(r[h['实际完工日期']]),
      syncStatus: String(r[h['主计划同步状态']] || '').trim(),
      cancelNote: String(r[h['取消/处理备注']] || '').trim(),
      execScope: scopeIdx !== undefined ? String(r[scopeIdx] || '').trim() : '',
      actualTypes: actTypeIdx !== undefined ? String(r[actTypeIdx] || '').trim() : ''
    });
  }
  return out;
}

function rbmWebLedgerObjToArray_(r) {
  return [
    r.roundId, r.configKey, r.rowRole, r.assetNo, r.auxObjNo, r.roundNo,
    r.level, r.strategyType, r.duration, r.adjustScale || '',
    (r.effectiveDuration !== undefined && r.effectiveDuration !== '') ? r.effectiveDuration : r.duration,
    r.type1, r.type2, r.autoType,
    r.triggerDate, r.triggerReason, r.d0, r.planDate, r.needAdjust || '',
    r.adjustDate || '', r.cumDelayDays === undefined || r.cumDelayDays === null ? '' : r.cumDelayDays,
    r.approvalNote || '', r.status, r.isOverdue || '否',
    r.overdueDays === undefined || r.overdueDays === null ? 0 : r.overdueDays,
    r.alertLevel || '', r.dynamicFlag || '', r.actualDoneDate || '',
    r.syncStatus || '', r.cancelNote || '', r.execScope || '', r.actualTypes || ''
  ];
}

function rbmWebReadConfigMap_(values) {
  var cfg = {};
  if (!values || values.length <= 1) return cfg;
  var h = rbmWebHeaderMap_(values[0]);
  var kIdx = h['配置键'];
  var vIdx = h['配置值'];
  if (kIdx === undefined || vIdx === undefined) return cfg;
  for (var i = 1; i < values.length; i++) {
    var k = String(values[i][kIdx] || '').trim();
    if (k) cfg[k] = String(values[i][vIdx] || '').trim();
  }
  return cfg;
}

// ==================== 仪表盘数据聚合（纯函数） ====================

function rbmWebBuildDashboardModel_(params) {
  var devices = params.devices || [];
  var statusRows = params.statusRows || [];
  var ledgerRows = params.ledgerRows || [];
  var cfg = params.cfg || {};
  var lastRun = params.lastRun || null;
  var delayLimit = Number(cfg.DELAY_APPROVAL_DAYS || 30);
  var shadowMode = !rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN);
  var mailTestMode = String(cfg.MAIL_TEST_MODE || '').trim().toUpperCase() !== 'FALSE';

  var configsMap = {};
  var uncommissionedCount = 0;
  for (var d = 0; d < devices.length; d++) {
    configsMap[devices[d].configKey] = devices[d];
    if (devices[d].status === '未投产') uncommissionedCount++;
  }

  // 待确认且未人工覆盖的主机/配套小机/模具行，实时叠加 11 表 Workcenter 与 Mold 最新类型
  ledgerRows = rbmWebRefreshPendingMoldRows_(ledgerRows, configsMap, params.moldInfoMap || {}, params.machineMasterMap || {});

  var completedByConfig = {};
  var groupsMap = {};
  var groupsOrder = [];
  for (var i = 0; i < ledgerRows.length; i++) {
    var r = ledgerRows[i];
    if (r.rowRole === '主机' && r.status === '已完工') {
      if (!completedByConfig[r.configKey]) completedByConfig[r.configKey] = [];
      completedByConfig[r.configKey].push(r);
    }
    if (!groupsMap[r.roundId]) {
      groupsMap[r.roundId] = { host: null, rows: [] };
      groupsOrder.push(r.roundId);
    }
    groupsMap[r.roundId].rows.push(r);
    if (r.rowRole === '主机') groupsMap[r.roundId].host = r;
  }

  Object.keys(completedByConfig).forEach(function (ck) {
    completedByConfig[ck].sort(function (a, b) { return Number(b.roundNo) - Number(a.roundNo); });
  });

  var pendingRounds = [];
  var approvalRounds = [];
  var historyRounds = [];
  var severeOverdueCount = 0;
  var pendingSevereCount = 0;
  var scheduledSevereCount = 0;
  var scheduledCount = 0;
  var completedCount = 0;
  var cancelledCount = 0;

  for (var g = 0; g < groupsOrder.length; g++) {
    var rid = groupsOrder[g];
    var grp = groupsMap[rid];
    var host = grp.host || grp.rows[0];
    if (!host) continue;

    var conf = configsMap[host.configKey] || null;
    var effConf = conf || rbmWebInferFallbackScaleConfig_(host);
    var mm = rbmWebGetMajorMinor_(effConf);
    var effRes = rbmWebResolveEffectiveDur_(effConf, host.duration, host.adjustScale);
    var completedDesc = (completedByConfig[host.configKey] || []).filter(function (cr) {
      return cr.roundId !== host.roundId && Number(cr.roundNo) < Number(host.roundNo);
    });
    var consecutiveSmallRisk = rbmWebHasConsecutiveSmallRisk_(effConf, completedDesc);
    var targetDate = host.needAdjust === '否' ? host.planDate : (host.needAdjust === '是' ? host.adjustDate : '');
    var calcDelay = (host.d0 && targetDate) ? rbmWebDiffDays_(targetDate, host.d0) : (host.cumDelayDays !== '' ? Number(host.cumDelayDays) : null);

    var priorSkipCounts = rbmWebComputePriorSkipCounts_(ledgerRows, host.configKey, Number(host.roundNo || 0));
    var components = rbmWebBuildRoundComponents_(grp.rows, priorSkipCounts, params.eamDoneMap || {}, params.todayYmd || '', targetDate, params.moldInfoMap || {});
    var scopeSummary = rbmWebSummarizeScope_(components);
    var pendingChange = rbmWebExtractPendingChange_(host.cancelNote || '');
    var consecSkipHits = [];
    for (var ckIdx = 0; ckIdx < components.length; ckIdx++) {
      if (!components[ckIdx].checked && components[ckIdx].priorSkipCount >= 1) {
        consecSkipHits.push(components[ckIdx].label);
      }
    }

    var hostEffDurNum = (host.effectiveDuration !== '' && host.effectiveDuration !== undefined && Number(host.effectiveDuration) > 0)
      ? Number(host.effectiveDuration) : effRes.duration;
    var approvalReasons = [];
    if (pendingChange && Array.isArray(pendingChange.reasons) && pendingChange.reasons.length > 0) {
      approvalReasons = pendingChange.reasons.slice();
    } else {
      if (host.d0 && calcDelay !== null && calcDelay > delayLimit) {
        approvalReasons.push('超' + delayLimit + '天延期(' + calcDelay + '天)');
      }
      if (String(host.adjustScale || '').trim() === '改小轮' &&
          rbmWebNeedsMinorRepeatApproval_(effConf, { adjustScale: host.adjustScale, effectiveDuration: hostEffDurNum, duration: host.duration }, completedDesc)) {
        approvalReasons.push('连续2轮小轮');
      }
      if (consecSkipHits.length > 0) {
        approvalReasons.push('连续2轮延至下轮(' + consecSkipHits.join('、') + ')');
      }
    }
    var hasPendingFlag = String(host.dynamicFlag || '').indexOf(RBM_WEB_PENDING_APPROVAL_TAG) !== -1;
    var isActive = RBM_WEB_ACTIVE_STATUSES.indexOf(host.status) !== -1;
    var needsApproval = isActive && (hasPendingFlag || (approvalReasons.length > 0 && !String(host.approvalNote || '').trim()));

    var item = {
      roundId: host.roundId,
      configKey: host.configKey,
      machine: host.assetNo,
      workshop: (conf && conf.workshop) || rbmWebGetWorkshop_(host.roundId) || rbmWebGetWorkshop_(host.assetNo),
      roundNo: host.roundNo,
      level: host.level,
      strategyType: host.strategyType,
      durConfig: effConf.durConfig || '',
      hasAlternating: mm.hasAlternating,
      majorDur: mm.hasAlternating ? mm.majorDur : effRes.duration,
      minorDur: mm.hasAlternating ? mm.minorDur : effRes.duration,
      recommendedDur: host.duration,
      adjustScale: host.adjustScale || '',
      effectiveDuration: hostEffDurNum,
      triggerDate: host.triggerDate,
      triggerReason: host.triggerReason,
      d0: host.d0,
      planDate: host.planDate,
      needAdjust: host.needAdjust || '',
      adjustDate: host.adjustDate || '',
      targetDate: targetDate,
      cumDelayDays: calcDelay === null ? '' : calcDelay,
      approvalNote: host.approvalNote || '',
      needsApproval: needsApproval,
      hasPendingFlag: hasPendingFlag,
      approvalReasons: approvalReasons,
      consecutiveSmallRisk: consecutiveSmallRisk,
      pendingChange: pendingChange,
      components: components,
      scopeSummary: scopeSummary,
      recentCompleted: completedDesc.slice(0, 3).map(function (c) {
        return {
          roundNo: c.roundNo,
          adjustScale: c.adjustScale || '',
          duration: c.duration,
          effectiveDuration: c.effectiveDuration || c.duration,
          actualDoneDate: c.actualDoneDate || ''
        };
      }),
      status: host.status,
      isOverdue: host.isOverdue || '否',
      overdueDays: Number(host.overdueDays || 0),
      alertLevel: host.alertLevel || '',
      dynamicFlag: host.dynamicFlag || '',
      actualDoneDate: host.actualDoneDate || '',
      syncStatus: host.syncStatus || '',
      cancelNote: rbmWebStripPendingChange_(host.cancelNote || ''),
      siblingCount: grp.rows.length,
      siblings: grp.rows.map(function (s) {
        return {
          rowRole: s.rowRole,
          assetNo: s.assetNo,
          auxObjNo: s.auxObjNo,
          type1: s.type1,
          type2: s.type2,
          autoType: s.autoType,
          duration: s.duration,
          adjustScale: s.adjustScale || '',
          effectiveDuration: s.effectiveDuration || s.duration,
          needAdjust: s.needAdjust || '',
          adjustDate: s.adjustDate || '',
          status: s.status,
          syncStatus: s.syncStatus || '',
          execScope: s.execScope || '',
          actualTypes: s.actualTypes || ''
        };
      })
    };

    if (isActive && item.isOverdue === '是' && item.overdueDays >= 30) {
      severeOverdueCount++;
      if (item.status === '待确认') pendingSevereCount++;
      else scheduledSevereCount++;
    }

    if (item.status === '待确认') {
      pendingRounds.push(item);
    } else if (item.status === '已排程') {
      scheduledCount++;
      historyRounds.push(item);
    } else if (item.status === '已完工') {
      completedCount++;
      historyRounds.push(item);
    } else if (item.status === '已取消') {
      cancelledCount++;
      historyRounds.push(item);
    }

    if (needsApproval && hasPendingFlag) {
      approvalRounds.push(item);
    }
  }

  // 待确认列表按逾期天数降序、D0升序、机台号升序排列
  pendingRounds.sort(function (a, b) {
    if (b.overdueDays !== a.overdueDays) return b.overdueDays - a.overdueDays;
    if (a.d0 && b.d0 && a.d0 !== b.d0) return a.d0 < b.d0 ? -1 : 1;
    return a.machine < b.machine ? -1 : (a.machine > b.machine ? 1 : 0);
  });
  approvalRounds.sort(function (a, b) {
    if (b.overdueDays !== a.overdueDays) return b.overdueDays - a.overdueDays;
    return a.machine < b.machine ? -1 : 1;
  });
  historyRounds.sort(function (a, b) {
    var order = { '已排程': 1, '已取消': 2, '已完工': 3 };
    var oa = order[a.status] || 9;
    var ob = order[b.status] || 9;
    if (oa !== ob) return oa - ob;
    if (b.triggerDate !== a.triggerDate) return b.triggerDate < a.triggerDate ? -1 : 1;
    return a.machine < b.machine ? -1 : 1;
  });

  var activeRoundByConfig = {};
  for (var p = 0; p < pendingRounds.length; p++) {
    activeRoundByConfig[pendingRounds[p].configKey] = pendingRounds[p];
  }
  for (var h = 0; h < historyRounds.length; h++) {
    if (historyRounds[h].status === '已排程') {
      activeRoundByConfig[historyRounds[h].configKey] = historyRounds[h];
    }
  }

  var hitFullCount = 0;
  var devicesStatus = statusRows.map(function (st) {
    var conf = configsMap[st.configKey] || {};
    var active = activeRoundByConfig[st.configKey] || null;
    var devStatus = conf.status || (['未投产', '长期停用', '报废'].indexOf(st.roundStatus) !== -1 ? st.roundStatus : '在用');
    var isHitFull = st.hitFullInterval === '是' && ['未投产', '长期停用', '报废'].indexOf(devStatus) === -1;
    if (isHitFull) hitFullCount++;
    return {
      configKey: st.configKey,
      machine: st.machine,
      workshop: st.workshop,
      level: st.level,
      strategyType: st.strategyType,
      deviceStatus: devStatus,
      durConfig: conf.durConfig || '',
      oddEvenConfig: conf.oddEvenConfig || '',
      initBaseDateShift: conf.initBaseDateShift || '',
      deviceNote: conf.note || '',
      lastDoneDateShift: st.lastDoneDateShift,
      completionSource: st.completionSource,
      cumHours: st.cumHours,
      remInterval: st.remInterval,
      fullInterval: st.fullInterval,
      hitFullInterval: st.hitFullInterval,
      mandatoryDue: st.mandatoryDue,
      daysToMandatory: st.daysToMandatory,
      currentRound: st.currentRound,
      roundStatus: st.roundStatus,
      scheduledDate: active ? (active.targetDate || '') : '',
      activeNeedAdjust: active ? (active.needAdjust || '') : '',
      d0: st.d0,
      overdueDays: st.overdueDays,
      alertLevel: st.alertLevel,
      anomalyNote: st.anomalyNote
    };
  });

  var scheduleCalendar = rbmWebBuildScheduleCalendar_(params.pmPlanEvents || [], pendingRounds, historyRounds);

  return {
    shadowMode: shadowMode,
    mailTestMode: mailTestMode,
    delayLimit: delayLimit,
    lastRun: lastRun,
    calendarWarning: String(params.calendarWarning || ''),
    kpis: {
      pendingCount: pendingRounds.length,
      severeOverdueCount: severeOverdueCount,
      pendingSevereCount: pendingSevereCount,
      scheduledSevereCount: scheduledSevereCount,
      pendingApprovalCount: approvalRounds.length,
      hitFullCount: hitFullCount,
      scheduledCount: scheduledCount,
      completedCount: completedCount,
      cancelledCount: cancelledCount,
      uncommissionedCount: uncommissionedCount
    },
    pendingRounds: pendingRounds,
    approvalRounds: approvalRounds,
    historyRounds: historyRounds,
    devicesStatus: devicesStatus,
    scheduleCalendar: scheduleCalendar,
    moldTypeOptions: params.moldTypeOptions || RBM_WEB_MOLD_TYPE_HINTS.slice()
  };
}

// ==================== 核心写入逻辑（纯函数，支持 Node 单测） ====================

function rbmWebApplyConfirmToLedger_(ledgerRows, configsMap, payload, user, cfg, nowStr, moldInfoMap, machineMasterMap) {
  if (!user || !user.canConfirm) {
    return { ok: false, error: '当前角色（' + ((user && user.role) || '无') + '）无权执行排程确认' };
  }
  var roundId = String((payload && payload.roundId) || '').trim();
  if (!roundId) return { ok: false, error: '缺少轮次ID' };

  var needAdjust = String((payload && payload.needAdjust) || '').trim();
  if (needAdjust !== '是' && needAdjust !== '否') {
    return { ok: false, error: '请明确选择「是否需调整」（是 / 否）' };
  }

  var rawAdjScale = String((payload && payload.adjustScale) || '').trim();
  if (RBM_WEB_VALID_ADJUST_SCALES.indexOf(rawAdjScale) === -1) {
    return { ok: false, error: '非法的调整大小轮选项：' + rawAdjScale };
  }
  var adjustScale = rawAdjScale === '不调整' ? '' : rawAdjScale;

  var adjustDate = '';
  if (needAdjust === '是') {
    adjustDate = rbmWebParseYmd_(payload.adjustDate);
    if (!adjustDate) return { ok: false, error: '选择「需要调整日期」时，必须填写有效的调整日期（YYYY-MM-DD）' };
  }

  var hasLiveMold = moldInfoMap && Object.keys(moldInfoMap).length > 0;
  var hasLiveMachine = machineMasterMap && Object.keys(machineMasterMap).length > 0;
  var out = (hasLiveMold || hasLiveMachine)
    ? rbmWebRefreshPendingMoldRows_(ledgerRows, configsMap, moldInfoMap, machineMasterMap)
    : (ledgerRows || []).map(function (r) { return Object.assign({}, r); });
  var roundIndices = [];
  var hostIdx = -1;
  var completedDesc = [];

  for (var i = 0; i < out.length; i++) {
    if (out[i].roundId === roundId) {
      roundIndices.push(i);
      if (out[i].rowRole === '主机') hostIdx = i;
    }
  }
  if (hostIdx === -1) return { ok: false, error: '未找到轮次ID对应的主机记录：' + roundId };

  var host = out[hostIdx];
  if (host.status === '已完工' || host.status === '已取消') {
    return { ok: false, error: '该轮次当前状态为「' + host.status + '」，不可修改排程' };
  }
  if (needAdjust === '否' && !host.planDate) {
    return { ok: false, error: '该轮次缺少计划PM日(3周后)，请选择「是」并指定调整日期' };
  }

  for (var c = 0; c < out.length; c++) {
    var cr = out[c];
    if (cr.configKey === host.configKey && cr.rowRole === '主机' && cr.status === '已完工' && Number(cr.roundNo) < Number(host.roundNo)) {
      completedDesc.push(cr);
    }
  }
  completedDesc.sort(function (a, b) { return Number(b.roundNo) - Number(a.roundNo); });

  var conf = (configsMap && configsMap[host.configKey]) || null;
  var effConf = conf || rbmWebInferFallbackScaleConfig_(host);
  var mm = rbmWebGetMajorMinor_(effConf);
  if ((adjustScale === '改大轮' || adjustScale === '改小轮') && !mm.hasAlternating) {
    return { ok: false, error: '该机型（' + host.strategyType + '）为固定保养时长，不支持调整大小轮' };
  }

  var effRes = rbmWebResolveEffectiveDur_(effConf, host.duration, adjustScale);
  var effDur = effRes.duration;
  var customDurRaw = payload && payload.customDuration;
  if (customDurRaw !== undefined && customDurRaw !== null && customDurRaw !== '') {
    var cd = Number(customDurRaw);
    if (isNaN(cd) || cd <= 0 || cd > 240) {
      return { ok: false, error: '手动调整停机时长无效（须为 1~240 小时）' };
    }
    effDur = cd;
  }

  var targetDate = needAdjust === '否' ? host.planDate : adjustDate;
  var delayLimit = Number((cfg && cfg.DELAY_APPROVAL_DAYS) || 30);
  var cumDelayDays = host.d0 ? rbmWebDiffDays_(targetDate, host.d0) : '';

  var roundRows = roundIndices.map(function (ri) { return out[ri]; });
  var hasComponentPayload = Array.isArray(payload && payload.components) && payload.components.length > 0;
  var patchBundle = null;
  if (hasComponentPayload) {
    patchBundle = rbmWebBuildRowsPatchFromComponents_(roundRows, payload.components);
    if (patchBundle.checkedTotal === 0) {
      return { ok: false, error: '请至少勾选 1 个保养对象' };
    }
  }

  // 检查变更前后差异（用于已排程轮次的审批分流）
  var isPostSync = host.status === '已排程';
  var prevTargetDate = host.needAdjust === '否' ? host.planDate : (host.needAdjust === '是' ? host.adjustDate : '');
  var prevDur = (host.effectiveDuration !== '' && host.effectiveDuration !== undefined && Number(host.effectiveDuration) > 0)
    ? Number(host.effectiveDuration) : Number(host.duration || 0);
  var prevScopeSig = rbmWebScopeSignature_(roundRows);
  var nextRoundRowsSim = roundRows.map(function (rr, idx) {
    if (!patchBundle) return Object.assign({}, rr);
    var p = patchBundle.patches[idx];
    return Object.assign({}, rr, { execScope: p.execScope, actualTypes: p.actualTypes });
  });
  var nextScopeSig = hasComponentPayload ? rbmWebScopeSignature_(nextRoundRowsSim) : prevScopeSig;
  var scopeChanged = isPostSync && (nextScopeSig !== prevScopeSig);
  var durChanged = isPostSync && (Number(effDur) !== Number(prevDur));
  var dateChanged = isPostSync && prevTargetDate && targetDate !== prevTargetDate;

  // 连续 2 轮延至下轮检测
  var priorSkipCounts = rbmWebComputePriorSkipCounts_(out, host.configKey, Number(host.roundNo || 0));
  var consecSkipHits = [];
  if (hasComponentPayload) {
    for (var ns = 0; ns < nextRoundRowsSim.length; ns++) {
      var sm = rbmWebGetRowComponentSkipMap_(nextRoundRowsSim[ns]);
      Object.keys(sm).forEach(function (k) {
        if (sm[k] && (priorSkipCounts[k] || 0) >= 1) consecSkipHits.push(k);
      });
    }
  }

  var approvalReasons = [];
  if (host.d0 && cumDelayDays !== '' && cumDelayDays > delayLimit) {
    approvalReasons.push('超' + delayLimit + '天延期(' + cumDelayDays + '天)');
  }
  var hostCheck = Object.assign({}, host, { adjustScale: adjustScale, effectiveDuration: effDur });
  if (adjustScale === '改小轮' && rbmWebNeedsMinorRepeatApproval_(effConf, hostCheck, completedDesc)) {
    approvalReasons.push('连续2轮小轮');
  }
  if (consecSkipHits.length > 0) {
    approvalReasons.push('连续2轮延至下轮(' + consecSkipHits.join(',') + ')');
  }
  if (scopeChanged) {
    approvalReasons.push('已排程范围变更');
  }
  if (durChanged) {
    approvalReasons.push('已排程停机时长变更(' + prevDur + 'h→' + effDur + 'h)');
  }

  var needsApproval = approvalReasons.length > 0;
  var reason = String((payload && payload.reason) || '').trim();
  var managerDirectApprove = Boolean(payload && payload.managerDirectApprove && user.isManager);
  var actorLabel = (user.sapId ? (user.sapId + '/') : '') + user.name;

  var prevHostNeedAdjust = host.needAdjust || '';
  var nextApprovalNote = host.approvalNote || '';
  var cleanBaseNote = rbmWebStripPendingChange_(host.cancelNote || '');
  var nextCancelNote = cleanBaseNote;
  var nextDynamicFlag = rbmWebRemoveTags_(host.dynamicFlag, [RBM_WEB_PENDING_APPROVAL_TAG, '超30天延期', '连续小轮', '连续跳过']);
  var statusLabel = '已确认排程，等待同步至 PmPlan';
  var immediatePmPlanSync = '';

  // 已排程轮次且需要经理审批（非经理直批）：仅暂存待审变更，绝不提前改动原已排程字段与 PmPlan
  if (isPostSync && needsApproval && !managerDirectApprove) {
    if (!reason) {
      return { ok: false, error: '触发审批条件（' + approvalReasons.join('、') + '），必须填写申请原因' };
    }
    var stagedObj = {
      prevDate: prevTargetDate,
      prevDur: prevDur,
      prevScopeText: rbmWebSummarizeScope_(rbmWebBuildRoundComponents_(roundRows, priorSkipCounts, {}, '', prevTargetDate)).summaryText,
      nextNeedAdjust: needAdjust,
      nextAdjustDate: adjustDate,
      nextTargetDate: targetDate,
      nextAdjustScale: adjustScale,
      nextEffectiveDuration: effDur,
      nextCumDelayDays: cumDelayDays,
      nextScopeText: patchBundle ? rbmWebSummarizeScope_(rbmWebBuildRoundComponents_(nextRoundRowsSim, priorSkipCounts, {}, '', targetDate)).summaryText : '',
      nextRowsPatch: patchBundle ? patchBundle.patches : null,
      reasons: approvalReasons,
      reason: reason,
      submittedBy: actorLabel,
      submittedAt: nowStr
    };
    var stagedLog = '[待审变更申请 ' + nowStr + ' ' + actorLabel + '] ' + approvalReasons.join('、') + '：' + reason;
    var stagedTag = RBM_WEB_PENDING_CHANGE_PREFIX + JSON.stringify(stagedObj) + ']';
    host.cancelNote = [cleanBaseNote, stagedLog, stagedTag].filter(Boolean).join(' | ');
    nextDynamicFlag = rbmWebAppendTag_(nextDynamicFlag, RBM_WEB_PENDING_APPROVAL_TAG);
    host.dynamicFlag = nextDynamicFlag;
    return {
      ok: true,
      rows: out,
      roundId: roundId,
      targetDate: targetDate,
      effectiveDuration: effDur,
      cumDelayDays: cumDelayDays,
      needsApproval: true,
      stagedPostSync: true,
      approvalReasons: approvalReasons,
      message: '已提交变更审批（' + approvalReasons.join('、') + '），审批通过前暂不改动原 PmPlan 排程'
    };
  }

  if (needsApproval) {
    if (!reason) {
      return { ok: false, error: '触发审批条件（' + approvalReasons.join('、') + '），必须填写申请原因' };
    }
    if (managerDirectApprove) {
      nextApprovalNote = nowStr + ' 批准 by ' + actorLabel + ': ' + reason;
      statusLabel = isPostSync ? '经理已直接批准变更，待更新 PmPlan' : '经理已直接批准，等待同步至 PmPlan';
    } else {
      nextApprovalNote = '';
      nextDynamicFlag = rbmWebAppendTag_(nextDynamicFlag, RBM_WEB_PENDING_APPROVAL_TAG);
      for (var ar = 0; ar < approvalReasons.length; ar++) {
        if (approvalReasons[ar].indexOf('连续2轮小轮') !== -1) {
          nextDynamicFlag = rbmWebAppendTag_(nextDynamicFlag, '连续小轮');
        } else if (approvalReasons[ar].indexOf('连续2轮延至下轮') !== -1) {
          nextDynamicFlag = rbmWebAppendTag_(nextDynamicFlag, '连续跳过');
        } else if (approvalReasons[ar].indexOf('延期') !== -1) {
          nextDynamicFlag = rbmWebAppendTag_(nextDynamicFlag, '超30天延期');
        }
      }
      var reqLog = '[待审批申请 ' + nowStr + ' ' + actorLabel + '] ' + approvalReasons.join('、') + '：' + reason;
      nextCancelNote = nextCancelNote ? (nextCancelNote + ' | ' + reqLog) : reqLog;
      statusLabel = '已提交审批（' + approvalReasons.join('、') + '），待经理批准';
    }
  } else if (isPostSync && dateChanged) {
    var rsLog = '[已排程纯改期(≤' + delayLimit + '天免审) ' + nowStr + ' ' + actorLabel + '] ' + prevTargetDate + ' → ' + targetDate + (reason ? ('：' + reason) : '');
    nextCancelNote = nextCancelNote ? (nextCancelNote + ' | ' + rsLog) : rsLog;
    statusLabel = '已排程纯改期（≤' + delayLimit + '天免审），将自动更新 PmPlan 并留痕';
  } else {
    if (reason) {
      var noteLog = '[排程备注 ' + nowStr + ' ' + actorLabel + '] ' + reason;
      nextCancelNote = nextCancelNote ? (nextCancelNote + ' | ' + noteLog) : noteLog;
    }
  }

  // 决定已排程即时回改标识
  if (isPostSync && (!needsApproval || managerDirectApprove)) {
    if (dateChanged) immediatePmPlanSync = 'dateMove';
    else if (scopeChanged || durChanged) immediatePmPlanSync = 'overwrite';
  }

  for (var idxPos = 0; idxPos < roundIndices.length; idxPos++) {
    var ri = roundIndices[idxPos];
    var row = out[ri];
    var patch = patchBundle ? patchBundle.patches[idxPos] : null;
    row.adjustScale = adjustScale;
    row.effectiveDuration = effDur;
    if (patch) {
      row.execScope = patch.execScope;
      row.actualTypes = patch.actualTypes;
    }
    var rowIsSkipped = patch ? (patch.execScope === '延至下轮') : (String(row.execScope || '').trim() === '延至下轮');
    if (row.rowRole === '主机') {
      row.needAdjust = needAdjust;
      row.adjustDate = adjustDate;
      row.cumDelayDays = cumDelayDays;
      row.approvalNote = nextApprovalNote;
      row.dynamicFlag = nextDynamicFlag;
      row.cancelNote = nextCancelNote;
    } else if (!rowIsSkipped) {
      if (patch && patch.overrideDate) {
        row.needAdjust = '是';
        row.adjustDate = patch.overrideDate;
        row.cumDelayDays = row.d0 ? rbmWebDiffDays_(patch.overrideDate, row.d0) : cumDelayDays;
      } else if (!row.needAdjust || row.needAdjust === prevHostNeedAdjust || hasComponentPayload) {
        row.needAdjust = needAdjust;
        row.adjustDate = adjustDate;
        row.cumDelayDays = cumDelayDays;
      }
      row.approvalNote = nextApprovalNote;
    } else {
      row.approvalNote = nextApprovalNote;
    }

    if (immediatePmPlanSync === 'dateMove' && prevTargetDate) {
      row.syncStatus = '待改期|' + prevTargetDate + '|' + nowStr;
    } else if (immediatePmPlanSync === 'overwrite') {
      row.syncStatus = '待覆写|' + nowStr;
    }
  }

  return {
    ok: true,
    rows: out,
    roundId: roundId,
    targetDate: targetDate,
    prevTargetDate: prevTargetDate,
    effectiveDuration: effDur,
    cumDelayDays: cumDelayDays,
    needsApproval: needsApproval && !managerDirectApprove,
    immediatePmPlanSync: immediatePmPlanSync,
    approvalReasons: approvalReasons,
    message: statusLabel
  };
}

function rbmWebApplyManagerDecision_(ledgerRows, payload, user, nowStr) {
  if (!user || !user.canApprove) {
    return { ok: false, error: '仅限「经理」角色执行审批操作' };
  }
  var roundId = String((payload && payload.roundId) || '').trim();
  var decision = String((payload && payload.decision) || '').trim();
  var comment = String((payload && payload.comment) || '').trim();
  if (!roundId) return { ok: false, error: '缺少轮次ID' };
  if (decision !== 'approve' && decision !== 'reject') {
    return { ok: false, error: '请选择审批结论（批准 / 驳回）' };
  }
  if (decision === 'reject' && !comment) {
    return { ok: false, error: '驳回时必须填写审批意见' };
  }

  var out = (ledgerRows || []).map(function (r) { return Object.assign({}, r); });
  var roundIndices = [];
  var hostIdx = -1;
  for (var i = 0; i < out.length; i++) {
    if (out[i].roundId === roundId) {
      roundIndices.push(i);
      if (out[i].rowRole === '主机') hostIdx = i;
    }
  }
  if (hostIdx === -1) return { ok: false, error: '未找到轮次ID对应的主机记录：' + roundId };
  if (out[hostIdx].status === '已完工' || out[hostIdx].status === '已取消') {
    return { ok: false, error: '该轮次当前状态为「' + out[hostIdx].status + '」，无法审批' };
  }

  var actorLabel = (user.sapId ? (user.sapId + '/') : '') + user.name;
  var hostRow = out[hostIdx];
  var staged = rbmWebExtractPendingChange_(hostRow.cancelNote || '');
  var cleanNote = rbmWebStripPendingChange_(hostRow.cancelNote || '');
  var msg = '';
  var immediatePmPlanSync = '';

  if (staged && hostRow.status === '已排程') {
    if (decision === 'approve') {
      var approvalTextSt = nowStr + ' 批准变更 by ' + actorLabel + ': ' + (comment || '同意按提报变更执行');
      var dateMoved = staged.prevDate && staged.nextTargetDate && staged.prevDate !== staged.nextTargetDate;
      immediatePmPlanSync = dateMoved ? 'dateMove' : 'overwrite';
      var nextSyncVal = dateMoved ? ('待改期|' + staged.prevDate + '|' + nowStr) : ('待覆写|' + nowStr);
      var patchByKey = {};
      if (Array.isArray(staged.nextRowsPatch)) {
        staged.nextRowsPatch.forEach(function (pt) {
          if (pt) {
            patchByKey[String(pt.rowRole || '') + '|' + String(pt.assetNo || '') + '|' + String(pt.auxObjNo || '')] = pt;
          }
        });
      }
      for (var sa = 0; sa < roundIndices.length; sa++) {
        var rRow = out[roundIndices[sa]];
        var rKey = String(rRow.rowRole || '') + '|' + String(rRow.assetNo || '') + '|' + String(rRow.auxObjNo || '');
        var rPatch = patchByKey[rKey] || (Array.isArray(staged.nextRowsPatch) ? staged.nextRowsPatch[sa] : null);
        rRow.adjustScale = staged.nextAdjustScale || '';
        rRow.effectiveDuration = staged.nextEffectiveDuration || rRow.duration;
        if (rPatch) {
          rRow.execScope = rPatch.execScope || '';
          rRow.actualTypes = rPatch.actualTypes || '';
        }
        var skippedPatch = rPatch && rPatch.execScope === '延至下轮';
        if (rRow.rowRole === '主机') {
          rRow.needAdjust = staged.nextNeedAdjust;
          rRow.adjustDate = staged.nextAdjustDate || '';
          rRow.cumDelayDays = staged.nextCumDelayDays;
          rRow.approvalNote = approvalTextSt;
          rRow.dynamicFlag = rbmWebRemoveTags_(rRow.dynamicFlag, [RBM_WEB_PENDING_APPROVAL_TAG, '超30天延期', '连续小轮', '连续跳过']);
          rRow.cancelNote = [cleanNote, '[' + nowStr + ' 批准变更 by ' + actorLabel + '] ' + (comment || '同意变更')].filter(Boolean).join(' | ');
        } else if (!skippedPatch) {
          if (rPatch && rPatch.overrideDate) {
            rRow.needAdjust = '是';
            rRow.adjustDate = rPatch.overrideDate;
            rRow.cumDelayDays = rRow.d0 ? rbmWebDiffDays_(rPatch.overrideDate, rRow.d0) : staged.nextCumDelayDays;
          } else {
            rRow.needAdjust = staged.nextNeedAdjust;
            rRow.adjustDate = staged.nextAdjustDate || '';
            rRow.cumDelayDays = staged.nextCumDelayDays;
          }
          rRow.approvalNote = approvalTextSt;
        } else {
          rRow.approvalNote = approvalTextSt;
        }
        rRow.syncStatus = nextSyncVal;
      }
      msg = '已批准已排程变更，将回改 PmPlan 对应行';
    } else {
      var rejectStLog = '[' + nowStr + ' 驳回变更 by ' + actorLabel + '] ' + comment;
      hostRow.dynamicFlag = rbmWebRemoveTags_(hostRow.dynamicFlag, [RBM_WEB_PENDING_APPROVAL_TAG]);
      hostRow.cancelNote = [cleanNote, rejectStLog].filter(Boolean).join(' | ');
      msg = '已驳回变更申请，原已排程记录与 PmPlan 保持不变';
    }
    return { ok: true, rows: out, roundId: roundId, decision: decision, immediatePmPlanSync: immediatePmPlanSync, message: msg };
  }

  if (decision === 'approve') {
    var approvalText = nowStr + ' 批准 by ' + actorLabel + ': ' + (comment || '同意按提报方案执行');
    for (var a = 0; a < roundIndices.length; a++) {
      var ra = out[roundIndices[a]];
      ra.approvalNote = approvalText;
      if (ra.rowRole === '主机') {
        ra.dynamicFlag = rbmWebRemoveTags_(ra.dynamicFlag, [RBM_WEB_PENDING_APPROVAL_TAG]);
      }
    }
    msg = '已批准，等待 15:00 自动同步（或正式模式手动同步）至 PmPlan';
  } else {
    var rejectLog = '[' + nowStr + ' 驳回 by ' + actorLabel + '] ' + comment;
    for (var b = 0; b < roundIndices.length; b++) {
      var rb = out[roundIndices[b]];
      rb.needAdjust = '';
      rb.adjustDate = '';
      rb.cumDelayDays = '';
      rb.approvalNote = '';
      if (rb.rowRole === '主机') {
        rb.dynamicFlag = rbmWebRemoveTags_(rb.dynamicFlag, [RBM_WEB_PENDING_APPROVAL_TAG]);
        rb.cancelNote = rb.cancelNote ? (rb.cancelNote + ' | ' + rejectLog) : rejectLog;
      }
    }
    msg = '已驳回，已清空原确认日期并退回「待确认排程」';
  }

  return { ok: true, rows: out, roundId: roundId, decision: decision, immediatePmPlanSync: immediatePmPlanSync, message: msg };
}

function rbmWebApplyCancelRound_(ledgerRows, payload, user, nowStr) {
  if (!user || !user.canCancel) {
    return { ok: false, error: '当前角色（' + ((user && user.role) || '无') + '）无权取消保养轮次' };
  }
  var roundId = String((payload && payload.roundId) || '').trim();
  var reason = String((payload && payload.reason) || '').trim();
  if (!roundId) return { ok: false, error: '缺少轮次ID' };
  if (!reason) return { ok: false, error: '取消本轮时必须填写原因' };

  var out = (ledgerRows || []).map(function (r) { return Object.assign({}, r); });
  var roundIndices = [];
  var hostIdx = -1;
  for (var i = 0; i < out.length; i++) {
    if (out[i].roundId === roundId) {
      roundIndices.push(i);
      if (out[i].rowRole === '主机') hostIdx = i;
    }
  }
  if (hostIdx === -1) return { ok: false, error: '未找到轮次ID对应的主机记录：' + roundId };
  if (out[hostIdx].status === '已完工') {
    return { ok: false, error: '该轮次已完工，不可取消' };
  }
  if (out[hostIdx].status === '已取消') {
    return { ok: false, error: '该轮次已处于取消状态' };
  }

  var actorLabel = (user.sapId ? (user.sapId + '/') : '') + user.name;
  var cancelLog = '[' + nowStr + ' 取消 by ' + actorLabel + '] ' + reason;

  // 严格保留原始应保养日 D0 与运行小时，不重置计时
  for (var k = 0; k < roundIndices.length; k++) {
    var rk = out[roundIndices[k]];
    rk.status = '已取消';
    rk.dynamicFlag = rbmWebRemoveTags_(rk.dynamicFlag, [RBM_WEB_PENDING_APPROVAL_TAG]);
    if (rk.rowRole === '主机') {
      rk.cancelNote = rk.cancelNote ? (rk.cancelNote + ' | ' + cancelLog) : cancelLog;
    }
  }

  return {
    ok: true,
    rows: out,
    roundId: roundId,
    preservedD0: out[hostIdx].d0,
    message: '已取消本轮（已保留 D0：' + (out[hostIdx].d0 || '-') + '，下次计算将重新评估）'
  };
}

function rbmWebApplyActivateMachine_(deviceValues, payload, user, nowStr) {
  if (!user || !user.canActivate) {
    return { ok: false, error: '当前角色（' + ((user && user.role) || '无') + '）无权执行新机投产启用' };
  }
  var configKey = String((payload && payload.configKey) || '').trim();
  var baseDateShift = String((payload && payload.baseDateShift) || '').trim();
  var note = String((payload && payload.note) || '').trim();
  if (!configKey) return { ok: false, error: '缺少配置键' };
  if (!/^\d{4}-\d{2}-\d{2}_[123]$/.test(baseDateShift)) {
    return { ok: false, error: '计时基准日期班次格式无效，须为 YYYY-MM-DD_1 / _2 / _3' };
  }
  if (!deviceValues || deviceValues.length <= 1) {
    return { ok: false, error: '设备对象配置表为空' };
  }

  var h = rbmWebHeaderMap_(deviceValues[0]);
  var ckIdx = h['配置键'];
  var stIdx = h['设备状态'];
  var baseIdx = h['计时基准日期班次'] !== undefined ? h['计时基准日期班次'] : h['初始化基准日期班次'];
  var noteIdx = h['备注'];
  if (ckIdx === undefined || stIdx === undefined || baseIdx === undefined) {
    return { ok: false, error: '设备对象配置表缺少必要列（配置键/设备状态/计时基准日期班次）' };
  }

  var targetRowIdx = -1;
  for (var i = 1; i < deviceValues.length; i++) {
    if (String(deviceValues[i][ckIdx] || '').trim() === configKey) {
      targetRowIdx = i;
      break;
    }
  }
  if (targetRowIdx === -1) {
    return { ok: false, error: '未找到配置键：' + configKey };
  }

  var curStatus = String(deviceValues[targetRowIdx][stIdx] || '').trim();
  if (curStatus !== '未投产') {
    return { ok: false, error: '仅限「未投产」设备执行投产启用（当前状态：' + curStatus + '）' };
  }

  var actorLabel = (user.sapId ? (user.sapId + '/') : '') + user.name;
  var prevNote = noteIdx !== undefined ? String(deviceValues[targetRowIdx][noteIdx] || '').trim() : '';
  var actLog = '[' + nowStr + ' 投产启用 by ' + actorLabel + '] 起点=' + baseDateShift + (note ? (' ' + note) : '');
  var nextNote = prevNote ? (prevNote + '；' + actLog) : actLog;

  return {
    ok: true,
    sheetRow: targetRowIdx + 1,
    statusCol: stIdx + 1,
    baseCol: baseIdx + 1,
    noteCol: noteIdx !== undefined ? noteIdx + 1 : 0,
    nextStatus: '在用',
    baseDateShift: baseDateShift,
    nextNote: nextNote,
    message: '已将 ' + configKey + ' 启用为「在用」，计时基准日期班次=' + baseDateShift
  };
}

// ==================== 手动同步 PmPlan 计划构建（与 04_MasterPlanWriter.js 保持一致） ====================

function rbmWebBuildPendingPmPlanRows_(ledgerRows, cfg, configsMap) {
  var delayLimit = Number((cfg && cfg.DELAY_APPROVAL_DAYS) || 30);
  var blockedRounds = {};
  var blockedList = [];
  var completedByConfig = {};
  var hostExecDurByRound = {};
  var hostConfirmByRound = {};

  var hostExecDurByRound = {};
  var hostConfirmByRound = {};
  var rowsByRound = {};

  for (var c = 0; c < ledgerRows.length; c++) {
    var cr = ledgerRows[c];
    if (!rowsByRound[cr.roundId]) rowsByRound[cr.roundId] = [];
    rowsByRound[cr.roundId].push(cr);
    if (cr.rowRole === '主机' && cr.status === '已完工') {
      if (!completedByConfig[cr.configKey]) completedByConfig[cr.configKey] = [];
      completedByConfig[cr.configKey].push(cr);
    }
  }
  Object.keys(completedByConfig).forEach(function (ck) {
    completedByConfig[ck].sort(function (a, b) { return Number(b.roundNo) - Number(a.roundNo); });
  });

  var roundRemarkMap = {};
  Object.keys(rowsByRound).forEach(function (rid) {
    var rList = rowsByRound[rid];
    var execItems = [];
    var skipItems = [];
    for (var ri = 0; ri < rList.length; ri++) {
      var rr = rList[ri];
      var sc = String(rr.execScope || '').trim();
      var orig = rbmWebSanitizeHostTypes_(rr.rowRole, rr.type1, rr.type2, rr.autoType);
      var eff = rbmWebGetEffectiveTypes_(rr);
      var objLabel = rr.rowRole === '模具' ? rr.assetNo : (rr.auxObjNo || rr.assetNo);
      if (sc === '延至下轮') skipItems.push(objLabel);
      else {
        var effToks = eff.filter(function (x) { return x && x.toUpperCase() !== 'NA'; });
        execItems.push(effToks.length ? (objLabel + '(' + effToks.join('/') + ')') : objLabel);
        if (sc === '仅做自动化' || sc === '仅做本体') {
          var skToks = orig.filter(function (x) { return x && x.toUpperCase() !== 'NA' && effToks.indexOf(x) === -1; });
          if (skToks.length) skipItems.push(objLabel + '(' + skToks.join('/') + ')');
        }
      }
    }
    roundRemarkMap[rid] = rbmWebBuildPmRemark_(execItems, skipItems);
  });

  for (var i = 0; i < ledgerRows.length; i++) {
    var hr = ledgerRows[i];
    if (hr.rowRole !== '主机') continue;
    var conf = (configsMap && configsMap[hr.configKey]) || null;
    var effConf = conf || rbmWebInferFallbackScaleConfig_(hr);
    var effRes = rbmWebResolveEffectiveDur_(effConf, hr.duration, hr.adjustScale);
    var manualDur = (hr.effectiveDuration !== '' && hr.effectiveDuration !== undefined && Number(hr.effectiveDuration) > 0)
      ? Number(hr.effectiveDuration) : 0;
    var execDur = manualDur > 0 ? manualDur : effRes.duration;
    hostExecDurByRound[hr.roundId] = execDur;
    hostConfirmByRound[hr.roundId] = {
      needAdjust: String(hr.needAdjust || '').trim(),
      adjustDate: hr.adjustDate || '',
      planDate: hr.planDate || ''
    };

    var syncStr = String(hr.syncStatus || '').trim();
    var isResync = syncStr.indexOf('待覆写|') === 0 || syncStr.indexOf('待改期|') === 0;
    if ((syncStr && !isResync) || hr.status === '已取消' || hr.status === '已完工') continue;

    var priorSkips = rbmWebComputePriorSkipCounts_(ledgerRows, hr.configKey, Number(hr.roundNo || 0));
    var consecSkipHits = [];
    (rowsByRound[hr.roundId] || []).forEach(function (rr) {
      var sm = rbmWebGetRowComponentSkipMap_(rr);
      Object.keys(sm).forEach(function (k) {
        if (sm[k] && (priorSkips[k] || 0) >= 1) consecSkipHits.push(k);
      });
    });
    if (consecSkipHits.length > 0 && !String(hr.approvalNote || '').trim()) {
      blockedRounds[hr.roundId] = true;
      blockedList.push({ roundId: hr.roundId, machine: hr.assetNo, reason: '连续2轮延至下轮未审批(' + consecSkipHits.join(',') + ')' });
      continue;
    }

    var hostForCheck = Object.assign({}, hr, { effectiveDuration: execDur });
    if (String(hr.adjustScale || '').trim() === '改小轮' &&
        rbmWebNeedsMinorRepeatApproval_(effConf, hostForCheck, completedByConfig[hr.configKey] || []) &&
        !String(hr.approvalNote || '').trim()) {
      blockedRounds[hr.roundId] = true;
      blockedList.push({ roundId: hr.roundId, machine: hr.assetNo, reason: '连续小轮未审批' });
      continue;
    }

    var targetDate = hr.needAdjust === '否' ? hr.planDate : (hr.needAdjust === '是' ? hr.adjustDate : '');
    if (!targetDate) continue;
    if (hr.d0) {
      var delay = rbmWebDiffDays_(targetDate, hr.d0);
      if (delay !== null && delay > delayLimit && !String(hr.approvalNote || '').trim()) {
        blockedRounds[hr.roundId] = true;
        blockedList.push({ roundId: hr.roundId, machine: hr.assetNo, delayDays: delay, reason: '超' + delayLimit + '天延期未审批' });
      }
    }
  }

  var toInsert = [];
  var toMarkNoPlan = [];
  var toCancelDates = [];
  var cancelSeen = {};
  for (var j = 0; j < ledgerRows.length; j++) {
    var r = ledgerRows[j];
    var rSync = String(r.syncStatus || '').trim();
    var rIsOverwrite = rSync.indexOf('待覆写|') === 0;
    var rIsDateMove = rSync.indexOf('待改期|') === 0;
    if ((rSync && !rIsOverwrite && !rIsDateMove) || r.status === '已取消' || r.status === '已完工') continue;
    if (blockedRounds[r.roundId]) continue;

    if (rIsDateMove) {
      var oldDate = rbmWebParseYmd_(rSync.split('|')[1] || '');
      if (oldDate) {
        var cKey = oldDate + '_' + r.assetNo;
        if (!cancelSeen[cKey]) {
          cancelSeen[cKey] = true;
          toCancelDates.push({ pmDate: oldDate, assetNo: r.assetNo, roundId: r.roundId, workshop: rbmWebGetWorkshop_(r.roundId) });
        }
      }
    }

    if (String(r.execScope || '').trim() === '延至下轮') {
      toMarkNoPlan.push({ rowIndex: j, roundId: r.roundId, execScope: r.execScope });
      continue;
    }

    var effNeedAdjust = String(r.needAdjust || '').trim();
    var effAdjustDate = r.adjustDate || '';
    var effPlanDate = r.planDate || '';
    if (r.rowRole !== '主机' && !effNeedAdjust && hostConfirmByRound[r.roundId]) {
      var hc = hostConfirmByRound[r.roundId];
      effNeedAdjust = hc.needAdjust;
      effAdjustDate = hc.adjustDate;
      effPlanDate = hc.planDate || effPlanDate;
    }
    var pmDate = effNeedAdjust === '否' ? effPlanDate : (effNeedAdjust === '是' ? effAdjustDate : '');
    if (!pmDate) continue;

    var effTypes = rbmWebGetEffectiveTypes_(r);
    var isAllNa = effTypes[0] === 'NA' && effTypes[1] === 'NA' && effTypes[2] === 'NA';
    if (isAllNa) {
      toMarkNoPlan.push({ rowIndex: j, roundId: r.roundId, execScope: r.execScope });
      continue;
    }
    var rowDur = hostExecDurByRound[r.roundId] || r.effectiveDuration || r.duration;
    if (!rowDur) continue;
    var workshop = rbmWebGetWorkshop_(r.roundId);
    if (!workshop) continue;

    var pmTypeLabel = rbmWebBuildPmTypeLabel_(r.level, r.strategyType, effTypes, r.rowRole);
    var pmRemark = roundRemarkMap[r.roundId] || '';

    var row21 = [
      rbmWebCalcWeekNum_(pmDate),
      workshop,
      'INJ',
      pmDate,
      '08:00:00',
      r.assetNo,
      rowDur,
      pmTypeLabel,
      '=if(row()=1,"机型",IF(indirect("F"&row())="","",IFERROR(vlookup(indirect("F"&row()),\'初始设置\'!N:O,2,0),IF(LEFT(indirect("F"&row()),1)="M","Mod",""))))',
      '=if(row()=1,"类别",if(OR(indirect("R"&row())<>"",indirect("S"&row())<>""),Join("/",unique(TRANSPOSE({IF(indirect("F"&row())="","",split(VLOOKUP(indirect("I"&row()),\'初始设置\'!X:Y,2,0),"/")),filter(indirect("R"&row()&":S"&row()),indirect("R"&row()&":S"&row())<>"")}))),IF(indirect("F"&row())="","",if(indirect("H"&row())="模内机械手月保养","PM",VLOOKUP(indirect("I"&row()),\'初始设置\'!X:Y,2,0)))))',
      effTypes[0],
      effTypes[1],
      effTypes[2],
      pmRemark,
      '', '', '', '', '', '',
      r.auxObjNo
    ];
    toInsert.push({
      rowIndex: j,
      roundId: r.roundId,
      workshop: workshop,
      pmDate: pmDate,
      assetNo: r.assetNo,
      row21: row21,
      overwrite: rIsOverwrite || rIsDateMove,
      level: r.level,
      strategyType: r.strategyType,
      rowRole: r.rowRole
    });
  }
  return { toInsert: toInsert, toMarkNoPlan: toMarkNoPlan, toCancelDates: toCancelDates, blockedList: blockedList };
}

function rbmWebPlanMasterUpdates_(existingRows, pendingInsertRows, cancelTargets) {
  var existingMap = {};
  for (var i = 1; i < existingRows.length; i++) {
    var statusStr = String(existingRows[i][14] || '').trim();
    if (statusStr.indexOf('取消') !== -1) continue;
    var d = rbmWebParseYmd_(existingRows[i][3]);
    var aem = String(existingRows[i][5] || '').trim();
    if (d && aem) existingMap[d + '_' + aem] = i + 1;
  }

  var cancellations = [];
  for (var ct = 0; ct < (cancelTargets || []).length; ct++) {
    var cItem = cancelTargets[ct];
    var cKey = rbmWebParseYmd_(cItem.pmDate) + '_' + String(cItem.assetNo || '').trim();
    if (existingMap[cKey]) {
      cancellations.push(existingMap[cKey]);
      delete existingMap[cKey];
    }
  }

  var updates = {};
  var colUUpdates = {};
  var metaUpdates = {};
  var overwrites = {};
  var appendsMap = {};
  var appendsOrder = [];

  for (var j = 0; j < pendingInsertRows.length; j++) {
    var item = pendingInsertRows[j];
    var arr = item.row21.slice();
    var key = rbmWebParseYmd_(arr[3]) + '_' + String(arr[5] || '').trim();
    if (!key || key === '_') continue;

    if (existingMap[key]) {
      var targetRow = existingMap[key];
      if (item.overwrite) {
        if (!overwrites[targetRow]) {
          var initOw = rbmWebMergeEquipmentTypes_(['NA', 'NA', 'NA'], [arr[10], arr[11], arr[12]]);
          overwrites[targetRow] = {
            dur: arr[6],
            pmType: arr[7],
            types: initOw,
            remark: arr[13],
            colU: rbmWebMergeSelectedMachines_('', arr[20])
          };
        } else {
          var ow = overwrites[targetRow];
          ow.types = rbmWebMergeEquipmentTypes_(ow.types, [arr[10], arr[11], arr[12]]);
          ow.colU = rbmWebMergeSelectedMachines_(ow.colU, arr[20]);
          if (arr[6]) ow.dur = arr[6];
          if (arr[13]) ow.remark = arr[13];
          ow.pmType = rbmWebBuildPmTypeLabel_(item.level, item.strategyType, ow.types, item.rowRole) || arr[7];
        }
        updates[targetRow] = overwrites[targetRow].types;
        colUUpdates[targetRow] = overwrites[targetRow].colU;
      } else {
        var baseTypes = updates[targetRow] || [existingRows[targetRow - 1][10], existingRows[targetRow - 1][11], existingRows[targetRow - 1][12]];
        var mergedTypes = rbmWebMergeEquipmentTypes_(baseTypes, [arr[10], arr[11], arr[12]]);
        updates[targetRow] = mergedTypes;
        var baseU = colUUpdates[targetRow] !== undefined ? colUUpdates[targetRow] : existingRows[targetRow - 1][20];
        colUUpdates[targetRow] = rbmWebMergeSelectedMachines_(baseU, arr[20]);
        metaUpdates[targetRow] = {
          dur: arr[6] || existingRows[targetRow - 1][6],
          pmType: arr[7] || rbmWebBuildPmTypeLabel_(item.level, item.strategyType, mergedTypes, item.rowRole) || existingRows[targetRow - 1][7],
          remark: arr[13] || existingRows[targetRow - 1][13]
        };
      }
    } else if (appendsMap[key]) {
      var ex = appendsMap[key];
      var merged = rbmWebMergeEquipmentTypes_([ex[10], ex[11], ex[12]], [arr[10], arr[11], arr[12]]);
      ex[10] = merged[0]; ex[11] = merged[1]; ex[12] = merged[2];
      ex[20] = rbmWebMergeSelectedMachines_(ex[20], arr[20]);
      if (arr[13]) ex[13] = arr[13];
      ex[7] = rbmWebBuildPmTypeLabel_(item.level, item.strategyType, merged, item.rowRole) || arr[7] || ex[7];
    } else {
      var initMerged = rbmWebMergeEquipmentTypes_(['NA', 'NA', 'NA'], [arr[10], arr[11], arr[12]]);
      arr[10] = initMerged[0]; arr[11] = initMerged[1]; arr[12] = initMerged[2];
      arr[20] = rbmWebMergeSelectedMachines_('', arr[20]);
      appendsMap[key] = arr;
      appendsOrder.push(key);
    }
  }

  return {
    updates: updates,
    colUUpdates: colUUpdates,
    metaUpdates: metaUpdates,
    overwrites: overwrites,
    cancellations: cancellations,
    appends: appendsOrder.map(function (k) { return appendsMap[k]; })
  };
}

// ==================== Apps Script 内部 IO 工具 ====================

function rbmWebGetSessionEmail_() {
  try {
    return String(Session.getActiveUser().getEmail() || '').trim();
  } catch (e) {
    return '';
  }
}

function rbmWebLoadUserAccess_(edsId, edsName, processCode) {
  var ss = SpreadsheetApp.openById(RBM_WEB_USERID_SS_ID);
  var ws = ss.getSheetByName(RBM_WEB_USERID_SHEET_NAME);
  if (!ws) return rbmWebResolveUserAccess_([], edsId, edsName, rbmWebGetSessionEmail_(), processCode);
  var rows = ws.getDataRange().getDisplayValues();
  return rbmWebResolveUserAccess_(rows, edsId, edsName, rbmWebGetSessionEmail_(), processCode);
}

function rbmWebOpenProcessSs_(processCode) {
  var code = String(processCode || 'INJ').trim().toUpperCase();
  var meta = RBM_WEB_PROCESS_SHEETS[code];
  if (!meta) throw new Error('暂未配置的工序：' + code);
  return { meta: meta, ss: SpreadsheetApp.openById(meta.ssId) };
}

function rbmWebAppendLog_(ss, taskName, modeLabel, status, summary, anomalies) {
  try {
    var logWs = ss.getSheetByName(RBM_WEB_SHEETS.LOG);
    if (!logWs) return;
    logWs.appendRow([rbmWebNowStr_(), taskName, modeLabel, status, summary, anomalies || '']);
  } catch (e) {
    console.warn('RBM_WEB append log failed:', e);
  }
}

function rbmWebReadLastLog_(ss) {
  try {
    var ws = ss.getSheetByName(RBM_WEB_SHEETS.LOG);
    if (!ws || ws.getLastRow() <= 1) return null;
    var lastRow = ws.getRange(ws.getLastRow(), 1, 1, 6).getDisplayValues()[0];
    return {
      time: String(lastRow[0] || '').trim(),
      taskName: String(lastRow[1] || '').trim(),
      mode: String(lastRow[2] || '').trim(),
      status: String(lastRow[3] || '').trim(),
      summary: String(lastRow[4] || '').trim()
    };
  } catch (e) {
    return null;
  }
}

function rbmWebWriteLedgerAll_(ledgerSheet, ledgerRows) {
  if (!ledgerRows || ledgerRows.length === 0) return;
  var expectedLen = RBM_WEB_LEDGER_HEADERS.length;
  if (typeof ledgerSheet.getMaxColumns === 'function' && typeof ledgerSheet.insertColumnsAfter === 'function') {
    var maxCols = ledgerSheet.getMaxColumns();
    if (maxCols < expectedLen) {
      ledgerSheet.insertColumnsAfter(Math.max(1, maxCols), expectedLen - maxCols);
    }
  }
  if (ledgerSheet.getLastColumn() < expectedLen) {
    ledgerSheet.getRange(1, 1, 1, expectedLen).setValues([RBM_WEB_LEDGER_HEADERS]);
  }
  var out = ledgerRows.map(rbmWebLedgerObjToArray_);
  ledgerSheet.getRange(2, 1, out.length, expectedLen).setValues(out);
}

function rbmWebApplyOpsToPmPlanSheet_(targetSheet, ops) {
  for (var cc = 0; cc < (ops.cancellations || []).length; cc++) {
    targetSheet.getRange(ops.cancellations[cc], 15, 1, 1).setValue('取消');
  }
  Object.keys(ops.updates || {}).forEach(function (rowNumStr) {
    var rn = Number(rowNumStr);
    targetSheet.getRange(rn, 11, 1, 3).setValues([ops.updates[rowNumStr]]);
    if (ops.colUUpdates && ops.colUUpdates[rowNumStr]) {
      targetSheet.getRange(rn, 21, 1, 1).setValue(ops.colUUpdates[rowNumStr]);
    }
    var ow = ops.overwrites && ops.overwrites[rowNumStr];
    var mu = ops.metaUpdates && ops.metaUpdates[rowNumStr];
    if (ow) {
      targetSheet.getRange(rn, 7, 1, 2).setValues([[ow.dur, ow.pmType]]);
      targetSheet.getRange(rn, 14, 1, 1).setValue(ow.remark || '');
    } else if (mu) {
      targetSheet.getRange(rn, 7, 1, 2).setValues([[mu.dur, mu.pmType]]);
      if (mu.remark) targetSheet.getRange(rn, 14, 1, 1).setValue(mu.remark);
    }
  });
  if (ops.appends && ops.appends.length > 0) {
    targetSheet.getRange(targetSheet.getLastRow() + 1, 1, ops.appends.length, ops.appends[0].length).setValues(ops.appends);
  }
}

function rbmWebSyncOneRoundToPmPlan_(ss, cfg, ledgerRows, configsMap, roundId, nowStr) {
  if (!rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN) || !cfg.PMPLAN_SS_ID) {
    return { executed: false, reason: '影子试跑模式，仅更新台账标记' };
  }
  var plan = rbmWebBuildPendingPmPlanRows_(ledgerRows, cfg, configsMap);
  var batch = plan.toInsert.filter(function (x) { return x.roundId === roundId; });
  var cancelBatch = (plan.toCancelDates || []).filter(function (x) { return x.roundId === roundId; });
  var pmPlanSs = SpreadsheetApp.openById(cfg.PMPLAN_SS_ID);
  var shops = ['TB1', 'TB2'];
  var touched = 0;
  for (var s = 0; s < shops.length; s++) {
    var shop = shops[s];
    var sb = batch.filter(function (x) { return x.workshop === shop; });
    var cb = cancelBatch.filter(function (x) { return x.workshop === shop; });
    if (sb.length === 0 && cb.length === 0) continue;
    var targetSheet = pmPlanSs.getSheetByName(shop + ' INJ');
    if (!targetSheet) continue;
    var existing = targetSheet.getDataRange().getValues();
    var ops = rbmWebPlanMasterUpdates_(existing, sb, cb);
    rbmWebApplyOpsToPmPlanSheet_(targetSheet, ops);
    for (var b = 0; b < sb.length; b++) {
      ledgerRows[sb[b].rowIndex].syncStatus = '已插入_' + nowStr;
      touched++;
    }
  }
  plan.toMarkNoPlan.forEach(function (np) {
    if (np.roundId === roundId) {
      var tag = String(np.execScope || '').trim() === '延至下轮' ? '[本轮延至下轮]' : '[此保养不在主计划中]';
      ledgerRows[np.rowIndex].syncStatus = '已标注_' + nowStr + tag;
    }
  });
  return { executed: true, insertedCount: touched };
}

function rbmWebSendAuditMail_(cfg, subject, htmlBody) {
  try {
    var testMode = String(cfg.MAIL_TEST_MODE || 'TRUE').trim().toUpperCase() !== 'FALSE';
    var to = testMode ? (cfg.TEST_MAIL_TO || 'kelland_zhao@colpal.com') : (cfg.MAIL_PLANNER_TO || cfg.TEST_MAIL_TO || '');
    var cc = testMode ? '' : [cfg.MAIL_ENGINEER_TO, cfg.MAIL_MANAGER_TO, cfg.MAIL_MOLD_CC].filter(Boolean).join(',');
    if (!to) return;
    var finalSubj = (testMode ? '[RBM V2 影子试跑] ' : '') + subject;
    var opts = { htmlBody: htmlBody };
    if (cc) opts.cc = cc;
    MailApp.sendEmail(to, finalSubj, '请使用支持 HTML 的邮件客户端查看', opts);
  } catch (e) {
    console.warn('RBM_WEB audit mail failed:', e);
  }
}

// ==================== 对外 RPC 接口（统一返回 JSON 字符串） ====================

function checkRbmSchedulePermission(edsId, edsName) {
  try {
    var user = rbmWebLoadUserAccess_(edsId, edsName, '');
    return JSON.stringify({
      allowed: user.allowed,
      role: user.role,
      name: user.name,
      sapId: user.sapId,
      allowedProcesses: user.allowedProcesses
    });
  } catch (e) {
    return JSON.stringify({ allowed: false, error: String(e && e.message || e) });
  }
}

function getRbmScheduleDashboard(edsId, edsName, processCode) {
  try {
    var user = rbmWebLoadUserAccess_(edsId, edsName, processCode);
    if (!user.allowed) {
      return JSON.stringify({ ok: false, error: user.error || '无权访问' });
    }
    var ctx = rbmWebOpenProcessSs_(user.activeProcess);
    var ss = ctx.ss;
    var cfg = rbmWebReadConfigMap_(ss.getSheetByName(RBM_WEB_SHEETS.CONFIG).getDataRange().getDisplayValues());
    var devices = rbmWebParseDevices_(ss.getSheetByName(RBM_WEB_SHEETS.DEVICES).getDataRange().getDisplayValues());
    var statusRows = rbmWebParseStatus_(ss.getSheetByName(RBM_WEB_SHEETS.STATUS).getDataRange().getDisplayValues());
    var ledgerRows = rbmWebParseLedger_(ss.getSheetByName(RBM_WEB_SHEETS.LEDGER).getDataRange().getDisplayValues());
    var lastRun = rbmWebReadLastLog_(ss);

    var pmPlanEvents = [];
    var calendarWarning = '';
    if (cfg.PMPLAN_SS_ID) {
      try {
        var todayYmd = rbmWebTodayYmd_();
        var winStart = rbmWebAddDaysYmd_(todayYmd, -35);
        var winEnd = rbmWebAddDaysYmd_(todayYmd, 180);
        var pmPlanSs = SpreadsheetApp.openById(cfg.PMPLAN_SS_ID);
        var shopTabs = ['TB1', 'TB2'];
        for (var stIdx = 0; stIdx < shopTabs.length; stIdx++) {
          var shop = shopTabs[stIdx];
          var pmSheet = pmPlanSs.getSheetByName(shop + ' INJ');
          if (!pmSheet) continue;
          var pmVals = pmSheet.getDataRange().getDisplayValues();
          pmPlanEvents = pmPlanEvents.concat(rbmWebParsePmPlanEvents_(pmVals, shop, winStart, winEnd));
        }
      } catch (pmErr) {
        calendarWarning = 'PmPlan 排程读取失败，日历暂仅显示 V2 台账数据：' + String(pmErr && pmErr.message || pmErr);
      }
    }

    var eamDoneMap = {};
    var activeMasterBundle = rbmWebLoadActiveMasterBundle_(cfg);
    var moldInfoMap = activeMasterBundle.moldInfoMap;
    var machineMasterMap = activeMasterBundle.machineMasterMap;
    var todayYmd = rbmWebTodayYmd_();
    var moldTypeOptions = (typeof getMM_DeviceTypeOptions_ === 'function' && typeof buildMM_MoldTypeOptions_ === 'function')
      ? buildMM_MoldTypeOptions_(getMM_DeviceTypeOptions_())
      : RBM_WEB_MOLD_TYPE_HINTS.slice();
    if (cfg.WORKORDER_SS_ID) {
      try {
        var eqMap = {};
        if (cfg.ACTIVE_MACHINE_SS_ID) {
          var eqWs = SpreadsheetApp.openById(cfg.ACTIVE_MACHINE_SS_ID).getSheetByName('Equipment_Number_EAM');
          if (eqWs) {
            var eqVals = eqWs.getDataRange().getDisplayValues();
            var eqH = rbmWebHeaderMap_(eqVals[0] || []);
            var eqIdx = eqH['设备'];
            var tagIdx = -1;
            for (var ec = 0; ec < (eqVals[0] || []).length; ec++) {
              if (String(eqVals[0][ec] || '').indexOf('机台号') !== -1) { tagIdx = ec; break; }
            }
            if (eqIdx !== undefined && tagIdx !== -1) {
              for (var er = 1; er < eqVals.length; er++) {
                var eNo = String(eqVals[er][eqIdx] || '').trim();
                var eTag = String(eqVals[er][tagIdx] || '').trim();
                if (eNo && eTag) eqMap[eNo] = eTag;
              }
            }
          }
        }
        var woWs = SpreadsheetApp.openById(cfg.WORKORDER_SS_ID).getSheetByName('Total_Workorder');
        if (woWs) {
          var woVals = woWs.getDataRange().getDisplayValues();
          eamDoneMap = rbmWebBuildLatestEamDoneMap_(woVals.slice(1), rbmWebHeaderMap_(woVals[0] || []), eqMap, todayYmd);
        }
      } catch (eamErr) {
        console.warn('RBM_WEB 读取 Total_Workorder 失败，跳过 EAM 上次完工提示:', eamErr);
      }
    }

    var model = rbmWebBuildDashboardModel_({
      devices: devices,
      statusRows: statusRows,
      ledgerRows: ledgerRows,
      cfg: cfg,
      lastRun: lastRun,
      pmPlanEvents: pmPlanEvents,
      calendarWarning: calendarWarning,
      eamDoneMap: eamDoneMap,
      moldInfoMap: moldInfoMap,
      machineMasterMap: machineMasterMap,
      moldTypeOptions: moldTypeOptions,
      todayYmd: todayYmd
    });
    model.ok = true;
    model.user = user;
    model.process = ctx.meta;
    model.serverTime = rbmWebNowStr_();
    return JSON.stringify(model);
  } catch (e) {
    return JSON.stringify({ ok: false, error: '读取 RBM 数据失败：' + String(e && e.message || e) });
  }
}

function submitRbmScheduleConfirm(edsId, edsName, payloadJson) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var payload = rbmWebParseJsonSafe_(payloadJson, {});
    var user = rbmWebLoadUserAccess_(edsId, edsName, payload.processCode || '');
    if (!user.allowed) return JSON.stringify({ ok: false, error: user.error || '无权访问' });

    var ctx = rbmWebOpenProcessSs_(user.activeProcess);
    var ss = ctx.ss;
    var cfg = rbmWebReadConfigMap_(ss.getSheetByName(RBM_WEB_SHEETS.CONFIG).getDataRange().getDisplayValues());
    var devices = rbmWebParseDevices_(ss.getSheetByName(RBM_WEB_SHEETS.DEVICES).getDataRange().getDisplayValues());
    var configsMap = {};
    for (var d = 0; d < devices.length; d++) configsMap[devices[d].configKey] = devices[d];

    var ledgerSheet = ss.getSheetByName(RBM_WEB_SHEETS.LEDGER);
    var ledgerRows = rbmWebParseLedger_(ledgerSheet.getDataRange().getDisplayValues());
    var activeMasterBundle = rbmWebLoadActiveMasterBundle_(cfg);
    var nowStr = rbmWebNowStr_();
    var res = rbmWebApplyConfirmToLedger_(ledgerRows, configsMap, payload, user, cfg, nowStr, activeMasterBundle.moldInfoMap, activeMasterBundle.machineMasterMap);
    if (!res.ok) return JSON.stringify(res);

    var extraMsg = '';
    if (res.immediatePmPlanSync) {
      var syncRes = rbmWebSyncOneRoundToPmPlan_(ss, cfg, res.rows, configsMap, res.roundId, nowStr);
      if (syncRes.executed) extraMsg = '（已即时回改 PmPlan）';
      else extraMsg = '（影子模式：待正式开启后同步）';
      if (res.immediatePmPlanSync === 'dateMove' && !res.needsApproval) {
        rbmWebSendAuditMail_(
          cfg,
          'RBM 已排程纯改期留痕：' + res.roundId,
          '<p style="font-size:13px;">操作人：' + user.name + '<br>轮次：' + res.roundId + '<br>日期调整：' + (res.prevTargetDate || '-') + ' → <strong>' + res.targetDate + '</strong>（≤30天免审）<br>说明：' + String(payload.reason || '无') + '</p>'
        );
      }
    }

    rbmWebWriteLedgerAll_(ledgerSheet, res.rows);
    var modeLabel = rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN) ? '正式' : '影子试跑';
    rbmWebAppendLog_(
      ss,
      'EDS排程确认',
      modeLabel,
      res.needsApproval ? 'WARN' : 'OK',
      res.roundId + ' -> ' + res.targetDate + ' (' + res.effectiveDuration + 'h) by ' + user.name + extraMsg,
      res.needsApproval ? ('待经理审批: ' + res.approvalReasons.join('、')) : ''
    );
    return JSON.stringify({
      ok: true,
      roundId: res.roundId,
      targetDate: res.targetDate,
      effectiveDuration: res.effectiveDuration,
      needsApproval: res.needsApproval,
      message: res.message + extraMsg
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '提交排程确认失败：' + String(e && e.message || e) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function submitRbmManagerDecision(edsId, edsName, payloadJson) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var payload = rbmWebParseJsonSafe_(payloadJson, {});
    var user = rbmWebLoadUserAccess_(edsId, edsName, payload.processCode || '');
    if (!user.allowed) return JSON.stringify({ ok: false, error: user.error || '无权访问' });

    var ctx = rbmWebOpenProcessSs_(user.activeProcess);
    var ss = ctx.ss;
    var cfg = rbmWebReadConfigMap_(ss.getSheetByName(RBM_WEB_SHEETS.CONFIG).getDataRange().getDisplayValues());
    var ledgerSheet = ss.getSheetByName(RBM_WEB_SHEETS.LEDGER);
    var ledgerRows = rbmWebParseLedger_(ledgerSheet.getDataRange().getDisplayValues());
    var nowStr = rbmWebNowStr_();
    var res = rbmWebApplyManagerDecision_(ledgerRows, payload, user, nowStr);
    if (!res.ok) return JSON.stringify(res);

    var apExtra = '';
    if (res.immediatePmPlanSync) {
      var devicesAp = rbmWebParseDevices_(ss.getSheetByName(RBM_WEB_SHEETS.DEVICES).getDataRange().getDisplayValues());
      var cfgMapAp = {};
      for (var da = 0; da < devicesAp.length; da++) cfgMapAp[devicesAp[da].configKey] = devicesAp[da];
      var syncAp = rbmWebSyncOneRoundToPmPlan_(ss, cfg, res.rows, cfgMapAp, res.roundId, nowStr);
      apExtra = syncAp.executed ? '（已回改 PmPlan）' : '（影子模式：待正式开启后同步）';
    }

    rbmWebWriteLedgerAll_(ledgerSheet, res.rows);
    var modeLabel = rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN) ? '正式' : '影子试跑';
    rbmWebAppendLog_(
      ss,
      'EDS经理审批',
      modeLabel,
      'OK',
      res.roundId + ' [' + (res.decision === 'approve' ? '批准' : '驳回') + '] by ' + user.name + apExtra,
      String(payload.comment || '').trim()
    );
    return JSON.stringify({ ok: true, roundId: res.roundId, decision: res.decision, message: res.message + apExtra });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '提交审批结果失败：' + String(e && e.message || e) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function cancelRbmRound(edsId, edsName, payloadJson) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var payload = rbmWebParseJsonSafe_(payloadJson, {});
    var user = rbmWebLoadUserAccess_(edsId, edsName, payload.processCode || '');
    if (!user.allowed) return JSON.stringify({ ok: false, error: user.error || '无权访问' });

    var ctx = rbmWebOpenProcessSs_(user.activeProcess);
    var ss = ctx.ss;
    var cfg = rbmWebReadConfigMap_(ss.getSheetByName(RBM_WEB_SHEETS.CONFIG).getDataRange().getDisplayValues());
    var ledgerSheet = ss.getSheetByName(RBM_WEB_SHEETS.LEDGER);
    var ledgerRows = rbmWebParseLedger_(ledgerSheet.getDataRange().getDisplayValues());
    var nowStr = rbmWebNowStr_();
    var res = rbmWebApplyCancelRound_(ledgerRows, payload, user, nowStr);
    if (!res.ok) return JSON.stringify(res);

    rbmWebWriteLedgerAll_(ledgerSheet, res.rows);
    var modeLabel = rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN) ? '正式' : '影子试跑';
    rbmWebAppendLog_(
      ss,
      'EDS取消轮次',
      modeLabel,
      'WARN',
      res.roundId + ' 已取消(保留D0=' + (res.preservedD0 || '-') + ') by ' + user.name,
      String(payload.reason || '').trim()
    );
    return JSON.stringify({ ok: true, roundId: res.roundId, message: res.message });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '取消本轮失败：' + String(e && e.message || e) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function activateRbmMachine(edsId, edsName, payloadJson) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var payload = rbmWebParseJsonSafe_(payloadJson, {});
    var user = rbmWebLoadUserAccess_(edsId, edsName, payload.processCode || '');
    if (!user.allowed) return JSON.stringify({ ok: false, error: user.error || '无权访问' });

    var ctx = rbmWebOpenProcessSs_(user.activeProcess);
    var ss = ctx.ss;
    var cfg = rbmWebReadConfigMap_(ss.getSheetByName(RBM_WEB_SHEETS.CONFIG).getDataRange().getDisplayValues());
    var devSheet = ss.getSheetByName(RBM_WEB_SHEETS.DEVICES);
    var devValues = devSheet.getDataRange().getDisplayValues();
    var nowStr = rbmWebNowStr_();
    var res = rbmWebApplyActivateMachine_(devValues, payload, user, nowStr);
    if (!res.ok) return JSON.stringify(res);

    devSheet.getRange(res.sheetRow, res.statusCol).setValue(res.nextStatus);
    devSheet.getRange(res.sheetRow, res.baseCol).setValue(res.baseDateShift);
    if (res.noteCol > 0) {
      devSheet.getRange(res.sheetRow, res.noteCol).setValue(res.nextNote);
    }

    var modeLabel = rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN) ? '正式' : '影子试跑';
    rbmWebAppendLog_(
      ss,
      'EDS新机投产启用',
      modeLabel,
      'OK',
      payload.configKey + ' 未投产 -> 在用 (计时基准=' + res.baseDateShift + ') by ' + user.name,
      String(payload.note || '').trim()
    );
    return JSON.stringify({ ok: true, configKey: payload.configKey, message: res.message });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '投产启用失败：' + String(e && e.message || e) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function triggerRbmManualPmPlanSync(edsId, edsName, processCode) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var user = rbmWebLoadUserAccess_(edsId, edsName, processCode);
    if (!user.allowed) return JSON.stringify({ ok: false, error: user.error || '无权访问' });
    if (!user.canSync) {
      return JSON.stringify({ ok: false, error: '当前角色（' + user.role + '）无权执行手动同步' });
    }

    var ctx = rbmWebOpenProcessSs_(user.activeProcess);
    var ss = ctx.ss;
    var cfg = rbmWebReadConfigMap_(ss.getSheetByName(RBM_WEB_SHEETS.CONFIG).getDataRange().getDisplayValues());
    if (!rbmWebIsTrueFlag_(cfg.WRITE_TO_PMPLAN)) {
      return JSON.stringify({
        ok: false,
        blocked: true,
        error: '当前处于影子试跑模式（WRITE_TO_PMPLAN ≠ TRUE），禁止写入 PmPlan 主计划。'
      });
    }
    if (!cfg.PMPLAN_SS_ID) {
      return JSON.stringify({ ok: false, error: '缺少 PMPLAN_SS_ID 配置' });
    }

    var ledgerSheet = ss.getSheetByName(RBM_WEB_SHEETS.LEDGER);
    var ledgerRows = rbmWebParseLedger_(ledgerSheet.getDataRange().getDisplayValues());
    var devices = rbmWebParseDevices_(ss.getSheetByName(RBM_WEB_SHEETS.DEVICES).getDataRange().getDisplayValues());
    var configsMap = {};
    for (var d = 0; d < devices.length; d++) configsMap[devices[d].configKey] = devices[d];

    var plan = rbmWebBuildPendingPmPlanRows_(ledgerRows, cfg, configsMap);
    var pmPlanSs = SpreadsheetApp.openById(cfg.PMPLAN_SS_ID);
    var shops = ['TB1', 'TB2'];
    var nowStr = rbmWebNowStr_();
    var insertedCount = 0;
    var syncedRounds = {};

    for (var s = 0; s < shops.length; s++) {
      var shop = shops[s];
      var batch = plan.toInsert.filter(function (x) { return x.workshop === shop; });
      var cancelBatch = (plan.toCancelDates || []).filter(function (x) { return x.workshop === shop; });
      if (batch.length === 0 && cancelBatch.length === 0) continue;
      var targetSheet = pmPlanSs.getSheetByName(shop + ' INJ');
      if (!targetSheet) continue;
      var existing = targetSheet.getDataRange().getValues();
      var ops = rbmWebPlanMasterUpdates_(existing, batch, cancelBatch);
      rbmWebApplyOpsToPmPlanSheet_(targetSheet, ops);

      for (var b = 0; b < batch.length; b++) {
        var idx = batch[b].rowIndex;
        ledgerRows[idx].syncStatus = '已插入_' + nowStr;
        syncedRounds[batch[b].roundId] = true;
        insertedCount++;
      }
    }

    for (var n = 0; n < plan.toMarkNoPlan.length; n++) {
      var np = plan.toMarkNoPlan[n];
      var npTag = String(np.execScope || '').trim() === '延至下轮' ? '[本轮延至下轮]' : '[此保养不在主计划中]';
      ledgerRows[np.rowIndex].syncStatus = '已标注_' + nowStr + npTag;
    }

    for (var sr = 0; sr < ledgerRows.length; sr++) {
      if (ledgerRows[sr].rowRole === '主机' && ledgerRows[sr].status === '待确认' && syncedRounds[ledgerRows[sr].roundId]) {
        ledgerRows[sr].status = '已排程';
      }
    }

    if (insertedCount > 0 || plan.toMarkNoPlan.length > 0) {
      rbmWebWriteLedgerAll_(ledgerSheet, ledgerRows);
    }

    var blockedTxt = plan.blockedList.map(function (b) {
      return b.roundId + '(' + b.reason + ')';
    }).join(' | ');
    rbmWebAppendLog_(
      ss,
      'EDS手动同步主计划',
      '正式',
      plan.blockedList.length > 0 ? 'WARN' : 'OK',
      '已写入 ' + insertedCount + ' 行；标不入主计划 ' + plan.toMarkNoPlan.length + ' 行；拦截 ' + plan.blockedList.length + ' 项 by ' + user.name,
      blockedTxt
    );

    return JSON.stringify({
      ok: true,
      insertedCount: insertedCount,
      markedNoPlanCount: plan.toMarkNoPlan.length,
      blockedCount: plan.blockedList.length,
      message: '同步完成：写入 ' + insertedCount + ' 行，标不入主计划 ' + plan.toMarkNoPlan.length + ' 行，待审批拦截 ' + plan.blockedList.length + ' 项'
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: '手动同步失败：' + String(e && e.message || e) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

if (typeof module !== 'undefined') {
  module.exports = {
    RBM_WEB_PROCESS_SHEETS: RBM_WEB_PROCESS_SHEETS,
    RBM_WEB_LEDGER_HEADERS: RBM_WEB_LEDGER_HEADERS,
    rbmWebParseYmd_: rbmWebParseYmd_,
    rbmWebAddDaysYmd_: rbmWebAddDaysYmd_,
    rbmWebParseTimeMinutes_: rbmWebParseTimeMinutes_,
    rbmWebComputePmWindow_: rbmWebComputePmWindow_,
    rbmWebParsePmPlanEvents_: rbmWebParsePmPlanEvents_,
    rbmWebBuildScheduleCalendar_: rbmWebBuildScheduleCalendar_,
    rbmWebFindScheduleOverlaps_: rbmWebFindScheduleOverlaps_,
    rbmWebDiffDays_: rbmWebDiffDays_,
    rbmWebCalcWeekNum_: rbmWebCalcWeekNum_,
    rbmWebGetWorkshop_: rbmWebGetWorkshop_,
    rbmWebGetMajorMinor_: rbmWebGetMajorMinor_,
    rbmWebIsDurationMajor_: rbmWebIsDurationMajor_,
    rbmWebResolveEffectiveDur_: rbmWebResolveEffectiveDur_,
    rbmWebNeedsMinorRepeatApproval_: rbmWebNeedsMinorRepeatApproval_,
    rbmWebMergeEquipmentTypes_: rbmWebMergeEquipmentTypes_,
    rbmWebMergeSelectedMachines_: rbmWebMergeSelectedMachines_,
    rbmWebSanitizeHostTypes_: rbmWebSanitizeHostTypes_,
    rbmWebBuildPmTypeLabel_: rbmWebBuildPmTypeLabel_,
    rbmWebBuildPmRemark_: rbmWebBuildPmRemark_,
    rbmWebComputePriorSkipCounts_: rbmWebComputePriorSkipCounts_,
    rbmWebBuildLatestEamDoneMap_: rbmWebBuildLatestEamDoneMap_,
    rbmWebBuildRoundComponents_: rbmWebBuildRoundComponents_,
    rbmWebSummarizeScope_: rbmWebSummarizeScope_,
    rbmWebExtractPendingChange_: rbmWebExtractPendingChange_,
    rbmWebStripPendingChange_: rbmWebStripPendingChange_,
    rbmWebResolveUserAccess_: rbmWebResolveUserAccess_,
    rbmWebParseDevices_: rbmWebParseDevices_,
    rbmWebParseStatus_: rbmWebParseStatus_,
    rbmWebParseLedger_: rbmWebParseLedger_,
    rbmWebLedgerObjToArray_: rbmWebLedgerObjToArray_,
    rbmWebReadConfigMap_: rbmWebReadConfigMap_,
    rbmWebBuildDashboardModel_: rbmWebBuildDashboardModel_,
    rbmWebApplyConfirmToLedger_: rbmWebApplyConfirmToLedger_,
    rbmWebApplyManagerDecision_: rbmWebApplyManagerDecision_,
    rbmWebApplyCancelRound_: rbmWebApplyCancelRound_,
    rbmWebApplyActivateMachine_: rbmWebApplyActivateMachine_,
    rbmWebBuildPendingPmPlanRows_: rbmWebBuildPendingPmPlanRows_,
    rbmWebPlanMasterUpdates_: rbmWebPlanMasterUpdates_,
    rbmWebWriteLedgerAll_: rbmWebWriteLedgerAll_,
    rbmWebParseMoldInfoMap_: rbmWebParseMoldInfoMap_,
    rbmWebParseMachineMasterTypeMap_: rbmWebParseMachineMasterTypeMap_,
    rbmWebResolveMoldTypesForRound_: rbmWebResolveMoldTypesForRound_,
    rbmWebRefreshPendingMoldRows_: rbmWebRefreshPendingMoldRows_,
    rbmWebRefreshPendingMasterRows_: rbmWebRefreshPendingMoldRows_,
    rbmWebBuildRowsPatchFromComponents_: rbmWebBuildRowsPatchFromComponents_
  };
}

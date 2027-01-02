import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rbm = require('./RBM_ScheduleBackend.js');

function buildSampleUserIdRows() {
  const h1 = new Array(65).fill('');
  const h2 = new Array(65).fill('');
  h1[0] = 'SAPID328*****'; h2[0] = 'SAPID';
  h2[1] = 'NAME';
  h2[2] = 'PWD';
  h1[6] = 'OTHER1'; h2[6] = '工序';
  h2[9] = 'GMail';
  h1[14] = 'EDS'; h2[14] = '工序';
  h1[32] = 'OTHER2'; h2[32] = '工序';
  h1[49] = 'OTHER3'; h2[49] = '工序';
  h1[64] = 'RBM'; h2[64] = 'RBM提醒角色';

  const makeRow = (id, name, email, edsProc, role, otherProc = 'TF') => {
    const r = new Array(65).fill('');
    r[0] = id; r[1] = name; r[2] = 'REDACTED';
    r[6] = otherProc; r[9] = email; r[14] = edsProc;
    r[32] = otherProc; r[49] = otherProc; r[64] = role;
    return r;
  };

  return [
    h1, h2,
    makeRow('33017', '范朝锋', 'chaofeng_fan@colpal.com', 'INJ', '计划员'),
    makeRow('68680', '季勇', 'yong_ji@colpal.com', 'INJ', '工程师'),
    makeRow('69063', '赵阳', 'kelland_zhao@colpal.com', 'INJ', '经理'),
    makeRow('33677', '林飞', 'fei_lin@colpal.com', 'INJ', '模具抄送'),
    makeRow('99901', '张TF', 'tf@colpal.com', 'TF', '计划员'),
    makeRow('99902', '王ALL', 'all@colpal.com', 'ALL', '经理'),
    makeRow('99903', '李无角色', 'norole@colpal.com', 'INJ', '')
  ];
}

function buildSampleDevicesMap() {
  return {
    'H1FCS005_常规保养': {
      configKey: 'H1FCS005_常规保养',
      machine: 'H1FCS005',
      workshop: 'TB1',
      level: '常规保养',
      strategyType: 'FCS & ENG',
      status: '在用',
      remInterval: 4000,
      fullInterval: 4500,
      durConfig: '[80,32]',
      oddEvenConfig: '[2,1]'
    },
    'H1HTA951_常规保养': {
      configKey: 'H1HTA951_常规保养',
      machine: 'H1HTA951',
      workshop: 'TB1',
      level: '常规保养',
      strategyType: '6AX',
      status: '在用',
      remInterval: 4000,
      fullInterval: 4500,
      durConfig: '16',
      oddEvenConfig: ''
    }
  };
}

function makeLedgerRow(overrides) {
  return Object.assign({
    rowIndex: 0,
    sheetRow: 2,
    roundId: 'H1FCS005_常规保养_R3',
    configKey: 'H1FCS005_常规保养',
    rowRole: '主机',
    assetNo: 'H1FCS005',
    auxObjNo: 'H1FCS005',
    roundNo: 3,
    level: '常规保养',
    strategyType: 'FCS & ENG',
    duration: 32,
    adjustScale: '',
    effectiveDuration: 32,
    type1: 'FCS',
    type2: 'NA',
    autoType: '6AX',
    triggerDate: '2026-11-01',
    triggerReason: '运行小时>=4000',
    d0: '2026-11-15',
    planDate: '2026-11-22',
    needAdjust: '',
    adjustDate: '',
    cumDelayDays: '',
    approvalNote: '',
    status: '待确认',
    isOverdue: '是',
    overdueDays: 45,
    alertLevel: 'D+30(经理)',
    dynamicFlag: '',
    actualDoneDate: '',
    syncStatus: '',
    cancelNote: ''
  }, overrides);
}

describe('RBM_ScheduleBackend 权限与 RBAC', () => {
  const rows = buildSampleUserIdRows();

  it('按 EDS 工序与 RBM提醒角色识别四类角色', () => {
    const planner = rbm.rbmWebResolveUserAccess_(rows, '33017', '', '', 'INJ');
    assert.equal(planner.allowed, true);
    assert.equal(planner.role, '计划员');
    assert.equal(planner.canConfirm, true);
    assert.equal(planner.canApprove, false);
    assert.equal(planner.canCancel, true);
    assert.equal(planner.canSync, true);

    const mgr = rbm.rbmWebResolveUserAccess_(rows, '', '赵阳', '', 'INJ');
    assert.equal(mgr.allowed, true);
    assert.equal(mgr.isManager, true);
    assert.equal(mgr.canApprove, true);

    const eng = rbm.rbmWebResolveUserAccess_(rows, '68680', '季勇', '', 'INJ');
    assert.equal(eng.allowed, true);
    assert.equal(eng.canConfirm, false);
    assert.equal(eng.canActivate, true);

    const mold = rbm.rbmWebResolveUserAccess_(rows, '33677', '林飞', '', 'INJ');
    assert.equal(mold.allowed, true);
    assert.equal(mold.canConfirm, false);
    assert.equal(mold.canActivate, false);
  });

  it('传入非空未授权 edsId/edsName 时严禁回退共享邮箱', () => {
    const denied1 = rbm.rbmWebResolveUserAccess_(rows, '00000', '陌生人', 'kelland_zhao@colpal.com', 'INJ');
    assert.equal(denied1.allowed, false);

    const denied2 = rbm.rbmWebResolveUserAccess_(rows, '99903', '李无角色', 'kelland_zhao@colpal.com', 'INJ');
    assert.equal(denied2.allowed, false);
  });

  it('edsId 与 edsName 均为空时回退 sessionEmail；ALL 工序允许访问 INJ；TF 拒绝访问 INJ', () => {
    const fallback = rbm.rbmWebResolveUserAccess_(rows, '', '', 'chaofeng_fan@colpal.com', '');
    assert.equal(fallback.allowed, true);
    assert.equal(fallback.sapId, '33017');

    const allProc = rbm.rbmWebResolveUserAccess_(rows, '99902', '王ALL', '', 'INJ');
    assert.equal(allProc.allowed, true);

    const tfUser = rbm.rbmWebResolveUserAccess_(rows, '99901', '张TF', '', 'INJ');
    assert.equal(tfUser.allowed, false);
  });
});

describe('RBM_ScheduleBackend 仪表盘聚合与 KPI', () => {
  it('按轮次ID分组主机与配套行，准确统计 KPI 且排除未投产跑满计数', () => {
    const devices = [
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '未投产', durConfig: '[80,32]' }
    ];
    const statusRows = [
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '待确认' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '未投产' }
    ];
    const ledgerRows = [
      makeLedgerRow({ roundId: 'R1', rowRole: '主机', status: '待确认', isOverdue: '是', overdueDays: 40, dynamicFlag: '待经理审批' }),
      makeLedgerRow({ roundId: 'R1', rowRole: '模具', assetNo: 'M101', auxObjNo: 'M101', type1: 'NA', type2: 'NA', autoType: 'NA', status: '待确认' }),
      makeLedgerRow({ roundId: 'R2', rowRole: '主机', status: '已排程', isOverdue: '是', overdueDays: 35, syncStatus: '已插入_2026' })
    ];

    const model = rbm.rbmWebBuildDashboardModel_({
      devices, statusRows, ledgerRows, cfg: { WRITE_TO_PMPLAN: 'FALSE', DELAY_APPROVAL_DAYS: '30' }
    });
    assert.equal(model.shadowMode, true);
    assert.equal(model.kpis.pendingCount, 1);
    assert.equal(model.kpis.severeOverdueCount, 2);
    assert.equal(model.kpis.pendingSevereCount, 1);
    assert.equal(model.kpis.scheduledSevereCount, 1);
    assert.equal(model.kpis.pendingApprovalCount, 1);
    assert.equal(model.kpis.hitFullCount, 1);
    assert.equal(model.kpis.uncommissionedCount, 1);
    assert.equal(model.pendingRounds[0].siblingCount, 2);
  });

  it('devicesStatus 为已排程和待确认设备透出 scheduledDate 与 activeNeedAdjust', () => {
    const devices = [
      { configKey: 'E0EN0013_常规保养', machine: 'E0EN0013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1HTA951_常规保养', machine: 'H1HTA951', workshop: 'TB1', level: '常规保养', strategyType: '6AX', status: '在用', durConfig: '16' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '未投产', durConfig: '[80,32]' }
    ];
    const statusRows = [
      { configKey: 'E0EN0013_常规保养', machine: 'E0EN0013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '已排程' },
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '是', roundStatus: '待确认' },
      { configKey: 'H1HTA951_常规保养', machine: 'H1HTA951', workshop: 'TB1', level: '常规保养', strategyType: '6AX', hitFullInterval: '否', roundStatus: '待确认' },
      { configKey: 'H1FCS013_常规保养', machine: 'H1FCS013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', hitFullInterval: '否', roundStatus: '未投产' }
    ];
    const ledgerRows = [
      makeLedgerRow({ roundId: 'RS1', configKey: 'E0EN0013_常规保养', assetNo: 'E0EN0013', status: '已排程', needAdjust: '是', adjustDate: '2027-01-22' }),
      makeLedgerRow({ roundId: 'RS2', configKey: 'H1FCS005_常规保养', assetNo: 'H1FCS005', status: '待确认', needAdjust: '否', planDate: '2027-01-15' }),
      makeLedgerRow({ roundId: 'RS3', configKey: 'H1HTA951_常规保养', assetNo: 'H1HTA951', status: '待确认', needAdjust: '', adjustDate: '' })
    ];
    const model = rbm.rbmWebBuildDashboardModel_({
      devices, statusRows, ledgerRows, cfg: { WRITE_TO_PMPLAN: 'FALSE', DELAY_APPROVAL_DAYS: '30' }
    });
    const byKey = Object.fromEntries(model.devicesStatus.map(d => [d.configKey, d]));
    assert.equal(byKey['E0EN0013_常规保养'].scheduledDate, '2027-01-22');
    assert.equal(byKey['E0EN0013_常规保养'].activeNeedAdjust, '是');
    assert.equal(byKey['H1FCS005_常规保养'].scheduledDate, '2027-01-15');
    assert.equal(byKey['H1FCS005_常规保养'].activeNeedAdjust, '否');
    assert.equal(byKey['H1HTA951_常规保养'].scheduledDate, '');
    assert.equal(byKey['H1FCS013_常规保养'].scheduledDate, '');
  });
});

describe('RBM_ScheduleBackend 排程确认、审批、取消与启用', () => {
  const planner = { sapId: '33017', name: '范朝锋', role: '计划员', canConfirm: true, canApprove: false, canCancel: true, canActivate: true, isManager: false };
  const manager = { sapId: '69063', name: '赵阳', role: '经理', canConfirm: true, canApprove: true, canCancel: true, canActivate: true, isManager: true };
  const devicesMap = buildSampleDevicesMap();
  const cfg = { DELAY_APPROVAL_DAYS: '30' };

  it('正常排程确认自动继承给空白配套行并支持切换大轮时长', () => {
    const ledger = [
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R3', rowRole: '主机', d0: '2026-12-01', planDate: '2026-12-10', duration: 32 }),
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R3', rowRole: '模具', assetNo: 'M1', auxObjNo: 'M1', d0: '2026-12-01', planDate: '2026-12-10', duration: 32 })
    ];
    const res = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3',
      needAdjust: '是',
      adjustDate: '2026-12-20',
      adjustScale: '改大轮',
      reason: '窗口充足直接做大轮'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(res.ok, true);
    assert.equal(res.needsApproval, false);
    assert.equal(res.effectiveDuration, 80);
    assert.equal(res.rows[0].cumDelayDays, 19);
    assert.equal(res.rows[1].needAdjust, '是');
    assert.equal(res.rows[1].adjustDate, '2026-12-20');
    assert.equal(res.rows[1].effectiveDuration, 80);
  });

  it('固定时长机型拒绝调整大小轮', () => {
    const ledger = [
      makeLedgerRow({ roundId: 'H1HTA951_常规保养_R1', configKey: 'H1HTA951_常规保养', assetNo: 'H1HTA951', strategyType: '6AX', duration: 16 })
    ];
    const res = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1HTA951_常规保养_R1', needAdjust: '否', adjustScale: '改大轮'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(res.ok, false);
    assert.match(res.error, /固定保养时长/);
  });

  it('超30天延期提交时要求必填原因，且保持 approvalNote 为空并打上待经理审批标记', () => {
    const ledger = [makeLedgerRow({ d0: '2026-11-01', planDate: '2026-11-22' })];
    const failRes = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3', needAdjust: '是', adjustDate: '2026-12-10', adjustScale: '不调整', reason: ''
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(failRes.ok, false);

    const okRes = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3', needAdjust: '是', adjustDate: '2026-12-10', adjustScale: '不调整', reason: '订单满负荷申请顺延'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(okRes.ok, true);
    assert.equal(okRes.needsApproval, true);
    assert.equal(okRes.rows[0].approvalNote, '');
    assert.match(okRes.rows[0].dynamicFlag, /待经理审批/);
    assert.match(okRes.rows[0].cancelNote, /订单满负荷申请顺延/);

    // 同步计划必须拦截该待审批轮次
    const syncPlan = rbm.rbmWebBuildPendingPmPlanRows_(okRes.rows, cfg, devicesMap);
    assert.equal(syncPlan.toInsert.length, 0);
    assert.equal(syncPlan.blockedList.length, 1);
  });

  it('连续2轮小轮触发审批拦截；经理批准后放行，驳回时清空确认日期', () => {
    const ledger = [
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R2', roundNo: 2, status: '已完工', adjustScale: '改小轮', duration: 80, effectiveDuration: 32, d0: '2026-08-01' }),
      makeLedgerRow({ roundId: 'H1FCS005_常规保养_R3', roundNo: 3, status: '待确认', d0: '2026-12-20', planDate: '2026-12-28', duration: 80 })
    ];
    const submit = rbm.rbmWebApplyConfirmToLedger_(ledger, devicesMap, {
      roundId: 'H1FCS005_常规保养_R3', needAdjust: '否', adjustScale: '改小轮', reason: '停机窗口不足'
    }, planner, cfg, '2026-12-30 10:00:00');
    assert.equal(submit.ok, true);
    assert.equal(submit.needsApproval, true);
    assert.match(submit.rows[1].dynamicFlag, /连续小轮/);

    const blocked = rbm.rbmWebBuildPendingPmPlanRows_(submit.rows, cfg, devicesMap);
    assert.equal(blocked.blockedList.length, 1);

    // 计划员无权审批
    const badApr = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'approve', comment: '越权'
    }, planner, '2026-12-30 11:00:00');
    assert.equal(badApr.ok, false);

    // 经理批准后放行
    const apr = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'approve', comment: '同意本期改小轮'
    }, manager, '2026-12-30 11:00:00');
    assert.equal(apr.ok, true);
    assert.match(apr.rows[1].approvalNote, /69063\/赵阳/);
    assert.doesNotMatch(apr.rows[1].dynamicFlag, /待经理审批/);
    const unblocked = rbm.rbmWebBuildPendingPmPlanRows_(apr.rows, cfg, devicesMap);
    assert.equal(unblocked.toInsert.length, 1);
    assert.equal(unblocked.blockedList.length, 0);

    // 驳回必须填写意见且清空原确认日期
    const rejFail = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'reject', comment: ''
    }, manager, '2026-12-30 11:00:00');
    assert.equal(rejFail.ok, false);

    const rejOk = rbm.rbmWebApplyManagerDecision_(submit.rows, {
      roundId: 'H1FCS005_常规保养_R3', decision: 'reject', comment: '请改回大轮'
    }, manager, '2026-12-30 11:00:00');
    assert.equal(rejOk.ok, true);
    assert.equal(rejOk.rows[1].needAdjust, '');
    assert.equal(rejOk.rows[1].approvalNote, '');
    assert.doesNotMatch(rejOk.rows[1].dynamicFlag, /待经理审批/);
  });

  it('取消本轮保留 D0；新机投产启用校验格式与原状态', () => {
    const ledger = [
      makeLedgerRow({ d0: '2026-11-15', dynamicFlag: '待经理审批' }),
      makeLedgerRow({ rowRole: '模具', assetNo: 'M1', auxObjNo: 'M1', d0: '2026-11-15' })
    ];
    const cc = rbm.rbmWebApplyCancelRound_(ledger, {
      roundId: 'H1FCS005_常规保养_R3', reason: '重新评估排期'
    }, planner, '2026-12-30 12:00:00');
    assert.equal(cc.ok, true);
    assert.equal(cc.rows[0].status, '已取消');
    assert.equal(cc.rows[1].status, '已取消');
    assert.equal(cc.rows[0].d0, '2026-11-15');

    const devHeaders = ['配置键', '机台号', '设备状态', '计时基准日期班次', '备注'];
    const devRows = [
      devHeaders,
      ['H1FCS013_常规保养', 'H1FCS013', '未投产', '', '实物到位']
    ];
    const badAct = rbm.rbmWebApplyActivateMachine_(devRows, {
      configKey: 'H1FCS013_常规保养', baseDateShift: '2027-01-05'
    }, planner, '2026-12-30 12:00:00');
    assert.equal(badAct.ok, false);

    const okAct = rbm.rbmWebApplyActivateMachine_(devRows, {
      configKey: 'H1FCS013_常规保养', baseDateShift: '2027-01-05_2', note: 'SAT 完成'
    }, planner, '2026-12-30 12:00:00');
    assert.equal(okAct.ok, true);
    assert.equal(okAct.nextStatus, '在用');
    assert.equal(okAct.baseDateShift, '2027-01-05_2');
  });

  it('主计划合并去重同时合并 K/L/M 设备类型与 U 列选择机台', () => {
    const existing = [
      new Array(21).fill(''),
      ['WK02', 'TB1', 'INJ', '2027-01-08', '08:00:00', 'H1FCS005', 80, '', '', '', 'FCS', 'NA', 'NA', '', '', '', '', '', '', '', 'H1FCS005']
    ];
    const row21 = new Array(21).fill('');
    row21[3] = '2027-01-08'; row21[5] = 'H1FCS005';
    row21[10] = '6AX'; row21[11] = 'NA'; row21[12] = 'NA'; row21[20] = 'V101';
    const ops = rbm.rbmWebPlanMasterUpdates_(existing, [{ row21 }]);
    assert.deepEqual(ops.updates[2], ['FCS', '6AX', 'NA']);
    assert.equal(ops.colUUpdates[2], 'H1FCS005/V101');
  });
});

describe('排程日历与同车间重叠检查', () => {
  it('按早班 08:00 连续小时正确推算停机窗口与跨天占用日期', () => {
    const w2 = rbm.rbmWebComputePmWindow_('2027-01-04', '10:00:00', 2);
    assert.equal(w2.windowText, '01-04 10:00~12:00');
    assert.deepEqual(w2.occupiedDates, ['2027-01-04']);
    assert.equal(w2.spanDays, 1);

    const w8 = rbm.rbmWebComputePmWindow_('2027-01-08', '08:00:00', 8);
    assert.equal(w8.windowText, '01-08 08:00~16:00');
    assert.deepEqual(w8.occupiedDates, ['2027-01-08']);
    assert.equal(w8.spanDays, 1);

    // 24h 结束于次日 08:00，不占用次日
    const w24 = rbm.rbmWebComputePmWindow_('2027-01-05', '08:00', 24);
    assert.equal(w24.windowText, '01-05 08:00 ~ 01-06 08:00');
    assert.deepEqual(w24.occupiedDates, ['2027-01-05']);
    assert.equal(w24.spanDays, 1);

    // 32h 结束于次日 16:00，占 2 天
    const w32 = rbm.rbmWebComputePmWindow_('2027-01-08', '08:00:00', 32);
    assert.equal(w32.windowText, '01-08 08:00 ~ 01-09 16:00');
    assert.deepEqual(w32.occupiedDates, ['2027-01-08', '2027-01-09']);
    assert.equal(w32.spanDays, 2);

    const w60 = rbm.rbmWebComputePmWindow_('2027-01-10', '08:00:00', 60);
    assert.equal(w60.spanDays, 3);
    assert.equal(w60.endDate, '2027-01-12');

    // 80h 结束于第 4 天 16:00，占 4 天
    const w80 = rbm.rbmWebComputePmWindow_('2027-01-18', '08:00:00', 80);
    assert.equal(w80.windowText, '01-18 08:00 ~ 01-21 16:00');
    assert.deepEqual(w80.occupiedDates, ['2027-01-18', '2027-01-19', '2027-01-20', '2027-01-21']);
    assert.equal(w80.spanDays, 4);
  });

  it('解析 PmPlan 排除取消行、折回配套模具行、标记 ≤2h/S1DP 微保养并按窗口裁剪', () => {
    const header = ['周次', '车间', 'Process', '开始日期', '开始时间', 'AEM #', '保养时间', '保养类型', '机型', '类别', '设备类型1', '设备类型2', '自动化类型', '保养备注', '状态', 'SNP Remark', '延后日期', 'AddAmHand', 'AddAmAuto', 'ID', '选择机台'];
    const makeRow = (dt, time, aem, dur, model, status = '', sel = '') => [
      '', 'TB1', 'INJ', dt, time, aem, String(dur), 'PM', model, 'PM', '', '', '', '', status, '', '', '', '', '', sel
    ];
    const rows = [
      header,
      makeRow('2027-01-08', '08:00:00', 'H1HTA759', 32, 'HIM', '', 'H1HTA759/V2FTA459'),
      makeRow('2027-01-08', '08:00:00', 'M1IM0082', 32, 'Mod', '', 'M1IM0082'),
      makeRow('2027-01-10', '08:00:00', 'H1HTA760', 32, 'HIM', '取消', 'H1HTA760'),
      makeRow('2027-01-11', '08:00:00', 'M1IM0099', 8, 'Mod', '', 'M1IM0099'),
      makeRow('2027-01-12', '10:00:00', 'S1DP0002', 2, 'UV', '', 'S1DP0002'),
      makeRow('2026-11-01', '08:00:00', 'H1HTA700', 8, 'HIM', '', 'H1HTA700'),
      makeRow('2027-08-01', '08:00:00', 'H1HTA701', 8, 'HIM', '', 'H1HTA701')
    ];

    const parsed = rbm.rbmWebParsePmPlanEvents_(rows, 'TB1', '2026-12-01', '2027-06-30');
    assert.equal(parsed.length, 3);
    const h759 = parsed.find((e) => e.machine === 'H1HTA759');
    assert.ok(h759);
    assert.equal(h759.moldCode, 'M1IM0082');
    assert.equal(h759.isMinor, false);
    const soloMold = parsed.find((e) => e.machine === 'M1IM0099');
    assert.ok(soloMold);
    assert.equal(soloMold.isMinor, false);
    const uv = parsed.find((e) => e.machine === 'S1DP0002');
    assert.ok(uv);
    assert.equal(uv.isMinor, true);
  });

  it('合并 PmPlan 与 V2 台账去重，并正确叠加待同步/待审批项', () => {
    const pmHeader = ['开始日期', '开始时间', 'AEM #', '保养时间', '机型', '状态'];
    const pmEvents = rbm.rbmWebParsePmPlanEvents_([
      pmHeader,
      ['2027-01-08', '08:00:00', 'H1HTA759', '32', 'HIM', '']
    ], 'TB1', '2026-12-01', '2027-06-30');

    const pendingRounds = [
      { roundId: 'H1FCS005_R3', workshop: 'TB1', machine: 'H1FCS005', targetDate: '2027-01-12', effectiveDuration: 32, level: '常规保养', strategyType: 'FCS & ENG', hasPendingFlag: false, status: '待确认' },
      { roundId: 'H1FCS006_R2', workshop: 'TB1', machine: 'H1FCS006', targetDate: '2027-01-15', effectiveDuration: 80, level: '常规保养', strategyType: 'FCS & ENG', hasPendingFlag: true, status: '待确认' },
      { roundId: 'H1FCS007_R1', workshop: 'TB1', machine: 'H1FCS007', targetDate: '', effectiveDuration: 32, level: '常规保养', strategyType: 'FCS & ENG', hasPendingFlag: false, status: '待确认' }
    ];
    const historyRounds = [
      { roundId: 'H1HTA759_R4', workshop: 'TB1', machine: 'H1HTA759', targetDate: '2027-01-08', effectiveDuration: 32, level: '常规保养', strategyType: '3AX', hasPendingFlag: false, status: '已排程' }
    ];

    const cal = rbm.rbmWebBuildScheduleCalendar_(pmEvents, pendingRounds, historyRounds);
    assert.equal(cal.length, 3);
    const h759 = cal.find((e) => e.machine === 'H1HTA759');
    assert.equal(h759.source, 'PMPLAN');
    assert.equal(h759.roundId, 'H1HTA759_R4');
    assert.equal(cal.find((e) => e.machine === 'H1FCS005').sourceLabel, '已确认·待同步');
    assert.equal(cal.find((e) => e.machine === 'H1FCS006').sourceLabel, '待经理审批');
  });

  it('精确执行同车间双向跨天重叠检查、排除自身与微保养开关', () => {
    const pmHeader = ['开始日期', '开始时间', 'AEM #', '保养时间', '机型', '状态'];
    const tb1Events = rbm.rbmWebParsePmPlanEvents_([
      pmHeader,
      ['2027-01-08', '08:00:00', 'H1HTA759', '32', 'HIM', ''], // 01-08 08:00 ~ 01-09 16:00
      ['2027-01-05', '08:00:00', 'H1HTA761', '24', 'HIM', ''], // 01-05 08:00 ~ 01-06 08:00
      ['2027-01-18', '08:00:00', 'E0EN0016', '80', 'ENG', ''], // 01-18 08:00 ~ 01-21 16:00
      ['2027-01-12', '10:00:00', 'S1DP0002', '2', 'UV', '']
    ], 'TB1', '2026-12-01', '2027-06-30');
    const tb2Events = rbm.rbmWebParsePmPlanEvents_([
      pmHeader,
      ['2027-01-08', '08:00:00', 'H2HTA360', '32', 'HIM', '']
    ], 'TB2', '2026-12-01', '2027-06-30');
    const cal = rbm.rbmWebBuildScheduleCalendar_(
      tb1Events.concat(tb2Events),
      [{ roundId: 'SELF_R1', workshop: 'TB1', machine: 'H1FCS005', targetDate: '2027-01-25', effectiveDuration: 32, status: '待确认', hasPendingFlag: false }],
      []
    );

    // TB1 32h(01-08) 撞 01-09，不撞 01-10，也不撞 TB2
    const ov19 = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-09', duration: 8 });
    assert.deepEqual(ov19.overlaps.map((e) => e.machine), ['H1HTA759']);
    const ov110 = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-10', duration: 8 });
    assert.equal(ov110.overlaps.length, 0);

    // TB1 24h(01-05) 不撞 01-06 08:00
    const ov106 = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-06', duration: 8 });
    assert.equal(ov106.overlaps.length, 0);

    // 反向跨天：01-15 排 80h（至 01-18 16:00）撞上 01-18 E0EN0016
    const ovRev = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-15', duration: 80 });
    assert.deepEqual(ovRev.overlaps.map((e) => e.machine), ['E0EN0016']);

    // 排除自身
    const ovSelf = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-25', duration: 32, excludeRoundId: 'SELF_R1' });
    assert.equal(ovSelf.overlaps.length, 0);

    // 微保养默认忽略，勾选 includeMinor 才纳入
    const ovMinorOff = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-12', duration: 8, includeMinor: false });
    assert.equal(ovMinorOff.overlaps.length, 0);
    const ovMinorOn = rbm.rbmWebFindScheduleOverlaps_(cal, { workshop: 'TB1', startDate: '2027-01-12', duration: 8, includeMinor: true });
    assert.deepEqual(ovMinorOn.overlaps.map((e) => e.machine), ['S1DP0002']);
  });
});

describe('前端脚本语法校验', () => {
  it('RBM_Schedule-js.html 可通过 vm.Script 语法解析', () => {
    const html = fs.readFileSync('./RBM_Schedule-js.html', 'utf8');
    const js = html.replace(/^\uFEFF/, '').replace(/<\/?script[^>]*>/gi, '');
    assert.doesNotThrow(() => new vm.Script(js, { filename: 'RBM_Schedule-js.html' }));
  });
  it('RBM_ScheduleBackend.js 可通过 vm.Script 语法解析', () => {
    const src = fs.readFileSync('./RBM_ScheduleBackend.js', 'utf8');
    assert.doesNotThrow(() => new vm.Script(src, { filename: 'RBM_ScheduleBackend.js' }));
  });
  it('RBM_Schedule.html 使用全站标准 Colgate 抬头与欢迎条', () => {
    const html = fs.readFileSync('./RBM_Schedule.html', 'utf8');
    assert.match(html, /navbar navbar-expand-lg bg-nav/);
    assert.match(html, /<\?!=include\("ColgateLogo"\);\?>/);
    assert.match(html, /class="welcome-bar"/);
    assert.match(html, /id="name"/);
    assert.doesNotMatch(html, /rbm-topbar/);
  });
  it('RBM_Schedule.html 包含排程日历与弹窗占用检查关键元素', () => {
    const html = fs.readFileSync('./RBM_Schedule.html', 'utf8');
    for (const id of [
      'tab-calendar-btn', 'tab-calendar', 'badgeCalendarTab',
      'rbmCalendarGrid', 'fCalWs', 'fCalIncludeMinor',
      'cfScheduleCheckPanel', 'cfWindowPreview', 'cfOverlapBox', 'cfMiniCalendar', 'cfIncludeMinor',
      'cfScopePanel', 'cfPresetBtnGroup', 'cfScopeGroups', 'cfCustomDurToggle', 'cfCustomDurInput',
      'cfDualPreviewBox', 'cfPmPlanPreviewBody', 'cfPmTaskPreviewBody', 'apStagedChangeBox'
    ]) {
      assert.match(html, new RegExp(`id="${id}"`), `缺少元素 #${id}`);
    }
  });
  it('PM_Task-js_1.0.html 可通过 vm.Script 语法解析', () => {
    const html = fs.readFileSync('./PM_Task-js_1.0.html', 'utf8');
    const js = html.replace(/^\uFEFF/, '').replace(/<\/?script[^>]*>/gi, '');
    assert.doesNotThrow(() => new vm.Script(js, { filename: 'PM_Task-js_1.0.html' }));
  });
});

describe('方案 B：组件级范围、M3模具正则、连续跳过审批与已排程变更分流', () => {
  const planner = { allowed: true, role: '计划员', name: '小范', sapId: '2001', canConfirm: true, canApprove: false, isManager: false, canCancel: true, canSync: true };
  const manager = { allowed: true, role: '经理', name: 'Kelland', sapId: '3001', canConfirm: true, canApprove: true, isManager: true, canCancel: true, canSync: true };
  const cfg6ax = { configKey: 'H2HTB363_常规保养', machine: 'H2HTB363', workshop: 'TB2', level: '常规保养', strategyType: '6AX', status: '在用', durConfig: '32' };

  it('rbmWebParsePmPlanEvents_ 正确识别 M3 开头模具行', () => {
    const vals = [
      ['开始日期', '开始时间', 'AEM #', '保养时间', '保养类型', '机型', '类别', '状态', '选择机台'],
      ['2027-01-25', '08:00:00', 'H2HTB363', '32', '主设备年保养', '6AX', 'PM', '', 'H2HTB363'],
      ['2027-01-25', '08:00:00', 'M3IM0077', '8', '模具保养', '', 'PM', '', 'M3IM0077']
    ];
    const evs = rbm.rbmWebParsePmPlanEvents_(vals, 'TB2', '2027-01-01', '2027-02-01');
    assert.equal(evs.length, 1);
    assert.equal(evs[0].moldCode, 'M3IM0077');
  });

  it('组件级确认：允许仅做自动化+指定小机，允许纯小机轮次，并保留手动调整小时数', () => {
    const ledger = [
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '主机', assetNo: 'H2HTB363', auxObjNo: 'H2HTB363', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'HIM', type2: 'VIM', autoType: '6AX', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '' },
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '配套小机', assetNo: 'H2HTB363', auxObjNo: 'V2FTA164', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'VIM', type2: 'NA', autoType: 'NA', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '' },
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '配套小机', assetNo: 'H2HTB363', auxObjNo: 'V2FTA264', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'VIM', type2: 'NA', autoType: 'NA', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '' }
    ];
    const res = rbm.rbmWebApplyConfirmToLedger_(ledger, { 'H2HTB363_常规保养': cfg6ax }, {
      roundId: 'H2HTB363_常规保养_02', needAdjust: '否', adjustScale: '不调整', customDuration: 24,
      components: [
        { id: 'host_auto:H2HTB363', checked: false },
        { id: 'host_body:H2HTB363', checked: false },
        { id: 'aux_body:V2FTA164', checked: true, overrideDate: '2027-01-24' },
        { id: 'aux_body:V2FTA264', checked: false }
      ]
    }, planner, { DELAY_APPROVAL_DAYS: '30' }, '2027-01-02 10:00:00');
    assert.equal(res.ok, true);
    assert.equal(res.effectiveDuration, 24);
    assert.equal(res.rows[0].execScope, '延至下轮');
    assert.equal(res.rows[1].execScope, '本次执行');
    assert.equal(res.rows[1].adjustDate, '2027-01-24');
    assert.equal(res.rows[2].execScope, '延至下轮');
  });

  it('已排程变更分流：纯改期≤30天免审直改并标记待改期；改范围/时长必走审批且批准前不动原字段', () => {
    const syncedLedger = [
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '主机', assetNo: 'H2HTB363', auxObjNo: 'H2HTB363', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'HIM', type2: 'NA', autoType: '6AX', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', needAdjust: '否', adjustDate: '', status: '已排程', syncStatus: '已插入_2027-01-03 15:00:00', execScope: '本次执行', actualTypes: 'HIM|NA|6AX', dynamicFlag: '', cancelNote: '' },
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '配套小机', assetNo: 'H2HTB363', auxObjNo: 'V2FTA164', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'VIM', type2: 'NA', autoType: 'NA', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', needAdjust: '否', adjustDate: '', status: '已排程', syncStatus: '已插入_2027-01-03 15:00:00', execScope: '本次执行', actualTypes: 'VIM|NA|NA', dynamicFlag: '', cancelNote: '' }
    ];
    // 1. 纯改期 ≤30天：免审直改并置 待改期
    const rDateMove = rbm.rbmWebApplyConfirmToLedger_(syncedLedger, { 'H2HTB363_常规保养': cfg6ax }, {
      roundId: 'H2HTB363_常规保养_02', needAdjust: '是', adjustDate: '2027-01-28', adjustScale: '不调整',
      components: [
        { id: 'host_auto:H2HTB363', checked: true },
        { id: 'host_body:H2HTB363', checked: true },
        { id: 'aux_body:V2FTA164', checked: true }
      ]
    }, planner, { DELAY_APPROVAL_DAYS: '30' }, '2027-01-04 09:00:00');
    assert.equal(rDateMove.ok, true);
    assert.equal(rDateMove.needsApproval, false);
    assert.equal(rDateMove.immediatePmPlanSync, 'dateMove');
    assert.match(rDateMove.rows[0].syncStatus, /^待改期\|2027-01-23\|/);

    // 2. 改范围（取消 V2FTA164）：必走审批，暂存变更且不动原字段
    const rScope = rbm.rbmWebApplyConfirmToLedger_(syncedLedger, { 'H2HTB363_常规保养': cfg6ax }, {
      roundId: 'H2HTB363_常规保养_02', needAdjust: '否', adjustScale: '不调整', reason: '现场缺小机备件',
      components: [
        { id: 'host_auto:H2HTB363', checked: true },
        { id: 'host_body:H2HTB363', checked: true },
        { id: 'aux_body:V2FTA164', checked: false }
      ]
    }, planner, { DELAY_APPROVAL_DAYS: '30' }, '2027-01-04 09:30:00');
    assert.equal(rScope.ok, true);
    assert.equal(rScope.needsApproval, true);
    assert.equal(rScope.stagedPostSync, true);
    assert.equal(rScope.rows[1].execScope, '本次执行'); // 原生效范围未改
    assert.ok(rbm.rbmWebExtractPendingChange_(rScope.rows[0].cancelNote));

    // 3. 经理驳回：原已排程记录与 PmPlan 保持不变
    const rRej = rbm.rbmWebApplyManagerDecision_(rScope.rows, { roundId: 'H2HTB363_常规保养_02', decision: 'reject', comment: '不同意跳过' }, manager, '2027-01-04 10:00:00');
    assert.equal(rRej.ok, true);
    assert.equal(rRej.rows[1].execScope, '本次执行');
    assert.equal(rbm.rbmWebExtractPendingChange_(rRej.rows[0].cancelNote), null);

    // 4. 经理批准：应用暂存范围变更并标记待覆写
    const rApp = rbm.rbmWebApplyManagerDecision_(rScope.rows, { roundId: 'H2HTB363_常规保养_02', decision: 'approve', comment: '同意调整' }, manager, '2027-01-04 10:05:00');
    assert.equal(rApp.ok, true);
    assert.equal(rApp.immediatePmPlanSync, 'overwrite');
    assert.equal(rApp.rows[1].execScope, '延至下轮');
    assert.match(rApp.rows[0].syncStatus, /^待覆写\|/);
  });

  it('rbmWebWriteLedgerAll_ 遇到 30 列旧网格自动 insertColumnsAfter 扩至 32 列', () => {
    let maxCols = 30;
    let lastCol = 30;
    let insertArgs = null;
    const mockSheet = {
      getMaxColumns: () => maxCols,
      insertColumnsAfter: (pos, n) => { insertArgs = [pos, n]; maxCols += n; },
      getLastColumn: () => lastCol,
      getRange: (r, c, nr, nc) => ({
        setValues: (vals) => {
          if (c + nc - 1 > maxCols) throw new Error('The coordinates or dimensions of the range are invalid.');
          lastCol = Math.max(lastCol, c + nc - 1);
        }
      })
    };
    rbm.rbmWebWriteLedgerAll_(mockSheet, [{
      roundId: 'H1HTA755_常规保养_01', configKey: 'H1HTA755_常规保养', rowRole: '主机',
      assetNo: 'H1HTA755', auxObjNo: 'H1HTA755', roundNo: 1, level: '常规保养', strategyType: '6AX',
      duration: 32, status: '待确认'
    }]);
    assert.deepEqual(insertArgs, [30, 2]);
    assert.equal(maxCols, 32);
    assert.equal(lastCol, 32);
  });

  it('模具 codeTag 完整拼接、未配置类型标记、单轮 overrideTypes 触发已排程审批、对象键匹配补丁与 Col I 公式', () => {
    const moldInfoMap = rbm.rbmWebParseMoldInfoMap_([
      ['模具编号', '产品名称', '模具步骤', '状态', '设备类型1', '设备类型2', '自动化类型', '大小轮匹配模式', '责任人', '备注'],
      ['m1im0047', 'Engel Mold', '4', '在用', '自动模动模年度保养', '自动模定模年度保养', '3AX模具保养', '按主机大小轮切换', '林飞', '']
    ]);
    const compsFull = rbm.rbmWebBuildRoundComponents_([
      { rowRole: '模具', assetNo: 'M1IM0047', auxObjNo: 'M1IM0047', level: '常规保养', type1: '冷流道', type2: '热流道', autoType: '3AX模具保养', execScope: '', actualTypes: '' },
      { rowRole: '模具', assetNo: 'M1IM9999', auxObjNo: 'M1IM9999', level: '常规保养', type1: 'NA', type2: 'NA', autoType: 'NA', execScope: '', actualTypes: '' }
    ], {}, {}, '2027-01-03', '2027-01-23', moldInfoMap);
    assert.equal(compsFull[0].codeTag, '冷流道/热流道/3AX模具保养');
    assert.equal(compsFull[0].moldScaleMode, '按主机大小轮切换');
    assert.equal(compsFull[1].codeTag, '未配置类型');
    assert.equal(compsFull[1].moldUnconfigured, true);

    // 已排程轮次：仅修改模具单轮类型 overrideTypes → 必须触发 scopeChanged 走审批
    const syncedRows = [
      { roundId: 'E0EN0010_常规保养_04', configKey: 'E0EN0010_常规保养', rowRole: '主机', assetNo: 'E0EN0010', auxObjNo: 'E0EN0010', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: 'ENG', type2: 'NA', autoType: '5AX', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', needAdjust: '否', adjustDate: '', status: '已排程', syncStatus: '已插入_2027-01-03', execScope: '本次执行', actualTypes: 'ENG|NA|5AX', dynamicFlag: '', cancelNote: '' },
      { roundId: 'E0EN0010_常规保养_04', configKey: 'E0EN0010_常规保养', rowRole: '模具', assetNo: 'M1IM0047', auxObjNo: 'M1IM0047', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: '自动模定模年度保养', type2: 'NA', autoType: 'NA', triggerDate: '2027-01-02', d0: '2027-01-12', planDate: '2027-01-23', needAdjust: '否', adjustDate: '', status: '已排程', syncStatus: '已插入_2027-01-03', execScope: '本次执行', actualTypes: '自动模定模年度保养|NA|NA', dynamicFlag: '', cancelNote: '' }
    ];
    const confEng = { configKey: 'E0EN0010_常规保养', strategyType: 'FCS & ENG', level: '常规保养', durConfig: '[80,32]' };
    const rMoldOverride = rbm.rbmWebApplyConfirmToLedger_(syncedRows, { 'E0EN0010_常规保养': confEng }, {
      roundId: 'E0EN0010_常规保养_04', needAdjust: '否', adjustScale: '不调整', reason: '本轮改做动模',
      components: [
        { id: 'host_auto:E0EN0010', checked: true },
        { id: 'host_body:E0EN0010', checked: true },
        { id: 'mold:M1IM0047', checked: true, overrideTypes: ['自动模动模年度保养', 'NA', 'NA'] }
      ]
    }, planner, { DELAY_APPROVAL_DAYS: '30' }, '2027-01-04 09:00:00');
    assert.equal(rMoldOverride.ok, true);
    assert.equal(rMoldOverride.needsApproval, true);
    assert.equal(rMoldOverride.stagedPostSync, true);

    // 模拟台账行顺序倒置（模具行插在主机行前），经理批准须按 rowRole|assetNo|auxObjNo 精准匹配补丁
    const reorderedRows = [rMoldOverride.rows[1], rMoldOverride.rows[0]];
    const rApproveReordered = rbm.rbmWebApplyManagerDecision_(reorderedRows, {
      roundId: 'E0EN0010_常规保养_04', decision: 'approve', comment: '同意换做动模'
    }, manager, '2027-01-04 10:00:00');
    assert.equal(rApproveReordered.ok, true);
    assert.equal(rApproveReordered.rows[0].rowRole, '模具');
    assert.equal(rApproveReordered.rows[0].actualTypes, '自动模动模年度保养|NA|NA');
    assert.equal(rApproveReordered.rows[1].actualTypes, 'ENG|NA|5AX');

    // Col I 公式含 IFERROR Mod 回退
    const plan = rbm.rbmWebBuildPendingPmPlanRows_([
      { roundId: 'E0EN0010_常规保养_04', configKey: 'E0EN0010_常规保养', rowRole: '模具', assetNo: 'M1IM0047', auxObjNo: 'M1IM0047', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: '自动模定模年度保养', type2: 'NA', autoType: 'NA', d0: '2027-01-12', planDate: '2027-01-23', needAdjust: '否', status: '待确认', syncStatus: '', execScope: '本次执行', actualTypes: '自动模动模年度保养|NA|NA' }
    ], { DELAY_APPROVAL_DAYS: '30' }, {});
    assert.equal(plan.toInsert[0].row21[8], '=if(row()=1,"机型",IF(indirect("F"&row())="","",IFERROR(vlookup(indirect("F"&row()),\'初始设置\'!N:O,2,0),IF(LEFT(indirect("F"&row()),1)="M","Mod",""))))');
  });

  it('仪表盘与排程确认实时叠加 11 表 Mold 最新类型（替换旧 自动模_季度/自动模_年度，守住5重守卫）', () => {
    const devices = [
      { configKey: 'E0EN0009_常规保养', machine: 'E0EN0009', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'H1FCS005_常规保养', machine: 'H1FCS005', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'E0EN0013_常规保养', machine: 'E0EN0013', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' },
      { configKey: 'E0EN0015_常规保养', machine: 'E0EN0015', workshop: 'TB1', level: '常规保养', strategyType: 'FCS & ENG', status: '在用', durConfig: '[80,32]' }
    ];
    const moldInfoMap = {
      M3IM0050: { moldNo: 'M3IM0050', status: '在用', type1: '自动模动模年度保养', type2: '自动模定模年度保养', autoType: 'NA', scaleMode: '按主机大小轮切换' },
      M1IM0058: { moldNo: 'M1IM0058', status: '在用', type1: '海天自动模动模年度保养', type2: '海天自动模定模年度保养', autoType: 'NA', scaleMode: '按奇偶轮交替' },
      M1IM0011: { moldNo: 'M1IM0011', status: '在用', type1: '自动模动模年度保养', type2: '自动模定模年度保养', autoType: 'NA', scaleMode: '按主机大小轮切换' }
    };
    const staleLedger = [
      // E0EN0009 待确认 小轮(32h) -> 应替换为 自动模动模年度保养
      { roundId: 'E0EN0009_常规保养_03', configKey: 'E0EN0009_常规保养', rowRole: '主机', assetNo: 'E0EN0009', auxObjNo: 'E0EN0009', roundNo: 3, level: '常规保养', strategyType: 'FCS & ENG', duration: 32, effectiveDuration: 32, type1: 'ENG', type2: 'NA', autoType: '5AX', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', cancelNote: '', dynamicFlag: '' },
      { roundId: 'E0EN0009_常规保养_03', configKey: 'E0EN0009_常规保养', rowRole: '模具', assetNo: 'M3IM0050', auxObjNo: 'M3IM0050', roundNo: 3, level: '常规保养', strategyType: 'FCS & ENG', duration: 32, effectiveDuration: 32, type1: '自动模_季度', type2: '自动模_年度', autoType: 'NA', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', execScope: '', actualTypes: '', cancelNote: '' },
      // H1FCS005 待确认 偶轮(roundNo=4) -> 应替换为 海天自动模定模年度保养
      { roundId: 'H1FCS005_常规保养_04', configKey: 'H1FCS005_常规保养', rowRole: '主机', assetNo: 'H1FCS005', auxObjNo: 'H1FCS005', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: 'FCS', type2: 'NA', autoType: '5AX', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', cancelNote: '', dynamicFlag: '' },
      { roundId: 'H1FCS005_常规保养_04', configKey: 'H1FCS005_常规保养', rowRole: '模具', assetNo: 'M1IM0058', auxObjNo: 'M1IM0058', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: '自动模_季度', type2: '自动模_年度', autoType: 'NA', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', execScope: '', actualTypes: '', cancelNote: '' },
      // E0EN0013 已排程 -> 守卫拦截，保留原值
      { roundId: 'E0EN0013_常规保养_05', configKey: 'E0EN0013_常规保养', rowRole: '主机', assetNo: 'E0EN0013', auxObjNo: 'E0EN0013', roundNo: 5, level: '常规保养', strategyType: 'FCS & ENG', duration: 32, effectiveDuration: 32, type1: 'ENG', type2: 'NA', autoType: '5AX', d0: '2027-01-12', planDate: '2027-01-23', status: '已排程', syncStatus: '已由旧表同步(PmPlan已有排期)', cancelNote: '', dynamicFlag: '' },
      { roundId: 'E0EN0013_常规保养_05', configKey: 'E0EN0013_常规保养', rowRole: '模具', assetNo: 'M1IM0011', auxObjNo: 'M1IM0011', roundNo: 5, level: '常规保养', strategyType: 'FCS & ENG', duration: 32, effectiveDuration: 32, type1: '自动模_季度', type2: '自动模_年度', autoType: 'NA', d0: '2027-01-12', planDate: '2027-01-23', status: '已排程', syncStatus: '已由旧表同步(PmPlan已有排期)', execScope: '', actualTypes: '', cancelNote: '' },
      // E0EN0015 待确认但有人工 actualTypes 覆盖 -> 守卫拦截，保留原值
      { roundId: 'E0EN0015_常规保养_04', configKey: 'E0EN0015_常规保养', rowRole: '主机', assetNo: 'E0EN0015', auxObjNo: 'E0EN0015', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: 'ENG', type2: 'NA', autoType: '5AX', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', cancelNote: '', dynamicFlag: '' },
      { roundId: 'E0EN0015_常规保养_04', configKey: 'E0EN0015_常规保养', rowRole: '模具', assetNo: 'M1IM0011', auxObjNo: 'M1IM0011', roundNo: 4, level: '常规保养', strategyType: 'FCS & ENG', duration: 80, effectiveDuration: 80, type1: '自动模_季度', type2: '自动模_年度', autoType: 'NA', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', execScope: '本次执行', actualTypes: '自动模动模年度保养|NA|NA', cancelNote: '' }
    ];

    const model = rbm.rbmWebBuildDashboardModel_({ devices, statusRows: [], ledgerRows: staleLedger, cfg: { WRITE_TO_PMPLAN: 'FALSE' }, moldInfoMap, todayYmd: '2027-01-03' });
    const r09 = model.pendingRounds.find(r => r.roundId === 'E0EN0009_常规保养_03');
    assert.equal(r09.siblings[1].type1, '自动模动模年度保养');
    assert.equal(r09.siblings[1].type2, 'NA');
    assert.equal(r09.components.find(c => c.group === 'mold').codeTag, '自动模动模年度保养');

    const rFcs = model.pendingRounds.find(r => r.roundId === 'H1FCS005_常规保养_04');
    assert.equal(rFcs.siblings[1].type1, '海天自动模定模年度保养');
    assert.equal(rFcs.components.find(c => c.group === 'mold').codeTag, '海天自动模定模年度保养');

    const r13 = model.historyRounds.find(r => r.roundId === 'E0EN0013_常规保养_05');
    assert.equal(r13.siblings[1].type1, '自动模_季度'); // 已排程不动

    const r15 = model.pendingRounds.find(r => r.roundId === 'E0EN0015_常规保养_04');
    assert.equal(r15.siblings[1].type1, '自动模_季度'); // 有 actualTypes 覆盖不动

    // 确认提交时也实时刷新旧类型，确保 actualTypes 与 type1/2 写入最新 Mold 值
    const configsMap = Object.fromEntries(devices.map(d => [d.configKey, d]));
    const confRes = rbm.rbmWebApplyConfirmToLedger_(staleLedger, configsMap, {
      roundId: 'E0EN0009_常规保养_03', needAdjust: '否', adjustScale: '不调整',
      components: [
        { id: 'host_auto:E0EN0009', checked: true },
        { id: 'host_body:E0EN0009', checked: true },
        { id: 'mold:M3IM0050', checked: true }
      ]
    }, planner, { DELAY_APPROVAL_DAYS: '30' }, '2027-01-03 10:00:00', moldInfoMap);
    assert.equal(confRes.ok, true);
    assert.equal(confRes.rows[1].type1, '自动模动模年度保养');
    assert.equal(confRes.rows[1].type2, 'NA');
    assert.equal(confRes.rows[1].actualTypes, '自动模动模年度保养|NA|NA');
  });

  it('5重守卫实时叠加 11 表 Workcenter：清理 V2FTA264 等旧污染行机械手选项，确认时落库干净类型', () => {
    const devices = [
      { configKey: 'H2HTB363_常规保养', machine: 'H2HTB363', workshop: 'TB2', level: '常规保养', strategyType: '6AX', status: '在用', durConfig: '32' }
    ];
    const machineMasterMap = rbm.rbmWebParseMachineMasterTypeMap_([
      ['Workcenter', '机型', '设备类型1', '设备类型2', '自动化类型'],
      ['H2HTB363', '6AX', 'HIM', 'NA', '6AX'],
      ['H2HTB363', '6AX', 'WRONG', 'WRONG', 'WRONG'], // 重复机台保留首行
      ['V2FTA264', '6AX', 'VIM', 'NA', 'NA']
    ]);
    const pollutedLedger = [
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '主机', assetNo: 'H2HTB363', auxObjNo: 'H2HTB363', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'HIM', type2: 'VIM', autoType: '6AX', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', execScope: '', actualTypes: '', cancelNote: '', dynamicFlag: '' },
      { roundId: 'H2HTB363_常规保养_02', configKey: 'H2HTB363_常规保养', rowRole: '配套小机', assetNo: 'H2HTB363', auxObjNo: 'V2FTA264', roundNo: 2, level: '常规保养', strategyType: '6AX', duration: 32, effectiveDuration: 32, type1: 'HIM', type2: 'VIM', autoType: '6AX', d0: '2027-01-12', planDate: '2027-01-23', status: '待确认', syncStatus: '', execScope: '', actualTypes: '', cancelNote: '', dynamicFlag: '' }
    ];

    const model = rbm.rbmWebBuildDashboardModel_({
      devices, statusRows: [], ledgerRows: pollutedLedger,
      cfg: { WRITE_TO_PMPLAN: 'FALSE' }, moldInfoMap: {}, machineMasterMap, todayYmd: '2027-01-03'
    });
    const round = model.pendingRounds[0];
    assert.deepEqual([round.siblings[0].type1, round.siblings[0].type2, round.siblings[0].autoType], ['HIM', 'NA', '6AX']);
    assert.deepEqual([round.siblings[1].type1, round.siblings[1].type2, round.siblings[1].autoType], ['VIM', 'NA', 'NA']);
    assert.equal(round.components.some(c => c.id === 'aux_auto:V2FTA264'), false);
    assert.ok(round.components.some(c => c.id === 'aux_body:V2FTA264' && c.codeTag === 'VIM'));

    // 确认提交时同步修正为干净类型
    const confRes = rbm.rbmWebApplyConfirmToLedger_(pollutedLedger, { 'H2HTB363_常规保养': devices[0] }, {
      roundId: 'H2HTB363_常规保养_02', needAdjust: '否', adjustScale: '不调整',
      components: [
        { id: 'host_auto:H2HTB363', checked: true },
        { id: 'host_body:H2HTB363', checked: true },
        { id: 'aux_body:V2FTA264', checked: true }
      ]
    }, planner, { DELAY_APPROVAL_DAYS: '30' }, '2027-01-03 10:00:00', {}, machineMasterMap);
    assert.equal(confRes.ok, true);
    assert.equal(confRes.rows[0].actualTypes, 'HIM|NA|6AX');
    assert.equal(confRes.rows[1].actualTypes, 'VIM|NA|NA');

    // 已排程/人工覆盖行不受影响
    const scheduled = pollutedLedger.map(r => Object.assign({}, r, { status: '已排程', syncStatus: '已插入_2027' }));
    const mSched = rbm.rbmWebBuildDashboardModel_({
      devices, statusRows: [], ledgerRows: scheduled,
      cfg: { WRITE_TO_PMPLAN: 'FALSE' }, moldInfoMap: {}, machineMasterMap, todayYmd: '2027-01-03'
    });
    assert.equal(mSched.historyRounds[0].siblings[1].autoType, '6AX');
  });
});

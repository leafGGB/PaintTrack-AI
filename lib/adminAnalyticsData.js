'use strict';

function formatCreditTenths(value) {
  const amount = BigInt(value);
  return `${amount / 10n}.${amount % 10n}`;
}

function adaptAdminAnalytics(data, source) {
  if (!['mock', 'api'].includes(source)) throw new Error('分析数据来源必须明确');
  if (data.unitVersion !== 'credit_tenths_v1') throw new Error('不支持的积分单位');
  const maximum = data.models.reduce((max, row) => BigInt(row.taskCount) > max ? BigInt(row.taskCount) : max, 0n);
  return {
    ...data,
    source,
    models: data.models.map(row => ({
      ...row,
      // 仅将已限制在 0..100 的可视宽度转为样式字符串，计数不转 Number。
      barWidth: `${maximum === 0n ? 0n : BigInt(row.taskCount) * 100n / maximum}%`,
    })),
    users: data.users.map(row => ({ ...row, settledCredits: formatCreditTenths(row.settledTenths) })),
    totals: { ...data.totals, settledCredits: formatCreditTenths(data.totals.settledTenths) },
  };
}

async function loadAdminAnalytics({ signal, fetcher = globalThis.fetch } = {}) {
  const response = await fetcher('/api/admin/analytics', {
    method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
  });
  if (!response.ok) throw new Error('ADMIN_ANALYTICS_UNAVAILABLE');
  const body = await response.json();
  const data = body?.data;
  const reasons = data?.unclassified?.reasons;
  if (!Array.isArray(data?.models) || !Array.isArray(data?.users) || !data.totals
    || !data.window || !data.capabilities || !reasons?.missing_route
    || !reasons.unsupported_version || !reasons.invalid_identity) {
    throw new Error('ADMIN_ANALYTICS_DATA_INVALID');
  }
  return adaptAdminAnalytics(data, 'api');
}

module.exports = { loadAdminAnalytics, adaptAdminAnalytics, formatCreditTenths };

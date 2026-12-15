import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  assignUserPlanApi,
  deletePlanApi,
  listPlansApi,
  listRelayForwardsApi,
  type PlanData,
  renewUserPlanApi,
  resetUserPlanUsageApi,
  savePlanApi,
  updatePlanApi,
} from '@/apis/plans';
import { queryClient } from '@/lib/query-client';
import type { PlanActions } from '@/services/plans/model';
import { queryKeys } from '@/services/query-keys';

const empty: PlanData = { plans: [], users: [], userPlans: [], authorizations: {} };

export const plansQuery = queryOptions({
  queryKey: queryKeys.plans.all,
  queryFn: ({ signal }) => listPlansApi(signal),
});

export const relayForwardsQuery = queryOptions({
  queryKey: queryKeys.plans.relayForwards,
  queryFn: ({ signal }) => listRelayForwardsApi(signal),
  staleTime: 10_000,
});

export function useRelayForwards(enabled = true) {
  return useQuery({ ...relayForwardsQuery, enabled });
}

/** 套餐、用户、关联与授权状态。页面入口传 `poll` 轮询，子组件只订阅缓存。 */
export function usePlans(poll?: number) {
  const query = useQuery({
    ...plansQuery,
    refetchInterval: () => {
      if (!poll) return false;
      return Date.now() < confirmUntil ? 2500 : poll;
    },
    refetchIntervalInBackground: false,
  });
  return { query, data: query.data ?? empty };
}

let confirmUntil = 0;
export function refreshPlans() {
  confirmUntil = Date.now() + 10_000;
  return queryClient.invalidateQueries({ queryKey: queryKeys.plans.all, exact: true });
}

/** 套餐与用户关联写操作：调用接口后刷新套餐查询缓存。 */
export const planActions: PlanActions = {
  savePlan: async (id, payload, expectedUpdatedAt) => {
    const result = await savePlanApi(id, id ? { ...payload, expected_updated_at: expectedUpdatedAt } : payload);
    await refreshPlans();
    return result.id;
  },
  patchPlan: async (id, payload, expectedUpdatedAt) => {
    await updatePlanApi(id, { ...payload, expected_updated_at: expectedUpdatedAt });
    await refreshPlans();
  },
  removePlan: async (id) => {
    await deletePlanApi(id);
    await refreshPlans();
  },
  assign: async (userId, payload, id) => {
    await assignUserPlanApi(userId, payload, id);
    await refreshPlans();
  },
  renew: async (id, days) => {
    await renewUserPlanApi(id, days);
    await refreshPlans();
  },
  resetUsage: async (id, key) => {
    await resetUserPlanUsageApi(id, key);
    await refreshPlans();
  },
};

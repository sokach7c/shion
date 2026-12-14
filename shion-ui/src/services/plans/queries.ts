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
  setUserPlanEnabledApi,
  unassignUserPlanApi,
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
  const query = useQuery({ ...plansQuery, refetchInterval: poll ?? false });
  return { query, data: query.data ?? empty };
}

const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.plans.all });

/** 套餐与用户关联写操作：调用接口后刷新套餐查询缓存。 */
export const planActions: PlanActions = {
  savePlan: async (id, payload, expectedUpdatedAt) => {
    const result = await savePlanApi(id, id ? { ...payload, expected_updated_at: expectedUpdatedAt } : payload);
    await refresh();
    return result.id;
  },
  patchPlan: async (id, payload, expectedUpdatedAt) => {
    await updatePlanApi(id, { ...payload, expected_updated_at: expectedUpdatedAt });
    await refresh();
  },
  removePlan: async (id) => {
    await deletePlanApi(id);
    await refresh();
  },
  assign: async (userId, payload, id) => {
    await assignUserPlanApi(userId, payload, id);
    await refresh();
  },
  setEnabled: async (id, enabled) => {
    await setUserPlanEnabledApi(id, enabled);
    await refresh();
  },
  renew: async (id, days) => {
    await renewUserPlanApi(id, days);
    await refresh();
  },
  unassign: async (id) => {
    await unassignUserPlanApi(id);
    await refresh();
  },
  resetUsage: async (id, key) => {
    await resetUserPlanUsageApi(id, key);
    await refresh();
  },
};

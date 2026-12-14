import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAlternativeAssetMutations } from "@/pages/asset/alternative-assets/hooks/use-alternative-asset-mutations";
import { toast } from "@wealthfolio/ui/components/ui/use-toast";
import enAsset from "@/i18n/locales/en/asset.json";
import { BackendError } from "@/lib/backend-error";
import { QueryKeys } from "@/lib/query-keys";

import { useAssetManagement } from "./use-asset-management";
import { useAssetProfileMutations } from "./use-asset-profile-mutations";

const adapterMocks = vi.hoisted(() => ({
  createAsset: vi.fn(),
  createAlternativeAsset: vi.fn(),
  deleteAsset: vi.fn(),
  deleteAlternativeAsset: vi.fn(),
  getAlternativeHoldings: vi.fn(),
  getNetWorth: vi.fn(),
  getNetWorthHistory: vi.fn(),
  linkLiability: vi.fn(),
  logger: { error: vi.fn() },
  unlinkLiability: vi.fn(),
  updateAlternativeAssetMetadata: vi.fn(),
  updateAlternativeAssetValuation: vi.fn(),
  updateAssetProfile: vi.fn(),
  updateQuoteMode: vi.fn(),
}));

vi.mock("@/adapters", () => adapterMocks);
vi.mock("@/lib/performance-cache", () => ({ invalidatePerformanceCaches: vi.fn() }));
vi.mock("@wealthfolio/ui/components/ui/use-toast", () => ({ toast: vi.fn() }));

const assetId = "asset-a";

const createHarness = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
};

describe("asset logo index invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adapterMocks.updateAssetProfile.mockResolvedValue({ id: assetId });
    adapterMocks.deleteAsset.mockResolvedValue(undefined);
    adapterMocks.deleteAlternativeAsset.mockResolvedValue(undefined);
  });

  it("invalidates after an asset profile update", async () => {
    const { queryClient, wrapper } = createHarness();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(useAssetProfileMutations, { wrapper });

    await act(async () => {
      await result.current.updateAssetProfileMutation.mutateAsync({
        id: assetId,
        displayCode: "NEW",
      });
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: [QueryKeys.ENTITY_IMAGE_INDEX],
    });
  });

  it("invalidates after asset management updates and deletes", async () => {
    const { queryClient, wrapper } = createHarness();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(useAssetManagement, { wrapper });

    await act(async () => {
      await result.current.updateAssetMutation.mutateAsync({
        payload: { id: assetId, displayCode: "NEW" },
      });
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: [QueryKeys.ENTITY_IMAGE_INDEX],
    });

    invalidateQueries.mockClear();
    await act(async () => {
      await result.current.deleteAssetMutation.mutateAsync(assetId);
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: [QueryKeys.ENTITY_IMAGE_INDEX],
    });
  });

  it("invalidates after deleting an alternative asset", async () => {
    const { queryClient, wrapper } = createHarness();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useAlternativeAssetMutations().deleteMutation, {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync(assetId);
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: [QueryKeys.ENTITY_IMAGE_INDEX],
    });
  });
});

// Intent: a saved symbol is shown, and reopening either editor can't send the
// previous one back, even when the re-read after the save fails.
describe("asset profile save", () => {
  it("keeps the saved symbol in both editors' caches when the re-reads fail", async () => {
    const stored = {
      id: assetId,
      displayCode: "ACL.N",
      instrumentExchangeMic: "XCOL",
      exchangeName: "CSE",
      notes: "Cables",
    };
    // What the update answers with: the saved row, without the derived exchange name.
    const saved = { ...stored, displayCode: "ACL.N0000", exchangeName: null, notes: null };
    const other = { ...stored, id: "asset-b", displayCode: "JKH.N" };
    adapterMocks.updateAssetProfile.mockResolvedValueOnce(saved);
    const listRead = vi.fn().mockRejectedValue(new Error("offline"));
    const profileRead = vi.fn().mockRejectedValue(new Error("offline"));
    listRead.mockResolvedValueOnce([stored, other]);
    profileRead.mockResolvedValueOnce(stored);

    const { queryClient, wrapper } = createHarness();
    const { result } = renderHook(
      () => ({
        securities: useQuery({ queryKey: [QueryKeys.ASSETS], queryFn: listRead }),
        detail: useQuery({ queryKey: [QueryKeys.ASSET_DATA, assetId], queryFn: profileRead }),
        profile: useAssetProfileMutations(),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.securities.data).toEqual([stored, other]));
    await waitFor(() => expect(result.current.detail.data).toEqual(stored));

    await act(async () => {
      await result.current.profile.updateAssetProfileMutation.mutateAsync({
        id: assetId,
        displayCode: "ACL.N0000",
        notes: null,
      });
    });
    await waitFor(() => {
      expect(queryClient.getQueryState([QueryKeys.ASSETS])?.status).toBe("error");
      expect(queryClient.getQueryState([QueryKeys.ASSET_DATA, assetId])?.status).toBe("error");
    });

    const kept = { ...saved, exchangeName: "CSE" };
    expect(queryClient.getQueryData([QueryKeys.ASSETS])).toEqual([kept, other]);
    expect(queryClient.getQueryData([QueryKeys.ASSET_DATA, assetId])).toEqual(kept);
  });
});

describe("asset profile identity conflicts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    new Error("Constraint violation: ASSET_IDENTITY_CONFLICT: Duplicate asset"),
    "Constraint violation: ASSET_IDENTITY_CONFLICT: Duplicate asset",
    new BackendError("ASSET_IDENTITY_CONFLICT"),
  ])("explains the conflict for web and desktop errors", async (error) => {
    adapterMocks.updateAssetProfile.mockRejectedValueOnce(error);
    const { queryClient, wrapper } = createHarness();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(useAssetProfileMutations, { wrapper });

    await act(async () => {
      await expect(
        result.current.updateAssetProfileMutation.mutateAsync({
          id: assetId,
          instrumentExchangeMic: "BCXE",
        }),
      ).rejects.toBe(error);
    });

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "destructive",
        description: enAsset.editSheet.identity_conflict,
      }),
    );
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  // Intent: suggest another symbol only where the editor lets it be changed.
  it.each([
    ["EQUITY", enAsset.editSheet.identity_conflict_symbol],
    ["OPTION", enAsset.editSheet.identity_conflict],
  ])("words the advice for a %s", async (instrumentType, description) => {
    adapterMocks.updateAssetProfile.mockRejectedValueOnce(
      new BackendError("ASSET_IDENTITY_CONFLICT"),
    );
    const { wrapper } = createHarness();
    const { result } = renderHook(useAssetProfileMutations, { wrapper });

    await act(async () => {
      await expect(
        result.current.updateAssetProfileMutation.mutateAsync({ id: assetId, instrumentType }),
      ).rejects.toThrow();
    });

    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description }));
  });
});

import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { updateAssetProfile, updateQuoteMode, logger } from "@/adapters";
import { toast } from "@wealthfolio/ui/components/ui/use-toast";
import { QueryKeys } from "@/lib/query-keys";
import { backendError } from "@/lib/backend-error";
import type { Asset } from "@/lib/types";
import { isSymbolEditable } from "../asset-utils";

export const useAssetProfileMutations = () => {
  const queryClient = useQueryClient();
  const { t } = useTranslation("asset");

  const handleSuccess = (message: string, assetId: string) => {
    queryClient.invalidateQueries({ queryKey: [QueryKeys.HOLDINGS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ASSET_DATA, assetId] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ACTIVITY_DATA] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.CURRENT_VALUATION] });
    toast({
      title: message,
      variant: "success",
    });
  };

  const handleError = (action: string, description?: string) => {
    toast({
      title: i18n.t("settings:settings_update_error_title"),
      description: description ?? i18n.t(`asset:notifications.${action}`),
      variant: "destructive",
    });
  };

  // The edit sheet sends back the symbol its screen holds. Write the saved asset
  // into the caches it opens from, so a failed re-read can't undo a rename.
  const cacheSavedAsset = (saved: Asset) => {
    const apply = (cached: Asset): Asset => ({
      ...cached,
      ...saved,
      // The update response doesn't derive the exchange name; only reads do.
      exchangeName:
        saved.instrumentExchangeMic === cached.instrumentExchangeMic
          ? cached.exchangeName
          : saved.exchangeName,
    });
    queryClient.setQueryData<Asset | null>(
      [QueryKeys.ASSET_DATA, saved.id],
      (cached) => cached && apply(cached),
    );
    queryClient.setQueryData<Asset[]>([QueryKeys.ASSETS], (cached) =>
      cached?.map((asset) => (asset.id === saved.id ? apply(asset) : asset)),
    );
  };

  const updateAssetProfileMutation = useMutation({
    mutationFn: updateAssetProfile,
    onSuccess: (result) => {
      cacheSavedAsset(result);
      queryClient.invalidateQueries({ queryKey: [QueryKeys.ENTITY_IMAGE_INDEX] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.ASSETS], exact: true });
      handleSuccess(i18n.t("asset:notifications.profile_updated"), result.id);
    },
    onError: (error, payload) => {
      logger.error(`Error updating asset profile: ${error}`);
      // Web returns a typed code; desktop rejects with the core error text.
      const message = error instanceof Error ? error.message : String(error);
      const isIdentityConflict =
        backendError(error)?.errorCode === "ASSET_IDENTITY_CONFLICT" ||
        message.includes("ASSET_IDENTITY_CONFLICT:");
      const conflict = isSymbolEditable(payload.instrumentType)
        ? t("editSheet.identity_conflict_symbol")
        : t("editSheet.identity_conflict");
      handleError("profile_failed", isIdentityConflict ? conflict : undefined);
    },
  });

  const updateQuoteModeMutation = useMutation({
    mutationFn: ({ assetId, quoteMode }: { assetId: string; quoteMode: string }) =>
      updateQuoteMode(assetId, quoteMode),
    onSuccess: (result) => {
      handleSuccess(i18n.t("asset:notifications.quote_mode_updated"), result.id);
    },
    onError: (error) => {
      logger.error(`Error updating asset quote mode: ${error}`);
      handleError("quote_mode_failed");
    },
  });

  return {
    updateAssetProfileMutation,
    updateQuoteModeMutation,
  };
};

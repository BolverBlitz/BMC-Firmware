import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { useIsMutating } from "@tanstack/react-query";
import { createLazyFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import ConfirmationModal from "@/components/ConfirmationModal";
import ConfirmTrial from "@/components/ConfirmTrial";
import TabView from "@/components/TabView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useFlash } from "@/hooks/use-flash";
import { useAboutTabData } from "@/lib/api/get";
import { usePermissions } from "@/lib/api/users";

export const Route = createLazyFileRoute("/_tabLayout/settings/firmware")({
  component: FirmwareUpgrade,
});

function FirmwareUpgrade() {
  const { t } = useTranslation();
  const { admin } = usePermissions();
  const { data, isError } = useAboutTabData(true);
  const confirming = useIsMutating({ mutationKey: ["confirmTrial"] }) > 0;
  const [selection, setSelection] = useState<{
    file: File;
    checksum?: string | null;
  }>();
  const { file, checksum } = selection ?? {};
  const [expectedChecksum, setExpectedChecksum] = useState<string>();
  const [statusMessage, setStatusMessage] = useState("");
  const [pendingUpload, setPendingUpload] = useState<{
    file: File;
    sha256?: string;
  }>();
  const {
    flashType,
    isFlashing,
    statusMessage: _statusMessage,
    firmwareUpdateMutation,
    uploadProgress,
    handleFirmwareUpload,
  } = useFlash();

  useEffect(() => {
    if (!file) return;

    const controller = new AbortController();
    const hash = sha256.create();
    const updateChecksum = (value: string | null) => {
      if (controller.signal.aborted) return;
      setSelection((current) =>
        current?.file === file ? { file, checksum: value } : current
      );
    };
    void file
      .stream()
      .pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            hash.update(chunk);
          },
        }),
        { signal: controller.signal }
      )
      .then(() => updateChecksum(bytesToHex(hash.digest())))
      .catch(() => updateChecksum(null));

    return () => controller.abort();
  }, [file]);

  if (_statusMessage && _statusMessage !== statusMessage) {
    setStatusMessage(_statusMessage);
  }

  const enteredChecksum = expectedChecksum?.trim().toLowerCase() ?? "";
  const checksumError = enteredChecksum
    ? !/^[0-9a-f]{64}$/.test(enteredChecksum)
      ? t("firmwareUpgrade.checksumInvalid")
      : checksum && enteredChecksum !== checksum
        ? t("firmwareUpgrade.checksumMismatch")
        : undefined
    : undefined;
  const hashing = !!file && checksum === undefined;
  const uploadDisabled =
    !admin ||
    !file ||
    confirming ||
    firmwareUpdateMutation.isPending ||
    isFlashing ||
    hashing ||
    !!checksumError;

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (uploadDisabled || !file) return;
    setPendingUpload({
      file,
      sha256: enteredChecksum || (checksum ?? undefined),
    });
  };

  const handleUpload = () => {
    if (!pendingUpload || uploadDisabled) return;
    setPendingUpload(undefined);
    void handleFirmwareUpload(pendingUpload);
  };

  return (
    <TabView title={t("firmwareUpgrade.header")}>
      {!isError && <ConfirmTrial data={data} showMode />}
      <form onSubmit={handleSubmit}>
        <div className="mb-4">
          <Input
            type="file"
            name="file"
            label={t("firmwareUpgrade.fileInput")}
            accept=".tpu,.tpu.xz,application/octet-stream"
            onChange={(e) => {
              const nextFile = e.currentTarget.files?.[0];
              // Allow selecting the same file again after a read error.
              e.currentTarget.value = "";
              setPendingUpload(undefined);
              setSelection(nextFile ? { file: nextFile } : undefined);
            }}
          />
        </div>
        <div className="mb-4">
          <Input
            name="sha256"
            label={t("firmwareUpgrade.shaInput")}
            value={expectedChecksum ?? checksum ?? ""}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!checksumError}
            aria-describedby={
              checksumError ? "firmware-checksum-error" : undefined
            }
            onChange={(e) => {
              setPendingUpload(undefined);
              setExpectedChecksum(e.currentTarget.value);
            }}
            onBlur={() => {
              if (!enteredChecksum) setExpectedChecksum(undefined);
            }}
          />
          {(hashing || checksum === null) && (
            <p className="mt-2 text-sm" role="status">
              {t(
                hashing
                  ? "firmwareUpgrade.checksumPending"
                  : "firmwareUpgrade.checksumFailed"
              )}
            </p>
          )}
          {checksumError && (
            <p
              id="firmware-checksum-error"
              className="text-destructive mt-2 text-sm"
              role="alert"
            >
              {checksumError}
            </p>
          )}
        </div>
        <div>
          <Button
            type="submit"
            disabled={uploadDisabled}
            isLoading={
              firmwareUpdateMutation.isPending ||
              (isFlashing && flashType === "firmware")
            }
          >
            {t("firmwareUpgrade.submitButton")}
          </Button>
        </div>
        {uploadProgress && flashType === "firmware" && (
          <Progress
            aria-label={t("firmwareUpgrade.ariaProgress")}
            className="mt-4"
            value={uploadProgress.pct}
            label={`${uploadProgress.transferred}${
              uploadProgress.total ? ` / ${uploadProgress.total}` : ""
            }`}
            pulsing={firmwareUpdateMutation.isPending || isFlashing}
          />
        )}
        {flashType === "firmware" && statusMessage && (
          <div className="mt-4 text-sm">{statusMessage}</div>
        )}
      </form>
      <ConfirmationModal
        isOpen={admin && !!pendingUpload}
        onClose={() => setPendingUpload(undefined)}
        onConfirm={handleUpload}
        title={t("firmwareUpgrade.flashModalTitle")}
        message={t("firmwareUpgrade.flashModalDescription")}
      />
    </TabView>
  );
}

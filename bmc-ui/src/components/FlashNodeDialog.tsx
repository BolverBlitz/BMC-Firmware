import { type FormEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import ConfirmationModal from "@/components/ConfirmationModal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useFlash } from "@/hooks/use-flash";

export default function FlashNodeDialog({ nodeId }: { nodeId: number }) {
  const { t } = useTranslation();
  const formRef = useRef<HTMLFormElement>(null);
  const [confirmFlash, setConfirmFlash] = useState(false);
  const {
    flashType,
    isFlashing,
    statusMessage,
    nodeUpdateMutation,
    uploadProgress,
    handleNodeUpdate,
  } = useFlash();

  const targetNode = nodeId - 1;
  const isTarget =
    flashType === "node" && nodeUpdateMutation.variables?.nodeId === targetNode;
  const isTargetFlashing = isTarget && isFlashing;
  const title = t("flashNode.targetTitle", { nodeId });

  const requestConfirmation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The portal is rendered from a row inside the node settings form.
    event.stopPropagation();
    if (!isFlashing) setConfirmFlash(true);
  };

  const handleConfirm = () => {
    const form = formRef.current;
    setConfirmFlash(false);
    if (!form || isFlashing) return;

    const file = (form.elements.namedItem("file") as HTMLInputElement)
      .files?.[0];
    const data = new FormData(form);

    void handleNodeUpdate({
      nodeId: targetNode,
      file,
      url: data.get("file-url") as string,
      sha256: data.get("sha256") as string,
      skipCRC: data.has("skipCrc"),
    }).catch(() => {
      // FlashContext reports upload errors in the status and toast.
    });
  };

  return (
    <Dialog onOpenChange={(open) => !open && setConfirmFlash(false)}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="bw"
          size="sm"
          className="shrink-0 self-end whitespace-nowrap lg:self-auto"
          aria-label={title}
          isLoading={isTargetFlashing}
        >
          {t("flashNode.title")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("flashNode.description")}</DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          onSubmit={requestConfirmation}
          className="space-y-4"
        >
          <Input
            type="file"
            name="file"
            label={t("flashNode.fileInput")}
            accept=".img,.bin,.xz,application/octet-stream"
          />
          <Input name="sha256" label={t("flashNode.shaInput")} />
          <div className="flex flex-wrap items-center gap-4">
            <Button
              type="submit"
              disabled={isFlashing}
              isLoading={isTargetFlashing}
            >
              {t("flashNode.submitButton")}
            </Button>
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
              <Checkbox name="skipCrc" />
              {t("flashNode.skipCrc")}
            </label>
          </div>
          {isTarget && uploadProgress && (
            <Progress
              aria-label={t("flashNode.ariaProgress")}
              value={uploadProgress.pct}
              label={`${uploadProgress.transferred}${uploadProgress.total ? ` / ${uploadProgress.total}` : ""}`}
              pulsing={isTargetFlashing}
            />
          )}
          {isTarget && statusMessage && (
            <p role="status" className="text-sm">
              {statusMessage}
            </p>
          )}
        </form>
        <ConfirmationModal
          isOpen={confirmFlash}
          onClose={() => setConfirmFlash(false)}
          onConfirm={handleConfirm}
          title={t("flashNode.flashModalTitle")}
          message={t("flashNode.flashModalDescription", { nodeId })}
        />
      </DialogContent>
    </Dialog>
  );
}

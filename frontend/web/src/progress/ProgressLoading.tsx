import { useEffect, useState } from "react";
import { useI18n } from "../i18n";

export function ProgressSpinner({ label }: { label?: string }) {
  const { t } = useI18n();
  return <span className="cp-spinner" role="img" aria-label={label ?? t("progress.refreshing")} title={label ?? t("progress.refreshing")} />;
}

export function ProgressSaveStatus({ active, action, total }: { active: boolean; action: string; total: number }) {
  const { t, formatNumber } = useI18n();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    setSeconds(0);
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  if (!active) return null;
  const message = action === "estimate" ? "progress.savingEstimate" : action === "discard" ? "progress.removingEstimate" : "progress.completingLinks";
  return <div className="cp-save-status" role="status" aria-live="polite">
    <ProgressSpinner label={t("progress.saving")} />
    <div><strong>{t(message, { count: formatNumber(total) })}</strong>
      <span aria-hidden="true">{t("progress.elapsed", { seconds: formatNumber(seconds) })}</span>
      {seconds >= 8 && <small>{t("progress.saveWorking")}</small>}
    </div>
  </div>;
}

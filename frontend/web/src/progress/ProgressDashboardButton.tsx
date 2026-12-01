import { useI18n } from "../i18n";

export function ProgressDashboardButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useI18n();
  return <button type="button" className="pane-progress-button" disabled={disabled}
    onClick={event => { event.stopPropagation(); onClick(); }}>{t("progress.tab")}</button>;
}

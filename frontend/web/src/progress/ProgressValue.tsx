import { useI18n } from "../i18n";
import { MILESTONES, type Milestone, type Totals } from "./progressData";

export function ProgressValue({ milestones, milestone, total, laterReported = false }: Totals & { milestone: Milestone; laterReported?: boolean }) {
  const { formatNumber, locale, t } = useI18n();
  const progress = milestones[milestone];
  if (!total || progress.credit === 0) {
    const laterProgress = MILESTONES.slice(MILESTONES.indexOf(milestone) + 1).some((key) => milestones[key].credit > 0);
    return laterProgress || laterReported ? <span className="cp-value cp-unreported">{t("progress.unreported")}</span> : null;
  }
  const complete = progress.complete === total;
  const percent = (100 * progress.credit) / total;
  const display = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(percent);
  const percentLabel = !complete && percent >= 99.95 ? ">99.9%" : percent < 0.05 ? "<0.1%" : display + "%";
  const date = complete && progress.dated_complete === total ? progress.completed_at : progress.updated_at;
  const dateLabel = date && new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(new Date(date));
  return (
    <span className={"cp-value " + (complete ? "cp-complete" : "cp-partial")}>
      <strong>{percentLabel}</strong>
      <small>{t("progress.completedCount", { count: formatNumber(progress.complete), total: formatNumber(total) })}</small>
      <span className="cp-meter" aria-hidden="true"><span style={{ width: Math.min(100, percent) + "%" }} /></span>
      {complete ? <small className="cp-date" title={date ?? undefined}>
        {progress.dated_complete === total && dateLabel ? t("progress.completedOn", { date: dateLabel }) : t("progress.dateUnavailable")}
      </small> : dateLabel && <small className="cp-date" title={date ?? undefined}>{t("progress.updatedOn", { date: dateLabel })}</small>}
    </span>
  );
}

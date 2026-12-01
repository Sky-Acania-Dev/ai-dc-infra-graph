import type {ReactNode} from 'react';
import type {Context, Task} from './api';
import {crewFit, type CrewView} from './board';
import {areaName, shiftName, typeName} from './ui';

export function CrewCard({view, context, selected, compact = false, highlight = false, children}: {
  view: CrewView; context: Context; selected?: Task | null; compact?: boolean; highlight?: boolean; children?: ReactNode;
}) {
  const fit = crewFit(view, selected);
  const progress = view.totalWork ? Math.round(view.completed / view.totalWork * 100) : 0;
  return <div className={`wf-crew-card ${compact ? 'is-compact' : ''} tone-${fit.tone} ${highlight && fit.eligible ? 'is-fit' : ''}`}>
    <div className="wf-card-top"><span className={`wf-dot tone-${fit.tone}`} /><span className="wf-state-label">{fit.tone === 'available' ? 'Available' : fit.tone === 'busy' ? 'Has active work' : 'Unavailable'}</span>
      {highlight && fit.eligible && <span className="wf-fit-label">Good fit</span>}</div>
    <h3>{view.crew.name}</h3>
    <div className="wf-crew-meta"><span>{view.current ? typeName(view.current.task_type, context) : view.crew.crew_type || 'Work type not set'}</span>
      <span>{areaName(view.area, context)}</span><span>{shiftName(view.shift, context)}</span></div>
    <div className="wf-crew-people"><span><small>Leader</small><strong>{view.leader?.display_name ?? 'No available leader'}</strong></span><span><small>Members</small><strong>{view.memberCount}<small> · {view.availableCount} available</small></strong></span></div>
    {view.current ? <div className="wf-current-work"><span>{view.current.title}</span><b className={`wf-status wf-status-${view.current.status}`}>{view.current.status.replaceAll('_', ' ')}</b></div> : <p className="wf-muted">No active work orders</p>}
    <div className="wf-crew-progress"><div><span>{view.completed} of {view.totalWork} work orders verified</span><strong>{view.work.length} open</strong></div>
      <progress value={progress} max={100} aria-label={`${view.crew.name} verified work orders`} /></div>
    {selected && <p className="wf-fit-detail">{fit.reasons.length ? fit.reasons.join(' · ') : fit.matches.join(' · ')}</p>}
    {!selected && view.reason && <p className="wf-unavailable-reason">{view.reason}</p>}
    {children}
  </div>;
}
